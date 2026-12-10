// Bestseller duplicate (coach Kevin, 10 Dec 2026): copy a top-10 bestseller of a Google store into a NEW product at
// a higher price (~30% COGS), with a slightly different title and description written by the owner's GMC SEO listing
// prompt (word for word, lib/listing-sop.ts). Always created as a DRAFT (owner rule); the original is not touched.
// A draft is not in the Google feed, so it uses no feed room until it is published. Run from Today's batch
// (Approve and apply, kind "duplicate").
import { shopify } from "@/lib/gmc-health"
import { findProductIds } from "@/lib/product-apply"
import { generateListing, createDraftInShopify, adminUrl, fetchSourceProduct, type SourceProduct } from "@/lib/listing-workflow"
import { getServiceClient } from "@/lib/supabase"

type RestProduct = {
  title: string; body_html: string | null; vendor: string; product_type: string; tags: string
  images: { src: string }[]; options: { name: string; values: string[] }[]
  variants: { title: string; price: string; sku: string | null; option1: string | null; option2: string | null; option3: string | null }[]
}
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

// The page the product was imported from (Product Importer / Listing workflow), when we still know it
async function sourcePageOf(store: string, productId: string): Promise<string | null> {
  const sb = getServiceClient()
  const ids = [productId, `gid://shopify/Product/${productId}`]
  for (const table of ["listing_jobs", "import_jobs"]) {
    const { data } = await sb.from(table).select("source_url").eq("store", store).in("shopify_product_id", ids).limit(1)
    if (data?.[0]?.source_url) return String(data[0].source_url)
  }
  return null
}

// Kevin (10 Dec 2026): "no issue for GMC. You can change the images, or just add extra images; strong if you find new
// images from different angles." The copy leads with a different photo (the original's 2nd), and gets the source
// page's photos the live listing doesn't use. New angles still have to be added by hand.
async function photosForCopy(store: string, productId: string, own: string[]): Promise<{ images: string[]; extra: number }> {
  const lead = own.length > 1 ? [own[1], own[0], ...own.slice(2)] : own
  const page = await sourcePageOf(store, productId).catch(() => null)
  if (!page) return { images: lead, extra: 0 }
  const src = await fetchSourceProduct(page).catch(() => null)
  const name = (u: string) => u.split("?")[0].split("/").pop()?.replace(/_[0-9a-f]{8}-[0-9a-f-]{27,}/i, "").toLowerCase() || u
  const have = new Set(own.map(name))
  // Imports keep the source's file order, so photos past the ones the listing kept are new to it
  const extra = (src?.images || []).slice(own.length).filter((u) => !have.has(name(u)))
  return { images: [...lead, ...extra].slice(0, 20), extra: Math.min(extra.length, Math.max(0, 20 - lead.length)) }
}

export async function createBestsellerDuplicate(store: string, product_name: string, newPrice: number): Promise<{ title: string; url: string; extraPhotos: number }> {
  const ids = await findProductIds(store, product_name, [])
  if (!ids.length) throw new Error("Product not found in Shopify by its title")
  const { product: p } = await shopify<{ product: RestProduct }>(store, `products/${ids[0]}.json`)
  const variants = (p.variants || []).map((v) => ({ title: v.title, price: v.price, sku: v.sku || "", options: [v.option1, v.option2, v.option3].filter(Boolean) as string[] }))
  const minPrice = variants.length ? Math.min(...variants.map((v) => Number(v.price) || Infinity)) : null
  const src: SourceProduct = {
    url: "", // own store: no source page to copy colour photos from
    title: p.title,
    description: (p.body_html || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
    bodyHtml: p.body_html || "",
    vendor: p.vendor,
    productType: p.product_type,
    tags: [...(p.tags || "").split(",").map((t) => t.trim()).filter(Boolean), "bestseller-duplicate"],
    images: [],
    options: (p.options || []).map((o) => ({ name: o.name, values: o.values || [] })),
    variants,
    price: minPrice !== null && Number.isFinite(minPrice) ? minPrice : null,
  }
  const photos = await photosForCopy(store, ids[0], (p.images || []).map((i) => i.src))
  src.images = photos.images
  const notes = `This is a second listing of a product that already sells in this store, at a higher price. Write a clearly different title (other wording and word order, same product facts) and a different description from the current ones. Current title: "${p.title}".`
  const listing = await generateListing(src, store, notes)
  if (!listing.title) throw new Error("No title came back from the listing prompt")
  if (norm(listing.title) === norm(p.title)) throw new Error("The new title is the same as the original; try again")
  const draft = await createDraftInShopify({ store, before: src, after: listing, price: newPrice })
  const old = src.price || 0
  await getServiceClient().from("price_changes").insert({
    product_name, store, old_price: old, new_price: newPrice, change_pct: old ? Math.round(((newPrice - old) / old) * 1000) / 10 : null,
    rule: "duplicate", status: "duplicated", applied_at: new Date().toISOString(),
  }).then(() => {}, () => {})
  return { title: listing.title, url: adminUrl(store, draft.id), extraPhotos: photos.extra }
}
