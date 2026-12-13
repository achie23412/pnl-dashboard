// Price Deductions → Slack (server only). Every product that reaches 20 units in 30 days (tier 1), and
// again at 60 (tier 2), is posted in the supplier's #price-deductions channel, one message per product,
// in the format of the pinned post there. The supplier replies in the product's thread with
// "Old price | New price | Supplier | Valid from"; the sync reads that back into the Price Deductions
// page (status Agreed + the new price). No reply after 48 hours = one reminder in the thread.
// Follow-up lives in cs_product_flags with kind "price" (same row the page writes).
import { getServiceClient } from "./supabase"
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { postText, slackApi } from "./coach-report"
import { loadUsadropSwitch, hasSwitched } from "./usadrop-switch"
import { readStoredShipgoods } from "./shipgoods-store"
import { fetchOrderCostItems, mapStoreName } from "./shipgoods"
import { usadropProductUnits } from "./usadrop-cogs"
import { productInfo, NOT_A_PRODUCT } from "./qc-trigger"
import { slackThreadUrl } from "./qc-constants"
import { slackPost, reminder, solved, info, productRef, EMOJI } from "./slack-format"
import { PRICE_TIERS, PRICE_REPLY_HOURS, PRICE_CHANNEL_SHIPGOODS, PRICE_CHANNEL_USADROP, tierOf, parsePriceReply, type PriceData } from "./price-deductions"

const MAX_POSTS = 5 // per run, so the supplier isn't flooded at once (the rest go next run)
const MAX_REMINDERS = 1
const usd = (n: number) => `$${n.toFixed(2)}`
const now = () => new Date().toISOString()
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

type Unit = { store: string; title: string; product_id: string; qty: number; cogs: number }
type FlagRow = { store: string; product_title: string; status: string; note: string | null; data: PriceData | null }

// Units and cost per product (store + title, same key as the page), last 30 days. Reads the saved
// ShipGoods copy in Supabase (fast); falls back to the ShipGoods API when it doesn't cover the days.
// Plus the USAdrop orders of the Google stores (from Shopify; cost = USAdrop quote × qty, store
// average until the product has a quote). Orders ShipGoods billed anyway are only counted once.
export async function priceUnits(): Promise<Unit[]> {
  const from = day(Date.now() - 30 * 86400000)
  const to = day(Date.now())
  type Line = { product_id?: string; title: string; quantity: number; product_cost: number }
  let orders: { store_name: string | null; items: Line[] }[] | null = await readStoredShipgoods(from, to).catch(() => null)
  if (!orders) orders = (await fetchOrderCostItems(from, to)).map((o) => ({ store_name: o.store_name, items: o.items }))
  const m = new Map<string, Unit>()
  for (const o of orders) {
    const store = mapStoreName(o.store_name || "")
    if (!SHOPIFY_STORES[store] || STOPPED_STORES[store]) continue
    for (const li of o.items || []) {
      if (!li.title || NOT_A_PRODUCT.test(li.title)) continue
      const k = `${store}|${li.title}`
      const u = m.get(k) || { store, title: li.title, product_id: String(li.product_id || ""), qty: 0, cogs: 0 }
      u.qty += Number(li.quantity) || 0
      u.cogs += Number(li.product_cost) || 0
      if (!u.product_id && li.product_id) u.product_id = String(li.product_id)
      m.set(k, u)
    }
  }
  const ud = await usadropProductUnits(from, to).catch(() => null)
  for (const p of ud?.products || []) {
    if (!SHOPIFY_STORES[p.store] || STOPPED_STORES[p.store] || !p.title || NOT_A_PRODUCT.test(p.title)) continue
    const k = `${p.store}|${p.title}`
    const u = m.get(k) || { store: p.store, title: p.title, product_id: p.product_id || "", qty: 0, cogs: 0 }
    u.qty += p.qty
    u.cogs += p.cogs_usd
    if (!u.product_id && p.product_id) u.product_id = p.product_id
    m.set(k, u)
  }
  return Array.from(m.values())
}

async function channelFor(store: string): Promise<string> {
  const sw = await loadUsadropSwitch()
  return hasSwitched(sw, store) ? PRICE_CHANNEL_USADROP : PRICE_CHANNEL_SHIPGOODS
}

