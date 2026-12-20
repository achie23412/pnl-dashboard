// Dots on the Home chart (owner, 20 Dec 2026, from the GitHub dashboard ideas: "Dots on the profit and ROAS charts for
// price changes, budget changes and products put live, so you can see what caused what"). What we changed per store per
// day, counted (never a list of products), one short line each. Only rows that are really there; nothing is estimated.
// The rows come from /api/chart-events:
//   - feed_changes, applied (Google stores): prices, products put live, drafts, titles, photos, settings. Every one is
//     read back from Shopify when it's made; one that Shopify doesn't show is marked failed and isn't counted.
//   - price_changes + price_ladder_log (the other stores, e.g. Lumé; Google prices are already in the feed log)
//   - google_budget_history: a campaign's daily budget against the day before
//   - store_settings: the day each store moved to USAdrop (switch order number)
// Days are the store's own calendar day, the same days as the chart. Pure (no imports): tests/chart-events.test.mjs
// loads this file directly.

export type ChartEventKind = "supplier" | "budget" | "price" | "live" | "draft" | "listing"
export interface ChartEvent { day: string; store: string; kind: ChartEventKind; text: string }

// feed_changes row (at = applied_at)
export interface FeedRow { at: string; store: string; product_id: string; kind: string; old_value: string | null; new_value: string | null; reason?: string | null }
// price_changes row, or a price_ladder_log step with its ladder's store and product
export interface PriceRow { at: string; store: string; product: string; old_price: number | null; new_price: number | null }
// google_budget_history row: the campaign's daily budget (EUR, the ad accounts are billed in EUR) on the store's day
export interface BudgetRow { store: string; campaign: string; day: string; budget: number }
// store_settings: first USAdrop order and its day
export interface SwitchRow { store: string; day: string; order: string }

const KIND_ORDER: ChartEventKind[] = ["supplier", "budget", "price", "live", "draft", "listing"]
// A ladder step and its price_changes row are written seconds apart; this window only joins those two
const SAME_STEP_MS = 10 * 60_000
// Budget moves under 50 cents are rounding, not a change (same as the Google Ads Scaling page)
const MIN_BUDGET_MOVE = 0.5
// "Fix listing" asks Google to read the page again; nothing about the product changes (RECRAWL_REASON in backcheck-rules.ts)
const RECRAWL = "Fix listing: "

export const dayIn = (iso: string, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso))
export const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const num = (v: string | null | undefined) => {
  const n = parseFloat(String(v ?? ""))
  return Number.isFinite(n) && n > 0 ? n : null
}
// A Shopify price list ("59.95,64.95"): its first price
const firstPrice = (v: string | null) => (v == null ? null : String(v).split(",")[0].trim())
// €48, or €12.50 when there are cents (shown as saved, never rounded away)
export const euro = (n: number) => `€${Number.isInteger(Math.round(n * 100) / 100) ? Math.round(n) : n.toFixed(2)}`

// Ladder steps that have no price_changes row of their own (same store, product and new price, written within 10
// minutes): each ladder step normally writes both, and must count once.
export function ladderOnly(prices: PriceRow[], steps: PriceRow[]): PriceRow[] {
  return steps.filter((s) => !prices.some((p) =>
    p.store === s.store && p.product === s.product && p.new_price != null && s.new_price != null &&
    Math.abs(p.new_price - s.new_price) < 0.005 && Math.abs(Date.parse(p.at) - Date.parse(s.at)) <= SAME_STEP_MS))
}

type PriceMove = { at: string; old: number | null; new: number | null }

function priceText(moves: Map<string, PriceMove[]>): string {
  let up = 0, down = 0
  for (const list of Array.from(moves.values())) {
    const sorted = list.slice().sort((a, b) => a.at.localeCompare(b.at))
    const o = sorted[0].old, n = sorted[sorted.length - 1].new // the day's first old price against its last new one
    if (o != null && n != null && n > o) up++
    else if (o != null && n != null && n < o) down++
  }
  const total = moves.size
  if (up === total) return plural(total, "price raised", "prices raised")
  if (down === total) return plural(total, "price lowered", "prices lowered")
  const known = [up ? `${up} up` : "", down ? `${down} down` : ""].filter(Boolean)
  return `${plural(total, "price changed", "prices changed")}${known.length ? ` (${known.join(", ")})` : ""}`
}

const LISTING_PARTS = ["titles", "size labels", "photos", "settings", "other"] as const
type ListingPart = (typeof LISTING_PARTS)[number]

