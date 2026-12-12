// COGS estimate shared by Home and the Daily Report, so both count the same cost for the same day.
// Input: /api/order-cogs?by=day rows (what the supplier billed for the orders placed that day, per
// store, store's local day; ShipGoods bill or USAdrop quote). Orders the supplier hasn't billed yet
// (pending, or not in its system yet) count at that day's average billed cost per order, or at the
// store's average (AVG_COGS_PER_ORDER) while nothing is billed that day. Never at €0.
import { AVG_COGS_PER_ORDER } from "@/lib/constants"
import { COGS_CURRENCY, toEur, type EurRates } from "@/lib/currency"

export type OrderCogsDay = { store: string; date: string; cogs_usd: number; priced: number; pending: number; usadrop?: number }

// Store's average COGS per order in EUR at that day's rate (0 when the store has no average)
export function avgCogsPerOrderEur(store: string, date: string, rates: EurRates): number {
  return toEur(AVG_COGS_PER_ORDER[store] || 0, COGS_CURRENCY, date, rates)
}

// Per "store|date": supplier COGS in EUR including the estimate, and how many orders were estimated.
// ordersAt: Shopify orders per "store|date" (orders the supplier doesn't have yet count too).
export function orderCogsDayEur(
  rows: OrderCogsDay[],
  ordersAt: Map<string, number>,
  rates: EurRates,
): Map<string, { cogs: number; estOrders: number }> {
  const out = new Map<string, { cogs: number; estOrders: number }>()
  for (const o of rows) {
    const n = o.priced + o.pending
    if (n <= 0) continue
    const k = `${o.store}|${o.date}`
    // USAdrop days are never topped up with an estimate (owner, 12 Dec 2026): only invoice amounts and USAdrop prices
    const unpriced = o.usadrop ? 0 : Math.max(n, ordersAt.get(k) || 0) - o.priced
    const avg = o.priced > 0 ? o.cogs_usd / o.priced : AVG_COGS_PER_ORDER[o.store] || 0
    out.set(k, { cogs: toEur(o.cogs_usd + unpriced * avg, COGS_CURRENCY, o.date, rates), estOrders: unpriced })
  }
  return out
}
