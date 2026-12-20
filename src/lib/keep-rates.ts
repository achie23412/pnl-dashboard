// A reload whose ECB rate download failed got the backup rates (FALLBACK_RATES): every USD/GBP/AUD amount on Home and
// the Daily Report shifted and the orange "backup rates" note flickered on until the next 3-minute reload. Such a reload
// now keeps the last good ECB rates read for exactly the same dates (audit, 20 Dec 2026). Other dates get no borrowed
// rates: then the backup rates and their note show, as before.
import type { EurRates } from "@/lib/currency"

export type GoodRates = { key: string; rates: EurRates } | null

// key: the dates the rates were read for (e.g. "2026-11-01|2026-12-20")
export function keepGoodRates(last: GoodRates, key: string, fresh: EurRates): { rates: EurRates; last: GoodRates } {
  if (!fresh.fallback) return { rates: fresh, last: { key, rates: fresh } }
  return { rates: last && last.key === key ? last.rates : fresh, last }
}
