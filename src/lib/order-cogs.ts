import { fetchOrders, type SGOrder } from "@/lib/shipgoods"
import { quotedLineCosts } from "@/lib/quoted-cogs"
import { SHIPGOODS_SHOP_MAP } from "@/lib/constants"
import { usadropOrderCosts } from "@/lib/usadrop-cogs"
import { loadUsadropSwitch, isUsadropOrder } from "@/lib/usadrop-switch"
import { loadNotOurs, notOursKey } from "@/lib/usadrop-not-ours"
import { orderCost } from "@/lib/supplier-guards"

export interface OrderCogsRow {
  store: string
  cogs_usd: number
  priced: number
  pending: number
  priced_usd: number
  // Items ShipGoods billed differently from the quotation sheet (tell the supplier)
  quote_over: number
  quote_over_usd: number
  quote_under: number
  quote_under_usd: number
  // USAdrop orders of this group (owner, 12 Dec 2026: their COGS is never topped up with an estimate)
  usadrop?: number
  // USAdrop orders not on an uploaded invoice yet (not paid), and how many of those Shopify shows as shipped
  unpaid?: number
  unpaid_shipped?: number
  unpaid_missing_items?: number // items in those orders without a USAdrop price (counted $0)
  usadrop_usd?: number // COGS of the USAdrop orders (the rest of cogs_usd is ShipGoods bills)
  paid?: number // USAdrop orders on an uploaded invoice (paid)
  paid_usd?: number // what those invoices billed
}

// One order behind the COGS of a day (owner, 23 Dec 2026: "make everything clickable ... the cogs for the orders, where the
// data came from"). Made in the same run as the totals, so the lines of a store and day add up to its cogs_usd.
export type CogsFrom =
  | "sg_bill" | "sg_quote" | "sg_refunded" | "sg_order" | "sg_waiting" // ShipGoods
  | "ud_invoice" | "ud_paid_quote" | "ud_order_quote" | "ud_prices" | "ud_missing" | "ud_cancelled" // USAdrop
export interface OrderCogsLine {
  store: string
  date: string
  order: string // Shopify order name for USAdrop orders, ShipGoods' own copy of the number for ShipGoods orders
  shopify_id: string | null
  usd: number | null // null = no cost known yet, counted at $0
  from: CogsFrom
  // usd per item only where it is USAdrop's price of that item; a bill or quote for the whole order is never split up
  items?: { title: string; variant: string; qty: number; usd: number | null }[]
}

const priceOf = (o: SGOrder): number | null => {
  const a = o.amounts || ({} as SGOrder["amounts"])
  const v = [a.charged, a.total, a.product_total].find((x) => x != null && Number(x) > 0)
  return v != null ? Number(v) : null
}

export async function orderCogsForDay(date: string): Promise<OrderCogsRow[]> {
  return orderCogsForRange(date, date)
}

// Same for every order placed from `from` to `to` (store's local days), added up per store.
export async function orderCogsForRange(from: string, to: string): Promise<OrderCogsRow[]> {
  return (await collect(from, to, false)).rows.map(({ date: _d, ...r }) => r)
}

// Same, per store per local day (Main Hub per-day breakdown).
export async function orderCogsByDay(from: string, to: string): Promise<(OrderCogsRow & { date: string })[]> {
  return (await collect(from, to, true)).rows
}

// Same rows plus the USAdrop read errors (/api/order-cogs): a store in usadrop_failed has missing or partial USAdrop COGS
// in these rows (audit, 20 Dec 2026: a full USAdrop failure or one store's 429 used to drop its COGS without a word)
export async function orderCogsChecked(from: string, to: string, perDay: boolean): Promise<{ rows: (OrderCogsRow & { date: string })[]; lines: OrderCogsLine[]; usadrop_errors: string[]; usadrop_failed: string[] }> {
  const r = await collect(from, to, perDay)
  return { lines: r.lines, rows: perDay ? r.rows : r.rows.map(({ date: _d, ...x }) => x as OrderCogsRow & { date: string }), usadrop_errors: r.errors, usadrop_failed: r.failed }
}

