// Product Performance: our own version of Adgain's Dashboard page (owner, 22 Dec 2026: "make our own adgain page same exact
// functions and all per store and add our ber in"). One row per Shopify product: Google's cost, clicks and views (Windsor),
// Shopify's sales and refunds, ROAS over 7 / 14 / 30 days, and our break-even ROAS (BER).
// Pure: no database here, so tests can load it (tests/performance.test.mjs). Reading is in performance-server.ts.
import type { OrderCopy } from "./store-sales"

export type GoogleDay = { productId: string; variantId: string; title: string; country: string; date: string; spend: number; clicks: number; impressions: number; conversions: number }
export type ShopItem = { id: string; title: string; handle: string; status: string; tags: string[]; type: string; image: string | null; variants: number; price: number | null; published: string | null }

export type Win = { cost: number; clicks: number; views: number; units: number; sales: number } // store currency
export type WinKey = "p" | "d7" | "d14" | "d30" // p = the period picked on the page
export type Ranges = Record<WinKey, [from: string, to: string]>

export interface PerfRow extends Record<WinKey, Win> {
  key: string // the product id, or "t:<title>" for sales of a product that no longer exists in Shopify
  id: string | null
  title: string
  handle: string
  image: string | null
  status: string // active, draft, archived, unlisted, deleted (= not in Shopify any more)
  tags: string[]
  type: string
  published: string | null
  variants: number
  price: number | null // lowest price now
  countries: string[] // where Google showed it, from the offer id
  conversions: number // Google's own count in the period
  refunds: number // money back on the orders of the period; never taken off ROAS (owner, 22 Dec 2026)
  cogs: number | null // USAdrop's price per item, store currency; null = not quoted
  ber: number | null
  ber_from: "sales" | "price" | null // on what we got for it in the period, or on its price now when it didn't sell
}

const r2 = (n: number) => Math.round(n * 100) / 100
const empty = (): Win => ({ cost: 0, clicks: 0, views: 0, units: 0, sales: 0 })
const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ")
export const shift = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10)

/** Whole days only, like Adgain: 7, 14 and 30 days up to and including yesterday. Today is half a day, so it would pull ROAS down. */
export function ranges(from: string, to: string, today: string): Ranges {
  const y = shift(today, -1)
  return { p: [from, to], d7: [shift(y, -6), y], d14: [shift(y, -13), y], d30: [shift(y, -29), y] }
}
const KEYS: WinKey[] = ["p", "d7", "d14", "d30"]
const inRange = (d: string, [a, b]: [string, string]) => d >= a && d <= b

// shopify_ie_<product>_<variant>
export const countryOf = (offerId: string) => (offerId.match(/^shopify_([a-z]{2})_/i)?.[1] || "").toUpperCase()

/** Google + Shopify per key (product or variant) in every window. perEur = store currency per EUR (Windsor's spend is EUR). */
function windows(google: GoogleDay[], copy: OrderCopy, r: Ranges, perEur: number, gKey: (g: GoogleDay) => string, sKey: (product: number, variant: number) => string): Map<string, Record<WinKey, Win>> {
  const out = new Map<string, Record<WinKey, Win>>()
  const at = (k: string) => {
    let w = out.get(k)
    if (!w) out.set(k, (w = { p: empty(), d7: empty(), d14: empty(), d30: empty() }))
    return w
  }
  for (const g of google) for (const k of KEYS) {
    if (!inRange(g.date, r[k])) continue
    const w = at(gKey(g))[k]
    w.cost += g.spend * perEur; w.clicks += g.clicks; w.views += g.impressions
  }
  for (const [, day, items] of copy.orders) for (const k of KEYS) {
    if (!inRange(day, r[k])) continue
    for (const [p, qty, price, v, off] of items) {
      const w = at(sKey(p, v ?? -1))[k]
      w.units += qty; w.sales += price * qty - (copy.net ? off || 0 : 0) // after discount: what the customer paid
    }
  }
  out.forEach((w) => { for (const k of KEYS) { w[k].cost = r2(w[k].cost); w[k].sales = r2(w[k].sales) } })
  return out
}

/** Money refunded per product key, on the day of the order, like sales and like Adgain (31 Dec 2026). Before, it came from the
 *  refund log by refund date: that skipped refunds without items and had amounts that differ from Shopify. */
