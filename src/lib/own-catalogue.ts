// Reads one store's own products page by page (products.json, 250 a page). complete = the last page was really reached:
// a page that failed, the time running out or the page limit is NOT the end of the list, and a half list must never
// replace the whole one (audit, 22 Dec 2026: products we already sell came back as new ideas for a day).
export const PAGE_SIZE = 250
export async function readCatalogue<P>(
  getPage: (page: number) => Promise<P[] | null>, // null = the page couldn't be read
  mayGoOn: (page: number) => boolean = () => true, // false = no time left for this page
  maxPages = 40,
): Promise<{ products: P[]; complete: boolean }> {
  const products: P[] = []
  for (let page = 1; page <= maxPages; page++) {
    if (!mayGoOn(page)) return { products, complete: false }
    const rows = await getPage(page)
    if (!rows) return { products, complete: false }
    for (const p of rows) products.push(p)
    // An empty first page is no proof that a store sells nothing
    if (rows.length < PAGE_SIZE) return { products, complete: products.length > 0 }
  }
  return { products, complete: false }
}

export const OWN_MAX_AGE_MS = 20 * 3600 * 1000
// Once a day per store: a store whose read failed is tried again in the next round, also when the others are fresh
export const ownIsDue = (scannedAt: string | null | undefined, now: number): boolean =>
  !scannedAt || now - Date.parse(scannedAt) > OWN_MAX_AGE_MS