async function collect(from: string, to: string, perDay: boolean): Promise<{ rows: (OrderCogsRow & { date: string })[]; lines: OrderCogsLine[]; errors: string[]; failed: string[] }> {
  const since = new Date(Date.parse(from + "T00:00:00Z") - 31 * 86400000).toISOString()
  const billingStart = since.slice(0, 10)
  // Bills up to today, not only of the week after: money ShipGoods pays back has its own, later bill date, so one old day kept
  // the full price of an order that costs $0 in the 30-day view (31 Dec 2026)
  const billingEnd = [new Date(Date.parse(to + "T00:00:00Z") + 7 * 86400000), new Date()].map((d) => d.toISOString().slice(0, 10)).sort()[1]

  const [orders, lineCosts, usadrop, sw, notOurs] = await Promise.all([
    fetchOrders(since),
    quotedLineCosts(billingStart, billingEnd),
    usadropOrderCosts(from, to).catch((e) => ({ orders: [], missing: [], errors: [`USAdrop: ${e instanceof Error ? e.message : String(e)}`], failed: null as string[] | null })),
    loadUsadropSwitch(),
    loadNotOurs(), // unreadable = no answer, never "no order is marked" (audit, 22 Dec 2026)
  ])
  // Per order: quoted COGS (quote for quoted items, billed for the rest) and quote mismatches
  const billedCosts = new Map<string, number>()
  const refunded = new Set<string>() // orders with a ShipGoods refund row
  const kept = new Map<string, number>() // what ShipGoods charged minus what it paid back
  const quoted = new Set<string>() // orders with an item costed at its price on the ShipGoods quotation sheet
  const lines: OrderCogsLine[] = []
  const mismatch = new Map<string, { over: number; over_usd: number; under: number; under_usd: number }>()
  for (const l of lineCosts) {
    billedCosts.set(l.order_id, (billedCosts.get(l.order_id) || 0) + l.cogs)
    kept.set(l.order_id, (kept.get(l.order_id) || 0) + l.billed)
    if (l.billed < 0) refunded.add(l.order_id)
    if (l.quoted_items > 0) quoted.add(l.order_id)
    if (l.over || l.under) {
      const m = mismatch.get(l.order_id) || { over: 0, over_usd: 0, under: 0, under_usd: 0 }
      m.over += l.over; m.over_usd += l.over_usd; m.under += l.under; m.under_usd += l.under_usd
      mismatch.set(l.order_id, m)
    }
  }

  const groups = new Map<string, { store: string; date: string; priced: number[]; pending: number; over: number; over_usd: number; under: number; under_usd: number; usadrop?: number; unpaid?: number; unpaid_shipped?: number; unpaid_missing_items?: number; usadrop_usd?: number; paid?: number; paid_usd?: number }>()
  for (const o of orders) {
    const store = SHIPGOODS_SHOP_MAP[o.shop_admin_id]
    if (!store) continue
    // Cancelled at ShipGoods costs nothing only when they kept no money for it: a bill they didn't pay back is a cost, as in
    // Profit & Loss (31 Dec 2026)
    if (String(o.status).toLowerCase().includes("cancel") && !((kept.get(o.order_id) || 0) > 0.005)) continue
    // A fully refunded order costs $0, it doesn't go back to its full price (audit, 22 Dec 2026)
    const p = orderCost(billedCosts.get(o.order_id), refunded.has(o.order_id), priceOf(o))
    // The day as ShipGoods writes it: created_at is the shop's own time with a wrong "+08:00" behind it. Worked out from that
    // label, almost half of Lumé's orders landed on the day before their sale and their bill (31 Dec 2026)
    const day = String(o.created_at).slice(0, 10)
    if (day < from || day > to) continue
    // Owner, 12 Dec 2026: "from now only use USAdrop quotes". A USAdrop order is costed below from USAdrop
    // (invoice, else its quotes), even if ShipGoods billed it.
    if (isUsadropOrder(sw, store, day, o.external_order_no) && !notOurs.set.has(notOursKey(store, o.external_order_no || ""))) continue
    const key = perDay ? `${store}|${day}` : store
    const cur = groups.get(key) || { store, date: perDay ? day : to, priced: [], pending: 0, over: 0, over_usd: 0, under: 0, under_usd: 0 }
    if (p != null) cur.priced.push(p)
    else cur.pending++
    const billed = billedCosts.get(o.order_id)
    const byBill = billed != null && (billed > 0 || refunded.has(o.order_id)) // the same choice as orderCost
    lines.push({
      store, date: day, order: `#${String(o.external_order_no || o.order_id).replace(/^#/, "")}`, shopify_id: null, usd: p == null ? null : Math.round(p * 100) / 100,
      from: p == null ? "sg_waiting" : !byBill ? "sg_order" : refunded.has(o.order_id) ? "sg_refunded" : quoted.has(o.order_id) ? "sg_quote" : "sg_bill",
    })
    const m = mismatch.get(o.order_id)
    if (m) { cur.over += m.over; cur.over_usd += m.over_usd; cur.under += m.under; cur.under_usd += m.under_usd }
    groups.set(key, cur)
  }

  // USAdrop (from each store's switch order): invoice amount, else USAdrop price x qty; no price = $0 (never an estimate)
  for (const o of usadrop.orders) {
    const key = perDay ? `${o.store}|${o.date}` : o.store
    const cur = groups.get(key) || { store: o.store, date: perDay ? o.date : to, priced: [], pending: 0, over: 0, over_usd: 0, under: 0, under_usd: 0 }
    cur.priced.push(o.cogs_usd)
    cur.usadrop = (cur.usadrop || 0) + 1
    cur.usadrop_usd = (cur.usadrop_usd || 0) + o.cogs_usd
    if (o.invoiced) { cur.paid = (cur.paid || 0) + 1; cur.paid_usd = (cur.paid_usd || 0) + o.cogs_usd }
    if (o.needs_quote) {
      cur.unpaid = (cur.unpaid || 0) + 1
      if (o.shipped) cur.unpaid_shipped = (cur.unpaid_shipped || 0) + 1
      cur.unpaid_missing_items = (cur.unpaid_missing_items || 0) + o.unquoted
    }
    groups.set(key, cur)
    const from = o.supplier_cancelled ? "ud_cancelled" : o.paid_quote ? "ud_paid_quote" : o.invoiced ? "ud_invoice" : o.quote_order ? "ud_order_quote" : o.needs_quote ? "ud_missing" : "ud_prices"
    const perItem = from === "ud_prices" || from === "ud_missing"
    lines.push({
      store: o.store, date: o.date, order: o.order, shopify_id: o.shopify_id, usd: o.cogs_usd, from,
      items: o.items.map((i) => ({ title: i.title, variant: i.variant, qty: i.qty, usd: perItem && i.quoted ? i.cost_usd : null })),
    })
  }

  const rows = Array.from(groups.values()).map((v) => {
    const pricedSum = v.priced.reduce((a, b) => a + b, 0)
    const r2 = (n: number) => Math.round(n * 100) / 100
    return {
      store: v.store, date: v.date, cogs_usd: r2(pricedSum), priced: v.priced.length, pending: v.pending, priced_usd: r2(pricedSum),
      quote_over: v.over, quote_over_usd: r2(v.over_usd), quote_under: v.under, quote_under_usd: r2(v.under_usd),
      usadrop: v.usadrop || 0, usadrop_usd: r2(v.usadrop_usd || 0), paid: v.paid || 0, paid_usd: r2(v.paid_usd || 0), unpaid: v.unpaid || 0, unpaid_shipped: v.unpaid_shipped || 0, unpaid_missing_items: v.unpaid_missing_items || 0,
    }
  })
  // Nothing read at all (failed = null): every switched store is missing
  const failed = usadrop.failed ?? Object.keys(sw).filter((s) => sw[s].date <= to)
  return { rows, lines, errors: usadrop.errors, failed }
}