export function refundsOf(copy: OrderCopy, [from, to]: [string, string], keyOf: (id: string | null, title: string) => string): Map<string, number> {
  if (!copy.paid) throw new Error("Refunds are not read from Shopify yet") // never shown as 0
  const out = new Map<string, number>()
  for (const [, day, , back] of copy.orders) {
    if (day < from || day > to) continue
    for (const [p, amount] of back || []) {
      const k = keyOf(copy.products[p][1] || null, copy.products[p][0])
      out.set(k, (out.get(k) || 0) + amount)
    }
  }
  out.forEach((v, k) => out.set(k, r2(v)))
  return out
}

const keyer = (shop: ShopItem[]) => {
  const idByTitle = new Map<string, string | null>()
  for (const s of shop) idByTitle.set(norm(s.title), idByTitle.has(norm(s.title)) ? null : s.id) // two with one name: no guess
  return (id: string | null, title: string) => id || idByTitle.get(norm(title)) || `t:${title.trim()}`
}

export type BuildInput = {
  google: GoogleDay[]; copy: OrderCopy; shop: ShopItem[]; ranges: Ranges; perEur: number
  cogsOf: (id: string, handle: string) => number | null // USAdrop's price per item in store currency, null = not quoted
  be: (cogsRatio: number) => number | null // the dashboard's own break-even formula with this store's fees
}
export function buildRows(x: BuildInput): PerfRow[] {
  const byId = new Map(x.shop.map((s) => [s.id, s]))
  const keyOf = keyer(x.shop)
  const win = windows(x.google, x.copy, x.ranges, x.perEur, (g) => g.productId, (p) => keyOf(x.copy.products[p][1] || null, x.copy.products[p][0]))
  const refunds = refundsOf(x.copy, x.ranges.p, keyOf)
  const names = new Map<string, string>()
  for (const [title, id] of x.copy.products) names.set(keyOf(id || null, title), title)
  const seen = new Map<string, { countries: Set<string>; conversions: number }>()
  for (const g of x.google) {
    const s = seen.get(g.productId) || { countries: new Set<string>(), conversions: 0 }
    if (inRange(g.date, x.ranges.p)) { if (g.country) s.countries.add(g.country); s.conversions += g.conversions }
    seen.set(g.productId, s)
    if (!names.has(g.productId)) names.set(g.productId, g.title)
  }
  const keys = new Set<string>()
  x.shop.forEach((s) => { if (s.status !== "archived") keys.add(s.id) })
  win.forEach((w, k) => { if (KEYS.some((q) => w[q].cost || w[q].views || w[q].units)) keys.add(k) }) // archived or deleted: only with numbers
  refunds.forEach((_, k) => keys.add(k))
  return Array.from(keys).map((key) => {
    const s = byId.get(key)
    const w = win.get(key) || { p: empty(), d7: empty(), d14: empty(), d30: empty() }
    const id = s ? s.id : key.startsWith("t:") ? null : key
    const cogs = id ? x.cogsOf(id, s?.handle || "") : null
    const sold = w.p.units > 0 && w.p.sales > 0
    const each = sold ? w.p.sales / w.p.units : s?.price || 0
    const ber = cogs != null && each > 0 ? x.be(cogs / each) : null
    return {
      key, id, title: s?.title || names.get(key) || (id ? `Product ${id}` : key.slice(2)), handle: s?.handle || "", image: s?.image || null,
      status: s?.status || "deleted", tags: s?.tags || [], type: s?.type || "", published: s?.published || null, variants: s?.variants || 0, price: s?.price ?? null,
      countries: Array.from(seen.get(key)?.countries || []).sort(), conversions: r2(seen.get(key)?.conversions || 0),
      refunds: refunds.get(key) || 0, cogs: cogs == null ? null : r2(cogs), ber: ber == null ? null : r2(ber), ber_from: ber == null ? null : sold ? "sales" : "price", ...w,
    } as PerfRow
  }).sort((a, b) => b.p.cost - a.p.cost || b.p.sales - a.p.sales || a.title.localeCompare(b.title))
}

/** COGS of the whole store as a % of what customers paid, next to the same COGS on the shop price (owner, 2 Jan 2027: "go fix
 *  all"). The 28-32% rule looks at the shop price, and "Buy more" and codes take 10 to 20% off it. Both come from the order
 *  line itself: its price at that moment, and that price minus its discount. So they are always about the same items. */
