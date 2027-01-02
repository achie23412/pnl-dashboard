// Everything on the dashboard is shown in EUR.
// Ad spend (Meta, TikTok, Google) is already EUR. Shopify revenue comes in
// each shop's own currency, and Shipgoods COGS is USD, so those get converted
// at the ECB rate of that day (Frankfurter API, free, no key).

export type Currency = "EUR" | "USD" | "GBP" | "AUD"

// Shop currency per store (checked via Windsor order_currency, 2026-11-24)
export const STORE_CURRENCY: Record<string, Currency> = {
  LUMEGLASSES: "USD",
  Blinky: "EUR",
  "Walsh & Farley": "EUR",
  "Carter & Collins": "GBP",
  "Susan & Allen": "USD",
  "Helen Downey": "AUD", // 0cy1u0-zh.myshopify.com meta.json, 2026-11-29
}

// Shipgoods costs and AVG_COGS_PER_ORDER are in USD
export const COGS_CURRENCY: Currency = "USD"

// All ad accounts (Google, Meta, TikTok) are billed in EUR (checked in Windsor 2026-11-25),
// so daily_spend is already EUR and must NOT be converted from the store currency.
export const AD_SPEND_CURRENCY: Currency = "EUR"

// Units of foreign currency per 1 EUR, used if the rate API is unreachable
const FALLBACK: Record<Exclude<Currency, "EUR">, number> = { USD: 1.11, GBP: 0.835, AUD: 1.7 }

export interface EurRates {
  dates: string[] // sorted ascending
  byDate: Record<string, { USD: number; GBP: number; AUD: number }>
  fallback: boolean
}

// A rate service that hangs never keeps a page on "Loading" (audit, 22 Dec 2026)
const WAIT = () => ({ signal: AbortSignal.timeout(10_000) })

// Said in one line on every page whose amounts were worked out with them
export const BACKUP_RATES_TEXT = "Could not get today's ECB exchange rates. We use backup rates (€1 = $1.11 / £0.835 / A$1.70), so amounts can be a little off."

export const FALLBACK_RATES: EurRates = { dates: [], byDate: {}, fallback: true }

export async function fetchEurRates(from: string, to: string): Promise<EurRates> {
  // Start a week earlier so weekends/holidays at the start have a previous rate
  const start = new Date(new Date(from).getTime() - 7 * 86400000).toISOString().slice(0, 10)
  try {
    const res = await fetch(`https://api.frankfurter.dev/v1/${start}..${to}?base=EUR&symbols=USD,GBP,AUD`, WAIT())
    if (!res.ok) throw new Error(String(res.status))
    const json = await res.json()
    const byDate = json.rates as EurRates["byDate"]
    const dates = Object.keys(byDate).sort()
    if (dates.length === 0) return FALLBACK_RATES
    return { dates, byDate, fallback: false }
  } catch {
    return FALLBACK_RATES
  }
}

export async function fetchLatestEurRates(): Promise<{ USD: number; GBP: number; AUD: number }> {
  try {
    const res = await fetch("https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD,GBP,AUD", WAIT())
    if (!res.ok) throw new Error(String(res.status))
    const json = await res.json()
    return { USD: json.rates.USD, GBP: json.rates.GBP, AUD: json.rates.AUD || FALLBACK.AUD }
  } catch {
    return FALLBACK
  }
}

// Strict (audit, 20 Dec 2026): today's ECB rates or an error, never the FALLBACK guesses above. For numbers that become
// a price or advice (Google ladders, price suggestions, Google Ads Scaling, the Drafting facts): no rate = hold, not a
// guessed rate (owner: never an approximate FX rate). The callers above keep the fallback (a separate owner decision).
export async function fetchLatestEurRatesStrict(): Promise<{ USD: number; GBP: number; AUD: number }> {
  let json: { rates?: Record<string, number> } | null = null
  try {
    const res = await fetch("https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD,GBP,AUD", WAIT())
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    json = await res.json()
  } catch (e) {
    throw new Error(`ECB rate not read (${e instanceof Error ? e.message : String(e)})`)
  }
  const r = json?.rates || {}
  if (!(r.USD > 0) || !(r.GBP > 0) || !(r.AUD > 0)) throw new Error("ECB rate not read (no USD/GBP/AUD rate in the answer)")
  return { USD: r.USD, GBP: r.GBP, AUD: r.AUD }
}

// Rate for a date = that day's ECB rate, or the last one before it (weekends). day = the ECB day it is from, null = the
// backup rate (no ECB rate read)
export function rateUsed(currency: Exclude<Currency, "EUR">, date: string, rates: EurRates): { rate: number; day: string | null } {
  const { dates, byDate } = rates
  if (dates.length === 0) return { rate: FALLBACK[currency], day: null }
  let lo = 0
  let hi = dates.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (dates[mid] <= date) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  const d = found >= 0 ? dates[found] : dates[0]
  const rate = byDate[d]?.[currency]
  return rate ? { rate, day: d } : { rate: FALLBACK[currency], day: null }
}

// A euro amount that is SAVED (the refund log): only at a real ECB rate. null = no rate read, so it isn't known yet and a
// later run fills it in. A saved amount on the backup rates above stayed wrong for good (owner, 2 Jan 2027: "go fix all")
export function eurToSave(amount: number, currency: string, date: string, rates: EurRates): number | null {
  if (currency === "EUR") return Math.round(amount * 100) / 100
  if (currency !== "USD" && currency !== "GBP" && currency !== "AUD") return null // no rate for it here, so never counted as euros
  const { rate, day } = rateUsed(currency, date, rates)
  return day ? Math.round((amount / rate) * 100) / 100 : null
}

export function toEur(amount: number, currency: Currency, date: string, rates: EurRates): number {
  if (currency === "EUR" || !amount) return amount
  return amount / rateUsed(currency, date, rates).rate
}
