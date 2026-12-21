// Insights: our own version of Adgain's Insights page (owner, 21 Dec 2026: "also make a own version of it"). Google's
// numbers per size / colour (Windsor) next to Shopify's sales of that size / colour (the saved order copy). Pure: no
// database here, so tests can load it (tests/insights.test.mjs). Reading is in insights-server.ts.

// Drafting SOP (Ascend): a size or colour with €30 or more ad spend since live and ROAS since live under 0.7 is taken
// out on its own; the rest of the product stays live.
export const SIZE_OUT_SPEND_EUR = 30
export const SIZE_OUT_ROAS = 0.7

export type GoogleVariant = { productId: string; variantId: string; title: string; spend: number; clicks: number; conversions: number; conversionValue: number }
export type ShopVariant = { qty: number; revenue: number; productId: string; title: string; variant: string }

export interface InsightVariant {
  product_id: string
  variant_id: string
  variant: string // "M / Black"
  product: string // Shopify title, else Google's
  spend: number // store currency
  spend_eur: number // Windsor's own EUR, for the SOP's €30
  clicks: number
  conversions: number // Google's count
  conv_value: number // Google's conversion value, ad-account money like spend_eur
  google_roas: number | null // Google's conversion value ÷ spend (same ad-account money, so no exchange rate)
  units: number | null // null = Shopify sizes not read yet
  sales: number | null // store currency
  roas: number | null // Shopify sales ÷ spend
}

const r2 = (n: number) => Math.round(n * 100) / 100

// "Men's Coat / M / Black" → "M / Black" (Google's title carries the variant after the product name)
export function variantFromGoogleTitle(title: string, product: string): string {
  const t = title.trim()
  if (product && t.toLowerCase().startsWith(product.toLowerCase())) return t.slice(product.length).replace(/^\s*\/\s*/, "").trim()
  const i = t.indexOf(" / ")
  return i >= 0 ? t.slice(i + 3).trim() : ""
}

/** One row per variant that had ad spend or sales. perEur = store currency per EUR (1 for EUR stores). shop = null:
 *  the saved order copy has no sizes yet, so units, sales and ROAS stay empty (never a guess). */
export function joinVariants(google: GoogleVariant[], shop: Map<string, ShopVariant> | null, perEur: number): InsightVariant[] {
  const out = new Map<string, InsightVariant>()
  for (const g of google) {
    const s = shop?.get(g.variantId)
    const product = s?.title || g.title.split(" / ")[0].trim()
    out.set(g.variantId, {
      product_id: g.productId, variant_id: g.variantId, product,
      variant: s?.variant || variantFromGoogleTitle(g.title, product) || `variant ${g.variantId}`,
      spend: r2(g.spend * perEur), spend_eur: r2(g.spend), clicks: g.clicks, conversions: r2(g.conversions), conv_value: r2(g.conversionValue),
      google_roas: g.spend > 0 ? r2(g.conversionValue / g.spend) : null,
      units: shop ? s?.qty ?? 0 : null, sales: shop ? r2(s?.revenue ?? 0) : null, roas: null,
    })
  }
  if (shop) {
    for (const [vid, s] of Array.from(shop.entries())) {
      if (out.has(vid) || !s.productId) continue
      out.set(vid, { product_id: s.productId, variant_id: vid, product: s.title, variant: s.variant || `variant ${vid}`, spend: 0, spend_eur: 0, clicks: 0, conversions: 0, conv_value: 0, google_roas: null, units: s.qty, sales: r2(s.revenue), roas: null })
    }
  }
  const rows = Array.from(out.values())
  for (const v of rows) v.roas = v.sales != null && v.spend > 0 ? r2(v.sales / v.spend) : null
  return rows.sort((a, b) => b.spend - a.spend || (b.sales ?? 0) - (a.sales ?? 0))
}

/** The SOP's size check on since-live numbers: €30+ spend and ROAS under 0.7 (no sales = ROAS 0). Needs Shopify sizes. */
export const sizeOut = (v: InsightVariant) => v.sales != null && v.spend_eur >= SIZE_OUT_SPEND_EUR && (v.roas ?? 0) < SIZE_OUT_ROAS

// A product with sizes to take out, as Product Actions shows it (/api/insights?view=sizes)
export interface SizeOutInput {
  store: string
  product_id: string
  title: string
  variants: { id: string; title: string; spend_eur: number; roas: number }[]
  all: boolean // these are every variant still on sale: taking them out drafts the product
  from: string // "since live" = the dashboard's first day of numbers
  spend_min_eur: number // SIZE_OUT_SPEND_EUR
  roas_under: number // SIZE_OUT_ROAS
}