export type CogsShare = { paid: number; shop: number; orders: number; of: number } // %, orders with an item that has a USAdrop price, all orders
export function cogsShare(x: BuildInput): CogsShare | null {
  if (!x.copy.net) return null // discounts not read yet: full prices would look like what was paid
  const handles = new Map(x.shop.map((s) => [s.id, s.handle])), keyOf = keyer(x.shop)
  const cost = x.copy.products.map(([title, id]) => { const k = keyOf(id || null, title); return k.startsWith("t:") ? null : x.cogsOf(k, handles.get(k) || "") })
  let cogs = 0, shop = 0, paid = 0, orders = 0, of = 0
  for (const [, day, items] of x.copy.orders) {
    if (!inRange(day, x.ranges.p) || !items.length) continue
    of++
    const priced = items.filter(([p]) => cost[p] != null)
    if (priced.length) orders++
    for (const [p, qty, price, , off] of priced) { cogs += cost[p]! * qty; shop += price * qty; paid += price * qty - (off || 0) }
  }
  return paid > 0 ? { paid: (cogs / paid) * 100, shop: (cogs / shop) * 100, orders, of } : null
}

export interface PerfVariant extends Record<WinKey, Win> { id: string; title: string; available: boolean | null } // null = no longer on the product
/** Every size / colour of one product. names = Shopify's own list of its variants. */
export function buildVariants(productId: string, google: GoogleDay[], copy: OrderCopy, names: { id: string; title: string; available: boolean }[], r: Ranges, perEur: number): PerfVariant[] {
  const mine: OrderCopy = { ...copy, orders: copy.orders.map(([id, day, items]) => [id, day, items.filter(([p]) => copy.products[p][1] === productId)]) }
  const vs = copy.variants || []
  const win = windows(google.filter((g) => g.productId === productId), mine, r, perEur, (g) => g.variantId, (_, v) => (v >= 0 ? vs[v][1] : "?"))
  const known = new Map(names.map((n) => [n.id, n]))
  const sold = new Map(vs.map(([title, id]) => [id, title]))
  const ids = Array.from(new Set([...names.map((n) => n.id), ...Array.from(win.keys())]))
  return ids.map((id) => ({
    id, title: known.get(id)?.title || sold.get(id) || (id === "?" ? "Size not known (deleted in Shopify)" : `Variant ${id}`), available: known.get(id)?.available ?? null,
    ...(win.get(id) || { p: empty(), d7: empty(), d14: empty(), d30: empty() }),
  })).sort((a, b) => b.p.cost - a.p.cost || b.p.sales - a.p.sales)
}

// ---- What the page works out from the rows ----
const div = (a: number, b: number): number | null => (b > 0 ? a / b : null)
export const roas = (w: Win) => div(w.sales, w.cost) // sales ÷ ad spend, never minus refunds
export type Tone = "green" | "amber" | "red" | "grey"
/** Green = at or above our BER, orange = between 1 and BER, red = under 1 (sales are less than the ad spend), as on Insights. */
export const roasTone = (r: number | null, ber: number | null): Tone => (r == null ? "grey" : r < 1 ? "red" : ber == null ? "grey" : r >= ber ? "green" : "amber")

