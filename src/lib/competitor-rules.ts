// Competitor rules shared by Competitors and Product Ideas (pure, client + server).

// Fast grower (coach Kevin, 10 Dec 2026): a store that shot up, like 0 → 30k visits in a month. Those
// are the stores to spot and take products from. Rule: last full month 30k+ visits AND the month
// before under 10k, or at least doubled (+100%).
export const FAST_MIN = 30_000
export const FAST_FROM = 10_000
export function isFastGrower(c: { last_full_month_visits: number | null; prior_month_visits: number | null }): boolean {
  const last = c.last_full_month_visits, prior = c.prior_month_visits
  if (last == null || last < FAST_MIN || prior == null) return false
  return prior < FAST_FROM || (last - prior) / prior >= 1
}

// Visit brackets (coach Kevin, 10 Dec 2026: "0–5k visits, 10–50k visits etc." so 1,400 stores can be
// filtered instead of shown in one list). Uses the newest full month's visits.
export const VISIT_BRACKETS = [
  { key: "0-5k", label: "0–5K", min: 0, max: 5_000 },
  { key: "5-10k", label: "5–10K", min: 5_000, max: 10_000 },
  { key: "10-50k", label: "10–50K", min: 10_000, max: 50_000 },
  { key: "50-100k", label: "50–100K", min: 50_000, max: 100_000 },
  { key: "100-250k", label: "100–250K", min: 100_000, max: 250_000 },
  { key: "250k-1m", label: "250K–1M", min: 250_000, max: 1_000_000 },
  { key: "1m+", label: "1M+", min: 1_000_000, max: Infinity },
] as const
export const NO_VISITS = "none"
export function bracketOf(visits: number | null | undefined): string {
  if (visits == null) return NO_VISITS
  return (VISIT_BRACKETS.find((b) => visits >= b.min && visits < b.max) || VISIT_BRACKETS[0]).key
}
