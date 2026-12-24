// Product changes the suppliers ask for in Slack → Product Actions (server only). Owner, 23 Dec 2026: "read slack
// channels to see if we need to change products make a button for it. and that product actions updates".
// The Refresh button on Product Actions reads every supplier chat (all 8 topics of both suppliers) of the last 30 days
// and every thread with new replies, and keeps what the supplier's own people wrote about:
//  - a colour, size or product that is out of stock → turned off by itself (supplier-stock.ts, stock-auto.ts). The
//    threads of those "out of stock" messages are read by the case system, not here
//  - what a product costs → "Raise price", for a product without a USAdrop price (slack-costs.ts)
// READING ONLY: nothing is posted and no case is changed (that stays with the 15-minute case run).
// The product must be known exactly: one order number, our Product ID, a link to our store, or its full title. What
// can't be matched is never guessed: it is listed as "check in Slack" with a link.
// My own choices (not the owner's words): 30 days back, "check in Slack" lines for 14 days.
import { getServiceClient } from "./supabase"
import { slackApi } from "./coach-report"
import { TOPICS, channelId, channelName, type Supplier } from "./slack-channels"
import { knowPeople, sideOf } from "./slack-cases"
import { isPersonMsg, STORE_WORDS } from "./slack-channel-read"
import { orderNumbersIn, parseWords, supplierByNumber, supplierCost } from "./slack-words"
import { shopOrder, type ShopOrder } from "./case-sources"
import { loadUsadropSwitch } from "./usadrop-switch"
import { saveSlackCosts, type SlackCost } from "./slack-costs"
import { selectAll } from "./opportunity-db"
import { ISSUE_DOMAINS } from "./supplier-issues"
import { STOPPED_STORES } from "./constants"
import { itemFor, readProduct, type P, type Said } from "./supplier-stock"
import { backInStock, lineFor, ownProductIn, variantIn, type OwnRow } from "./supplier-stock-words"

export type SlackCheck = { key: string; at: string; supplier: Supplier; chat: string; text: string; link: string; why: string }
type Row = Said & { key: string; thread: string }
// newest = the last top-level message read per chat; threads = the last reply read per thread
type State = { read_at?: string; newest?: Record<string, string>; threads?: Record<string, string>; said?: Row[]; check?: SlackCheck[]; hidden?: string[] }
export type SlackRound = { messages: number; chats: number; stock: number; costs: number; check: SlackCheck[]; left: number; wait: number; errors: string[] }
type Msg = { ts: string; user?: string; bot_id?: string; subtype?: string; text?: string; thread_ts?: string; reply_count?: number; latest_reply?: string }

const KV = "slack-products"
const DAYS = 30, CHECK_DAYS = 14, KEEP_DAYS = 60
const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey", "LUMEGLASSES"]
const digits = (s: string) => s.replace(/\D/g, "")
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const ago = (days: number) => Date.now() - days * 86400000

async function loadState(): Promise<State> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KV).maybeSingle()
  if (error) throw new Error(`What was read in Slack before couldn't be loaded: ${error.message}`)
  return (data?.result as State | null) || {}
}
async function saveState(s: State) {
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KV, ran_at: new Date().toISOString(), ok: true, result: s }, { onConflict: "key" })
  if (error) throw new Error(`What was read in Slack couldn't be saved: ${error.message}`)
}

// For supplier-stock.ts: the out-of-stock answers found so far
export async function saidInSlack(since: string): Promise<Said[]> {
  return ((await loadState()).said || []).filter((r) => r.at >= since)
}
// When the reading last changed: supplier-stock.ts keeps its answer only as long as this stays the same
export async function slackStamp(): Promise<string> {
  const { data, error } = await getServiceClient().from("sync_status").select("ran_at").eq("key", KV).maybeSingle()
  if (error) throw new Error(error.message)
  return String((data as { ran_at?: string } | null)?.ran_at || "")
}
const shown = (s: State) => (s.check || []).filter((c) => !(s.hidden || []).includes(c.key) && Date.parse(c.at) > ago(CHECK_DAYS)).sort((a, b) => b.at.localeCompare(a.at))
export async function slackChecks(): Promise<{ read_at: string | null; check: SlackCheck[] }> {
  const s = await loadState()
  return { read_at: s.read_at || null, check: shown(s) }
}
export async function hideCheck(key: string): Promise<SlackCheck[]> {
  const s = await loadState()
  s.hidden = Array.from(new Set([...(s.hidden || []), key])).slice(-500)
  await saveState(s)
  return shown(s)
}

