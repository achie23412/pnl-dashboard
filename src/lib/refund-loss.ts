// What each refund really cost, and which products get refunded too often (server only).
//
// Every refund in the refund log (cs_refunds) is matched to its ShipGoods order on the Shopify
// order id (saved copy: table shipgoods_orders, USD, negative = charge):
//   COGS paid      = what ShipGoods charged for the order (product cost + shipping)
//   shipping       = that charge minus the product costs ShipGoods lists per item
//   recovered      = money ShipGoods paid back on the order (positive rows)
//   net loss (EUR) = refund + the COG that needs to be recovered, for a FULL refund (the sale is gone, the
//                    goods were paid for) and for a refunded product. Only money back keeps the sale: just the refund.
// What happens with that COG (asked in Slack, paid back, nothing to recover) comes from refund-cog.ts, which also has
// the supplier's own bill as it is now; the saved copy keeps a bill ShipGoods replaced.
// An order with several refunds counts its COGS once, on the first full refund.
//
// USAdrop orders (Google stores from their switch order, Store Settings): USAdrop has no API, so the
// order comes from Shopify and is costed like the P&L: USAdrop quote (product + shipping) × quantity,
// the store average until the product has a quote (cogs_estimated). Nothing is known about money
// USAdrop pays back, so recovered = 0 for those. Orders ShipGoods billed anyway use the ShipGoods bill.
//
// Refund rate per product = refunded orders ÷ orders. Orders = ShipGoods orders with that product,
// plus USAdrop orders with it (Shopify line items), plus refunded orders neither shipped. Risky = above RISK_RATE with at least
// RISK_MIN_ORDERS orders and RISK_MIN_REFUNDS refunds, in the last 30 days or all-time.
import { SHOPIFY_STORES, STOPPED_STORES } from "@/lib/constants"
import { STORE_CURRENCY } from "@/lib/currency"
import { fetchLatestEurRates } from "@/lib/currency"
import { getServiceClient } from "@/lib/supabase"
import { usadropOnlyOrders, type UsadropOrderCost } from "@/lib/usadrop-cogs"
import { orderKey } from "@/lib/usadrop-switch"
import { cogLookup } from "@/lib/refund-cog"

export const RISK_RATE = 5 // % refunded orders
export const RISK_MIN_ORDERS = 10
export const RISK_MIN_REFUNDS = 2

type SgItem = { product_id?: string | number | null; title: string; unit_cost?: number; quantity?: number; product_cost?: number }
type SgRow = { order_id: string | null; row_type: string | null; amount: number | null; items: SgItem[] | null; store_name: string | null; bill_date: string }
type RefundItem = { title: string; variant: string | null; qty: number; price: number; product_id: string | null }
type RefundRow = {
  id: number
  store: string
  refund_date: string
  order_number: string
  shopify_order_id: string | null
  refund_type: string
  reason: string
  amount: number
  amount_eur: number | null
  currency: string
  approval_status: string
  items: RefundItem[] | null
}

export interface RefundLoss {
  matched: boolean // supplier order found (ShipGoods or USAdrop)
  source: "shipgoods" | "usadrop" | null
  cogs_estimated: boolean // USAdrop items without a quote, costed at the store average
  items: { title: string; qty: number; cost_usd: number }[] // what ShipGoods shipped in the order
  cogs_usd: number
  shipping_usd: number
  recovered_usd: number
  cogs_eur: number
  shipping_eur: number
  refund_eur: number
  refund_open: boolean // no saved euro amount yet (no exchange rate read then): refund_eur and net_loss_eur are at today's rate
  cogs_counted: boolean // false: nothing to recover, or already counted on another refund of this order
  cog_left_eur: number // the COG that still needs to be recovered
  cog_text: string // what happens with it: "asked in Slack on 24 Dec, no answer yet"
  net_loss_eur: number
}

const r2 = (n: number) => Math.round(n * 100) / 100
const dayAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const isFull = (t: string) => t !== "partial"
const itemCost = (i: SgItem) => Number(i.product_cost) || (Number(i.unit_cost) || 0) * (Number(i.quantity) || 1)

// myshopify prefix ("xq9pn7-dw") → store name
const STORE_BY_PREFIX: Record<string, string> = Object.fromEntries(
  Object.entries(SHOPIFY_STORES).map(([store, c]) => [c.domain.replace(".myshopify.com", ""), store]),
)

async function eurConverter() {
  const fx = await fetchLatestEurRates()
  return (amount: number, cur: string) => (cur === "USD" ? amount / fx.USD : cur === "GBP" ? amount / fx.GBP : cur === "AUD" ? amount / fx.AUD : amount)
}

