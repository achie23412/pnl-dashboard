import { SIZE_OPTION, SIZE_ORDER, sortSizes, standardSize } from "@/lib/size-format"
// Kopy-style product import: copy a product from a public Shopify product feed
// (/products/<handle>.json) into one of our stores via the Admin API.
// Always created as DRAFT. Never published here.
import { cappedCompareAt } from "@/lib/sale-cap"
export type LaunchPrice = { price: number; compareAt: number | null }
import { SHOPIFY_STORES, storeLabel } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { draftType } from "@/lib/product-type"
import { GENDER_TAG, CATEGORY_TAG } from "@/lib/collection-pick"

const API = "2024-10"

export interface SourceProduct {
  id?: number | string
  title: string
  handle: string
  body_html?: string | null
  product_type?: string | null
  tags?: string | string[] | null
  options?: { name: string; values: string[] }[]
  variants?: {
    id?: number
    image_id?: number | null
    title?: string
    price?: string | number | null
    compare_at_price?: string | number | null
    sku?: string | null
    option1?: string | null
    option2?: string | null
    option3?: string | null
    grams?: number | null
  }[]
  images?: { src: string; id?: number; variant_ids?: number[] }[]
}

export type PriceRule =
  | { type: "keep" }
  | { type: "multiply"; value: number }
  | { type: "add"; value: number }
  | { type: "fixed"; value: number }

export function applyPriceRule(price: number, rule: PriceRule): number {
  let p = price
  if (rule.type === "multiply") p = price * rule.value
  else if (rule.type === "add") p = price + rule.value
  else if (rule.type === "fixed") p = rule.value
  return Math.max(0, Math.round(p * 100) / 100)
}

export function handleFromUrl(url: string): string | null {
  try {
    const u = new URL(url)
    const parts = u.pathname.split("/").filter(Boolean)
    const i = parts.indexOf("products")
    if (i < 0 || !parts[i + 1]) return null
    return parts[i + 1].replace(/\.json$/, "").replace(/\.js$/, "")
  } catch {
    return null
  }
}

export function adminUrl(store: string, productId: string | number): string | null {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) return null
  return `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/products/${productId}`
}

// Build the Admin API payload. Vendor is our store (never the competitor's brand).
// launch: one price and one compare-at for every variant (owner, 15 Dec 2026: new products go in right in one go)
export function buildShopifyPayload(src: SourceProduct, store: string, rule: PriceRule, extraTags: string[], launch?: LaunchPrice | null, sizeMap?: Record<string, string> | null) {
  const srcTags = Array.isArray(src.tags) ? src.tags : (src.tags || "").split(",").map((t) => t.trim()).filter(Boolean)
  // One size format per store (owner, 15 Dec 2026): plain letters S, M, L, XL, 2XL… on the size option (XXL → 2XL,
  // "8/10 (S)" → S, "S(4-6)" → S), in the standard order. Skipped when two sizes would get the same name.
  const sizeIdx = (src.options || []).findIndex((o) => SIZE_OPTION.test(o.name || ""))
  const srcSizes = sizeIdx >= 0 ? src.options![sizeIdx].values || [] : []
  const okSizes = new Set(srcSizes.map(standardSize)).size === srcSizes.length
  // sizeMap: shoes and other numbers in the store's own country, US 7 → UK 5 (source-sizes.ts, owner 19 Dec 2026)
  const fix = (v: string) => (sizeMap ? sizeMap[v] || v : okSizes ? standardSize(v) : v)
  const sz = (v: string | null | undefined, i: number) => (v != null && i === sizeIdx ? fix(v) : v ?? undefined)
  const options = (src.options || []).filter((o) => o.name && o.name !== "Title").map((o) => ({ name: o.name, values: SIZE_OPTION.test(o.name) ? (okSizes ? sortSizes(o.values.map(fix)) : o.values) : o.values }))
  const rank = (v: NonNullable<SourceProduct["variants"]>[number]) => { const x = sizeIdx >= 0 ? sz([v.option1, v.option2, v.option3][sizeIdx], sizeIdx) : undefined; const i = x ? SIZE_ORDER.indexOf(x) : -1; return i < 0 ? 99 : i }
  const srcVariants = okSizes && sizeIdx >= 0 ? [...(src.variants || [])].sort((a, b) => rank(a) - rank(b)) : src.variants || []
  const variants = srcVariants.map((v) => {
    const price = launch ? launch.price : applyPriceRule(Number(v.price) || 0, rule)
    const cmp = launch ? launch.compareAt : v.compare_at_price != null && Number(v.compare_at_price) > 0 ? applyPriceRule(Number(v.compare_at_price), rule) : null
    return {
      option1: sz(v.option1, 0),
      option2: sz(v.option2, 1),
      option3: sz(v.option3, 2),
      price: price.toFixed(2),
      compare_at_price: (() => { const c = cappedCompareAt(price, cmp); return c != null ? c.toFixed(2) : null })(), // max 70% off (owner)
      sku: v.sku || undefined,
      grams: v.grams ?? undefined,
      inventory_management: null,
      // Every product, every store (owner, 17 Dec 2026): charge taxes off, continue selling when out of stock on
      taxable: false,
      inventory_policy: "continue",
    }
  })
  return {
    product: {
      title: src.title,
      handle: src.handle,
      body_html: src.body_html || "",
      vendor: storeLabel(store), // the brand shoppers and Google see
      product_type: draftType(src.title, src.product_type || "", store), // ours, not the competitor's "Home" or "Clothing" (24 Dec 2026)
      // Nor its "Women" or "men-coats": those are our collections, only our own sorting adds them (owner, 31 Dec 2026)
      tags: Array.from(new Set([...srcTags.filter((t) => !/^(sale|new|bestseller)$/i.test(t) && !GENDER_TAG.test(t) && !CATEGORY_TAG.test(t)), ...extraTags])).join(", "),
      status: "draft" as const, // owner rule: every upload goes in as a draft, never live
      ...(options.length ? { options } : {}),
      variants: variants.length ? variants : [{ price: "0.00" }],
      images: (src.images || []).slice(0, 20).map((i) => ({ src: i.src })),
    },
  }
}

