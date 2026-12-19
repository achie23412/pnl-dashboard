// Price Ladder orders check (server only). Used by the daily cron (/api/cron/price-advance) and by the
// page's API when the cron hasn't checked the current step yet. It NEVER changes the price step: the
// person clicks "Next step" on the page.
//
// Rule (the page's rule): after 7 days on a step, compare orders per day on this step with the step
// before. Orders per day down less than the ladder's max drop (15%), or up → "ready". A bigger drop → "wait".
//   this step   = the full days since the price changed to this step, up to yesterday
//   step before = the full days from the step before it started until this step started; for the
//                 first step of a ladder (no earlier change logged) the same number of days just
//                 before this step started (the old price)
// Orders per day come from the product catalog (Shopify units sold), same as the rest of the page.
export const LADDER_MIN_DAYS = 7

export type LadderCheck = {
  status: "ready" | "wait"
  reason: string
  this_step_orders_day: number | null
  prev_step_orders_day: number | null
  change_pct: number | null
  checked_at: string
}

type LadderRow = { id: number; store: string; product_name: string; current_step: number; max_drop_pct?: number | null; created_at: string }
type LogRow = { ladder_id: number; changed_at: string }

const DAY = 86400000
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const startOfDay = (iso: string) => Date.parse(iso.slice(0, 10) + "T00:00:00Z")
const r2 = (n: number) => Math.round(n * 100) / 100

// When the current step started (last logged change), and the change before it (if any)
export function stepDates(ladder: LadderRow, logs: LogRow[]): { stepStart: string; prevStart: string | null } {
  const mine = logs.filter((l) => l.ladder_id === ladder.id).sort((a, b) => b.changed_at.localeCompare(a.changed_at))
  return { stepStart: mine[0]?.changed_at || ladder.created_at, prevStart: mine[1]?.changed_at || null }
}

// Full days on the current step (the day of the change itself doesn't count)
export function daysOnStep(stepStart: string, now = Date.now()): number {
  return Math.max(0, Math.floor((startOfDay(dayOf(now)) - startOfDay(stepStart)) / DAY) - 1)
}

type Units = (store: string, product: string, from: string, to: string) => Promise<number | null>

// Units sold per product for one store and date range, from /api/product-catalog (memoised per call site)
export function catalogUnits(origin: string, headers: Record<string, string>): Units {
  const memo = new Map<string, Promise<Map<string, number> | null>>()
  return async (store, product, from, to) => {
    const k = `${store}|${from}|${to}`
    if (!memo.has(k)) {
      memo.set(k, fetch(`${origin}/api/product-catalog?store=${encodeURIComponent(store)}&from=${from}&to=${to}`, {
        headers, cache: "no-store", signal: AbortSignal.timeout(50000),
      }).then(async (r) => {
        if (!r.ok) return null
        const d = await r.json()
        if ((d.incomplete_sales || []).includes(store)) return null // half the orders would look like a drop (or a rise)
        const m = new Map<string, number>()
        for (const p of (d.products || []) as { product_name: string; store: string; units_sold: number }[]) {
          if (p.store === store) m.set(p.product_name, (m.get(p.product_name) || 0) + (Number(p.units_sold) || 0))
        }
        return m
      }).catch(() => null))
    }
    const m = await memo.get(k)!
    return m ? m.get(product) || 0 : null
  }
}

// The orders check for one ladder. Returns null while it's too early (under 7 days, or step 1 not taken yet).
export async function checkLadder(ladder: LadderRow, logs: LogRow[], units: Units, now = Date.now()): Promise<LadderCheck | null> {
  if ((ladder.current_step || 0) < 1) return null // nothing changed yet: no step to check
  const { stepStart, prevStart } = stepDates(ladder, logs)
  const days = daysOnStep(stepStart, now)
  if (days < LADDER_MIN_DAYS) return null

  const thisFrom = dayOf(startOfDay(stepStart) + DAY)
  const thisTo = dayOf(startOfDay(dayOf(now)) - DAY)
  const prevTo = dayOf(startOfDay(stepStart) - DAY)
  const prevFrom = prevStart ? dayOf(startOfDay(prevStart) + DAY) : dayOf(startOfDay(stepStart) - days * DAY)
  const prevDays = Math.round((startOfDay(prevTo) - startOfDay(prevFrom)) / DAY) + 1
  const checked_at = new Date(now).toISOString()
  const base = { this_step_orders_day: null, prev_step_orders_day: null, change_pct: null, checked_at }
  if (prevDays < 1) return { ...base, status: "wait", reason: "The step before was too short to compare. Check the orders yourself." }

  const [onStep, before] = await Promise.all([
    units(ladder.store, ladder.product_name, thisFrom, thisTo),
    units(ladder.store, ladder.product_name, prevFrom, prevTo),
  ])
  if (onStep == null || before == null) return { ...base, status: "wait", reason: "Couldn't read the orders. The check runs again tomorrow morning." }

  const a = r2(onStep / days)
  const b = r2(before / prevDays)
  const maxDrop = Number(ladder.max_drop_pct) || 15
  const out = { ...base, this_step_orders_day: a, prev_step_orders_day: b }
  if (b === 0 && a === 0) return { ...out, status: "ready", reason: `No orders on this step or the step before (${days} days vs ${prevDays} days), so no drop. You decide.` }
  if (b === 0) return { ...out, status: "ready", change_pct: null, reason: `Orders went up: ${a}/day on this step vs 0/day on the step before.` }
  const change = Math.round(((a - b) / b) * 1000) / 10
  const txt = `${a}/day on this step (${days} days) vs ${b}/day on the step before (${prevDays} days)`
  if (change >= 0) return { ...out, change_pct: change, status: "ready", reason: `Orders went up ${change}%: ${txt}. Ready for the next step.` }
  if (-change < maxDrop) return { ...out, change_pct: change, status: "ready", reason: `Orders dropped ${-change}% (less than ${maxDrop}%): ${txt}. Ready for the next step.` }
  return { ...out, change_pct: change, status: "wait", reason: `Orders dropped ${-change}% (${maxDrop}% or more): ${txt}. Hold this price.` }
}
