// A competitor's real bestsellers (what PPSpy shows), in the store's own best-selling order. Owner, 22 Dec 2026: "look at
// their exact bestsellers". One request per store to Shopify's public store API, with the product details in it.
// Before, only a collection called "best-sellers" was read, which a store fills by hand. Tested on 60 strong stores that
// day: 12 have such a collection, this works for 56, and where both could be compared the first 10 matched the store's
// own "Best selling" page in 35 of 51 (the rest: products the page hides, and checkout extras).
import type { ScanProduct } from "@/lib/opportunity-ingest"

const QUERY = `{products(first:45,sortKey:BEST_SELLING){nodes{id handle title productType vendor tags publishedAt onlineStoreUrl isGiftCard featuredImage{url} priceRange{minVariantPrice{amount}} compareAtPriceRange{maxVariantPrice{amount}}}}}`
type Node = {
  id: string; handle: string; title: string; productType: string | null; vendor: string | null; tags: string[] | null; publishedAt: string | null
  onlineStoreUrl: string | null; isGiftCard: boolean; featuredImage: { url: string } | null
  priceRange: { minVariantPrice: { amount: string } } | null; compareAtPriceRange: { maxVariantPrice: { amount: string } } | null
}

// Extras a store sells at checkout: they top the list without being a product
const EXTRA = /\b(shipping|package|delivery|order|parcel|size|guarantee|purchase)[ -]*(guarantee[ -]*)?(protection|insurance)\b|\binsurance\b|\bprotection$|gift[ -]?card|geschenkkarte|\bswatch(es)?\b|fabric[ -]sample|(free|random|mystery)[ -](gift|box)|worry[ -]free[ -]purchase|\boption[ -]set\b/i

// The products of one answer with their place, extras left out (they don't take a place)
export function rankedProducts(nodes: Node[], max = 30): ScanProduct[] {
  const num = (x: string | null | undefined) => (Number(x) > 0 ? Number(x) : null)
  return nodes
    .filter((n) => n.onlineStoreUrl && !n.isGiftCard && !EXTRA.test(n.title) && !EXTRA.test(n.handle))
    .slice(0, max)
    .map((n, i) => ({
      id: n.id.split("/").pop()!, handle: n.handle, title: n.title, image: n.featuredImage?.url || null, product_type: n.productType || null,
      vendor: n.vendor || null, tags: n.tags || [], price: num(n.priceRange?.minVariantPrice.amount),
      compare_at_price: num(n.compareAtPriceRange?.maxVariantPrice.amount), published_at: n.publishedAt, bestseller_rank: i + 1,
    }))
}

// Since when every scan reads this order. A place saved before it came from a hand-filled collection: a strong store not
// read since then is read again, whatever the day's scan already did. On 22 Dec 2026 the 06:30 scan had still run the old
// way, so the full scan of 16:55 skipped those stores, the ideas could not be rebuilt and the page said "scanning" for an hour.
export const REAL_ORDER_SINCE = "2026-12-22T15:00:00Z"

// null = not readable now: the store gets no places, never a guess
export async function readBestsellers(host: string): Promise<ScanProduct[] | null> {
  try {
    const res = await fetch(`https://${host}/api/2026-10/graphql.json`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: QUERY }), cache: "no-store", signal: AbortSignal.timeout(8000) })
    const nodes = res.ok ? ((await res.json()) as { data?: { products?: { nodes?: Node[] } } }).data?.products?.nodes : null
    const list = nodes ? rankedProducts(nodes) : []
    return list.length ? list : null
  } catch {
    return null
  }
}
