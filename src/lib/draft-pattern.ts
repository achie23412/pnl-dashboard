// How the owner drafts, learned from his own drafts (owner, 1 Jan 2027: "learn from the data what we drafted and why and
// find that pattern so you can learn it to do this automatic keep learning"). On the 34 products he drafted by hand from
// 22 to 31 Dec 2026 against everything that stayed live on the same days, 30 fit the limits below. Product Actions offers
// products that fit them as "Fits how you draft": under Optional, never ticked by itself, because under €30 ad spend in 7
// days is "not enough data yet" (owner, the same night). Every morning the limits are checked against his newest drafts;
// better ones are shown to him first and only used after his click.
// This file only counts (no imports, tests/draft-pattern.test.mjs); reading and saving is in draft-pattern-server.ts.

// A product fits when it sold in 30 days, its ROAS is under both lines and its ad spend reaches both amounts (in €)
export interface PatternLimits { roas7: number; roas14: number; spend14: number; spend30: number }
export const FIRST_LIMITS: PatternLimits = { roas7: 1, roas14: 1.9, spend14: 20, spend30: 30 }
export interface PatternNumbers { units30: number; spend30: number; spend14: number; roas14: number; roas7: number }

// Sales without ad spend are not a low ROAS
export const roasFor = (sales: number, spend: number) => (spend > 0 ? sales / spend : sales > 0 ? Infinity : 0)
export const fitsPattern = (n: PatternNumbers, l: PatternLimits) =>
  n.units30 >= 1 && n.roas7 < l.roas7 && n.roas14 < l.roas14 && n.spend14 >= l.spend14 && n.spend30 >= l.spend30

export interface PatternDay { day: string; spend: number; units: number; sales: number } // one product, one day, in €
export interface PatternProduct { store: string; id: string; days: PatternDay[] }
// Every time a product went to draft or live, whoever did it. own = the owner's own choice to draft it: in Shopify, or a
// "Fits how you draft" line he approved. An advice line of another rule that he approved says what that rule thinks
export interface PatternEvent { store: string; id: string; at: string; kind: "draft" | "live"; own: boolean }

export interface PatternCheck {
  from: string; to: string // first and last day with a draft of his own
  drafted: number // his own drafts of products that were selling
  found: number // of those, how many the limits find
  kept: number // other products that fit on a day he drafted in that store, and that he left live until now
  unseen: number // of `drafted`, found when that day is left out of the learning
  after: { products: number; none: number; back: number } | null // fit and stayed live 7 more days: sold nothing, back at ROAS 1.9+
  next: { limits: PatternLimits; found: number; kept: number } | null // limits that fit his drafts clearly better
}

export const AFTER_DAYS = 7
export const BACK_ROAS = 1.9 // Kevin's line for a product that stays live
const BULK = 50 // more own drafts than this in one store on one day is a clean-up, not a choice per product (the SOP's daily maximum)
const SPEND_FLOOR = 20 // € in 30 days: under it there is nothing to judge
const MIN_DRAFTS = 20, MIN_DAYS = 5 // before other limits are offered
const BETTER = 0.05 // how much better they have to be

export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const keyOf = (x: { store: string; id: string }) => `${x.store}|${x.id}`

/** The whole days before `day`: what he could see when he decided. */
export function numbersOn(p: PatternProduct | undefined, day: string): PatternNumbers {
  const sum = (n: number) => {
    const from = addDays(day, -n), out = { spend: 0, units: 0, sales: 0 }
    for (const d of p?.days || []) if (d.day >= from && d.day < day) { out.spend += d.spend; out.units += d.units; out.sales += d.sales }
    return out
  }
  const a = sum(7), b = sum(14), c = sum(30)
  return { units30: c.units, spend30: c.spend, spend14: b.spend, roas14: roasFor(b.sales, b.spend), roas7: roasFor(a.sales, a.spend) }
}

/** Was the product live on this day? By its last change before it, else the first one after it, else by now. */
export function liveOn(events: PatternEvent[], liveNow: boolean, day: string): boolean {
  let before: PatternEvent | null = null, after: PatternEvent | null = null
  for (const e of events) {
    if (e.at.slice(0, 10) < day) { if (!before || e.at > before.at) before = e }
    else if (!after || e.at < after.at) after = e
  }
  return before ? before.kind === "live" : after ? after.kind === "draft" : liveNow
}