export type Col = { key: string; label: string; title: string; kind: "money" | "int" | "pct" | "roas" | "num" | "date" | "text"; get: (r: PerfRow) => number | string | null; off?: boolean }
const W: [WinKey, string][] = [["d7", "7D"], ["d14", "14D"], ["d30", "30D"]]
export const COLS: Col[] = [
  { key: "title", label: "Product", title: "Name in Shopify", kind: "text", get: (r) => r.title },
  { key: "status", label: "Status", title: "Status in Shopify", kind: "text", get: (r) => r.status },
  { key: "variants", label: "Variants", title: "Sizes and colours. Click the number to see each one", kind: "int", get: (r) => r.variants },
  { key: "cost", label: "Cost", title: "Google Ads spend in the period", kind: "money", get: (r) => r.p.cost },
  { key: "cv", label: "CV", title: "Conversion value: Shopify sales in the period, after discounts, before refunds", kind: "money", get: (r) => r.p.sales },
  { key: "qty", label: "Qty.", title: "Items sold on Shopify in the period", kind: "int", get: (r) => r.p.units },
  { key: "refunds", label: "Refunds", title: "Money really refunded in Shopify, on the day of the order. Not taken off ROAS. A cancelled order is in neither sales nor refunds", kind: "money", get: (r) => r.refunds },
  { key: "clicks", label: "Clicks", title: "Google clicks in the period", kind: "int", get: (r) => r.p.clicks },
  { key: "ctr", label: "CTR", title: "Clicks ÷ views", kind: "pct", get: (r) => { const c = div(r.p.clicks, r.p.views); return c == null ? null : c * 100 } },
  { key: "cpc", label: "CPC", title: "Cost ÷ clicks", kind: "money", get: (r) => div(r.p.cost, r.p.clicks) },
  { key: "cpa", label: "CPA", title: "Cost ÷ items sold", kind: "money", get: (r) => div(r.p.cost, r.p.units), off: true },
  { key: "roas", label: "ROAS", title: "Sales ÷ ad spend in the period. Refunds are not taken off", kind: "roas", get: (r) => roas(r.p) },
  { key: "ber", label: "BER", title: "Our break-even ROAS: under it the product loses money. From USAdrop's price, the transaction fee and the media buyer fee", kind: "num", get: (r) => r.ber },
  { key: "trend", label: "Trend", title: "ROAS over 30, 14 and 7 days. Sorts on 7 days minus 30 days", kind: "text", get: (r) => { const a = roas(r.d7), b = roas(r.d30); return a == null || b == null ? null : a - b } },
  ...W.flatMap(([w, t]): Col[] => [
    { key: `roas_${w}`, label: `ROAS ${t}`, title: `Sales ÷ ad spend, last ${parseInt(t)} whole days`, kind: "roas", get: (r) => roas(r[w]) },
    { key: `cost_${w}`, label: `Cost ${t}`, title: `Google Ads spend, last ${parseInt(t)} whole days`, kind: "money", get: (r) => r[w].cost },
    { key: `cv_${w}`, label: `CV ${t}`, title: `Shopify sales, last ${parseInt(t)} whole days`, kind: "money", get: (r) => r[w].sales },
    { key: `views_${w}`, label: `Views ${t}`, title: `Times Google showed it, last ${parseInt(t)} whole days`, kind: "int", get: (r) => r[w].views },
    { key: `qty_${w}`, label: `Qty. ${t}`, title: `Items sold, last ${parseInt(t)} whole days`, kind: "int", get: (r) => r[w].units, off: true },
  ]),
  { key: "views", label: "Views", title: "Times Google showed it in the period", kind: "int", get: (r) => r.p.views, off: true },
  { key: "gconv", label: "Google conv.", title: "Google's own count of conversions in the period", kind: "num", get: (r) => r.conversions, off: true },
  { key: "price", label: "Price", title: "Lowest price in Shopify now", kind: "money", get: (r) => r.price, off: true },
  { key: "cogs", label: "COGS", title: "USAdrop's price per item, in the store's currency", kind: "money", get: (r) => r.cogs, off: true },
  { key: "published", label: "Published", title: "Live since", kind: "date", get: (r) => r.published, off: true },
  { key: "tags", label: "Tags", title: "Tags in Shopify", kind: "text", get: (r) => r.tags.join(", "), off: true },
]
export const COL = Object.fromEntries(COLS.map((c) => [c.key, c])) as Record<string, Col>
export const FILTER_COLS = COLS.filter((c) => c.kind !== "text" && c.kind !== "date")

export type Rule = { col: string; op: "min" | "max"; value: number }
export type Filters = { status: string; country: string; ber: "all" | "above" | "under" | "none"; rules: Rule[] }
export const NO_FILTERS: Filters = { status: "all", country: "all", ber: "all", rules: [] }
export type Preset = { name: string; filters: Filters }

export function passes(r: PerfRow, f: Filters, q: string): boolean {
  if (f.status !== "all" && r.status !== f.status) return false
  if (f.country !== "all" && !r.countries.includes(f.country)) return false
  const x = roas(r.p)
  if (f.ber === "none" && r.ber != null) return false
  if ((f.ber === "above" || f.ber === "under") && (x == null || r.ber == null || (f.ber === "above") !== (x >= r.ber))) return false
  for (const u of f.rules) {
    const v = COL[u.col]?.get(r)
    if (typeof v !== "number" || (u.op === "min" ? v < u.value : v > u.value)) return false // no number = no match, never a guess
  }
  const s = q.trim().toLowerCase()
  return !s || r.title.toLowerCase().includes(s) || (r.id || "").includes(s) || r.handle.includes(s) || r.tags.some((t) => t.toLowerCase().includes(s))
}

