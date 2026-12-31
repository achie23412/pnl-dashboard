// Slack → dashboard for messages that are NOT in a case's thread (server only). Owner, 17 Dec 2026: "read slack back
// also … then we shouldn't keep sending reminders etc". Celine-USAdrop wrote "#1169 This order wasn't quoted because we
// cancelled it as requested" as a new message in #usadrop-open-orders; Angel had asked for the cancel the same way on
// 14 and 15 Dec. The #1169 case only read its own thread, so it kept asking USAdrop to ship.
//
// Every 15 minutes (case quick run) and the moment Slack sends the message (/api/slack/events), the supplier order chats
// are read: every new message (and every reply in a thread that isn't a case) that names an order number goes to that
// order's open case, exactly like a reply in its thread:
//   - the supplier says it cancelled the order → the case closes as cancelled (no more reminders), the order is marked
//     cancelled at the supplier (supplier-cancels.ts: no COGS, a to-do while Shopify still shows it paid)
//   - the supplier's other words (tracking, ship date, out of stock, lost, …) → the same handling as a thread reply
//   - our team asks the supplier to cancel the whole order → the case stops chasing the supplier (status checking)
//     until the supplier confirms; a cancel of part of an order is only noted on the case
// Nothing is posted in Slack from here; the case messages update through the normal case run.
import { getServiceClient } from "./supabase"
import { slackApi } from "./coach-report"
import { channelId } from "./slack-channels"
import { patchCase as patchCaseRaw, openCase, openCases, updateCase, applyReplyTo, parseWords, parseReply, isInternal, sideOf, knowPeople, SUPPLIER_NAME, channelNameFor, NEW_SLACK_MESSAGES, type Case, type Topic, type Patch } from "./slack-cases"
import { markSupplierCancelled } from "./supplier-cancels"
import { orderNumbersIn, saysCancelled, supplierByNumber, wrongChat, requestKind, supplierCost, replyWords, perOrder, isAskList } from "./slack-words"
import { shopOrder } from "./case-sources"
import { lineFor } from "./supplier-stock-words"
import { saveSlackCosts, loadSlackCosts, type SlackCost } from "./slack-costs"
import { loadUsadropSwitch } from "./usadrop-switch"
import { findOrder } from "./refund-link"
import { slackPaused } from "./coach-report"
export { orderNumbersIn, saysCancelled } from "./slack-words"

type Supplier = "usadrop" | "shipgoods"
type Msg = {
  ts: string; user?: string; bot_id?: string; subtype?: string; text?: string; thread_ts?: string; reply_count?: number; latest_reply?: string
  team?: string; user_team?: string; user_profile?: { display_name?: string; real_name?: string; name?: string; team?: string; is_restricted?: boolean; is_ultra_restricted?: boolean }
  files?: { mimetype?: string; filetype?: string; url_private?: string; permalink?: string }[]
}
// posts: the first post of a person (top level) about an order per chat, "<channel>|<number>" → its ts (14 days), so the
// bot's own message for that order goes in that thread (one thread per order). pointed: posts already pointed to the
// order's thread (each once).
type State = { since: string; done: Record<string, string[]>; wrong?: string[]; posts?: Record<string, string>; pointed?: string[] }
const POSTS_DAYS = 14