async function loadRefunds(since: string): Promise<RefundRow[]> {
  const db = getServiceClient()
  const out: RefundRow[] = []
  for (let i = 0; ; i += 1000) {
    const { data, error } = await db
      .from("cs_refunds")
      .select("id,store,refund_date,order_number,shopify_order_id,refund_type,reason,amount,amount_eur,currency,approval_status,items")
      .gte("refund_date", since)
      .order("id")
      .range(i, i + 999)
    if (error) throw new Error(`refund log: ${error.message}`)
    out.push(...((data || []) as RefundRow[]))
    if (!data || data.length < 1000) break
  }
  return out.filter((r) => r.approval_status !== "rejected")
}

// ShipGoods rows, either for some orders or for a whole date range.
async function loadShipgoods(opts: { orderIds?: string[]; since?: string }): Promise<SgRow[]> {
  const db = getServiceClient()
  const cols = "order_id,row_type,amount,items,store_name,bill_date"
  const out: SgRow[] = []
  if (opts.orderIds) {
    const ids = Array.from(new Set(opts.orderIds.filter(Boolean)))
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await db.from("shipgoods_orders").select(cols).in("order_id", ids.slice(i, i + 200))
      if (error) throw new Error(`ShipGoods orders: ${error.message}`)
      out.push(...((data || []) as SgRow[]))
    }
    return out
  }
  for (let i = 0; ; i += 1000) {
    const { data, error } = await db.from("shipgoods_orders").select(cols).gte("bill_date", opts.since || "2000-01-01").order("id").range(i, i + 999)
    if (error) throw new Error(`ShipGoods orders: ${error.message}`)
    out.push(...((data || []) as SgRow[]))
    if (!data || data.length < 1000) break
  }
  return out
}

// USAdrop orders for refunds/risk: Shopify order id, and store + order number as a fallback
type UdIndex = { byId: Map<string, UsadropOrderCost>; byName: Map<string, UsadropOrderCost> }
function udIndex(orders: UsadropOrderCost[]): UdIndex {
  const byId = new Map<string, UsadropOrderCost>()
  const byName = new Map<string, UsadropOrderCost>()
  for (const o of orders) {
    if (o.shopify_id) byId.set(o.shopify_id, o)
    byName.set(`${o.store}|${orderKey(o.order)}`, o)
  }
  return { byId, byName }
}
const udFor = (ud: UdIndex, r: RefundRow) =>
  (r.shopify_order_id && ud.byId.get(String(r.shopify_order_id))) || (r.order_number ? ud.byName.get(`${r.store}|${orderKey(r.order_number)}`) : undefined) || null
// A USAdrop order as ShipGoods-style items (cost = quote × qty, or store average × qty)
const udItems = (o: UsadropOrderCost): SgItem[] => o.items.map((i) => ({ product_id: i.product_id, title: i.title, quantity: i.qty, product_cost: i.cost_usd }))
async function loadUsadrop(since: string): Promise<UdIndex> {
  const today = new Date().toISOString().slice(0, 10)
  const { orders } = await usadropOnlyOrders(since, today).catch(() => ({ orders: [] as UsadropOrderCost[] }))
  return udIndex(orders)
}

type CogOf = Awaited<ReturnType<typeof cogLookup>>
function lossFor(refunds: RefundRow[], sg: SgRow[], toEur: (a: number, c: string) => number, ud: UdIndex, cogOf: CogOf): Map<number, RefundLoss> {
  const byOrder = new Map<string, SgRow[]>()
  for (const r of sg) if (r.order_id) byOrder.set(String(r.order_id), [...(byOrder.get(String(r.order_id)) || []), r])
  const cogsTaken = new Set<string>()
  const out = new Map<number, RefundLoss>()
  // oldest first, so an order's COGS lands on its first full refund
  for (const r of [...refunds].sort((a, b) => a.refund_date.localeCompare(b.refund_date) || a.id - b.id)) {
    const rows = (r.shopify_order_id && byOrder.get(String(r.shopify_order_id))) || []
    // Not billed by ShipGoods: a USAdrop order? (quote includes shipping, nothing known as recovered)
    const udo = rows.length ? null : udFor(ud, r)
    const charges = rows.filter((x) => (Number(x.amount) || 0) < 0)
    const { state, info } = cogOf(r.store, r.shopify_order_id && String(r.shopify_order_id), r.order_number)
    const cogs = state?.billed ?? (udo ? udo.cogs_usd : charges.reduce((a, x) => a - (Number(x.amount) || 0), 0))
    const recovered = state?.back ?? rows.filter((x) => (Number(x.amount) || 0) > 0).reduce((a, x) => a + (Number(x.amount) || 0), 0)
    const items = (udo ? udItems(udo) : charges.flatMap((x) => x.items || [])).map((i) => ({ title: i.title, qty: Number(i.quantity) || 1, cost_usd: r2(itemCost(i)) }))
    const productCost = items.reduce((a, i) => a + i.cost_usd, 0)
    const shipping = udo ? 0 : Math.max(0, cogs - productCost)
    const found = rows.length > 0 || !!udo || !!state?.billed
    const refundEur = r.amount_eur != null ? Number(r.amount_eur) : toEur(Number(r.amount) || 0, r.currency || STORE_CURRENCY[r.store] || "EUR")
    const key = `${r.store}::${r.shopify_order_id}`
    // Checked in Shopify: the whole order, or only the refunded product. Not checked yet: what the refund log says
    const left = state?.full === false ? state.left || 0 : state || isFull(r.refund_type) ? Math.max(0, cogs - recovered) : 0
    const other = info.recover && left > 0 && cogsTaken.has(key) // counted on another refund of this order
    const counted = info.recover && left > 0 && found && !other
    if (counted) cogsTaken.add(key)
    const lostUsd = counted ? left : 0
    out.set(r.id, {
      matched: found,
      source: rows.length ? "shipgoods" : udo ? "usadrop" : null,
      cogs_estimated: !!udo && udo.unquoted > 0,
      items,
      cogs_usd: r2(cogs),
      shipping_usd: r2(shipping),
      recovered_usd: r2(recovered),
      cogs_eur: r2(toEur(cogs, "USD")),
      shipping_eur: r2(toEur(shipping, "USD")),
      refund_eur: r2(refundEur),
      refund_open: r.amount_eur == null && (r.currency || STORE_CURRENCY[r.store] || "EUR") !== "EUR",
      cogs_counted: counted,
      cog_left_eur: r2(toEur(lostUsd, "USD")),
      cog_text: other ? "COG counted on another refund of this order" : !found ? "" : !state && !isFull(r.refund_type) ? "only part of the money back, no COG to recover" : info.text,
      net_loss_eur: r2(refundEur + toEur(lostUsd, "USD")),
    })
  }
  return out
}

