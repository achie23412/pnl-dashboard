// The price each product on Ready for Quotation has in our store right now, read from Shopify (live or draft), never
// what the dashboard last wrote. No product, or not readable = said so, never a price from somewhere else.
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { quoteKey } from "@/lib/product-quotes"
import { readFirstPrices, pidOf } from "@/lib/first-prices"
import type { OurPriceNow } from "@/lib/price-now"
import { wasLive } from "@/lib/launch-step"

type JobRow = { id: number; store: string; source_url: string; status: string; shopify_product_id: string | null; published_at: string | null; notes?: string | null; title: string | null; first_title: string | null }
// The listing and Shopify product behind a price. draft = a draft from Product Launch, so its price can be set from here
export type QuoteProduct = { job_id: number; product_id: string; title: string; draft: boolean; was_live: boolean }
// The listing that counts for a quote: one with a product in the store first, then the newest
const score = (j: JobRow) => (!j.shopify_product_id ? 0 : j.status === "rejected" ? 1 : 2)

export async function ourPricesNow(quotes: { id: string }[]): Promise<{ prices: Record<string, OurPriceNow>; products: Record<string, QuoteProduct>; errors: string[] }> {
  const jobs = await selectAll<JobRow>(getServiceClient(), "listing_jobs", "id,store,source_url,status,shopify_product_id,published_at,notes,title:after->>title,first_title:before->>title", (q) => q, "id")
  const wanted = new Set(quotes.map((q) => q.id))
  const byQuote = new Map<string, JobRow>()
  for (const j of jobs) {
    const k = quoteKey(j.store, j.source_url)
    if (!wanted.has(k)) continue
    const have = byQuote.get(k)
    if (!have || score(j) > score(have) || (score(j) === score(have) && j.id > have.id)) byQuote.set(k, j)
  }
  const inShop = await readFirstPrices(Array.from(byQuote.values()).filter((j) => j.shopify_product_id))
  const prices: Record<string, OurPriceNow> = {}
  const products: Record<string, QuoteProduct> = {}
  const errors = new Set<string>()
  for (const { id } of quotes) {
    const j = byQuote.get(id)
    if (!j?.shopify_product_id) { prices[id] = { note: "No product yet" }; continue }
    const p = inShop.get(`${j.store}|${pidOf(j.shopify_product_id)}`)
    if (p instanceof Error) { errors.add(`${j.store}: ${p.message}`); prices[id] = { note: "Not read", unread: true }; continue }
    if (!p) { prices[id] = { note: "Not in Shopify any more" }; continue }
    if (p.status === "ARCHIVED") { prices[id] = { note: "Archived in Shopify" }; continue } // not sold any more: no price to judge
    const v = p.variants.nodes[0]
    const first = Number(v?.price)
    const min = Number(p.priceRangeV2?.minVariantPrice.amount ?? first), max = Number(p.priceRangeV2?.maxVariantPrice.amount ?? first)
    if (!(min > 0)) { prices[id] = { note: "No price in Shopify" }; continue }
    products[id] = { job_id: j.id, product_id: pidOf(j.shopify_product_id), title: j.title || j.first_title || "", draft: p.status === "DRAFT" && j.status === "in_shopify", was_live: wasLive({ status: "in_shopify", published_at: j.published_at, notes: j.notes ?? null }) }
    prices[id] = { price: { min, max: max >= min ? max : min, compare_at: Number(v?.compareAtPrice) || null, status: p.status === "ACTIVE" ? "live" : "draft" } }
  }
  return { prices, products, errors: Array.from(errors) }
}
