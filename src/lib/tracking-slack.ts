// Orders without tracking → Slack (server only). Owner, 12 Dec 2026: "a automation that it sent a message in the right
// slack channels" when an order has no tracking link yet (e.g. W&F #1147, paid 9 Dec, still unfulfilled on 12 Dec).
// Read straight from each store's Shopify (paid, not cancelled/refunded, 30 days back): an order counts as
// "no tracking" when none of its fulfillments has a tracking number. The ORDER NUMBER decides the chat, as for address
// errors: before the store's USAdrop switch order → #open-orders (ShipGoods), from it on → #usadrop-open-orders.
//   48 h without tracking → first post;  72 h → one reminder ("still no tracking").
// Never twice per level: each order+level is CLAIMED in todos (auto_key "slack:tracking:<store>:<order>:<48|72>",
// unique) BEFORE posting; if the post fails the claims are removed so the next run tries again.
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"
import { shopify } from "./gmc-health"
import { SHOPIFY_STORES } from "./constants"
import { loadUsadropSwitch } from "./usadrop-switch"
import { channelId, channelName, supplierForOrder, type Supplier } from "./slack-channels"

// Blinky is stopped (26 Nov 2026)
const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey", "LUMEGLASSES"]
const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
const LEVELS = [72, 48] as const // highest first: an order already at 72 h gets the 72 h post only
const DAYS_BACK = 30
const MAX_PER_POST = 25
const keyOf = (store: string, order: string, level: number) => `slack:tracking:${store}:${order}:${level}`

type ShopOrder = {
  id: number; name: string; created_at: string; financial_status: string | null; cancelled_at: string | null
  fulfillment_status: string | null
  fulfillments?: { status?: string | null; tracking_number?: string | null; tracking_numbers?: string[] | null }[]
}
export type NoTrackingOrder = { store: string; order: string; id: number; created_at: string; hours: number; partial: boolean; level: 48 | 72 }

const PAID = new Set(["paid", "partially_paid", "partially_refunded"])

async function storeOrders(store: string): Promise<ShopOrder[]> {
  const min = new Date(Date.now() - DAYS_BACK * 86400000).toISOString()
  const fields = "id,name,created_at,financial_status,cancelled_at,fulfillment_status,fulfillments"
  const out: ShopOrder[] = []
  let since = 0
  for (let page = 0; page < 20; page++) {
    const j = await shopify<{ orders: ShopOrder[] }>(store, `orders.json?status=any&limit=250&created_at_min=${encodeURIComponent(min)}&since_id=${since}&fields=${fields}`)
    const batch = j.orders || []
    out.push(...batch)
    if (batch.length < 250) break
    since = Math.max(...batch.map((o) => o.id))
  }
  return out
}

const hasTracking = (o: ShopOrder) =>
  (o.fulfillments || []).some((f) => f.status !== "cancelled" && (!!f.tracking_number || (f.tracking_numbers || []).some(Boolean)))

// Every paid order 48 h+ old without a tracking number, per store (also used to show the list)
export async function ordersWithoutTracking(): Promise<{ orders: NoTrackingOrder[]; errors: string[] }> {
  const errors: string[] = []
  const now = Date.now()
  const lists = await Promise.all(STORES.map(async (store) => {
    try {
      return (await storeOrders(store))
        .filter((o) => !o.cancelled_at && PAID.has(String(o.financial_status)) && !hasTracking(o))
        .map((o) => {
          const hours = (now - new Date(o.created_at).getTime()) / 3600000
          const level = LEVELS.find((l) => hours >= l)
          return level ? { store, order: o.name.replace(/^#/, ""), id: o.id, created_at: o.created_at, hours, partial: o.fulfillment_status === "partial", level } : null
        })
        .filter((x): x is NoTrackingOrder => !!x)
    } catch (e) {
      errors.push(`${store}: ${e instanceof Error ? e.message : String(e)}`)
      return []
    }
  }))
  return { orders: lists.flat().sort((a, b) => b.hours - a.hours), errors }
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
const adminUrl = (store: string, id: number) => `https://admin.shopify.com/store/${SHOPIFY_STORES[store].domain.replace(".myshopify.com", "")}/orders/${id}`

export async function runTrackingSlack(): Promise<{ posted: number; orders: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, orders: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const { orders: all, errors } = await ordersWithoutTracking()
  if (!all.length) return { posted: 0, orders: 0, errors }

  const db = getServiceClient()
  const sw = await loadUsadropSwitch()
  // Skip order+levels posted before (the claim below still guards against two runs at once)
  const keys = all.map((o) => keyOf(o.store, o.order, o.level))
  const done = new Set<string>()
  for (let i = 0; i < keys.length; i += 200) {
    const prev = await db.from("todos").select("auto_key").in("auto_key", keys.slice(i, i + 200))
    if (prev.error) throw new Error(prev.error.message)
    for (const r of prev.data || []) done.add(String(r.auto_key))
  }
  const fresh = all.filter((o) => !done.has(keyOf(o.store, o.order, o.level)))

  // One post per supplier channel (ShipGoods / USAdrop, by order number)
  const groups = new Map<Supplier, NoTrackingOrder[]>()
  for (const o of fresh) {
    const sup = supplierForOrder(sw, o.store, o.created_at.slice(0, 10), o.order)
    groups.set(sup, [...(groups.get(sup) || []), o])
  }
  let posted = 0, count = 0
  for (const [sup, list] of Array.from(groups)) {
    const name = channelName("open-orders", sup)
    let channel: string
    try { channel = await channelId(name) } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); continue }
    const now = new Date().toISOString()
    const mine: NoTrackingOrder[] = []
    for (const o of list.slice(0, MAX_PER_POST)) {
      const { error } = await db.from("todos").insert({ auto_key: keyOf(o.store, o.order, o.level), label: `No tracking (${o.level}h) posted in #${name}: ${o.store} #${o.order}`.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
      if (!error) mine.push(o)
    }
    if (!mine.length) continue
    const line = (o: NoTrackingOrder) => `• *${BRAND[o.store] || o.store} #${o.order}* · ordered ${day(o.created_at)} · ${Math.round(o.hours)} h without tracking${o.partial ? " (partly shipped, no tracking number)" : ""} · <${adminUrl(o.store, o.id)}|Shopify>`
    const late = mine.filter((o) => o.level === 72)
    const first = mine.filter((o) => o.level === 48)
    const who = sup === "usadrop" ? "USAdrop" : "ShipGoods"
    const mention = process.env.SLACK_OPEN_ORDERS_MENTION ? `${process.env.SLACK_OPEN_ORDERS_MENTION} ` : ""
    const text = [
      `${mention}:truck: *${mine.length === 1 ? "1 order has" : `${mine.length} orders have`} no tracking yet*`,
      `${who}: please add the tracking number in Shopify, or reply in this thread with the status and expected ship date.`,
      ...(late.length ? ["", `:rotating_light: *Still no tracking after 72 h+ (${late.length})*`, ...late.map(line)] : []),
      ...(first.length ? ["", `*48 h+ without tracking (${first.length})*`, ...first.map(line)] : []),
      ...(list.length > mine.length ? ["", `…and ${list.length - mine.length} more, in the next post.`] : []),
    ].join("\n")
    try {
      await postText(channel, text)
      posted++
      count += mine.length
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #${name}` : `#${name}: ${msg}`)
      await db.from("todos").delete().in("auto_key", mine.map((o) => keyOf(o.store, o.order, o.level)))
    }
  }
  return { posted, orders: count, errors }
}
