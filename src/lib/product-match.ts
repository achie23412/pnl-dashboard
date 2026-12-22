// Which price changes, Price Ladders and bestseller copies belong to which product. Renaming a product (GMC SEO title) hid
// all three, so it could get a second price change in the same week or a second ladder (audit, 22 Dec 2026). The Shopify
// product id decides; names only count when one of the two has no id. Pure, tests/product-match.test.mjs; the reads are in
// product-match-server.ts.

export const normName = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
// The name before a GMC SEO tail: "Men's Cowboy Boots – Pointed Toe" → "men s cowboy boots"
const shortOf = (t: string) => normName(t.split(/\s[–—-]\s/)[0])

export interface Who { store: string; name: string; ids: string[] }

export function sameProduct(a: Who, b: Who): boolean {
  if (a.store !== b.store) return false
  if (a.ids.length && b.ids.length) return a.ids.some((id) => b.ids.includes(id))
  const x = normName(a.name), y = normName(b.name)
  if (!x || !y) return false
  // "Shirt" became "Shirt – Long Sleeve". "Boots – Suede" and "Boots – Leather" are two products, never one
  return x === y || x === shortOf(b.name) || y === shortOf(a.name)
}

// The product ids behind a saved name. logged = the products the feed log has under it (now or before a rename); now = the
// products called this today
export interface NameIds { logged: string[]; now: string[] }
export type IdsOf = (store: string, name: string) => NameIds
type NameRow = { store: string; name: string | null | undefined; id: string }
export function nameIndex(logged: NameRow[], now: NameRow[]): IdsOf {
  const group = (rows: NameRow[]) => {
    const m = new Map<string, Set<string>>()
    for (const r of rows) {
      const k = `${r.store}|${normName(r.name || "")}`
      if (!m.has(k)) m.set(k, new Set())
      m.get(k)!.add(String(r.id))
    }
    return m
  }
  const a = group(logged), b = group(now)
  return (store, name) => {
    const k = `${store}|${normName(name)}`
    return { logged: Array.from(a.get(k) || []), now: Array.from(b.get(k) || []) }
  }
}
export const allIds = (n: NameIds) => Array.from(new Set([...n.logged, ...n.now]))

// Same prices before and after (e.g. a size taken off, a compare-at fix) = not a price change. Values are one price or
// the hourly check's sorted list of every variant's price ("59.95,59.95,64.95"), cut at 500 characters in the feed log.
export function samePrices(a: string | null | undefined, b: string | null | undefined): boolean {
  const set = (v: string) => {
    const list = v.slice(0, 500).split(",")
    if (v.length >= 500 && list.length > 1) list.pop() // the last price can be cut in half
    return Array.from(new Set(list.map((x) => Number(x).toFixed(2)))).sort().join(",")
  }
  return a != null && b != null && set(String(a)) === set(String(b))
}

// Feed watch: is a change found in Shopify in the feed log already? A second price on a later day is a new change, though
// the same product had one the evening before (audit, 22 Dec 2026: it wasn't counted, and the 7 days didn't start again).
// Prices are compared as a set: the dashboard logs one price, the hourly check every variant's. day = its feed day
type Logged = { product_id: string; kind: string; new_value: string | null }
export const inFeedLog = (f: Logged, logged: (Logged & { day: string })[], today: string) =>
  logged.some((r) => r.product_id === f.product_id && r.kind === f.kind && (f.kind !== "price" || r.day === today || samePrices(r.new_value, f.new_value)))

// from: the feed log, or the saved prices (price_changes)
export interface PriceMove extends Who { from: "feed" | "prices"; at: string; old_value: string | null; new_value: string | null }

// A variant or compare-at alignment that keeps the (first) price isn't a price change
const first = (v: string | null) => (v == null ? null : String(v).split(",")[0].trim())
const moved = (c: PriceMove) => !(c.old_value != null && first(c.old_value) === first(c.new_value))

// The product's newest real price change in the list
export function lastMove(moves: PriceMove[], p: Who): PriceMove | null {
  let last: PriceMove | null = null
  for (const c of moves) if ((!last || Date.parse(c.at) > Date.parse(last.at)) && moved(c) && sameProduct(c, p)) last = c
  return last
}

// May this product get a new price now? "wait" = its price changed in the last 7 days. "repeat" = that change was to this
// same price: finishing or trying again a change that is already (partly) in Shopify, not a second one.
export const WAIT_DAYS = 7
export function priceWait(moves: PriceMove[], p: Who, newPrice: number, now = Date.now()): { state: "free" } | { state: "wait" | "repeat"; at: string } {
  const last = lastMove(moves, p)
  if (!last || now - Date.parse(last.at) >= WAIT_DAYS * 86400000) return { state: "free" }
  return { state: samePrices(last.new_value, newPrice.toFixed(2)) ? "repeat" : "wait", at: last.at }
}

// This new price is already saved (the first try of the same change did it): not saved, and no ladder started, a second time
export const alreadySaved = (moves: PriceMove[], p: Who, newPrice: number) =>
  moves.some((c) => c.from === "prices" && samePrices(c.new_value, newPrice.toFixed(2)) && sameProduct(c, p))

// The live product behind a saved name: by product id when exactly one of the ids is live, else by its name
export function liveOf<L extends { id?: string }>(live: Map<string, L> | undefined, ids: string[], name: string): L | undefined {
  if (!live) return undefined
  const byId = new Map<string, L>()
  if (ids.length) for (const x of Array.from(live.values())) if (x.id && ids.includes(x.id)) byId.set(x.id, x)
  return byId.size === 1 ? Array.from(byId.values())[0] : live.get(normName(name))
}

// A bestseller copy must cost clearly more than the original costs today, else it is a double listing for nothing
export const copyAddsMargin = (copyPrice: number, livePrice: number) => copyPrice > livePrice * 1.05

// A list for a "column in (...)" filter: product names can have commas, brackets and quotes in them
export const inList = (values: string[]) => `(${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")})`
