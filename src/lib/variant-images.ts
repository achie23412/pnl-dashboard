// Link each colour variant to its own photo, the way the source store has it.
// The importers copy a product's photos but Shopify doesn't keep the source's photo↔variant links,
// so every colour ended up without a photo and the theme's photo swatches fell back to text buttons.
// The photos are uploaded in the source's order, so photo i in our product is photo i in the source.
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"

const API = "2026-10"
const COLOUR = /^(colou?rs?|couleur|farbe|kleur|colore|cor|färg|kolor)$/i

type SrcImage = { id: number; src?: string; variant_ids?: number[] }
type SrcVariant = { id: number; image_id?: number | null; featured_image?: { id: number } | null; option1?: string | null; option2?: string | null; option3?: string | null }
export type SourceJson = { title?: string; body_html?: string | null; options?: { name: string; values?: string[] }[]; images?: SrcImage[]; variants?: SrcVariant[]; product_type?: string | null; tags?: string | string[] | null }

const norm = (s: string | null | undefined) => (s || "").trim().toLowerCase()

// The source product as Shopify serves it publicly (/products/<handle>.json), with photo and variant ids
export async function fetchSourceJson(url: string): Promise<SourceJson> {
  const u = new URL(url)
  const parts = u.pathname.split("/")
  const i = parts.indexOf("products")
  const handle = i >= 0 ? parts[i + 1]?.replace(/\.(json|js)$/, "") : ""
  if (!handle) throw new Error("Not a Shopify product URL")
  const res = await fetch(`${u.origin}/products/${handle}.json`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible)" },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error(`Source store returned ${res.status}`)
  const p = (await res.json()).product
  if (!p) throw new Error("No product data at the source URL")
  return p as SourceJson
}

// Key → index of the photo in the source's photo list. Key is the colour value when there is a
// colour option (sizes may have been renamed for the market), otherwise all option values.
export function sourcePhotoByKey(src: SourceJson): { map: Map<string, number>; byColour: boolean; keyOf: (v: SrcVariant) => string } {
  const names = (src.options || []).map((o) => o.name)
  const ci = names.findIndex((n) => COLOUR.test(n.trim()))
  const imgIndex = new Map<number, number>()
  ;(src.images || []).forEach((img, i) => imgIndex.set(img.id, i))
  // Some stores only fill images[].variant_ids, others only variants[].image_id
  const variantImg = new Map<number, number>()
  ;(src.images || []).forEach((img, i) => (img.variant_ids || []).forEach((vid) => variantImg.set(vid, i)))
  const map = new Map<string, number>()
  const keyOf = (v: SrcVariant) => { const opts = [v.option1, v.option2, v.option3]; return ci >= 0 ? norm(opts[ci]) : opts.filter(Boolean).map(norm).join("|") }
  for (const v of src.variants || []) {
    const imgId = v.image_id ?? v.featured_image?.id ?? null
    const idx = imgId != null && imgIndex.has(imgId) ? imgIndex.get(imgId)! : variantImg.get(v.id)
    if (idx == null) continue
    const key = keyOf(v)
    if (key && !map.has(key)) map.set(key, idx)
  }
  return { map, byColour: ci >= 0, keyOf }
}

// Our products in a store that came from an importer, with the source link saved on the job
export async function importedProducts(store: string): Promise<{ id: string; url: string }[]> {
  const { getServiceClient } = await import("@/lib/supabase")
  const db = getServiceClient()
  const [a, b] = await Promise.all([
    db.from("listing_jobs").select("shopify_product_id,source_url").eq("store", store).not("shopify_product_id", "is", null),
    db.from("import_jobs").select("shopify_product_id,source_url").eq("store", store).not("shopify_product_id", "is", null),
  ])
  type Job = { shopify_product_id: string | null; source_url: string | null }
  const seen = new Map<string, string>()
  for (const j of [...((a.data || []) as Job[]), ...((b.data || []) as Job[])]) {
    if (!j.shopify_product_id || !j.source_url) continue
    const id = String(j.shopify_product_id).split("/").pop() as string
    if (!seen.has(id)) seen.set(id, j.source_url)
  }
  return Array.from(seen.entries()).map(([id, url]) => ({ id, url }))
}

export async function gql(store: string, query: string, variables: Record<string, unknown>) {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) throw new Error(`Unknown store ${store}`)
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error(`No Shopify token for ${store}`)
  const res = await fetch(`https://${cfg.domain}/admin/api/${API}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
    signal: AbortSignal.timeout(25000),
  })
  const json = await res.json()
  if (!res.ok || json.errors) throw new Error(`Shopify ${res.status}: ${JSON.stringify(json.errors || json).slice(0, 300)}`)
  return json.data
}

export type LinkResult = { productId: string; linked: number; alreadyLinked: number; noMatch: number; note?: string }

// dryRun: work out the links without writing anything. Variants that already have a photo are left alone.
export async function linkVariantImages(store: string, productId: string, src: SourceJson, dryRun = false): Promise<LinkResult> {
  const gid = productId.startsWith("gid://") ? productId : `gid://shopify/Product/${productId}`
  const out: LinkResult = { productId: gid, linked: 0, alreadyLinked: 0, noMatch: 0 }
  const { map, byColour } = sourcePhotoByKey(src)
  if (!map.size) return { ...out, note: "Source has no photo per variant" }

  const data = await gql(store, `query($id: ID!) { product(id: $id) {
      media(first: 100) { nodes { id mediaContentType } }
      variants(first: 250) { nodes { id selectedOptions { name value } media(first: 1) { nodes { id } } } }
    } }`, { id: gid })
  const p = data.product
  if (!p) return { ...out, note: "Product not found (deleted?)" }
  const photos: string[] = p.media.nodes.filter((m: { mediaContentType: string }) => m.mediaContentType === "IMAGE").map((m: { id: string }) => m.id)

  const updates: { id: string; mediaId: string }[] = []
  for (const v of p.variants.nodes as { id: string; selectedOptions: { name: string; value: string }[]; media: { nodes: { id: string }[] } }[]) {
    if (v.media.nodes.length) { out.alreadyLinked++; continue }
    const colour = v.selectedOptions.find((o) => COLOUR.test(o.name.trim()))
    const key = byColour && colour ? norm(colour.value) : v.selectedOptions.map((o) => norm(o.value)).join("|")
    const idx = map.get(key)
    if (idx == null || !photos[idx]) { out.noMatch++; continue }
    updates.push({ id: v.id, mediaId: photos[idx] })
  }
  if (!updates.length || dryRun) return { ...out, linked: updates.length }

  const r = await gql(store, `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } }
    }`, { productId: gid, variants: updates })
  const errs = r.productVariantsBulkUpdate.userErrors
  if (errs?.length) throw new Error(errs.map((e: { message: string }) => e.message).join("; "))
  return { ...out, linked: updates.length }
}