// Refund id → what it cost, for the refunds of the last `days` days.
export async function refundLosses(days = 120): Promise<Record<number, RefundLoss>> {
  const [refunds, toEur, ud, cogOf] = await Promise.all([loadRefunds(dayAgo(days)), eurConverter(), loadUsadrop(dayAgo(days + 60)), cogLookup()])
  const sg = await loadShipgoods({ orderIds: refunds.map((r) => String(r.shopify_order_id || "")) })
  return Object.fromEntries(Array.from(lossFor(refunds, sg, toEur, ud, cogOf).entries()))
}

export interface ProductRisk {
  store: string
  product_id: string | null
  title: string
  orders_30: number
  refunded_30: number
  rate_30: number | null // %
  orders_all: number
  refunded_all: number
  rate_all: number | null
  net_loss_eur: number // all-time
  net_loss_30_eur: number
  reasons: Record<string, number> // all-time, reason code → refunds
  risky: boolean
  risky_window: "30d" | "all" | null
}

// Add-ons that aren't products (shipping insurance, breakage cover): left out of the refund rate
const ADDON = /insurance|protection|warranty|breakage|lum[eé] care/i
const isRisky = (orders: number, refunded: number) => orders >= RISK_MIN_ORDERS && refunded >= RISK_MIN_REFUNDS && (refunded / orders) * 100 > RISK_RATE