// One round, at most about `budget` ms: the caller asks again while `left` > 0 (after `wait` seconds when Slack asked for
// a break). A chat or thread that couldn't be read or matched isn't marked as read, so the next round takes it again.
export async function readSlackProducts(budget = 40_000): Promise<SlackRound> {
  const until = Date.now() + budget
  const state = await loadState()
  const newest = { ...(state.newest || {}) }, threads = { ...(state.threads || {}) }
  let said = (state.said || []).filter((r) => Date.parse(r.at) > ago(KEEP_DAYS))
  let check = (state.check || []).filter((c) => Date.parse(c.at) > ago(CHECK_DAYS))
  const costs: SlackCost[] = []
  const errors: string[] = []
  const oldest = String(Math.floor(ago(DAYS) / 1000))
  let messages = 0, left = 0, wait = 0, stock = 0

  const [own, sw] = await Promise.all([
    selectAll<{ store: string; shopify_product_id: string; title: string; handle: string | null }>(getServiceClient(), "own_products", "store,shopify_product_id,title,handle", undefined, "id")
      .then((r): OwnRow[] => r.filter((p) => !STOPPED_STORES[p.store]).map((p) => ({ store: p.store, id: String(p.shopify_product_id), title: p.title || "", handle: p.handle }))),
    loadUsadropSwitch(),
  ])
  const named = (text: string) => STORES.filter((s) => STORE_WORDS[s].test(text.toLowerCase()))
  // The one store of this supplier that has the order. A store that doesn't answer is an error, never "not there".
  const orders = new Map<string, Promise<{ store: string; o: ShopOrder } | null>>()
  const orderIn = (num: string, text: string, supplier: Supplier) => {
    const by = named(text), key = `${supplier}|${num}|${by.length === 1 ? by[0] : ""}`
    if (!orders.has(key)) orders.set(key, Promise.all((by.length === 1 ? by : STORES).map(async (store) => {
      const o = await shopOrder(store, num).catch((e) => { if (/No Shopify access/.test(msg(e))) return null; throw e })
      return o && supplierByNumber(sw[store]?.order ?? null, digits(o.name)) === supplier ? { store, o } : null
    })).then((r) => { const hit = r.filter((x): x is { store: string; o: ShopOrder } => !!x); return hit.length === 1 ? hit[0] : null }))
    return orders.get(key)!
  }
  const products = new Map<string, Promise<P | null>>()
  const product = (store: string, id: string) => {
    if (!products.has(`${store}|${id}`)) products.set(`${store}|${id}`, readProduct(store, id))
    return products.get(`${store}|${id}`)!
  }

  // The product a message is about: its own order number or product first, then those of the thread's first message
  type Hit = { store: string; product_id: string; title: string; variant: string; variant_id?: string; order: string }
  const find = async (text: string, root: string | null, supplier: Supplier): Promise<Hit | null> => {
    const both = `${text} ${root || ""}`
    for (const part of root ? [text, root] : [text]) {
      const nums = orderNumbersIn(part)
      if (nums.length === 1) {
        const hit = await orderIn(nums[0], both, supplier)
        const line = hit ? lineFor((hit.o.line_items || []).filter((l) => l.product_id), both) : null
        if (hit && line) return { store: hit.store, product_id: String(line.product_id), title: line.title, variant: line.variant_title || "", ...(line.variant_id ? { variant_id: String(line.variant_id) } : {}), order: digits(hit.o.name) }
      }
      const by = named(part)
      const p = ownProductIn(part, own, ISSUE_DOMAINS, by.length === 1 ? by[0] : null)
      if (p) return { store: p.store, product_id: p.id, title: p.title, variant: "", order: "" }
      // The message names an order we can't place: the thread's first message may be about another one
      if (nums.length) return null
    }
    return null
  }

  const stockWaits = new Set<Supplier>() // suppliers with an open "out of stock" message of ours
  // One message of the supplier. Throws when Shopify didn't answer: the message is read again next round.
  const take = async (m: Msg, root: Msg | null, supplier: Supplier, chat: string, ch: string) => {
    const text = m.text || "", thread = `${ch}|${root?.ts || m.ts}`, key = `${ch}|${m.ts}`
    const at = new Date(Number(m.ts) * 1000).toISOString()
    const link = `https://slack.com/archives/${ch}/p${m.ts.replace(".", "")}${root ? `?thread_ts=${root.ts}&cid=${ch}` : ""}`
    const toCheck = (why: string, title = "") => {
      const words = text.replace(/<[^>]*>|https?:\/\/\S+/g, " ").replace(/&amp;/g, "&").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim()
      check = [...check.filter((c) => c.key !== key), { key, at, supplier, chat, link, why, text: `${title && !words.includes(title) ? `${title}: ` : ""}${words}`.slice(0, 240) }]
    }
    if (backInStock(text)) {
      said = said.filter((r) => r.thread !== thread || r.at > at)
      // In the chat instead of under our "out of stock" message: nobody knows which one it is about, so Keano looks
      if (!root && stockWaits.has(supplier)) toCheck("says it's back in stock, not under our message: click Back in stock on Supplier chats")
      return
    }
    const words = parseWords(text)
    const gone = words.problem === "out of stock" || words.size_missing === "1"
    const usd = supplierCost(text)
    if (!gone && !usd) return
    const hit = await find(text, root?.text || null, supplier)
    if (!hit) return toCheck("which product isn't clear")
    if (usd) costs.push({ store: hit.store, product_id: hit.product_id, title: hit.title, usd, order: hit.order, at, supplier, link })
    if (!gone) return
    const p = await product(hit.store, hit.product_id)
    if (!p || p.status !== "ACTIVE") return // off the store already: nothing to change
    const variant = hit.variant || variantIn(`${text} ${root?.text || ""}`, p.variants.nodes.map((v) => v.title)) || ""
    const row: Row = { key, thread, store: hit.store, product_id: hit.product_id, variant, ...(hit.variant_id && hit.variant ? { variant_id: hit.variant_id } : {}), words: text, at, supplier, source: hit.order ? `order ${hit.order}` : `Slack #${chat}` }
    // Would it change something if every variant were still on sale? No = the colour or size isn't clear
    const all: P = { ...p, variants: { nodes: p.variants.nodes.map((v) => ({ ...v, availableForSale: true })) } }
    if (!itemFor(all, hit.store, row)) return toCheck("which colour or size isn't clear", hit.title)
    if (!said.some((r) => r.key === key)) stock++
    said = [...said.filter((r) => r.key !== key), row]
    check = check.filter((c) => c.key !== key)
  }
  // Every message of a list, oldest first; false = one of them couldn't be handled (said once, read again later)
  const takeAll = async (list: Msg[], root: Msg | null, supplier: Supplier, chat: string, ch: string): Promise<boolean> => {
    const people = list.filter((m) => isPersonMsg(m) && m.ts !== root?.ts).sort((a, b) => Number(a.ts) - Number(b.ts))
    messages += people.length
    const worth = people.filter((m) => { const w = parseWords(m.text || ""); return w.problem === "out of stock" || w.size_missing || supplierCost(m.text || "") || backInStock(m.text || "") })
    if (!worth.length) return true
    await knowPeople(worth)
    for (const m of worth) {
      if (sideOf(m.user) !== "supplier") continue
      try { await take(m, root, supplier, chat, ch) } catch (e) { errors.push(`#${chat}: ${msg(e)}`); return false }
    }
    return true
  }
  const limited = (e: unknown) => { if (!/ratelimited/.test(msg(e))) return false; wait = 30; return true }

  // Threads of our own out-of-stock messages: "yes, back in stock" there is handled by the case (slack-cases.ts)
  const { data: threadRows, error: threadError } = await getServiceClient().from("slack_cases").select("channel,ts,supplier,closed_at").eq("kind", "stock").limit(1000)
  if (threadError) throw new Error(`Out-of-stock cases couldn't be read: ${threadError.message}`)
  const stockRows = (threadRows || []) as { channel: string | null; ts: string | null; supplier: Supplier; closed_at: string | null }[]
  const stockThreads = new Set(stockRows.filter((c) => c.ts).map((c) => `${c.channel}|${c.ts}`))
  for (const c of stockRows) if (c.ts && !c.closed_at) stockWaits.add(c.supplier)

  // 1. The chats themselves, 4 at a time (30 days each time: an old post can have a new reply)
  const chats = (["usadrop", "shipgoods"] as Supplier[]).flatMap((s) => TOPICS.map((t) => ({ supplier: s, chat: channelName(t, s) })))
  const open: { ch: string; chat: string; supplier: Supplier; root: Msg }[] = []
  let read = 0
  const one = async ({ supplier, chat }: (typeof chats)[number]) => {
    try {
      const ch = await channelId(chat)
      const hist: Msg[] = []
      let cursor = ""
      do {
        const r = await slackApi("conversations.history", { channel: ch, oldest, limit: 200, ...(cursor ? { cursor } : {}) }, false)
        hist.push(...((r.messages || []) as Msg[]))
        cursor = (r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || ""
      } while (cursor)
      // A reply that was also sent to the chat is read in its thread
      const fresh = hist.filter((m) => Number(m.ts) > Number(newest[ch] || 0) && (!m.thread_ts || m.thread_ts === m.ts))
      if (await takeAll(fresh, null, supplier, chat, ch) && fresh.length) newest[ch] = fresh.reduce((a, m) => (Number(m.ts) > Number(a) ? m.ts : a), newest[ch] || "0")
      for (const m of hist) if (m.reply_count && m.latest_reply && !stockThreads.has(`${ch}|${m.ts}`) && Number(m.latest_reply) > Number(threads[`${ch}|${m.ts}`] || 0)) open.push({ ch, chat, supplier, root: m })
      read++
    } catch (e) { if (limited(e)) left++; else errors.push(`#${chat}: ${msg(e)}`) }
  }
  for (let i = 0; i < chats.length; i += 4) await Promise.all(chats.slice(i, i + 4).map(one))

  // 2. Threads with replies we haven't read, newest first
  open.sort((a, b) => Number(b.root.latest_reply) - Number(a.root.latest_reply))
  let done = 0
  for (; done < open.length && !wait && Date.now() < until; done++) {
    const { ch, chat, supplier, root } = open[done]
    const key = `${ch}|${root.ts}`
    try {
      const rep: Msg[] = []
      let cursor = ""
      do {
        const r = await slackApi("conversations.replies", { channel: ch, ts: root.ts, oldest: threads[key] || root.ts, limit: 200, ...(cursor ? { cursor } : {}) }, false)
        rep.push(...((r.messages || []) as Msg[]))
        cursor = (r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || ""
      } while (cursor)
      if (await takeAll(rep.filter((m) => m.ts !== root.ts && Number(m.ts) > Number(threads[key] || 0)), root, supplier, chat, ch)) threads[key] = root.latest_reply!
    } catch (e) { if (limited(e)) break; errors.push(`#${chat}: ${msg(e)}`) }
  }
  left += open.length - done

  const newCosts = await saveSlackCosts(costs)
  for (const k of Object.keys(threads)) if (Number(k.split("|")[1]) < Number(oldest)) delete threads[k]
  const next: State = { read_at: new Date().toISOString(), newest, threads, said, check, hidden: state.hidden }
  await saveState(next)
  return { messages, chats: read, stock, costs: newCosts, check: shown(next), left, wait, errors: Array.from(new Set(errors)).slice(0, 5) }
}
