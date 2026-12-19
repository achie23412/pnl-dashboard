// Our own product changes per store, for "Why each store did this" on the Daily Report (owner, 18 Dec 2026: "based
// on our daily changes add this into account"). From the changes log (feed_changes, applied): what we changed in the
// period and in the days before it, and how the changed products did in Google before and after the change.
// Only Google's own clicks and conversions per product; nothing is estimated.
// Pure (no imports): tests/change-effects.test.mjs loads this file directly.

export type ChangeKind = "raise" | "lower" | "price" | "draft" | "live" | "sizes" | "title" | "settings" | "other"
export interface ChangeGroup { kind: ChangeKind; products: number; avgPct: number | null }
export interface Totals { spend: number; clicks: number; conversions: number }
export interface StoreChanges {
  store: string
  during: { products: number; groups: ChangeGroup[]; firstTime: string | null; lastTime: string | null } | null // in the period
  earlier: { products: number; groups: ChangeGroup[] } | null // in the days before the period
  priced: { products: number; before: Totals; now: Totals } | null // new price before the period: 7 days before the change vs the period
  drafted: { products: number; before: Totals; after: Totals; items: DraftItem[] } | null // drafted before the period: 7 days before vs after the draft day
  // Price raises and cuts in the period and the days before, each product's latest (owner, 18 Dec 2026: "take into
  // account any product actions for example our bestseller got price raise since cog to high")
  prices: PriceItem[] | null
  live: { products: number; now: Totals } | null // put live before the period: the period
  // The day right before the period (owner, 18 Dec 2026: "also what we did day before"), each product's latest change
  // per kind with the reason saved with it
  dayBefore?: { day: string; products: number; groups: ChangeGroup[]; items: { kind: ChangeKind; reason: string | null }[] } | null
  // products with Google clicks and no change of ours in these days: the period vs the baseDays before (to tell our
  // changes apart from a day that was weak for every product)
  unchanged: { products: number; before: Totals; now: Totals } | null
}
export interface ChangeRow { at: string; store: string; product_id: string | null; kind: string; old_value: string | null; new_value: string | null; reason?: string | null; title?: string | null }
// One drafted product with why it was drafted (the rule saved with the change) and Google's numbers before / after
export interface DraftItem { pid: string; title: string | null; day: string; reason: string | null; before: Totals; after: Totals }
// One product's latest new price (shop currency), why, and whether it was in the period itself
export interface PriceItem { pid: string; title: string | null; day: string; old: number; new: number; pct: number; reason: string | null; during: boolean }
export interface ProductDayRow { date: string; store: string; pid: string; spend: number; clicks: number; conversions: number }

export const BEFORE_DAYS = 7
const ORDER: ChangeKind[] = ["raise", "lower", "price", "draft", "live", "sizes", "title", "settings", "other"]

export const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const localDay = (iso: string, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso))
const localTime = (iso: string, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso))

export function kindOf(c: ChangeRow): ChangeKind {
  if (c.kind === "price") {
    const o = parseFloat(c.old_value || ""), n = parseFloat(c.new_value || "")
    if (Number.isFinite(o) && Number.isFinite(n) && o > 0) return n > o ? "raise" : n < o ? "lower" : "price"
    return "price"
  }
  if (c.kind === "draft") return "draft"
  if (c.kind === "publish") return "live"
  if (c.kind === "title") return /size/i.test(c.reason || "") ? "sizes" : "title"
  // A "Fix listing" re-crawl (RECRAWL_REASON in backcheck-rules.ts; no import so npm test can load this file) is no setting
  if (c.kind === "settings") return (c.reason || "").startsWith("Fix listing: ") ? "other" : "settings"
  return "other"
}

type Dated = ChangeRow & { day: string; k: ChangeKind; pid: string }

function groupsOf(list: Dated[]): ChangeGroup[] {
  const by = new Map<ChangeKind, Map<string, Dated>>()
  for (const c of list) {
    const m = by.get(c.k) || new Map<string, Dated>()
    const cur = m.get(c.pid)
    if (!cur || c.at > cur.at) m.set(c.pid, c) // the product's latest change of this kind
    by.set(c.k, m)
  }
  return ORDER.filter((k) => by.has(k)).map((k) => {
    const last = Array.from(by.get(k)!.values())
    const pcts = (k === "raise" || k === "lower") ? last.map((c) => (parseFloat(c.new_value!) / parseFloat(c.old_value!) - 1) * 100) : []
    return { kind: k, products: last.length, avgPct: pcts.length ? Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 10) / 10 : null }
  })
}

const zero = (): Totals => ({ spend: 0, clicks: 0, conversions: 0 })
const add = (t: Totals, u: Totals) => { t.spend += u.spend; t.clicks += u.clicks; t.conversions += u.conversions }
const round = (t: Totals): Totals => ({ spend: Math.round(t.spend * 100) / 100, clicks: t.clicks, conversions: Math.round(t.conversions * 100) / 100 })