// Refund rate, reasons and net refund loss per product, all stores.
export async function productRefundRisk(): Promise<{ products: ProductRisk[]; since: string }> {
  const db = getServiceClient()
  const { data: state } = await db.from("shipgoods_sync").select("covered_from").eq("id", 1).maybeSingle()
  const since = (state?.covered_from as string | undefined) || dayAgo(180)
  const [refunds, sg, toEur, ud, cogOf] = await Promise.all([loadRefunds(since), loadShipgoods({ since }), eurConverter(), loadUsadrop(since), cogLookup()])
  const losses = lossFor(refunds, sg, toEur, ud, cogOf)
  const d30 = dayAgo(30)

  type Acc = { store: string; product_id: string | null; title: string; orders: Map<string, string>; refunded: Map<string, string>; loss: number; loss30: number; reasons: Record<string, number> }
  const acc = new Map<string, Acc>()
  const get = (store: string, pid: string | null, title: string) => {
    const k = pid ? `${store}|id:${pid}` : `${store}|t:${title.trim().toLowerCase()}`
    let a = acc.get(k)
    if (!a) acc.set(k, (a = { store, product_id: pid, title, orders: new Map(), refunded: new Map(), loss: 0, loss30: 0, reasons: {} }))
    return a
  }

  // Orders per product (ShipGoods order charges)
  const sgByOrder = new Map<string, SgRow[]>()
  for (const r of sg) {
    if (!r.order_id || (r.row_type && r.row_type !== "order_charge")) continue
    sgByOrder.set(String(r.order_id), [...(sgByOrder.get(String(r.order_id)) || []), r])
    const store = STORE_BY_PREFIX[r.store_name || ""]
    if (!store) continue
    for (const i of (r.items || []).filter((x) => !ADDON.test(x.title || ""))) get(store, i.product_id ? String(i.product_id) : null, i.title).orders.set(String(r.order_id), r.bill_date)
  }
  // Orders per product (USAdrop orders, from Shopify; same order id as the refund log)
  const udById = new Map<string, UsadropOrderCost>()
  ud.byName.forEach((o) => {
    const oid = o.shopify_id || `ud-${o.store}-${o.order}`
    udById.set(oid, o)
    for (const i of o.items.filter((x) => !ADDON.test(x.title || ""))) get(o.store, i.product_id, i.title).orders.set(oid, o.date)
  })

  for (const r of refunds) {
    if (!SHOPIFY_STORES[r.store]) continue
    const udMatch = r.shopify_order_id ? null : udFor(ud, r) // no Shopify id in the log: match the USAdrop order on its number
    const oid = String(r.shopify_order_id || (udMatch ? udMatch.shopify_id || `ud-${udMatch.store}-${udMatch.order}` : `log-${r.id}`))
    // Products refunded: from the refund itself, else everything ShipGoods (or USAdrop) shipped in the order
    let prods: { pid: string | null; title: string; weight: number; costUsd: number }[] = (r.items || []).map((i) => ({
      pid: i.product_id ? String(i.product_id) : null,
      title: i.title,
      weight: (Number(i.price) || 0) * (Number(i.qty) || 1),
      costUsd: 0,
    }))
    const sgRows = sgByOrder.get(oid) || []
    const udo = sgRows.length ? null : udById.get(oid) || udFor(ud, r)
    const sgItems = udo ? udItems(udo) : sgRows.flatMap((x) => x.items || [])
    prods = prods.filter((p) => !ADDON.test(p.title || ""))
    if (!prods.length) prods = sgItems.filter((i) => !ADDON.test(i.title || "")).map((i) => ({ pid: i.product_id ? String(i.product_id) : null, title: i.title, weight: 0, costUsd: 0 }))
    if (!prods.length) continue
    // each product's own cost in this order, to split the COGS part of the loss
    for (const p of prods) {
      const m = sgItems.filter((i) => (p.pid && String(i.product_id) === p.pid) || i.title === p.title)
      p.costUsd = m.reduce((a, i) => a + itemCost(i), 0)
    }
    const loss = losses.get(r.id)
    const refundEur = loss?.refund_eur ?? 0
    const cogsLossEur = loss ? loss.net_loss_eur - loss.refund_eur : 0
    const wSum = prods.reduce((a, p) => a + p.weight, 0)
    const cSum = prods.reduce((a, p) => a + p.costUsd, 0)
    const seen = new Set<Acc>()
    for (const p of prods) {
      const a = get(r.store, p.pid, p.title)
      const share = (wSum > 0 ? p.weight / wSum : 1 / prods.length) * refundEur + (cSum > 0 ? p.costUsd / cSum : 1 / prods.length) * cogsLossEur
      a.loss += share
      if (r.refund_date >= d30) a.loss30 += share
      if (seen.has(a)) continue
      seen.add(a)
      a.refunded.set(oid, r.refund_date)
      // an order that was refunded but never shipped still was an order
      if (!a.orders.has(oid)) a.orders.set(oid, r.refund_date)
      a.reasons[r.reason] = (a.reasons[r.reason] || 0) + 1
    }
  }

  const products: ProductRisk[] = []
  acc.forEach((a) => {
    if (!a.refunded.size) return // only products with refunds are interesting here
    const o30 = Array.from(a.orders.values()).filter((d) => d >= d30).length
    const f30 = Array.from(a.refunded.values()).filter((d) => d >= d30).length
    const oAll = a.orders.size
    const fAll = a.refunded.size
    // A stopped store (Blinky) keeps its numbers, but is never flagged: there's no supplier to tell any more
    const stopped = !!STOPPED_STORES[a.store]
    const r30 = !stopped && isRisky(o30, f30)
    const rAll = !stopped && isRisky(oAll, fAll)
    products.push({
      store: a.store,
      product_id: a.product_id,
      title: a.title,
      orders_30: o30,
      refunded_30: f30,
      rate_30: o30 ? Math.round((f30 / o30) * 1000) / 10 : null,
      orders_all: oAll,
      refunded_all: fAll,
      rate_all: oAll ? Math.round((fAll / oAll) * 1000) / 10 : null,
      net_loss_eur: r2(a.loss),
      net_loss_30_eur: r2(a.loss30),
      reasons: a.reasons,
      risky: r30 || rAll,
      risky_window: r30 ? "30d" : rAll ? "all" : null,
    })
  })
  products.sort((a, b) => b.net_loss_eur - a.net_loss_eur)
  return { products, since }
}