interface Row { store: string; id: string; day: string; drafted: boolean; n: PatternNumbers }
type Score = { found: number; missed: number; extra: number }

// A draft he makes that isn't on the list costs him the search; a line he doesn't want costs a look. So a missed one weighs
// more (F2 score: 1 = every draft found and nothing else)
const scoreOf = (s: Score) => (s.found ? (5 * s.found) / (5 * s.found + 4 * s.missed + s.extra) : 0)

const GRID: PatternLimits[] = []
for (const roas7 of [0.5, 1, 1.2, 1.5, 1.9]) for (const roas14 of [1, 1.5, 1.7, 1.9, 2.2]) for (const spend14 of [0, 10, 15, 20, 25, 30]) for (const spend30 of [20, 30, 40, 50]) GRID.push({ roas7, roas14, spend14, spend30 })
export const sameLimits = (a: PatternLimits, b: PatternLimits) => a.roas7 === b.roas7 && a.roas14 === b.roas14 && a.spend14 === b.spend14 && a.spend30 === b.spend30
const moved = (a: PatternLimits, b: PatternLimits) => Number(a.roas7 !== b.roas7) + Number(a.roas14 !== b.roas14) + Number(a.spend14 !== b.spend14) + Number(a.spend30 !== b.spend30)

/** His drafts against what he left live: how well the limits fit, and whether other ones fit clearly better. */
export function checkPattern(input: { products: PatternProduct[]; events: PatternEvent[]; liveNow: Set<string>; today: string; since: string; limits: PatternLimits }): PatternCheck | null {
  const { limits, today } = input
  const product = new Map(input.products.map((p) => [keyOf(p), p]))
  const events = new Map<string, PatternEvent[]>()
  for (const e of input.events) events.set(keyOf(e), [...(events.get(keyOf(e)) || []), e])
  const live = (k: string, day: string) => liveOn(events.get(k) || [], input.liveNow.has(k), day)

  // The days he drafted, per store. A store he drafted nothing in that day says nothing about what he keeps
  const days = new Map<string, Set<string>>()
  for (const e of input.events) {
    const day = e.at.slice(0, 10)
    if (e.kind !== "draft" || !e.own || day < input.since) continue
    const d = `${e.store}|${day}`
    days.set(d, (days.get(d) || new Set<string>()).add(keyOf(e)))
  }
  const groups: Row[][] = []
  days.forEach((ids, d) => {
    if (ids.size > BULK) return
    const store = d.slice(0, d.lastIndexOf("|")), day = d.slice(d.lastIndexOf("|") + 1)
    const rows: Row[] = []
    product.forEach((p, k) => {
      if (p.store !== store) return
      const drafted = ids.has(k)
      if (!drafted && !live(k, day)) return
      const n = numbersOn(p, day)
      if (n.units30 < 1 || n.spend30 < SPEND_FLOOR) return // no sale = the SOP's rules, not this
      // Drafted later on: then he didn't keep it, he hadn't got to it yet
      if (!drafted && (events.get(k) || []).some((e) => e.kind === "draft" && e.at.slice(0, 10) >= day)) return
      rows.push({ store: p.store, id: p.id, day, drafted, n })
    })
    if (rows.some((r) => r.drafted)) groups.push(rows)
  })
  const all = groups.reduce<Row[]>((a, g) => a.concat(g), [])
  const own = all.filter((r) => r.drafted)
  if (!own.length) return null

  const count = (rows: Row[], l: PatternLimits): Score => {
    const s = { found: 0, missed: 0, extra: 0 }
    for (const r of rows) { const hit = fitsPattern(r.n, l); if (r.drafted) hit ? s.found++ : s.missed++; else if (hit) s.extra++ }
    return s
  }
  const add = (a: Score, b: Score, m = 1): Score => ({ found: a.found + m * b.found, missed: a.missed + m * b.missed, extra: a.extra + m * b.extra })
  const NONE: Score = { found: 0, missed: 0, extra: 0 }
  const keptBy = (l: PatternLimits) => new Set(all.filter((r) => !r.drafted && fitsPattern(r.n, l)).map(keyOf)).size
  const table = GRID.map((l) => ({ l, per: groups.map((g) => count(g, l)) })).map((t) => ({ ...t, total: t.per.reduce((a, b) => add(a, b), NONE) }))
  // The best of the table, optionally without one day. Equal = the one closest to today's limits
  const best = (without?: number) => {
    let top = table[0], high = -1
    for (const t of table) {
      const s = scoreOf(without === undefined ? t.total : add(t.total, t.per[without], -1))
      if (s > high + 1e-9 || (Math.abs(s - high) <= 1e-9 && moved(t.l, limits) < moved(top.l, limits))) { top = t; high = s }
    }
    return top
  }
  // Each day judged by limits learned without that day
  const held = groups.map((_, i) => best(i).per[i]).reduce((a, b) => add(a, b), NONE)
  const now = count(all, limits), top = best()
  const better = own.length >= MIN_DRAFTS && groups.length >= MIN_DAYS && !sameLimits(top.l, limits) &&
    scoreOf(top.total) >= scoreOf(now) + BETTER && scoreOf(held) >= scoreOf(now)

  return {
    from: own.map((r) => r.day).sort()[0], to: own.map((r) => r.day).sort().pop() as string,
    drafted: own.length, found: now.found, kept: keptBy(limits), unseen: held.found,
    after: weekAfter(input, limits, product, live, today),
    next: better ? { limits: top.l, found: top.total.found, kept: keptBy(top.l) } : null,
  }
}

