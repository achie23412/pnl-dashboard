// The live products of each Google store (used by Product Actions, GMC checks and the hourly size check)
// Live = published to the Online Store; read from each store's public products feed (no API key needed).
export const GOOGLE_STORES: Record<string, string> = {
  "Walsh & Farley": "walshandfarley.com",
  "Carter & Collins": "carterandcollins.com",
  "Susan & Allen": "susanandallen.com",
  "Helen Downey": "maeveandshelby.com",
}

export type RawProduct = {
  id: number
  title: string
  handle: string
  body_html: string | null
  product_type: string
  tags?: string[] | string
  published_at: string
  created_at?: string
  images: { src: string }[]
  variants: { price: string; compare_at_price: string | null; available: boolean }[]
  options?: { name: string; values: string[] }[]
}

export async function fetchStore(store: string, domain: string): Promise<{ products: RawProduct[]; error?: string; readAt?: string }> {
  const products: RawProduct[] = []
  let readAt: string | undefined
  try {
    for (let page = 1; page <= 40; page++) {
      const res = await fetch(`https://${domain}/products.json?limit=250&page=${page}`, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; pnl-dashboard)" },
        // Never from the saved copy (19 Dec 2026): Vercel can't save a page over 2 MB, so once a store's second page grew past
        // that, the last small copy was served for days (S&A from 17 Dec: 35 products missing, old prices)
        cache: "no-store",
      })
      if (!res.ok) return { products, error: `${store}: feed returned ${res.status}` }
      // When Shopify really sent this page (a cached copy keeps Shopify's own Date header): a fix applied after this
      // time is not in these numbers yet, so Product Actions doesn't offer it again (owner, 15 Dec 2026)
      const d = Date.parse(res.headers.get("date") || "")
      if (isFinite(d) && (!readAt || new Date(d).toISOString() < readAt)) readAt = new Date(d).toISOString()
      const batch: RawProduct[] = (await res.json()).products || []
      products.push(...batch)
      if (batch.length < 250) break
    }
    return { products, readAt }
  } catch (e) {
    return { products, readAt, error: `${store}: ${e instanceof Error ? e.message : String(e)}` }
  }
}
