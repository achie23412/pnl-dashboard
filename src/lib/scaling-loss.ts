// "Losing money" on Google Ads Scaling (owner, 2 Jan 2027: "go fix all"): stores that ran under their own break-even ROAS
// for 14 days were called "Ready to scale on consistency". The break-even is the one of Home and the Daily Report for the same
// days: COGS of the orders placed then, the transaction fee and the media buyer fee. Refunds never lower ROAS, so they aren't
// in either number. Pure; buildScaling in google-scaling.ts reads the costs. Tests: tests/scaling-loss.test.mjs
import { TRANSACTION_FEE_RATE, breakEvenRoas } from "./constants"
import { COGS_CURRENCY, toEur, type EurRates } from "./currency"
import { orderCogsDayEur, type OrderCogsDay } from "./cogs-estimate"
import { mediaBuyerRate, type FeeSettings } from "./fee-settings"
import { missingCogs } from "./missing-cogs"

export const LOSS_DAYS = 14
export type LossDay = { date: string; spend: number; revenue: number; orders: number } // a full day of the store, EUR
export type Costs = {
  rows: (OrderCogsDay & { unpaid?: number })[] // supplier cost per store and day (order-cogs.ts)
  failed: string[] // stores whose USAdrop costs weren't (all) read
  saved: { store: string; date: string; cogs: number }[] // daily_cogs, for days without a supplier row
  fees: FeeSettings
  rates: EurRates
}
// needs null = COGS and fees are more than the sales, so no ROAS breaks even. atLeast = some orders have no cost yet: they
// count €0, as on Home, so the real number is higher
export type Loss = { roas: number; needs: number | null; atLeast: boolean }

const r2 = (n: number) => Math.round(n * 100) / 100
const sum = <T,>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0)

/** null = no loss, or not enough days with ads to say so; "unknown" = the COGS or fees weren't read, so nothing is claimed. */
export function lossOver(store: string, days: LossDay[], costs: Costs | null): Loss | "unknown" | null {
  if (days.length < LOSS_DAYS || days.some((d) => !(d.spend > 0))) return null
  const revenue = sum(days, (d) => d.revenue), spend = sum(days, (d) => d.spend)
  if (!costs || costs.rates.fallback || costs.failed.includes(store) || !(revenue > 0)) return "unknown"
  const at = (date: string) => `${store}|${date}`
  const ordersAt = new Map(days.map((d): [string, number] => [at(d.date), d.orders]))
  const rows = costs.rows.filter((r) => r.store === store), saved = costs.saved.filter((r) => r.store === store)
  const supplier = orderCogsDayEur(rows, ordersAt, costs.rates)
  const cogs = sum(days, (d) => supplier.get(at(d.date))?.cogs ?? sum(saved.filter((r) => r.date === d.date), (r) => toEur(r.cogs, COGS_CURRENCY, r.date, costs.rates)))
  if (!(cogs > 0)) return "unknown"
  const open = missingCogs({ ordersAt, supplier, unpaid: rows, savedDays: new Set(saved.map((r) => at(r.date))), from: days[0].date, to: days[days.length - 1].date })
  const needs = breakEvenRoas(cogs / revenue, TRANSACTION_FEE_RATE[store] || 0.035, sum(days, (d) => d.spend * mediaBuyerRate(costs.fees, store, d.date)) / spend)
  const roas = revenue / spend
  return r2(roas) < r2(needs) ? { roas: r2(roas), needs: Number.isFinite(needs) ? r2(needs) : null, atLeast: open.size > 0 } : null
}

export const lossText = (l: Loss): string =>
  `Losing money: ROAS ${l.roas.toFixed(2)}, ${l.needs == null ? "COGS and fees are more than the sales" : `needs ${l.atLeast ? "at least " : ""}${l.needs.toFixed(2)}`}`
