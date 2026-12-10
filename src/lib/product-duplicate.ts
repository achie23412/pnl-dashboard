// Bestseller duplicate (coach Kevin, 10 Dec 2026): copy a top-10 bestseller of a Google store into a NEW product at
// a higher price (~30% COGS), with a slightly different title and description written by the owner's GMC SEO listing
// prompt (word for word, lib/listing-sop.ts). Always created as a DRAFT (owner rule); the original is not touched.
// A draft is not in the Google feed, so it uses no feed room until it is published. Run from Today's batch
// (Approve and apply, kind "duplicate").
import { shopify } from "@/lib/gmc-health"
import { findProductIds } from "@/lib/product-apply"
import { generateListing, createDraftInShopify, adminUrl, fetchSourceProduct, type SourceProduct } from "@/lib/listing-workflow"
import { getServiceClient } from "@/lib/supabase"
import { newAngles, higgsfieldConfigured } from "@/lib/higgsfield"

type RestProduct = {
  title: string; body_html: string | null; vendor: string; product_type: string; tags: string
  images: { src: string }[]; options: { name: string; values: string[] }[]
  variants: { title: string; price: string; sku: string | null; option1: string | null; option2: string | null; option3: string | null }[]
}
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

// Where the product came from: the page it was imported from (Product Importer / Listing workflow) and, when it came
// from Product Ideas, every other competitor store that sells the same product (the opportunity's evidence)
async function sourcePagesOf(store: string, productId: string): Promise<string[]> {
  const sb = getServiceClient()
  const ids = [productId, `gid://shopify/Product/${productId}`]
  const pages: string[] = []
  let oppId: number | null = null
  for (const table of ["import_jobs", "listing_jobs"]) {
    const { data } = await sb.from(table).select("*").eq("store", store).in("shopify_product_id", ids).limit(1)
    const row = data?.[0] as { source_url?: string; opportunity_id?: number | null } | undefined
    if (row?.source_url) pages.push(String(row.source_url))
    if (row?.opportunity_id && !oppId) oppId = Number(row.opportunity_id)
  }
  if (!oppId && pages[0]) {
    const { data } = await sb.from("opportunities").select("id").eq("source_url", pages[0]).limit(1)
    if (data?.[0]?.id) oppId = Number(data[0].id)
  }
  if (oppId) {
    const { data } = await sb.from("opportunities").select("evidence").eq("id", oppId).maybeSingle()
    for (const e of ((data?.evidence as { url?: string }[] | null) || [])) if (e.url) pages.push(e.url)
  }
  return Array.from(new Set(pages))
}

// Kevin (10 Dec 2026): "no issue for GMC. You can change the images, or just add extra images; strong if you find new
// images from different angles." From facts, not made up: the copy leads with a different photo (the original's 2nd),
// then gets the real photos of the same product that other stores use (Product Ideas found them selling it) and that
// the live listing doesn't have, then the import page's unused photos. At most 8 new ones, 20 in total.
const photoKey = (u: string) => (u.split("?")[0].split("/").pop() || u).toLowerCase().replace(/\.(jpe?g|png|webp|gif)$/, "").replace(/_[0-9a-f]{8}-[0-9a-f-]{27,}$/, "").replace(/_\d+x\d*$/, "")
async function photosForCopy(store: string, productId: string, own: string[]): Promise<{ images: string[]; extra: number; stores: number }> {
  const lead = own.length > 1 ? [own[1], own[0], ...own.slice(2)] : own
  const pages = (await sourcePagesOf(store, productId).catch(() => [] as string[])).slice(0, 6)
  if (!pages.length) return { images: lead, extra: 0, stores: 0 }
  const seen = new Set(own.map(photoKey))
  const [importPage, ...others] = pages
  const extra: string[] = []
  let stores = 0
  const fromPage = async (url: string, skip: number) => {
    const src = await fetchSourceProduct(url).catch(() => null)
    let added = 0
    for (const u of (src?.images || []).slice(skip)) {
      const k = photoKey(u)
      if (seen.has(k) || extra.length >= 8) continue
      seen.add(k); extra.push(u); added++
    }
    return added
  }
  for (const url of others) if ((await fromPage(url, 0)) > 0) stores++ // other stores first: new angles
  await fromPage(importPage, own.length) // the import page's photos past the ones the listing kept
  const images = [...lead, ...extra].slice(0, 20)
  return { images, extra: images.length - lead.length, stores }
}

export async function createBestsellerDuplicate(store: string, product_name: string, newPrice: number): Promise<{ title: string; url: string; extraPhotos: number; photoStores: number; aiPhotos: number; aiNote: string }> {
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
  // Higgsfield: a side and a back view made from the product's own photos, added to the draft (owner choice: 2 per copy)
  let aiPhotos = 0, aiNote = ""
  if (higgsfieldConfigured()) {
    const own = (p.images || []).map((i) => i.src)
    const r = await newAngles(own.slice(0, 3)).catch((e) => ({ photos: [], errors: [e instanceof Error ? e.message : String(e)] }))
    const pid = draft.id.split("/").pop()
    for (const ph of r.photos) {
      try {
        await shopify(store, `products/${pid}/images.json`, { method: "POST", body: { image: { src: ph.url, alt: `${listing.title} - ${ph.label}` } } })
        aiPhotos++
      } catch (e) { r.errors.push(`${ph.label}: adding to Shopify failed (${e instanceof Error ? e.message.slice(0, 80) : String(e)})`) }
    }
    aiNote = r.errors.join("; ")
  } else aiNote = "Higgsfield not connected (HF_CREDENTIALS in Vercel)"
  return { title: listing.title, url: adminUrl(store, draft.id), extraPhotos: photos.extra, photoStores: photos.stores, aiPhotos, aiNote }
}