/** Sorted on one column; products without that number always last. */
export function sorted(rows: PerfRow[], col: string, desc: boolean): PerfRow[] {
  const get = COL[col]?.get || COL.cost.get
  return [...rows].sort((a, b) => {
    const x = get(a), y = get(b)
    if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1
    const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))
    return desc ? -d : d
  })
}

export type Totals = { products: number; cost: number; units: number; sales: number; refunds: number; cpa: number | null; roas: number | null; ber: number | null; ber_missing: number }
/** The number boxes, over the filtered products. BER = every sold product with a USAdrop price together, as the store BER elsewhere. */
export function totals(rows: PerfRow[], be: (cogsRatio: number) => number | null): Totals {
  const t = { cost: 0, units: 0, sales: 0, refunds: 0, cogs: 0, cogsSales: 0, missing: 0 }
  for (const r of rows) {
    t.cost += r.p.cost; t.units += r.p.units; t.sales += r.p.sales; t.refunds += r.refunds
    if (r.p.units > 0 && r.p.sales > 0) { if (r.cogs == null) t.missing++; else { t.cogs += r.cogs * r.p.units; t.cogsSales += r.p.sales } }
  }
  return { products: rows.length, cost: r2(t.cost), units: t.units, sales: r2(t.sales), refunds: r2(t.refunds), cpa: div(t.cost, t.units), roas: div(t.sales, t.cost), ber: t.cogsSales > 0 ? be(t.cogs / t.cogsSales) : null, ber_missing: t.missing }
}

/** Ready-made filters. The review list is the Drafting SOP's own: 30-day spend at the threshold or more, 30-day ROAS 2.2 or less. */
export const readyPresets = (threshold: number): Preset[] => [
  { name: "Review list (Drafting SOP)", filters: { ...NO_FILTERS, status: "active", rules: [{ col: "cost_d30", op: "min", value: threshold }, { col: "roas_d30", op: "max", value: 2.2 }] } },
  { name: "Spend but no sales, 30 days", filters: { ...NO_FILTERS, status: "active", rules: [{ col: "cost_d30", op: "min", value: threshold }, { col: "qty_d30", op: "max", value: 0 }] } },
  { name: "Under our BER", filters: { ...NO_FILTERS, status: "active", ber: "under" } },
  { name: "Above our BER", filters: { ...NO_FILTERS, status: "active", ber: "above" } },
]

/** A saved preset from the browser, cleaned: unknown columns, texts and numbers never reach the database. */
export function cleanPreset(x: unknown): Preset | null {
  const p = x as Partial<Preset> | null
  const name = String(p?.name || "").trim().slice(0, 60)
  const f = p?.filters
  if (!name || !f) return null
  const rules = (Array.isArray(f.rules) ? f.rules : []).filter((r) => r && COL[r.col] && (r.op === "min" || r.op === "max") && Number.isFinite(Number(r.value))).slice(0, 20)
  return { name, filters: {
    status: String(f.status || "all").slice(0, 20), country: String(f.country || "all").slice(0, 5), ber: (["above", "under", "none"] as const).find((b) => b === f.ber) || "all",
    rules: rules.map((r) => ({ col: r.col, op: r.op, value: Number(r.value) })),
  } }
}

/** The rows on screen as a CSV file: the columns shown, plus the product id. A text that starts like a formula gets a ' so a sheet doesn't run it. */
export function toCsv(rows: PerfRow[], cols: Col[], currency: string): string {
  const cell = (v: string) => { const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  const list = cols.filter((c) => c.key !== "trend")
  const head = ["Product ID", ...list.map((c) => (c.kind === "money" ? `${c.label} (${currency})` : c.kind === "pct" ? `${c.label} %` : c.label))]
  const line = (r: PerfRow) => [r.id || "", ...list.map((c) => { const v = c.get(r); return v == null ? "" : typeof v === "number" ? String(r2(v)) : cell(v) })]
  return "\ufeff" + [head.map(cell), ...rows.map(line)].map((l) => l.join(",")).join("\r\n")
}