function message(u: Unit, avg: number, url: string | null, image: string | null, who: string): { text: string; blocks: unknown[] } {
  const body = slackPost({
    emoji: EMOJI["price-deductions"], what: `We sold ${productRef(u.title, u.store, url)} ${u.qty} times this month. We pay ${usd(avg)}.`,
    todo: `${who}: can you give a better price?`, done: "agreed",
  })
  return {
    text: `Volume price: ${u.title} (${u.store}), ${u.qty} sold in 30 days`,
    blocks: [{ type: "section", text: { type: "mrkdwn", text: body }, ...(image ? { accessory: { type: "image", image_url: image, alt_text: u.title.slice(0, 200) } } : {}) }],
  }
}
// First reply in the thread: how to answer (we read it automatically)
const HOW = info("Reply like this: `Old price | New price | Valid from`\nExample: `18.40 | 16.90 | 15 Dec`")

// Post one product and save it as "Asked supplier" with the thread
async function postOne(u: Unit, prev: FlagRow | null): Promise<string> {
  const db = getServiceClient()
  const tier = tierOf(u.qty)
  const avg = u.qty ? u.cogs / u.qty : 0
  const channel = await channelFor(u.store)
  const info = u.product_id ? await productInfo(u.store, u.product_id).catch(() => ({ url: null, image: null })) : { url: null, image: null }
  // A product asked before (tier 1) gets the next tier as a REPLY in its own thread, never a second post
  let ts: string
  if (prev?.data?.slack_ts && prev.data.slack_channel) {
    await postText(prev.data.slack_channel, `${EMOJI["price-deductions"]} Now ${u.qty} sold this month (we pay ${usd(avg)}). Can you go lower?`, false, undefined, prev.data.slack_ts)
    ts = prev.data.slack_ts
  } else {
    const msg = message(u, avg, info.url, info.image, channel === PRICE_CHANNEL_USADROP ? "USAdrop" : "ShipGoods")
    ts = await postText(channel, msg.text, false, msg.blocks)
    await postText(channel, HOW, false, undefined, ts).catch(() => null)
  }
  const data: PriceData = {
    ...(prev?.data || {}),
    qty30: u.qty, avg_cost: Math.round(avg * 100) / 100, tier, product_id: u.product_id || undefined,
    asked_tier: tier, slack_channel: prev?.data?.slack_ts ? prev.data.slack_channel || channel : channel, slack_ts: ts, requested_at: now(),
    replies: 0, last_reply: null, last_reply_at: null, reminders: 0, offered_old: null, offered_new: null, offered_by: null, valid_from: null,
  }
  const { error } = await db.from("cs_product_flags").upsert({
    kind: "price", store: u.store, product_title: u.title.slice(0, 300), status: "asked",
    note: prev?.note ?? null, data: { ...data, asked_at: now() }, updated_at: now(),
  }, { onConflict: "kind,store,product_title" })
  if (error) throw new Error(`Posted, but couldn't save the status: ${error.message}`)
  return ts
}

async function loadFlags(): Promise<Map<string, FlagRow>> {
  const { data, error } = await getServiceClient().from("cs_product_flags").select("store,product_title,status,note,data").eq("kind", "price")
  if (error) throw new Error(error.message)
  return new Map(((data || []) as FlagRow[]).map((r) => [`${r.store}|${r.product_title}`, r]))
}

// Products at a tier the supplier hasn't been asked for yet. A row saved by hand on the page at the
// same tier counts as asked (no double message).
function toAsk(units: Unit[], flags: Map<string, FlagRow>): Unit[] {
  return units.filter((u) => {
    const tier = tierOf(u.qty)
    if (!tier) return false
    const f = flags.get(`${u.store}|${u.title.slice(0, 300)}`)
    const askedTier = f?.data?.asked_tier ?? (f ? Number(f.data?.tier) || 0 : 0)
    return tier > askedTier
  }).sort((a, b) => b.qty - a.qty)
}

export async function postPriceAsks(max = MAX_POSTS): Promise<{ posted: number; waiting: number; slack_errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, waiting: 0, slack_errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const [units, flags] = await Promise.all([priceUnits(), loadFlags()])
  const list = toAsk(units, flags)
  let posted = 0
  const errors: string[] = []
  for (const u of list.slice(0, max)) {
    try {
      await postOne(u, flags.get(`${u.store}|${u.title.slice(0, 300)}`) || null)
      posted++
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #price-deductions (channel → Integrations → Add apps)` : msg)
      break // stop, try again next run
    }
  }
  return { posted, waiting: list.length - posted, slack_errors: errors }
}

