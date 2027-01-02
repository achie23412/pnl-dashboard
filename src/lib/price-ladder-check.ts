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
// A drop only counts when the step before had at least LADDER_MIN_ORDERS orders: fewer = "ready", like 0 against 0.
// Orders per day come from the store's saved Shopify orders (units sold), the same as the product catalog counts.
export const LADDER_MIN_DAYS = 7
// Under 3 orders on the step before, a drop says nothing (1 order a week going to 0 is chance): not held for it. 3 was
// proposed by Claude and approved by the owner on 2 Jan 2027 ("go fix all"); it is not coach Kevin's number.
export const LADDER_MIN_ORDERS = 3

export type LadderCheck = {
  status: "ready" | "wait"
  reason: string
  this_step_orders_day: number | null
  prev_step_orders_day: number | null
  change_pct: number | null
  checked_at: string
}

type LadderRow = { id: number; store: string; product_name: string; current_step: number; max_drop_pct?: number | null; created_at: string; renamed?: boolean }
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

// When the current price's 7 days started: the ladder's last step, or the product's newest price change made outside the
// ladder (GMC Health, Shopify admin, a variant fix; outsidePriceChanges in product-apply.ts) when that came on a later
// day. Then the step before is the same number of days just before it (audit, 20 Dec 2026: the 07:45 run could step
// 1-2 days after another price change)
export function clockStart(ladder: LadderRow, logs: LogRow[], outsideAt: string | null = null): { stepStart: string; prevStart: string | null } {
  const d = stepDates(ladder, logs)
  return outsideAt && dayOf(Date.parse(outsideAt)) > dayOf(Date.parse(d.stepStart)) ? { stepStart: outsideAt, prevStart: null } : d
}

// Full days on the current step (the day of the change itself doesn't count)
export function daysOnStep(stepStart: string, now = Date.now()): number {
  return Math.max(0, Math.floor((startOfDay(dayOf(now)) - startOfDay(stepStart)) / DAY) - 1)
}

// Units sold per product for one store and date range (storeUnits in store-sales-server.ts); null = not all orders could be read
export type Units = (store: string, product: string, from: string, to: string) => Promise<number | null>

// The orders check for one ladder. Returns null while it's too early (under 7 days, or step 1 not taken yet).
// outsideAt: the product's newest price change made outside the ladder (see clockStart)
export async function checkLadder(ladder: LadderRow, logs: LogRow[], units: Units, now = Date.now(), outsideAt: string | null = null): Promise<LadderCheck | null> {
  if ((ladder.current_step || 0) < 1) return null // nothing changed yet: no step to check
  const { stepStart, prevStart } = clockStart(ladder, logs, outsideAt)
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
  // Orders are found by the ladder's name. Renamed since, 0 can also mean they are all under the new name: never a step on
  // that (audit, 22 Dec 2026)
  if (b === 0 && a === 0 && ladder.renamed) return { ...out, status: "wait", reason: "The product was renamed and no orders were found under its old name. Check the orders yourself." }
  if (b === 0 && a === 0) return { ...out, status: "ready", reason: `No orders on this step or the step before (${days} days vs ${prevDays} days), so no drop. You decide.` }
  if (b === 0) return { ...out, status: "ready", change_pct: null, reason: `Orders went up: ${a}/day on this step vs 0/day on the step before.` }
  const change = Math.round(((a - b) / b) * 1000) / 10
  const txt = `${a}/day on this step (${days} days) vs ${b}/day on the step before (${prevDays} days)`
  if (change >= 0) return { ...out, change_pct: change, status: "ready", reason: `Orders went up ${change}%: ${txt}. Ready for the next step.` }
  if (-change < maxDrop) return { ...out, change_pct: change, status: "ready", reason: `Orders dropped ${-change}% (less than ${maxDrop}%): ${txt}. Ready for the next step.` }
  // change_pct stays empty: no percentage, and never "orders dropped", on so few. A renamed product with 0 on this step waits
  // as before: its orders can be under the new name
  if (before < LADDER_MIN_ORDERS && !(ladder.renamed && a === 0)) return { ...out, status: "ready", reason: `Only ${before} order${before === 1 ? "" : "s"} on the step before: too few to compare (${LADDER_MIN_ORDERS} or more needed). ${txt[0].toUpperCase()}${txt.slice(1)}` }
  return { ...out, change_pct: change, status: "wait", reason: `Orders dropped ${-change}% (${maxDrop}% or more): ${txt}. Hold this price.` }
}

// A step approved on the page, against the ladder as it is now (audit, 22 Dec 2026: a page from before 07:45 made a second
// step on the same day). "done" = the ladder is already at that price; "changed" = its next step is another price by now
// (re-aimed at a new cost or live price); "go" = the step the page showed.
export function stepAsked(steps: number[], current: number, asked: number | null | undefined): "go" | "done" | "changed" {
  const same = (p: number | undefined) => p != null && Math.abs(p - Number(asked)) < 0.005
  if (same(steps[current])) return "done"
  const next = steps[current + 1]
  return next == null || same(next) ? "go" : "changed" // no next step: applyLadderStep says it's at its target
}

// Lumé sells in 6 other countries at fixed prices of their own (Shopify, Markets > Catalogs). A price change from the
// dashboard only reaches the US dollar price, so its result says that, and the 07:45 run makes no Lumé steps: the owner
// decides how much each country moves (31 Dec 2026).
export const US_ONLY = "US dollar price only, the 6 country prices are unchanged"
export const usPriceOnly = (store: string) => store === "LUMEGLASSES"

// A store without the hourly check for changes made in Shopify itself (Lumé): the live prices against the price the ladder
// is on. Changed by hand since, a step would lower the price or count one that didn't happen (31 Dec 2026). Returns the
// changed price, null = fine. Before the first step the start is the average price it sold at, which needn't be the live
// one: then only a live price that is already at or past the next step stops it.
export function movedPrice(steps: number[], current: number, live: number[]): number | null {
  const at = steps[current], next = steps[current + 1]
  const fine = (p: number) => Math.abs(p - at) < 0.005 || (current === 0 && Math.abs(p - next) >= 0.005 && p < next === at < next)
  const off = live.find((p) => !fine(p))
  return off === undefined ? null : off
}
export const movedText = (price: number) => `Price was changed in Shopify to ${price.toFixed(2)}: check this ladder`

// The USAdrop price a ladder steps on: by the live product's id, else by its title (norm = compare-at's normTitle)
type Quote = { store: string; product_id: string; title: string | null; price_usd: number }
export function ladderQuote<Q extends Quote>(rows: Q[], store: string, productId: string | null | undefined, name: string, norm: (t: string) => string): Q | undefined {
  return (productId ? rows.find((r) => r.store === store && r.product_id === productId && r.price_usd > 0) : undefined)
    ?? rows.find((r) => r.store === store && r.price_usd > 0 && norm(r.title || "") === norm(name))
}
// A Google ladder that can't step until USAdrop quotes the product: no USAdrop price, and no competitor price to go to.
// Its product gets the …4.95/…9.95 price-ending fix in the meantime (owner, 21 Dec 2026: "Add these 4").
export function waitsForQuote(l: { store: string; product_name: string }, productId: string, rows: Quote[], competitor: { store: string; title: string | null }[], norm: (t: string) => string): boolean {
  return !!productId && !ladderQuote(rows, l.store, productId, l.product_name, norm) &&
    !competitor.some((c) => c.store === l.store && norm(c.title || "") === norm(l.product_name))
}