export interface ImportResult {
  productId: string
  adminUrl: string | null
  existed: boolean
}

async function shopifyFetch(domain: string, token: string, path: string, init?: RequestInit) {
  const res = await fetch(`https://${domain}/admin/api/${API}/${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token, ...(init?.headers || {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(25000),
  })
  const text = await res.text()
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { ok: res.ok, status: res.status, json, text }
}

// Create the draft, unless a product with the same handle already exists in the
// store (e.g. a retry after a timeout, or imported earlier via Kopy): then link it.
export async function importToShopify(store: string, src: SourceProduct, rule: PriceRule, extraTags: string[], launch?: LaunchPrice | null, sizeMap?: Record<string, string> | null): Promise<ImportResult> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) throw new Error(`Unknown store "${store}"`)
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) {
    const suffix = cfg.envKey.replace("SHOPIFY_TOKEN_", "")
    throw new Error(
      `No Shopify Admin token for ${store}. Add ${cfg.envKey} (or SHOPIFY_CLIENT_ID_${suffix} + SHOPIFY_CLIENT_SECRET_${suffix}) in Vercel with the write_products scope, or import it in Kopy and use "Mark imported".`,
    )
  }
  // Check by handle first (exact match)
  const existing = await shopifyFetch(cfg.domain, token, `products.json?handle=${encodeURIComponent(src.handle)}&fields=id,handle,status`)
  if (!existing.ok) throw new Error(`Shopify ${existing.status}: ${existing.text.slice(0, 300)}`)
  const found = ((existing.json as { products?: { id: number }[] })?.products || [])[0]
  if (found) return { productId: String(found.id), adminUrl: adminUrl(store, found.id), existed: true }

  // Also check by title to catch duplicates where Shopify suffixed the handle (-1, -2, etc.)
  const byTitle = await shopifyFetch(cfg.domain, token, `products.json?title=${encodeURIComponent(src.title)}&fields=id,handle,title,status&limit=5`)
  if (byTitle.ok) {
    const titleMatch = ((byTitle.json as { products?: { id: number; title: string }[] })?.products || [])
      .find((p) => p.title.trim().toLowerCase() === src.title.trim().toLowerCase())
    if (titleMatch) return { productId: String(titleMatch.id), adminUrl: adminUrl(store, titleMatch.id), existed: true }
  }

  const created = await shopifyFetch(cfg.domain, token, "products.json", {
    method: "POST",
    body: JSON.stringify(buildShopifyPayload(src, store, rule, extraTags, launch, sizeMap)),
  })
  if (!created.ok) throw new Error(`Shopify ${created.status}: ${created.text.slice(0, 300)}`)
  const id = (created.json as { product?: { id: number } })?.product?.id
  if (!id) throw new Error("Shopify did not return a product id")
  return { productId: String(id), adminUrl: adminUrl(store, id), existed: false }
}

// Product id from a Shopify admin URL (admin.shopify.com/store/x/products/123).
export function productIdFromAdminUrl(url: string): string | null {
  const m = url.match(/\/products\/(\d+)/)
  return m ? m[1] : null
}
