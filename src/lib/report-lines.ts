// The orders and refunds behind a number on the Daily Report, read from Shopify when it is clicked (owner, 23 Dec 2026:
// "make everything clickable ... it shows those refunds done, the cogs for the orders, where the data came from, all based
// on exact data always"). Server only. Orders use the same rules as the saved revenue (isSale, saleAmount and the shop's own
// calendar day in lib/shopify-direct.ts), so they add up to it. No customer names or emails are read.
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { gql, isSale, saleAmount } from "@/lib/shopify-direct"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { reasonLabel } from "@/lib/cs-log"

export type SaleLine = {
  id: string; name: string; date: string; time: string // the shop's own day and time
  paid: number // shop currency, what counts as revenue
  total: number // Shopify's order total (differs from paid when an item was never paid)
  status: string // Shopify's payment status
  cancelled: boolean
  shipped: boolean
  items: string
}
export type RefundInfo = {
  refund_id: string; order_id: string; order_name: string; order_date: string; date: string; time: string
  note: string | null // the note on the refund in Shopify
  by: string | null // the app that made it, or "By hand in Shopify"; null = Shopify doesn't say
  items: string // refunded products; empty = an amount without products
  cs_reason: string | null // why, from our own refund log for this order
}

type Line = { title: string; variantTitle: string | null; quantity: number }
// more = the order has more products than were read: said, never left out without a word
const itemsText = (list: Line[], more = false) => list.map((l) => `${l.quantity}× ${l.title}${l.variantTitle && l.variantTitle !== "Default Title" ? ` (${l.variantTitle})` : ""}`).join(", ") + (more ? " and more" : "")
const money = "shopMoney { amount }"
const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

async function shop(store: string) {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) throw new Error("unknown store")
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error("no Shopify credentials")
  const tz = (await gql<{ shop: { ianaTimezone: string } }>(cfg.domain, token, "query { shop { ianaTimezone } }", {})).shop.ianaTimezone || "UTC"
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  return { ask: <T,>(q: string, v: Record<string, unknown>) => gql<T>(cfg.domain, token, q, v), dayOf: (iso: string) => day.format(new Date(iso)), timeOf: (iso: string) => time.format(new Date(iso)) }
}

const SALES_Q = `query($q: String!, $after: String) {
  orders(first: 30, query: $q, after: $after, sortKey: CREATED_AT) {
    nodes {
      legacyResourceId name createdAt test cancelledAt displayFinancialStatus displayFulfillmentStatus
      totalPriceSet { ${money} } totalReceivedSet { ${money} }
      lineItems(first: 10) { nodes { title variantTitle quantity } pageInfo { hasNextPage } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`
type Money = { shopMoney: { amount: string } }
type SaleNode = {
  legacyResourceId: string; name: string; createdAt: string; test: boolean; cancelledAt: string | null; displayFinancialStatus: string | null; displayFulfillmentStatus: string | null
  totalPriceSet: Money; totalReceivedSet: Money | null; lineItems: { nodes: Line[]; pageInfo?: { hasNextPage: boolean } }
}
type SalePage = { orders: { nodes: SaleNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }

export async function saleLines(store: string, from: string, to: string): Promise<SaleLine[]> {
  const s = await shop(store)
  const q = `created_at:>=${shiftDay(from, -1)} created_at:<=${shiftDay(to, 2)}` // a day of margin for the time zone, checked exactly below
  const seen = new Map<string, SaleNode>()
  let after: string | null = null
  for (let page = 0; ; page++) {
    if (page >= 100) throw new Error("more orders than one read can take (3,000)")
    const d: SalePage = await s.ask<SalePage>(SALES_Q, { q, after })
    for (const o of d.orders.nodes) seen.set(o.legacyResourceId, o)
    if (!d.orders.pageInfo.hasNextPage) break
    after = d.orders.pageInfo.endCursor
  }
  const out: SaleLine[] = []
  for (const o of Array.from(seen.values())) {
    const date = s.dayOf(o.createdAt)
    if (date < from || date > to || !isSale(o)) continue
    out.push({
      id: o.legacyResourceId, name: o.name, date, time: s.timeOf(o.createdAt), paid: Math.round(saleAmount(o) * 100) / 100, total: Number(o.totalPriceSet.shopMoney.amount) || 0,
      status: o.displayFinancialStatus || "", cancelled: !!o.cancelledAt, shipped: o.displayFulfillmentStatus === "FULFILLED" || o.displayFulfillmentStatus === "PARTIALLY_FULFILLED", items: itemsText(o.lineItems.nodes, o.lineItems.pageInfo?.hasNextPage),
    })
  }
  return out
}

const REFUNDS_Q = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Order {
    legacyResourceId name createdAt
    refunds(first: 5) { legacyResourceId createdAt note refundLineItems(first: 5) { nodes { quantity lineItem { title variantTitle } } pageInfo { hasNextPage } } }
  } }
}`
const EVENTS_Q = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Order { legacyResourceId events(first: 50, reverse: true) { nodes { createdAt message appTitle attributeToApp attributeToUser } } } }
}`
type RefundNode = {
  legacyResourceId: string; name: string; createdAt: string
  refunds: { legacyResourceId: string; createdAt: string; note: string | null; refundLineItems: { nodes: { quantity: number; lineItem: { title: string; variantTitle: string | null } | null }[]; pageInfo?: { hasNextPage: boolean } } }[]
}
export type OrderEvent = { createdAt: string; message: string; appTitle: string | null; attributeToApp: boolean; attributeToUser: boolean }