const KV = "slack-channel-read"
const TOPICS: Topic[] = ["order-status", "order-updates", "address-errors"] // order changes share #open-orders
const WINDOW_DAYS = 4
const NOT_IN_THREAD = " in Slack (not in the thread): "
const ORDER_KINDS = ["not_shipped", "order_quote", "stuck", "address", "change"]
const db = () => getServiceClient()
const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
const low = (s: string) => s.replace(/[’‘`]/g, "'").toLowerCase()
// A person's message: a photo or file with text comes as subtype file_share, "also send to channel" as thread_broadcast
export const isPersonMsg = (m: { bot_id?: string; subtype?: string; user?: string }) =>
  !m.bot_id && !!m.user && (!m.subtype || m.subtype === "file_share" || m.subtype === "thread_broadcast")
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })

// Our team asks the supplier to cancel ("cancel order", "please cancel"); "only one item" = part of the order
const asksCancel = (text: string) => /\bcancel\b/.test(low(text)) && !/\bcancel+ed\b/.test(low(text))
const partOnly = (text: string) => /\bonly\b|\bone item\b|\b1 item\b|\bpart of\b/.test(low(text))

export const STORE_WORDS: Record<string, RegExp> = {
  "Walsh & Farley": /walsh|farley|\bw&f\b|\bw&amp;f\b/, "Carter & Collins": /carter|collins|\bc&c\b|\bc&amp;c\b/,
  "Susan & Allen": /susan|allen|\bs&a\b|\bs&amp;a\b/, "Helen Downey": /helen|downey|maeve|shelby/, LUMEGLASSES: /lum[eé]/,
}
// Two stores can have the same order number: the message must name the store then, else nothing is changed
function pickStore(cs: Case[], text: string): Case[] {
  if (new Set(cs.map((c) => c.store)).size <= 1) return cs
  const named = cs.filter((c) => c.store && STORE_WORDS[c.store]?.test(low(text)))
  return named.length && new Set(named.map((c) => c.store)).size === 1 ? named : []
}

async function loadState(): Promise<State | null> {
  const { data, error } = await db().from("sync_status").select("result").eq("key", KV).maybeSingle()
  // Not read is not "the first run": that starts again at 24 hours ago and skips older unread messages (audit, 22 Dec 2026)
  if (error) throw new Error(`the list of handled messages couldn't be read: ${error.message}`)
  return (data?.result as State | null) || null
}

// One thread per order (owner, 20 Dec 2026, Slack read-back: 10 orders had two threads in #usadrop-open-orders). The
// first post of a person about this order in this chat, if any (last 14 days): the bot replies there instead of
// starting a second thread.
export async function personPost(channel: string, num: string): Promise<string | null> {
  const ts = (await loadState())?.posts?.[`${channel}|${num}`]
  return ts && Number(ts) > Date.now() / 1000 - POSTS_DAYS * 86400 ? ts : null
}

// Asked in the wrong supplier's chat (owner, 17 Dec 2026, Slack findings: orders from before the switch, W&F before #1133,
// C&C before #1064, S&A before #51037, were asked about in the USAdrop chats). The order is looked up in Shopify (the
// store named in the message, else every store that has that number); when every match ships through the other
// supplier, the bot answers once in the message's thread where to ask. The old supplier is never named in a USAdrop chat
// ("our other supplier", owner rule). Only our team's messages; nothing while Slack posting is paused.
const ORDER_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey", "LUMEGLASSES"]
async function whoShips(num: string, text: string): Promise<{ store: string; supplier: Supplier }[]> {
  const named = ORDER_STORES.filter((s) => STORE_WORDS[s]?.test(low(text)))
  const stores = named.length === 1 ? named : ORDER_STORES
  const sw = await loadUsadropSwitch()
  const found: { store: string; supplier: Supplier }[] = []
  for (const store of stores) {
    const o = await findOrder(store, num).catch(() => null)
    if (!o) continue
    const sup = supplierByNumber(sw[store]?.order ?? null, num)
    if (sup) found.push({ store, supplier: sup })
  }
  return found
}
async function wrongChatReply(num: string, found: { store: string; supplier: Supplier }[], chat: Supplier, channel: string, threadTs: string, state: State, errors: string[]): Promise<boolean> {
  const key = `${channel}|${threadTs}|${num}`
  if ((state.wrong || []).includes(key)) return false
  const right = wrongChat(found, chat)
  if (!right) return false
  if (await slackPaused()) return false
  // The same chat of the other supplier (open orders → open orders, address errors → address errors)
  let topic: Topic = "order-status"
  for (const t of TOPICS) if (await channelId(channelNameFor(t, chat)).then((id) => id === channel, () => false)) { topic = t; break }
  const target = await channelId(channelNameFor(topic, right)).catch(() => "")
  const ref = `#${num} (${found.map((f) => f.store === "LUMEGLASSES" ? "Lumé" : f.store).join(", ")})`
  const where = target ? `<#${target}>` : "the other supplier's chat"
  try {
    await slackApi("chat.postMessage", { channel, thread_ts: threadTs, text: `${ref} is not a ${SUPPLIER_NAME[chat]} order: it ships with our other supplier. Please ask about it in ${where}.`, unfurl_links: false, unfurl_media: false }, true)
    state.wrong = [...(state.wrong || []), key].slice(-300)
    return true
  } catch (e) { errors.push(`wrong chat #${num}: ${e instanceof Error ? e.message : String(e)}`); return false }
}

// Slack text (owner, 20 Dec 2026, exactly as shown): "Order #1234 already has a thread: <link>\nPlease reply there, so
// everything about this order stays in one place."
export const pointText = (num: string, link: string) => `Order #${num} already has a thread: ${link}\nPlease reply there, so everything about this order stays in one place.`
async function pointToThread(num: string, cases: Case[], ts: string, channel: string, state: State, errors: string[]): Promise<boolean> {
  if (!NEW_SLACK_MESSAGES) return false // waits for Keano's OK on the text (slack-cases.ts)
  const key = `${channel}|${ts}`
  if ((state.pointed || []).includes(key)) return false
  const threadOf = (c: Case) => {
    const th = c.data.thread as { channel?: string; ts?: string } | undefined
    return c.ts && c.channel ? { channel: c.channel, ts: c.ts } : th?.channel && th.ts ? { channel: th.channel, ts: th.ts } : null
  }
  const open = cases.filter((c) => !c.closed_at).map(threadOf).filter((t): t is { channel: string; ts: string } => !!t && t.channel === channel && Number(t.ts) < Number(ts))
  if (!open.length) return false
  if (await slackPaused()) return false
  const first = open.sort((a, b) => Number(a.ts) - Number(b.ts))[0]
  try {
    await slackApi("chat.postMessage", { channel, thread_ts: ts, text: pointText(num, `https://slack.com/archives/${channel}/p${first.ts.replace(".", "")}`), unfurl_links: false, unfurl_media: false }, true)
    state.pointed = [...(state.pointed || []), key].slice(-300)
    return true
  } catch (e) { errors.push(`same order #${num}: ${e instanceof Error ? e.message : String(e)}`); return false }
}

// Our team's own request to the supplier (cancel, change, address) for an order without an open case: it becomes a case
// on the dashboard (Supplier cases), so it shows when the supplier hasn't answered. Angel's message IS the post: the bot
// never posts a second message, only its reminders (with the supplier tagged) go in her message's thread. The supplier's
// answers in that thread are read like any other (applyMessage below).
async function trackRequest(num: string, store: string | null, text: string, supplier: Supplier, channel: string, threadTs: string, at: string, link: string): Promise<boolean> {
  const label = requestKind(text)
  if (!label) return false
  const S = SUPPLIER_NAME[supplier]
  const ask = label === "Cancel" ? `${S}, don't ship this order and confirm it's cancelled` : label === "Address" ? `${S}, ship it to the new address and confirm` : `${S}, make the change before you ship and confirm`
  const brandOf = (s: string) => (s === "LUMEGLASSES" ? "Lumé" : s)
  const res = await openCase({
    kind: "change", key: `slack|${channel}|${threadTs}|${num}`, supplier, store, order_number: `#${num}`,
    title: `Order #${num}${store ? ` (${brandOf(store)})` : ""} — ${label}`,
    fields: [{ k: "Request", v: label }, { k: "Asked in Slack", v: text.replace(/<[@!#][^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 300) }, { k: "Supplier confirmed", v: "-" }, { k: "Action required", v: ask }],
    status: "waiting_supplier", by: "team",
    data: { dashboard_only: true, thread: { channel, ts: threadTs }, base_at: at, source: "team request in Slack", links: { slack: link } },
  })
  return res.created
}

// The supplier's own cost for the product of ONE order ("#51124 … The COG for this product is $52.90", USAdrop 18 Dec
// 2026; owner 21 Dec: raise the price of this product). The store comes from the order number (and the store named in
// the message), the product from the order: its only item, or the item whose title is in the message. Anything less
// exact is left out (slack-costs.ts).
async function costsFrom(text: string, rootText: string | null, supplier: Supplier, at: string, link: string): Promise<SlackCost[]> {
  const usd = supplierCost(text)
  if (!usd) return []
  const nums = orderNumbersIn(text).length ? orderNumbersIn(text) : rootText ? orderNumbersIn(rootText) : []
  if (nums.length !== 1) return []
  const both = `${text} ${rootText || ""}`
  const found = (await whoShips(nums[0], both)).filter((f) => f.supplier === supplier)
  if (found.length !== 1) return []
  const o = await shopOrder(found[0].store, nums[0])
  const line = lineFor((o?.line_items || []).filter((l) => l.product_id), both)
  if (!line) return []
  return [{ store: found[0].store, product_id: String(line.product_id), title: line.title, usd, order: nums[0], at, supplier, link }]
}

// Once: the last 30 days of the supplier order chats, for costs said before this was read (USAdrop's #51124 post of 18
// Dec came before its quote case existed, so it was skipped). Reading only; an open "No quote" case for that order gets
// the cost as its quote, so the bot stops asking for it.
export async function backfillSlackCosts(days = 30): Promise<{ learned: number; quotes: number; errors: string[] } | { skipped: string }> {
  if ((await loadSlackCosts()).backfilled_at) return { skipped: "done before" }
  const errors: string[] = []
  const oldest = String(Math.floor(Date.now() / 1000 - days * 86400))
  const found: SlackCost[] = []
  const said = new Map<string, string>()
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) {
    const ids: string[] = []
    for (const t of TOPICS) { try { const id = await channelId(channelNameFor(t, s)); if (!ids.includes(id)) ids.push(id) } catch { /* not a channel the bot is in */ } }
    for (const ch of ids) {
      try {
        const hist: Msg[] = []
        let cursor: string | undefined
        for (let page = 0; page < 10; page++) {
          const r = await slackApi("conversations.history", { channel: ch, oldest, limit: 200, ...(cursor ? { cursor } : {}) }, false)
          hist.push(...((r.messages || []) as Msg[]))
          cursor = (r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || undefined
          if (!cursor) break
        }
        const items: { m: Msg; root: string | null }[] = hist.filter(isPersonMsg).map((m) => ({ m, root: null }))
        // Replies only in threads about an order (at most 25 threads per chat, newest first: Slack allows about 50 reads a minute)
        let threads = 0
        for (const m of hist) {
          if (!isPersonMsg(m) || !(m.reply_count || 0) || !orderNumbersIn(m.text || "").length || threads >= 25) continue
          threads++
          const rep = ((await slackApi("conversations.replies", { channel: ch, ts: m.ts, oldest, limit: 200 }, false)).messages || []) as Msg[]
          for (const r of rep) if (r.ts !== m.ts && isPersonMsg(r)) items.push({ m: r, root: m.text || "" })
        }
        const costly = items.filter((x) => supplierCost(x.m.text || ""))
        if (!costly.length) continue
        await knowPeople(costly.map((x) => x.m)).catch(() => null)
        for (const { m, root } of costly) {
          if (sideOf(m.user) !== "supplier") continue
          const at = new Date(Number(m.ts) * 1000).toISOString()
          try {
            for (const c of await costsFrom(m.text || "", root, s, at, `https://slack.com/archives/${ch}/p${m.ts.replace(".", "")}`)) {
              found.push(c)
              said.set(`${c.store}|${c.order}`, (m.text || "").replace(/\s+/g, " ").slice(0, 300))
            }
          } catch (e) { errors.push(`${ch} ${m.ts}: ${e instanceof Error ? e.message : String(e)}`) }
        }
      } catch (e) { errors.push(`${s} ${ch}: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }
  const learned = await saveSlackCosts(found, true) // once, also after a read error (those are in the run result)
  let quotes = 0
  const open = await openCases(["order_quote"])
  for (const c of found) {
    const q = open.find((x) => x.store === c.store && String(x.order_number || "").replace(/\D/g, "") === c.order && !x.fields.some((f) => f.k === "Quote"))
    if (!q) continue
    const S = SUPPLIER_NAME[q.supplier]
    await patchCaseRaw(q, { set: { Quote: `$${c.usd.toFixed(2)}` }, status: "checking", note: "quote sent: it counts once it's in your order list or on the invoice", by: S, log: `${S}${NOT_IN_THREAD}${said.get(`${c.store}|${c.order}`) || ""}`, supplier_replied_at: c.at, overdue: false })
    quotes++
  }
  return { learned, quotes, errors }
}

// The supplier's cancel couldn't be saved, or the order's cases couldn't be read: the message isn't handled yet, so the
// next run reads it again. Its cases were closed all the same and the order kept its COGS with no to-do, or the answer
// was lost as "no case for this order" (audit, 22 Dec 2026)
class NotSaved extends Error {}

async function applyMessage(m: Msg, supplier: Supplier, rootText: string | null, link: string, errors: string[], where?: { channel: string; state: State; touched?: Set<number> }): Promise<number> {
  const whole = m.text || ""
  // Our "still need an answer" list (Slack Overview's Copy button) asks about things that are open already: no new request
  if (isInternal(m.user) && isAskList(whole)) return 0
  // Every case this message changes is remembered, so a Slack event brings only those in line with Slack
  const patchCase = async (c: Case, p: Patch) => { const r = await patchCaseRaw(c, p); where?.touched?.add(c.id); return r }
  // Every order gets its own part of the message, never the answer of another order (31 Dec 2026)
  const parts = perOrder(whole, rootText)
  const nums = parts.map((p) => p.num)
  if (!nums.length) return 0
  // Cases save the Shopify order name ("#1169"); older ones may have the bare number
  const { data, error } = await db().from("slack_cases").select("*").eq("supplier", supplier).in("order_number", [...nums, ...nums.map((n) => `#${n}`)]).limit(50)
  if (error) throw new NotSaved(`#${nums.join(", #")}: cases not read, read again next run (${error.message})`)
  const all = ((data || []) as Case[]).filter((c) => ORDER_KINDS.includes(c.kind))
  const fromSupplier = !isInternal(m.user)
  const S = SUPPLIER_NAME[supplier]
  const at = new Date(Number(m.ts) * 1000).toISOString()
  const day = dayOf(at)
  // The supplier's cost for this order's product → the price rules (owner, 21 Dec 2026)
  if (fromSupplier && supplierCost(whole)) {
    try { await saveSlackCosts(await costsFrom(whole, rootText, supplier, at, link)) } catch (e) { errors.push(`cost in Slack: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // Whole message (up to 1000): a long product link used to eat the 300 and cut the words off (#51097, 17 Dec 2026)
  const logOf = (t: string) => `${fromSupplier ? S : "team"}${NOT_IN_THREAD}${t.replace(/\s+/g, " ").slice(0, 1000)}`
  let n = 0
  let asked = 0
  for (const { num, text, sure } of parts) {
    const log = logOf(text)
    // The store: from this order's part and its own line in the message above it
    const both = `${text} ${rootText ? (nums.length > 1 && rootText.split(/\n+/).find((l) => orderNumbersIn(l).includes(num))) || rootText : ""}`
    const mine = pickStore(all.filter((c) => digits(c.order_number) === num), both)
    if (!mine.length) {
      if (all.some((c) => digits(c.order_number) === num)) errors.push(`#${num}: a Slack message names it, but more than one store has that order number and the message doesn't say which`)
      // No case of this supplier for the order: maybe it's the other supplier's order (our team's messages, 3 at most)
      else if (!fromSupplier && where && asked < 3) {
        asked++
        const found = await whoShips(num, both)
        if (await wrongChatReply(num, found, supplier, where.channel, m.thread_ts || m.ts, where.state, errors)) n++
        else if (!wrongChat(found, supplier)) {
          // Not the other supplier's: a request of ours without a case becomes one
          const mineSup = found.filter((f) => f.supplier === supplier)
          const store = mineSup.length === 1 ? mineSup[0].store : null
          if (await trackRequest(num, store, text, supplier, where.channel, m.thread_ts || m.ts, at, link).catch((e) => { errors.push(`#${num}: ${e instanceof Error ? e.message : String(e)}`); return false })) n++
        }
      }
      continue
    }
    // Several orders in one sentence and it isn't clear what was said about which: a person reads it, nothing changes
    if (!sure) {
      if (fromSupplier) for (const c of mine.filter((x) => !x.closed_at)) { await patchCase(c, { by: S, log, needs_look: true, supplier_replied_at: at, overdue: false }); n++ }
      continue
    }
    // A new post (not a reply) about an order that already has an open thread in this chat: the bot points to that
    // thread once, so everything about the order stays in one place. The post itself is still read (below).
    if (where && !rootText && (!m.thread_ts || m.thread_ts === m.ts)) await pointToThread(num, mine, m.ts, where.channel, where.state, errors)
    // Only closed cases for this order: a new request of ours is tracked again
    if (!fromSupplier && where && !mine.some((c) => !c.closed_at) && !saysCancelled(text)) {
      if (await trackRequest(num, mine[0].store, text, supplier, where.channel, m.thread_ts || m.ts, at, link).catch((e) => { errors.push(`#${num}: ${e instanceof Error ? e.message : String(e)}`); return false })) n++
      continue
    }
    if (fromSupplier && saysCancelled(text)) {
      // The order is cancelled at the supplier: every open case on it stops, and the order is marked (COGS, to-do)
      const store = mine[0].store
      if (store) {
        try { await markSupplierCancelled({ store, order: num, supplier: S, by: S, at, text: text.replace(/\s+/g, " "), link }) }
        catch (e) { throw new NotSaved(`#${num}: cancel not saved, read again next run (${e instanceof Error ? e.message : String(e)})`) }
      }
      for (const c of mine.filter((x) => !x.closed_at)) {
        if (c.kind === "change") {
          const p = applyReplyTo(c, { raw: text, supplier_confirmed: "Yes" }, true, m.files)
          await patchCase(c, { ...(p || {}), by: S, log, supplier_replied_at: at, overdue: false, needs_look: !p })
        } else if (c.kind === "stuck") {
          await patchCase(c, { log, needs_look: true }) // already shipped: a person looks
        } else {
          await patchCase(c, { status: "cancelled", note: `${S} cancelled this order (Slack, ${day})`, by: S, log, supplier_replied_at: at, overdue: false, needs_look: false })
        }
        n++
      }
      continue
    }
    for (const c of mine.filter((x) => !x.closed_at)) {
      if (fromSupplier) {
        const p = applyReplyTo(c, { ...parseWords(text), ...parseReply(text) }, true, m.files)
        await patchCase(c, { ...(p || {}), by: S, log: `${log}${p?.status && p.status !== c.status ? ` (status → ${p.status}${p.note ? `: ${p.note}` : ""})` : ""}`, needs_look: !p, supplier_replied_at: at, overdue: false })
        n++
      } else if (asksCancel(text) && (c.kind === "not_shipped" || c.kind === "order_quote")) {
        if (partOnly(text)) await patchCase(c, { set: { "Cancel asked": `${day}, part of the order` }, log, by: "team" })
        else if (c.status === "waiting_supplier") await patchCase(c, { set: { "Cancel asked": day }, status: "checking", note: `cancel asked in Slack (${day}): waiting for ${S} to confirm`, log, by: "team" })
        else await patchCase(c, { set: { "Cancel asked": day }, log, by: "team" })
        n++
      } else if (!fromSupplier && c.kind === "address" && nums.length === 1 && /add?res/i.test(text)) {
        // Angel gave the new address (or said it is right) in a message of her own: the hold in the order's thread ends too
        const p = applyReplyTo(c, { ...replyWords(text, false), full: text }, false, m.files)
        if (p) { await patchCase(c, { ...p, log, by: "team" }); n++ }
      }
    }
  }
  return n
}

// One reader per message (audit, 20 Dec 2026): a row in sync_status, the first insert wins. Kept a day (readers that can
// overlap run minutes apart), then removed, so nothing piles up (not in todos: the To-do page loads every row of that).
const CLAIM = "claim:chan:"
// "mine" = this run applies it, "done" = another run applied it, "busy" = another run is on it now (read again next run).
// A claim is a lease (audit review, 20 Dec 2026): until it is marked applied, a run stopped halfway (Vercel, 300 s) left
// it claimed for good and the supplier's message was never applied; after CLAIM_LEASE_MS another run takes it over.
const CLAIM_LEASE_MS = 6 * 60_000
async function claimMessage(channel: string, ts: string): Promise<"mine" | "done" | "busy"> {
  const key = `${CLAIM}${channel}:${ts}`
  const at = new Date().toISOString()
  const { error } = await db().from("sync_status").insert({ key, ran_at: at, ok: true, result: { applied: false } })
  if (!error) return "mine"
  if (error.code !== "23505") throw new Error(error.message)
  const { data, error: e2 } = await db().from("sync_status").select("ran_at,result").eq("key", key).maybeSingle()
  if (e2) throw new Error(e2.message)
  if (!data) return "busy"
  if ((data.result as { applied?: boolean } | null)?.applied) return "done"
  if (Date.now() - Date.parse(String(data.ran_at)) < CLAIM_LEASE_MS) return "busy"
  const { data: won, error: e3 } = await db().from("sync_status").update({ ran_at: at, result: { applied: false } }).eq("key", key).eq("ran_at", data.ran_at).select("key")
  if (e3) throw new Error(e3.message)
  return won?.length ? "mine" : "busy"
}
const markApplied = (channel: string, ts: string) =>
  db().from("sync_status").update({ result: { applied: true } }).eq("key", `${CLAIM}${channel}:${ts}`).then(() => undefined, () => undefined)

// Read the supplier order chats (or one chat). Each message is handled once. touched: the cases it changed.
export async function readSupplierChannels(only?: string): Promise<{ read: number; applied: number; errors: string[]; touched: number[] }> {
  const errors: string[] = []
  const touched = new Set<number>()
  const prev = await loadState()
  // First run: only the last 24 hours (older messages were handled by hand before this existed)
  const state: State = prev || { since: String(Math.floor(Date.now() / 1000 - 86400)), done: {} }
  const oldest = String(Math.max(Number(state.since), Math.floor(Date.now() / 1000 - WINDOW_DAYS * 86400)))
  const chans: { id: string; supplier: Supplier }[] = []
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) {
    for (const t of TOPICS) {
      try { const id = await channelId(channelNameFor(t, s)); if (!chans.some((c) => c.id === id)) chans.push({ id, supplier: s }) } catch { /* not a channel the bot is in */ }
    }
  }
  let read = 0, applied = 0
  for (const ch of chans.filter((c) => !only || c.id === only)) {
    try {
      const hist: Msg[] = []
      let cursor: string | undefined
      for (let page = 0; page < 5; page++) {
        const r = await slackApi("conversations.history", { channel: ch.id, oldest, limit: 200, ...(cursor ? { cursor } : {}) }, false)
        hist.push(...((r.messages || []) as Msg[]))
        cursor = (r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || undefined
        if (!cursor) break
      }
      const items: { m: Msg; root: string | null }[] = []
      for (const m of hist) {
        const human = isPersonMsg(m)
        if (human) items.push({ m, root: null })
        // Replies in a person's thread (a case's thread is a bot message: readThread reads those)
        if (human && (m.reply_count || 0) > 0 && Number(m.latest_reply || 0) > Number(oldest)) {
          const rep = ((await slackApi("conversations.replies", { channel: ch.id, ts: m.ts, oldest, limit: 200 }, false)).messages || []) as Msg[]
          for (const r of rep) if (r.ts !== m.ts && isPersonMsg(r)) items.push({ m: r, root: m.text || "" })
        }
      }
      // Our team or the supplier: every writer is looked up first (the owner's messages are not the supplier's answers)
      const who = await knowPeople(items.map((x) => x.m)).catch((e) => ({ learned: 0, error: String(e) }))
      if (who.error) errors.push(`who wrote it: ${who.error}`)
      const done = new Set(state.done[ch.id] || [])
      for (const { m, root } of items.sort((a, b) => Number(a.m.ts) - Number(b.m.ts))) {
        if (done.has(m.ts) || Number(m.ts) < Number(state.since)) continue
        if (sideOf(m.user) === "unknown") continue // writer not known yet: not done, read again next run
        // A message about an order is claimed first (audit, 20 Dec 2026): a Slack event and the 15-minute run read the same
        // message at the same moment, and the shared list of handled messages was overwritten by the other's save, so a
        // message was applied twice. Messages without an order number change nothing and aren't claimed.
        const claimed = !!(orderNumbersIn(m.text || "").length || (root && orderNumbersIn(root).length))
        if (claimed) {
          let got: "mine" | "done" | "busy"
          try { got = await claimMessage(ch.id, m.ts) } catch { continue } // read again next run
          if (got === "done") { done.add(m.ts); continue }
          if (got === "busy") continue // another run is applying it right now: read again next run
        }
        read++
        const link = `https://slack.com/archives/${ch.id}/p${m.ts.replace(".", "")}`
        try { applied += await applyMessage(m, ch.supplier, root, link, errors, { channel: ch.id, state, touched }) } catch (e) {
          errors.push(`${link}: ${e instanceof Error ? e.message : String(e)}`)
          if (e instanceof NotSaved) continue // not done and not marked applied: its claim runs out, then it's read again
        }
        if (!root && (!m.thread_ts || m.thread_ts === m.ts)) {
          const posts = (state.posts ||= {})
          for (const num of orderNumbersIn(m.text || "")) if (!posts[`${ch.id}|${num}`]) posts[`${ch.id}|${num}`] = m.ts
        }
        done.add(m.ts)
        if (claimed) await markApplied(ch.id, m.ts)
      }
      if (state.posts) state.posts = Object.fromEntries(Object.entries(state.posts).filter(([, ts]) => Number(ts) > Date.now() / 1000 - POSTS_DAYS * 86400))
      state.done[ch.id] = Array.from(done).filter((ts) => Number(ts) > Date.now() / 1000 - (WINDOW_DAYS + 1) * 86400)
    } catch (e) { errors.push(`${ch.supplier} ${ch.id}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // Saved over the newest copy (audit, 20 Dec 2026): a run that read at the same time saved in between, and the last save
  // used to wipe what the other one had handled
  const latest = await loadState().catch(() => null)
  if (latest) mergeState(state, latest)
  await db().from("sync_status").upsert({ key: KV, ran_at: new Date().toISOString(), ok: !errors.length, result: state }, { onConflict: "key" })
  await db().from("sync_status").delete().like("key", `${CLAIM}%`).lt("ran_at", new Date(Date.now() - 86400000).toISOString()).then(() => null, () => null)
  return { read, applied, errors: errors.slice(0, 20), touched: Array.from(touched) }
}

// Another run's handled messages, pointers and first posts kept next to ours (both lists, earliest first post)
function mergeState(state: State, other: State) {
  const keep = (ts: string) => Number(ts) > Date.now() / 1000 - (WINDOW_DAYS + 1) * 86400
  for (const [ch, list] of Object.entries(other.done || {})) state.done[ch] = Array.from(new Set([...(state.done[ch] || []), ...list])).filter(keep)
  if (other.wrong?.length) state.wrong = Array.from(new Set([...(state.wrong || []), ...other.wrong])).slice(-300)
  if (other.pointed?.length) state.pointed = Array.from(new Set([...(state.pointed || []), ...other.pointed])).slice(-300)
  if (other.posts) {
    const posts = (state.posts ||= {})
    for (const [k, ts] of Object.entries(other.posts)) if (!posts[k] || Number(ts) < Number(posts[k])) posts[k] = ts
  }
}

// Supplier lines saved before 17 Dec 2026 were cut at 300 characters, and a long product link could use all of them
// (#51097: "this is the closest similar style we could find, please confirm" was cut off after "Hi", so the case kept
// waiting for USAdrop). Once per open case with such a line: find the whole message in the chat again (last 4 days),
// put the full text in the case history and let the out-of-stock reread (rereadStockAnswers, right after) read it.
// Reading only: never posts.
const OLD_CUT = 300
export async function restoreCutLines(): Promise<{ fixed: number; checked: number; errors: string[] }> {
  const errors: string[] = []
  const cutOf = (t: string) => { const i = t.indexOf(NOT_IN_THREAD); return i < 0 ? null : t.slice(i + NOT_IN_THREAD.length) }
  const cases = (await openCases(["not_shipped", "order_quote"])).filter((c) => !c.data.cut_fixed && !c.fields.some((f) => f.k === "Problem") &&
    (c.history || []).some((h) => (cutOf(h.text) || "").length === OLD_CUT))
  if (!cases.length) return { fixed: 0, checked: 0, errors }
  const full = new Map<string, string>() // first 300 (as saved) → whole message
  const chans = new Set<string>()
  for (const sup of Array.from(new Set(cases.map((c) => c.supplier)))) for (const t of TOPICS) {
    const id = await channelId(channelNameFor(t, sup)).catch(() => null)
    if (!id || chans.has(id)) continue
    chans.add(id)
    try {
      const oldest = String(Math.floor(Date.now() / 1000 - WINDOW_DAYS * 86400))
      const hist: Msg[] = []
      let cursor: string | undefined
      for (let page = 0; page < 5; page++) {
        const r = await slackApi("conversations.history", { channel: id, oldest, limit: 200, ...(cursor ? { cursor } : {}) }, false)
        hist.push(...((r.messages || []) as Msg[]))
        cursor = (r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || undefined
        if (!cursor) break
      }
      const all: Msg[] = [...hist]
      for (const m of hist) if ((m.reply_count || 0) > 0 && isPersonMsg(m)) {
        all.push(...(((await slackApi("conversations.replies", { channel: id, ts: m.ts, oldest, limit: 200 }, false)).messages || []) as Msg[]).filter((r) => r.ts !== m.ts))
      }
      for (const m of all) {
        const flat = (m.text || "").replace(/\s+/g, " ")
        if (flat.length > OLD_CUT) full.set(flat.slice(0, OLD_CUT), flat.slice(0, 1000))
      }
    } catch (e) { errors.push(`${sup} ${id}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  let fixed = 0
  for (const c0 of cases) {
    // Worked out on the row as it is now (audit, 20 Dec 2026): the chat reads above take seconds, and writing the list's
    // old copy back could put thread lines that went out meanwhile back in the queue
    const did = { hit: false }
    try {
      await updateCase(c0.id, (c) => {
        did.hit = false
        const history = (c.history || []).map((h) => {
          const cut = cutOf(h.text)
          const whole = cut && cut.length === OLD_CUT ? full.get(cut) : undefined
          if (!whole) return h
          did.hit = true
          return { ...h, text: h.text.slice(0, h.text.indexOf(NOT_IN_THREAD) + NOT_IN_THREAD.length) + whole }
        })
        const data = { ...c.data, cut_fixed: true } as Case["data"]
        if (did.hit) delete (data as Record<string, unknown>).stock_reread // read again with the whole text
        return did.hit ? { history, data } : { data }
      })
      if (did.hit) fixed++
    } catch (e) { errors.push(`case ${c0.id}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { fixed, checked: cases.length, errors }
}

// Slack event: is this one of the supplier order chats?
export async function isSupplierOrderChannel(channel: string): Promise<boolean> {
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) for (const t of TOPICS) {
    try { if ((await channelId(channelNameFor(t, s))) === channel) return true } catch { /* not in it */ }
  }
  return false
}