// "Send to Slack" on one row of the page
export async function sendPriceAsk(store: string, title: string): Promise<{ ts: string; url: string }> {
  if (!process.env.SLACK_BOT_TOKEN) throw new Error("SLACK_BOT_TOKEN not set in Vercel")
  const [units, flags] = await Promise.all([priceUnits(), loadFlags()])
  const u = units.find((x) => x.store === store && x.title.slice(0, 300) === title)
  if (!u) throw new Error("No units for this product in the last 30 days (ShipGoods or USAdrop)")
  if (!tierOf(u.qty)) throw new Error(`Only ${u.qty} units in 30 days; ask from ${PRICE_TIERS[0]}`)
  const prev = flags.get(`${store}|${title}`) || null
  if (prev?.data?.slack_ts && (prev.data.asked_tier || 0) >= tierOf(u.qty)) throw new Error("Already asked in Slack for this tier")
  const ts = await postOne(u, prev)
  return { ts, url: slackThreadUrl(await channelFor(store), ts) }
}

type SlackMsg = { ts: string; bot_id?: string; subtype?: string; text?: string }

// Read every open thread back from Slack: a reply in the pinned format → Agreed with the new price.
// Any other reply is shown on the page. No reply after 48 h → one reminder.
export async function syncPriceSlack(remind = false): Promise<{ checked: number; replied: number; agreed: number; reminded: number; error?: string }> {
  if (!process.env.SLACK_BOT_TOKEN) return { checked: 0, replied: 0, agreed: 0, reminded: 0, error: "SLACK_BOT_TOKEN not set in Vercel" }
  const db = getServiceClient()
  const { data, error } = await db.from("cs_product_flags").select("store,product_title,status,note,data").eq("kind", "price").eq("status", "asked")
  if (error) throw new Error(error.message)
  let checked = 0, replied = 0, agreed = 0, reminded = 0
  for (const r of (data || []) as FlagRow[]) {
    const d = r.data || {}
    if (!d.slack_ts || !d.slack_channel) continue
    let msgs: SlackMsg[]
    try {
      msgs = ((await slackApi("conversations.replies", { channel: d.slack_channel, ts: d.slack_ts, limit: 200 }, false)).messages || []) as SlackMsg[]
    } catch (e) {
      return { checked, replied, agreed, reminded, error: e instanceof Error ? e.message : String(e) }
    }
    checked++
    // Only replies since this ask: a thread can hold an earlier tier's answer (the 60-unit ask is a reply in the same thread)
    const since = d.requested_at ? Date.parse(d.requested_at) / 1000 - 5 : 0
    const answers = msgs.filter((m) => m.ts !== d.slack_ts && !m.bot_id && !m.subtype && Number(m.ts) >= since)
    const next: PriceData = { ...d }
    let status = r.status
    if (answers.length) {
      replied++
      const last = answers[answers.length - 1]
      next.replies = answers.length
      next.last_reply = String(last.text || "").slice(0, 500)
      next.last_reply_at = new Date(Number(last.ts) * 1000).toISOString()
      // The newest reply in the format wins (the supplier may correct an earlier one)
      for (const a of answers.slice().reverse()) {
        const p = parsePriceReply(String(a.text || ""))
        if (!p) continue
        next.offered_old = p.old
        next.offered_new = p.next
        next.offered_by = p.supplier
        next.valid_from = p.validFrom
        next.agreed_price = p.next
        next.done_by = "slack"
        status = "agreed"
        agreed++
        if (r.status !== "agreed") await postText(d.slack_channel, solved(`New price saved: ${usd(p.next)}${p.validFrom ? ` from ${p.validFrom}` : ""}. Thanks!`), false, undefined, d.slack_ts).catch(() => null)
        break
      }
    } else if (remind && d.requested_at && Date.now() - Date.parse(d.requested_at) > PRICE_REPLY_HOURS * 3600000 && (d.reminders || 0) < MAX_REMINDERS) {
      try {
        await postText(d.slack_channel, reminder("Still waiting for your price. Reply like: `18.40 | 16.90 | 15 Dec`"), false, undefined, d.slack_ts)
        next.reminders = (d.reminders || 0) + 1
        next.last_reminder_at = now()
        reminded++
      } catch { /* try again next run */ }
    }
    if (JSON.stringify(next) === JSON.stringify(d) && status === r.status) continue
    await db.from("cs_product_flags").update({ status, data: { ...next, ...(status === "agreed" ? { agreed_at: now() } : {}) }, updated_at: now() })
      .eq("kind", "price").eq("store", r.store).eq("product_title", r.product_title)
  }
  return { checked, replied, agreed, reminded }
}

// Cron: read replies (and remind), then post the next products
export async function runPriceSlack() {
  const sync = await syncPriceSlack(true).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
  const post = await postPriceAsks().catch((e) => ({ posted: 0, waiting: 0, slack_errors: [e instanceof Error ? e.message : String(e)] }))
  return { sync, post }
}