export function summarizeChanges(a: { from: string; to: string; baseDays: number; changes: ChangeRow[]; rows: ProductDayRow[]; tz: Record<string, string> }): StoreChanges[] {
  const baseFrom = shiftDay(a.from, -a.baseDays)
  const stores = Array.from(new Set(a.changes.map((c) => c.store)))
  const out: StoreChanges[] = []
  for (const store of stores) {
    const tz = a.tz[store] || "Europe/Amsterdam"
    const list: Dated[] = a.changes
      .filter((c) => c.store === store && c.product_id)
      .map((c) => ({ ...c, day: localDay(c.at, tz), k: kindOf(c), pid: String(c.product_id) }))
      .filter((c) => c.day >= baseFrom && c.day <= a.to)
    if (!list.length) continue
    const byPid = new Map<string, ProductDayRow[]>()
    for (const r of a.rows) if (r.store === store) { const l = byPid.get(r.pid) || []; l.push(r); byPid.set(r.pid, l) }
    const sum = (pid: string, d1: string, d2: string): Totals => {
      const t = zero()
      for (const r of byPid.get(pid) || []) if (r.date >= d1 && r.date <= d2) add(t, r)
      return t
    }
    const latest = (ks: ChangeKind[], src: Dated[]) => {
      const m = new Map<string, Dated>()
      for (const c of src) if (ks.includes(c.k)) { const cur = m.get(c.pid); if (!cur || c.at > cur.at) m.set(c.pid, c) }
      return m
    }
    // a later draft (or a later put live, for drafts) up to the period's end: the product isn't compared any more
    const laterOf = (k: ChangeKind, pid: string, at: string) => list.some((c) => c.pid === pid && c.k === k && c.at > at)

    const during = list.filter((c) => c.day >= a.from)
    const earlier = list.filter((c) => c.day < a.from)
    const s: StoreChanges = { store, during: null, earlier: null, priced: null, drafted: null, live: null, unchanged: null, prices: null, dayBefore: null }
    const prevDay = shiftDay(a.from, -1)
    const onPrev = list.filter((c) => c.day === prevDay)
    if (onPrev.length) {
      const last = new Map<string, Dated>()
      for (const c of onPrev) { const k = `${c.k}|${c.pid}`; const cur = last.get(k); if (!cur || c.at > cur.at) last.set(k, c) }
      s.dayBefore = { day: prevDay, products: new Set(onPrev.map((c) => c.pid)).size, groups: groupsOf(onPrev), items: Array.from(last.values()).map((c) => ({ kind: c.k, reason: c.reason ?? null })) }
    }
    const prices = Array.from(latest(["raise", "lower"], list).values()).filter((c) => !laterOf("draft", c.pid, c.at))
    if (prices.length) s.prices = prices.sort((x, y) => y.at.localeCompare(x.at)).map((c) => {
      const o = parseFloat(c.old_value || ""), n = parseFloat(c.new_value || "")
      return { pid: c.pid, title: c.title ?? null, day: c.day, old: o, new: n, pct: Math.round((n / o - 1) * 1000) / 10, reason: c.reason ?? null, during: c.day >= a.from }
    })
    const touched = new Set(list.map((c) => c.pid))
    const untouched = Array.from(byPid.keys()).filter((pid) => !touched.has(pid))
    if (untouched.length) {
      const before = zero(), now = zero()
      for (const pid of untouched) { add(before, sum(pid, baseFrom, shiftDay(a.from, -1))); add(now, sum(pid, a.from, a.to)) }
      if (before.clicks + now.clicks > 0) s.unchanged = { products: untouched.length, before: round(before), now: round(now) }
    }
    if (during.length) {
      const times = during.map((c) => c.at).sort()
      s.during = {
        products: new Set(during.map((c) => c.pid)).size,
        groups: groupsOf(during),
        firstTime: a.from === a.to ? localTime(times[0], tz) : null,
        lastTime: a.from === a.to ? localTime(times[times.length - 1], tz) : null,
      }
    }
    if (earlier.length) {
      s.earlier = { products: new Set(earlier.map((c) => c.pid)).size, groups: groupsOf(earlier) }
      const priced = Array.from(latest(["raise", "lower", "price"], earlier).values()).filter((c) => !laterOf("draft", c.pid, c.at))
      if (priced.length) {
        const before = zero(), now = zero()
        for (const c of priced) { add(before, sum(c.pid, shiftDay(c.day, -BEFORE_DAYS), shiftDay(c.day, -1))); add(now, sum(c.pid, a.from, a.to)) }
        s.priced = { products: priced.length, before: round(before), now: round(now) }
      }
      const drafted = Array.from(latest(["draft"], earlier).values()).filter((c) => !laterOf("live", c.pid, c.at))
      if (drafted.length) {
        const before = zero(), after = zero()
        const items: DraftItem[] = []
        for (const c of drafted) {
          const b = sum(c.pid, shiftDay(c.day, -BEFORE_DAYS), shiftDay(c.day, -1)), af = sum(c.pid, shiftDay(c.day, 1), a.to)
          add(before, b); add(after, af)
          items.push({ pid: c.pid, title: c.title ?? null, day: c.day, reason: c.reason ?? null, before: round(b), after: round(af) })
        }
        s.drafted = { products: drafted.length, before: round(before), after: round(after), items }
      }
      const live = Array.from(latest(["live"], earlier).values()).filter((c) => !laterOf("draft", c.pid, c.at))
      if (live.length) {
        const now = zero()
        for (const c of live) add(now, sum(c.pid, a.from, a.to))
        s.live = { products: live.length, now: round(now) }
      }
    }
    out.push(s)
  }
  return out
}