export function chartEvents(a: {
  from: string
  to: string
  tz: Record<string, string>
  feed?: FeedRow[]
  prices?: PriceRow[]
  ladder?: PriceRow[]
  budgets?: BudgetRow[]
  switches?: SwitchRow[]
}): ChartEvent[] {
  const inRange = (d: string) => d >= a.from && d <= a.to
  const dayOf = (store: string, iso: string) => dayIn(iso, a.tz[store] || "Europe/Amsterdam")
  const out: ChartEvent[] = []

  type Bucket = { prices: Map<string, PriceMove[]>; live: Set<string>; draft: Set<string>; deleted: Set<string>; listing: Set<string>; parts: Set<ListingPart> }
  const buckets = new Map<string, Bucket>()
  const bucket = (store: string, day: string) => {
    const k = `${day}\0${store}`
    let b = buckets.get(k)
    if (!b) buckets.set(k, (b = { prices: new Map(), live: new Set(), draft: new Set(), deleted: new Set(), listing: new Set(), parts: new Set() }))
    return b
  }
  const addPrice = (b: Bucket, key: string, m: PriceMove) => b.prices.set(key, [...(b.prices.get(key) || []), m])

  for (const f of a.feed || []) {
    if (!f.at || !f.store || !f.product_id) continue
    const day = dayOf(f.store, f.at)
    if (!inRange(day)) continue
    if (f.kind === "price") {
      // A variant or compare-at alignment that keeps the price isn't a price change (same rule as Prices' 7-day wait)
      const o = firstPrice(f.old_value), n = firstPrice(f.new_value)
      if (o != null && n != null && o === n) continue
      addPrice(bucket(f.store, day), `f:${f.product_id}`, { at: f.at, old: num(f.old_value), new: num(f.new_value) })
    } else if (f.kind === "publish") {
      bucket(f.store, day).live.add(f.product_id)
    } else if (f.kind === "draft") {
      const b = bucket(f.store, day)
      b.draft.add(f.product_id)
      if (f.new_value === "deleted") b.deleted.add(f.product_id)
    } else {
      if (f.kind === "settings" && (f.reason || "").startsWith(RECRAWL)) continue
      const part: ListingPart = f.kind === "title" ? (/size/i.test(f.reason || "") ? "size labels" : "titles")
        : f.kind === "image" ? "photos" : f.kind === "settings" ? "settings" : "other"
      const b = bucket(f.store, day)
      b.listing.add(f.product_id)
      b.parts.add(part)
    }
  }

  const prices = a.prices || []
  for (const p of [...prices, ...ladderOnly(prices, a.ladder || [])]) {
    if (!p.at || !p.store || !p.product) continue
    if (p.old_price != null && p.new_price != null && Math.abs(p.old_price - p.new_price) < 0.005) continue
    const day = dayOf(p.store, p.at)
    if (!inRange(day)) continue
    addPrice(bucket(p.store, day), `p:${p.product}`, { at: p.at, old: p.old_price != null && p.old_price > 0 ? p.old_price : null, new: p.new_price != null && p.new_price > 0 ? p.new_price : null })
  }

  for (const [k, b] of Array.from(buckets)) {
    const [day, store] = k.split("\0")
    if (b.prices.size) out.push({ day, store, kind: "price", text: priceText(b.prices) })
    if (b.live.size) out.push({ day, store, kind: "live", text: `${plural(b.live.size, "product", "products")} put live` })
    if (b.draft.size) {
      const n = b.draft.size, d = b.deleted.size
      out.push({ day, store, kind: "draft", text: d === 0 ? `${plural(n, "product", "products")} drafted` : d === n ? `${plural(n, "product", "products")} deleted` : `${plural(n, "product", "products")} taken offline (${d} deleted)` })
    }
    if (b.listing.size) {
      const parts = LISTING_PARTS.filter((p) => b.parts.has(p))
      out.push({ day, store, kind: "listing", text: `${plural(b.listing.size, "listing change", "listing changes")} (${parts.join(", ")})` })
    }
  }

  // Budgets: a campaign's budget against its budget the day right before. A campaign without a row that day (no
  // history saved, or not running) shows nothing: the change could have been on any day in between.
  const budgetAt = new Map<string, number>()
  const campaignsOn = new Map<string, Set<string>>()
  for (const r of a.budgets || []) {
    if (!Number.isFinite(r.budget)) continue
    budgetAt.set(`${r.store}\0${r.campaign}\0${r.day}`, r.budget)
    const k = `${r.store}\0${r.day}`
    campaignsOn.set(k, (campaignsOn.get(k) || new Set()).add(r.campaign))
  }
  for (const r of a.budgets || []) {
    if (!inRange(r.day) || !Number.isFinite(r.budget)) continue
    const before = budgetAt.get(`${r.store}\0${r.campaign}\0${shiftDay(r.day, -1)}`)
    if (before == null || Math.abs(r.budget - before) < MIN_BUDGET_MOVE) continue
    const several = (campaignsOn.get(`${r.store}\0${r.day}`)?.size || 0) > 1
    out.push({ day: r.day, store: r.store, kind: "budget", text: `Google budget ${euro(before)} → ${euro(r.budget)}${several ? ` (${r.campaign})` : ""}` })
  }

  for (const s of a.switches || []) {
    if (s.day && inRange(s.day)) out.push({ day: s.day, store: s.store, kind: "supplier", text: `supplier switched to USAdrop (from ${s.order})` })
  }

  return out.sort((x, y) => x.day.localeCompare(y.day) || x.store.localeCompare(y.store) || KIND_ORDER.indexOf(x.kind) - KIND_ORDER.indexOf(y.kind) || x.text.localeCompare(y.text))
}

// The chart's dots: the events of each day, for one store or all ("Overall")
export function eventsByDay(events: ChartEvent[], store?: string | null): Map<string, ChartEvent[]> {
  const m = new Map<string, ChartEvent[]>()
  for (const e of events) {
    if (store && store !== "Overall" && e.store !== store) continue
    m.set(e.day, [...(m.get(e.day) || []), e])
  }
  return m
}
