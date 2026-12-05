import { fetchOrders, fetchBilledCosts, type SGOrder } from "@/lib/shipgoods"
import { SHIPGOODS_SHOP_MAP, STORE_TIMEZONE } from "@/lib/constants"

export interface OrderCogsRow {
  store: string
  cogs_usd: number
  priced: number
  pending: number
  priced_usd: number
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
  return (await collect(from, to, false)).map(({ store, cogs_usd, priced, pending, priced_usd }) => ({ store, cogs_usd, priced, pending, priced_usd }))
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

  const [orders, billedCosts] = await Promise.all([
    fetchOrders(since),
    fetchBilledCosts(billingStart, billingEnd),
  ])

  const groups = new Map<string, { store: string; date: string; priced: number[]; pending: number }>()
  for (const o of orders) {
    const store = SHIPGOODS_SHOP_MAP[o.shop_admin_id]
    if (!store || String(o.status).toLowerCase().includes("cancel")) continue
    const billed = billedCosts.get(o.order_id)
    const p = billed != null && billed > 0 ? billed : priceOf(o)
    const day = localDay(o.created_at, STORE_TIMEZONE[store] || "UTC")
    if (day < from || day > to) continue
    const key = perDay ? `${store}|${day}` : store
    const cur = groups.get(key) || { store, date: perDay ? day : to, priced: [], pending: 0 }
    if (p != null) cur.priced.push(p)
    else cur.pending++
    groups.set(key, cur)
  }

  return Array.from(groups.values()).map((v) => {
    const pricedSum = v.priced.reduce((a, b) => a + b, 0)
    return { store: v.store, date: v.date, cogs_usd: Math.round(pricedSum * 100) / 100, priced: v.priced.length, pending: v.pending, priced_usd: Math.round(pricedSum * 100) / 100 }
  })
}
