// Google still spends on products that are drafts in Shopify (owner, 18 Dec 2026: "add a warning on Product Actions
// when Google keeps spending on a product that's already a draft in Shopify"). Found on the Daily Report: C&C's Women's
// Fair Isle Nordic Knit Sweater was a draft since 14 Dec and still C&C's top Google spend on 18 Dec. A draft isn't on
// the Online Store, so those clicks land on a page that can't sell.
// Pure (no imports): tests/drafted-spend.test.mjs loads this file directly.

// A product that's off the feed in Shopify (draft or archived); since = when the feed check saw the status change
// (null: it was already off at the first check, 9 Dec 2026)
export interface OffProduct { store: string; pid: string; title: string | null; status: string; since: string | null }
// One Google Shopping row: one product (all variants) on one day, in the ad account's day (tz)
export interface SpendRow { date: string; store: string; pid: string; tz: string; title: string | null; spend: number; clicks: number; conversions: number }
export interface DraftedSpend {
  store: string; pid: string; title: string; status: string
  since: string | null; sinceDay: string | null // the day it went off, in the ad account's time zone
  spend: number; clicks: number; conversions: number; days: number; lastDay: string
}

const dayIn = (tz: string, iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso))

// Spend after the day a product went off (the day itself is left out: it was live for part of it). Products with less
// than minSpend after are left out; most spend first.
export function draftedSpend(off: OffProduct[], rows: SpendRow[], minSpend = 1): DraftedSpend[] {
  const offBy = new Map(off.map((o) => [`${o.store}|${o.pid}`, o]))
  const by = new Map<string, DraftedSpend & { dates: Set<string> }>()
  for (const r of rows) {
    const o = offBy.get(`${r.store}|${r.pid}`)
    if (!o || !(r.spend > 0)) continue
    const sinceDay = o.since ? dayIn(r.tz, o.since) : null
    if (sinceDay && r.date <= sinceDay) continue
    const k = `${r.store}|${r.pid}`
    const e = by.get(k) || { store: r.store, pid: r.pid, title: o.title || r.title || r.pid, status: o.status, since: o.since, sinceDay, spend: 0, clicks: 0, conversions: 0, days: 0, lastDay: r.date, dates: new Set<string>() }
    e.spend += r.spend
    e.clicks += r.clicks
    e.conversions += r.conversions
    e.dates.add(r.date)
    if (r.date > e.lastDay) e.lastDay = r.date
    by.set(k, e)
  }
  return Array.from(by.values())
    .map(({ dates, ...e }) => ({ ...e, days: dates.size, spend: Math.round(e.spend * 100) / 100, conversions: Math.round(e.conversions * 100) / 100 }))
    .filter((e) => e.spend >= minSpend)
    .sort((a, b) => b.spend - a.spend)
}