// Who made a refund: the order's own timeline line about a refund at that moment (within 2 minutes). Lines that don't agree
// or no line at all = not known, never a guess.
export function refundMadeBy(refundAt: string, events: OrderEvent[]): string | null {
  const at = Date.parse(refundAt)
  const names = new Set<string | null>()
  for (const e of events) {
    if (Math.abs(Date.parse(e.createdAt) - at) > 120_000 || !/refund/i.test(e.message || "")) continue
    names.add(e.attributeToUser ? "By hand in Shopify" : e.attributeToApp && e.appTitle ? e.appTitle : null)
  }
  names.delete(null)
  return names.size === 1 ? (Array.from(names)[0] as string) : null
}

// Details of the refunds the P&L counts for this store and these days (the `refunds` table, source Shopify)
export async function refundLines(store: string, from: string, to: string): Promise<{ refunds: RefundInfo[]; note: string | null }> {
  const db = getServiceClient()
  const saved = await selectAll<{ order_id: string | null }>(db, "refunds", "order_id", (q) => q.eq("source", "shopify").eq("store", store).gte("date", from).lte("date", to), "id")
  const ids = Array.from(new Set(saved.map((r) => String(r.order_id || "")).filter((x) => /^\d+$/.test(x))))
  if (!ids.length) return { refunds: [], note: null }
  const s = await shop(store)
  const orders: RefundNode[] = [], events = new Map<string, OrderEvent[]>()
  const notes: string[] = []
  for (let i = 0; i < ids.length; i += 8) {
    const part = { ids: ids.slice(i, i + 8).map((x) => `gid://shopify/Order/${x}`) }
    // The timeline is extra: without it the refunds still show, only not who made them
    const [a, b] = await Promise.all([
      s.ask<{ nodes: (RefundNode | null)[] }>(REFUNDS_Q, part),
      s.ask<{ nodes: ({ legacyResourceId: string; events: { nodes: OrderEvent[] } } | null)[] }>(EVENTS_Q, part).catch((e) => { notes.push(`Who made a refund couldn't be read: ${e instanceof Error ? e.message : String(e)}`); return { nodes: [] } }),
    ])
    for (const o of a.nodes) if (o?.legacyResourceId) orders.push(o)
    for (const o of b.nodes) if (o?.legacyResourceId) events.set(o.legacyResourceId, o.events.nodes)
  }
  const logged = await selectAll<{ shopify_order_id: string | null; reason: string }>(db, "cs_refunds", "shopify_order_id,reason", (q) => q.eq("store", store).in("shopify_order_id", ids), "id")
    .catch(() => { notes.push("Our refund log couldn't be read, so the reasons are missing"); return [] })
  const why = new Map<string, string>()
  for (const r of logged) {
    const had = why.get(String(r.shopify_order_id)), label = reasonLabel(r.reason)
    why.set(String(r.shopify_order_id), had && had !== label ? `${had}, ${label}` : label)
  }
  return {
    refunds: orders.flatMap((o) => o.refunds.map((r) => ({
      refund_id: r.legacyResourceId, order_id: o.legacyResourceId, order_name: o.name, order_date: s.dayOf(o.createdAt), date: s.dayOf(r.createdAt), time: s.timeOf(r.createdAt),
      note: r.note?.trim() || null, by: refundMadeBy(r.createdAt, events.get(o.legacyResourceId) || []),
      items: itemsText(r.refundLineItems.nodes.filter((l) => l.lineItem).map((l) => ({ title: l.lineItem!.title, variantTitle: l.lineItem!.variantTitle, quantity: l.quantity })), r.refundLineItems.pageInfo?.hasNextPage),
      cs_reason: why.get(o.legacyResourceId) || null,
    }))),
    note: Array.from(new Set(notes)).join(". ") || null,
  }
}
