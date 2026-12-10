import { fetchOrders, type SGOrder } from "@/lib/shipgoods"
import { quotedLineCosts } from "@/lib/quoted-cogs"
import { SHIPGOODS_SHOP_MAP, STORE_TIMEZONE } from "@/lib/constants"
import { usadropOrderCosts } from "@/lib/usadrop-cogs"
import { loadUsadropSwitch, isUsadropOrder } from "@/lib/usadrop-switch"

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
}

const localDay = (iso: string, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso))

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
  return (await collect(from, to, false)).map(({ date: _d, ...r }) => r)
}

// Same, per store per local day (Main Hub per-day breakdown).
export async function orderCogsByDay(from: string, to: string): Promise<(OrderCogsRow & { date: string })[]> {
  return collect(from, to, true)
}

async function collect(from: string, to: string, perDay: boolean): Promise<(OrderCogsRow & { date: string })[]> {
  const since = new Date(Date.parse(from + "T00:00:00Z") - 31 * 86400000).toISOString()
  const billingStart = since.slice(0, 10)
  const billingEnd = new Date(Date.parse(to + "T00:00:00Z") + 7 * 86400000)
    .toISOString().slice(0, 10)

  const [orders, lineCosts, usadrop, sw] = await Promise.all([
    fetchOrders(since),
    quotedLineCosts(billingStart, billingEnd),
    usadropOrderCosts(from, to).catch(() => ({ orders: [], missing: [], errors: [] })),
    loadUsadropSwitch(),
  ])
  // Per order: quoted COGS (quote for quoted items, billed for the rest) and quote mismatches
  const billedCosts = new Map<string, number>()
  const mismatch = new Map<string, { over: number; over_usd: number; under: number; under_usd: number }>()
  for (const l of lineCosts) {
    billedCosts.set(l.order_id, (billedCosts.get(l.order_id) || 0) + l.cogs)
    if (l.over || l.under) {
      const m = mismatch.get(l.order_id) || { over: 0, over_usd: 0, under: 0, under_usd: 0 }
      m.over += l.over; m.over_usd += l.over_usd; m.under += l.under; m.under_usd += l.under_usd
      mismatch.set(l.order_id, m)
    }
  }

  const groups = new Map<string, { store: string; date: string; priced: number[]; pending: number; over: number; over_usd: number; under: number; under_usd: number }>()
  // Orders after the USAdrop switch that ShipGoods billed anyway (fulfilled by ShipGoods after all):
  // their real ShipGoods bill counts and the USAdrop estimate is skipped, so nothing is lost or counted twice.
  const sgAfterSwitch = new Set<string>()
  const num = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
  for (const o of orders) {
    const store = SHIPGOODS_SHOP_MAP[o.shop_admin_id]
    if (!store || String(o.status).toLowerCase().includes("cancel")) continue
    const billed = billedCosts.get(o.order_id)
    const p = billed != null && billed > 0 ? billed : priceOf(o)
    const day = localDay(o.created_at, STORE_TIMEZONE[store] || "UTC")
    if (day < from || day > to) continue
    if (isUsadropOrder(sw, store, day, o.external_order_no)) {
      if (!(billed != null && billed > 0)) continue // USAdrop orders are costed below, from Shopify + USAdrop quotes
      sgAfterSwitch.add(`${store}|${num(o.external_order_no)}`)
    }
    const key = perDay ? `${store}|${day}` : store
    const cur = groups.get(key) || { store, date: perDay ? day : to, priced: [], pending: 0, over: 0, over_usd: 0, under: 0, under_usd: 0 }
    if (p != null) cur.priced.push(p)
    else cur.pending++
    const m = mismatch.get(o.order_id)
    if (m) { cur.over += m.over; cur.over_usd += m.over_usd; cur.under += m.under; cur.under_usd += m.under_usd }
    groups.set(key, cur)
  }

  // USAdrop (from each store's switch order): quote × qty per order, store average for unquoted items
  for (const o of usadrop.orders) {
    if (sgAfterSwitch.has(`${o.store}|${num(o.order)}`)) continue // ShipGoods billed it: counted above
    const key = perDay ? `${o.store}|${o.date}` : o.store
    const cur = groups.get(key) || { store: o.store, date: perDay ? o.date : to, priced: [], pending: 0, over: 0, over_usd: 0, under: 0, under_usd: 0 }
    cur.priced.push(o.cogs_usd)
    groups.set(key, cur)
  }

  return Array.from(groups.values()).map((v) => {
    const pricedSum = v.priced.reduce((a, b) => a + b, 0)
    const r2 = (n: number) => Math.round(n * 100) / 100
    return {
      store: v.store, date: v.date, cogs_usd: r2(pricedSum), priced: v.priced.length, pending: v.pending, priced_usd: r2(pricedSum),
      quote_over: v.over, quote_over_usd: r2(v.over_usd), quote_under: v.under, quote_under_usd: r2(v.under_usd),
    }
  })
}
