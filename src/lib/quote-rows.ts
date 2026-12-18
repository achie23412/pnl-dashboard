// Which products go into USAdrop's quote sheet as new rows (owner + Kevin, 18 Dec 2026: list the same product in
// several stores and quote it once; Kevin: "Quote + list", USAdrop does about 10 new quotes a day).
// One row per product: its first country is the ship-to country, and USAdrop fills the other countries' price
// columns (US / UK / IRL / AUS) on that same row. A row for another country is added only when USAdrop answered every
// row of the product without a price for that country (also "not in stock": that country gets its own answer).
// Pure (no imports): tests/quote-rows.test.mjs loads this file directly.

export type QuoteSheetRow = { link: string; country: string; price: string; note: string; prices?: Partial<Record<string, string>> }
export type QuoteWant = { link: string; country: string }

const norm = (u: string) => u.trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "")
const cc = (c: string) => (c.toUpperCase() === "GB" ? "UK" : c.toUpperCase())

export function quoteRowsToAdd(rows: QuoteSheetRow[], want: QuoteWant[]): QuoteWant[] {
  const byLink = new Map<string, QuoteSheetRow[]>()
  for (const r of rows) {
    const k = norm(r.link)
    const l = byLink.get(k)
    if (l) l.push(r)
    else byLink.set(k, [r])
  }
  const answered = (r: QuoteSheetRow) => !!(r.price.trim() || r.note.trim() || Object.values(r.prices || {}).some((v) => String(v || "").trim()))
  const priceFor = (r: QuoteSheetRow, c: string) => (cc(r.country) === c ? !!r.price.trim() : !!String(r.prices?.[c] || "").trim())
  const adding = new Set<string>() // products getting a row in this call: one row each
  const out: QuoteWant[] = []
  for (const w of want) {
    const k = norm(w.link)
    const c = cc(w.country)
    const rs = byLink.get(k) || []
    if (rs.some((r) => cc(r.country) === c)) continue // this product and country are in already
    if (adding.has(k)) continue // a row for this product is being added now: USAdrop fills this country on it
    if (rs.length) {
      if (rs.some((r) => !answered(r))) continue // not answered yet: this country's column goes on that row
      if (rs.some((r) => priceFor(r, c))) continue // answered with a price for this country already
    }
    adding.add(k)
    out.push({ link: w.link, country: c })
  }
  return out
}
