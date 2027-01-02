// What USAdrop still has to quote, in the order to quote it (no imports: also loaded by the tests and the page).
// Owner, 24 Dec 2026, asked how USAdrop's daily Excel should be divided: "ALL PRODUCTS NEED TO BE REDONE" = every live
// product without a USAdrop price first (most sales, then most ad spend), then the new listings. Replaces "first the new
// listings have prio" (17 Dec 2026): more new listings came in per day than USAdrop quotes, so live products never got
// their turn. USAdrop quotes on Ready for Quotation and in its Excel; not one row of their Google Sheet was ever filled in.
//
// A product that was live and is a draft again isn't asked: withoutDrafted (lib/drafted-quotes.ts) takes its question out of
// `items` before they come here (owner, 2 Jan 2027).
//
// The menu's number is the same count (31 Dec 2026): from the small list liveQuoteRows saves after each good read, because
// the menu can't read four stores every 5 minutes.
type LiveRow = { status: string; rank: number; listing_quote?: string | null }
type Listing = { id: string; status: string }
export type ToQuote<L, N> = { live: { row: L; listing: N | null }[]; fresh: N[] }

export function toQuote<L extends LiveRow, N extends Listing>(rows: L[], items: N[]): ToQuote<L, N> {
  const waiting = new Map(items.filter((i) => i.status === "waiting").map((i) => [i.id, i]))
  // A live product whose own listing still waits for a quote is asked once, under that listing's link: its quote then
  // becomes the live product's USAdrop price (quoteCogsForListings). Two live products from one listing = one row.
  const used = new Set<string>()
  const live: ToQuote<L, N>["live"] = []
  for (const row of rows.filter((r) => r.status === "needs_quote").sort((a, b) => a.rank - b.rank)) {
    const listing = (row.listing_quote && waiting.get(row.listing_quote)) || null
    if (listing) { if (used.has(listing.id)) continue; used.add(listing.id) }
    live.push({ row, listing })
  }
  // Not the listings whose live product is already in the first part, or already has a USAdrop price
  const onSale = new Set(rows.map((r) => r.listing_quote).filter(Boolean))
  return { live, fresh: items.filter((i) => i.status === "waiting" && !onSale.has(i.id)) }
}

// Of the live products only what the count needs: the ones without a price, and the ones whose listing still has a quote
export type SavedLive = LiveRow & { store: string; id: string }
export const savedLive = (rows: SavedLive[]): SavedLive[] =>
  rows.filter((r) => r.status === "needs_quote" || r.listing_quote).map((r) => ({ store: r.store, id: r.id, status: r.status, rank: r.rank, listing_quote: r.listing_quote ?? null }))

// No saved list yet = only the new listings that wait, as the menu counted before
export function toQuoteCount(saved: SavedLive[] | null, items: Listing[]): number {
  if (!saved) return items.filter((i) => i.status === "waiting").length
  // Its listing was answered after the list was saved: that quote is the live product's price too
  const answered = new Set(items.filter((i) => i.status !== "waiting").map((i) => i.id))
  const q = toQuote(saved.filter((r) => !r.listing_quote || !answered.has(r.listing_quote)), items)
  return q.live.length + q.fresh.length
}