// What products that fit did in the next 7 days when they stayed live: the first time each one fit, since the changes are logged
function weekAfter(input: { events: PatternEvent[]; since: string }, limits: PatternLimits, product: Map<string, PatternProduct>, live: (k: string, day: string) => boolean, today: string): PatternCheck["after"] {
  const first = input.events.map((e) => e.at.slice(0, 10)).sort()[0]
  if (!first) return null
  const out = { products: 0, none: 0, back: 0 }
  product.forEach((p, k) => {
    for (let day = first > input.since ? first : input.since; addDays(day, AFTER_DAYS) <= today; day = addDays(day, 1)) {
      if (!live(k, day) || !fitsPattern(numbersOn(p, day), limits)) continue
      const end = addDays(day, AFTER_DAYS)
      let stayed = true
      for (let d = day; stayed && d <= end; d = addDays(d, 1)) stayed = live(k, d)
      if (stayed) {
        const w = p.days.filter((x) => x.day >= day && x.day < end)
        const units = w.reduce((n, x) => n + x.units, 0)
        const roas = roasFor(w.reduce((n, x) => n + x.sales, 0), w.reduce((n, x) => n + x.spend, 0))
        out.products++
        if (units < 1) out.none++
        else if (roas >= BACK_ROAS) out.back++
      }
      break
    }
  })
  return out.products ? out : null
}

// ---- Words, the same on the line, the panel and the question about new limits ----
const euro = (n: number) => `€${n}`
export const limitText = (l: PatternLimits) =>
  `ROAS under ${l.roas7} over 7 days and under ${l.roas14} over 14 days, on ${euro(l.spend14)} or more ad spend in those 14 days and ${euro(l.spend30)} or more in 30 days, with at least 1 sale in 30 days`
const dayText = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
export const checkText = (c: PatternCheck) =>
  `${c.found} of the ${c.drafted} products you drafted yourself (${dayText(c.from)} to ${dayText(c.to)}) had numbers like this. You kept ${c.kept} other${c.kept === 1 ? "" : "s"} that had them too`
export const afterText = (a: NonNullable<PatternCheck["after"]>) =>
  `Of ${a.products} that fit and stayed live for another 7 days, ${a.none} sold nothing and ${a.back} came back to ROAS ${BACK_ROAS} or more`

export interface SavedPattern { limits: PatternLimits; check: PatternCheck | null; checked_at: string | null }
/** What Product Actions needs to offer the lines (buildAlerts, `pattern`). */
export const patternRule = (s: SavedPattern) => ({
  fits: (n: PatternNumbers) => fitsPattern(n, s.limits),
  text: limitText(s.limits),
  seen: s.check ? [checkText(s.check), ...(s.check.after ? [afterText(s.check.after)] : [])] : [],
})
