// Server-side steps of the product listing workflow:
// 1. fetch the source product ("before"), 2. write the new listing with the Ascend SOP ("after"),
// 3. create it in Shopify as a draft, 4. publish it.
import Anthropic from "@anthropic-ai/sdk"
import { askSonnet } from "@/lib/claude-limit"
import { LISTING_SOP_PROMPT } from "@/lib/listing-sop"
import { SHOPIFY_STORES, storeLabel } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { fetchSourceJson, linkVariantImages } from "@/lib/variant-images"
import { getServiceClient } from "@/lib/supabase"
import { STORE_CURRENCY } from "@/lib/currency"
import { publishEverywhere } from "@/lib/product-settings"
import { sizeFixFor, SIZE_ORDER } from "@/lib/size-format"
import { draftType } from "@/lib/product-type"
import { sourceSizePlan } from "@/lib/source-sizes"
import { onePerKind, fillPick, sortsByTag, GENDER_TAG, CATEGORY_TAG, type ColInfo, type PickOption } from "@/lib/collection-pick"
import { lostDraft, MARGIN_MS, type ShopDraft } from "@/lib/draft-mark"

export const WORKFLOW_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const API_VERSION = "2026-10"
export const LISTING_MODEL = "claude-opus-5-5"

export type SourceProduct = {
  url: string
  title: string
  description: string
  bodyHtml: string
  vendor: string
  productType: string
  tags: string[]
  images: string[]
  options: { name: string; values: string[] }[]
  variants: { title: string; price: string; sku: string; options: string[] }[]
  price: number | null
  currency?: string | null // the source shop's currency (meta.json), e.g. DKK for glphs.com
  compareAt?: number | null // the cheapest variant's compare-at at the source
  srcPrice?: number | null // the cheapest variant's price at the source (goes with compareAt)
  switchedFrom?: string | null // the first link, when that product was gone and the same product was read from this link
}

export type GeneratedListing = { title: string; description: string; features: string[]; fileNames: string[]; check?: string }

// ── 1. Before: any Shopify store's /products/<handle> URL
export async function fetchSourceProduct(url: string): Promise<SourceProduct> {
  const u = new URL(url)
  const parts = u.pathname.split("/")
  const i = parts.indexOf("products")
  const handle = i >= 0 ? parts[i + 1]?.replace(/\.(json|js)$/, "") : ""
  if (!handle) throw new Error("Not a Shopify product URL (it needs /products/<name> in it).")
  // 10 s at most: a competitor that never answered held the listing past the route's 120 s, and it stayed "working"
  // (audit, 20 Dec 2026)
  const res = await fetch(`${u.origin}/products/${handle}.json`, { headers: { "User-Agent": "Mozilla/5.0 (compatible)" }, signal: AbortSignal.timeout(10000) })
    .catch((e) => { throw new Error(`The store didn't answer${e instanceof Error && e.name === "TimeoutError" ? " within 10 s" : ` (${e instanceof Error ? e.message : String(e)})`}. Click Retry in a minute.`) })
  // Plain words for the usual failures (16 Dec 2026: "The store returned 402" on timothyhenry-california.com, a store
  // Shopify had closed). A closed or emptied store gets the same product from live stores under the error.
  if (res.status === 402) throw new Error(`${STORE_CLOSED}: Shopify shows "This store is currently unavailable" (402), so this product can't be read from it.`)
  if (res.status === 401) throw new Error(`${STORE_CLOSED}: it is behind a password page (401), so this product can't be read from it.`) // covert-club.com, 25 Dec 2026
  if (res.status === 404) throw new Error(`${PRODUCT_GONE}: the store no longer has this product (404).`)
  if (res.status === 429 || res.status === 430) throw new Error(`The store is limiting requests right now (${res.status}). Click Retry in a minute.`)
  if (!res.ok) throw new Error(`The store returned ${res.status} for the product data.`)
  const p = (await res.json()).product
  if (!p) throw new Error("No product data found at that URL.")
  const variants = (p.variants || []).map((v: Record<string, string>) => ({
    title: v.title || "Default Title",
    price: v.price || "0",
    sku: v.sku || "",
    options: [v.option1, v.option2, v.option3].filter(Boolean),
  }))
  const price = variants.length ? Math.min(...variants.map((v: { price: string }) => Number(v.price) || Infinity)) : null
  return {
    url,
    title: p.title || "",
    description: (p.body_html || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim(),
    bodyHtml: p.body_html || "",
    vendor: p.vendor || "",
    productType: p.product_type || "",
    tags: typeof p.tags === "string" ? p.tags.split(",").map((t: string) => t.trim()).filter(Boolean) : p.tags || [],
    images: (p.images || []).map((img: { src: string }) => img.src),
    options: (p.options || []).map((o: { name: string; values: string[] }) => ({ name: o.name, values: o.values || [] })),
    variants,
    price: price !== null && Number.isFinite(price) ? price : null,
  }
}

export const STORE_CLOSED = "This store is closed"
export const PRODUCT_GONE = "This product is gone"

// Is this competitor product still there? (owner, 17 Dec 2026: "why did you choose these two if they're unavailable",
// two products in a batch were deleted by the competitor). Reads the public product JSON like fetchSourceProduct:
// 200 with a product = live, 404/410 = gone, 402 (closed by Shopify) or 401 (behind a password page) = store closed. Anything else (limiting requests, timeout, an error
// page) = unknown, which is never counted as gone.
export type LinkState = "live" | "gone" | "closed" | "unknown"
export async function checkProductLink(url: string): Promise<{ state: LinkState; status: number }> {
  let u: URL
  try { u = new URL(url) } catch { return { state: "gone", status: 0 } }
  const parts = u.pathname.split("/")
  const i = parts.indexOf("products")
  const handle = i >= 0 ? parts[i + 1]?.replace(/\.(json|js)$/, "") : ""
  if (!handle) return { state: "gone", status: 0 }
  try {
    const res = await fetch(`${u.origin}/products/${handle}.json`, { headers: { "User-Agent": "Mozilla/5.0 (compatible)" }, cache: "no-store", signal: AbortSignal.timeout(8000) })
    if (res.ok) {
      const j = await res.json().catch(() => null) as { product?: unknown } | null
      return { state: j?.product ? "live" : "unknown", status: res.status }
    }
    if (res.status === 404 || res.status === 410) return { state: "gone", status: res.status }
    if (res.status === 402 || res.status === 401) return { state: "closed", status: res.status }
    return { state: "unknown", status: res.status }
  } catch {
    return { state: "unknown", status: 0 }
  }
}

// The same product on competitor stores that are online: same photo file, or the same title once the shop's own name
// ("Winifred | …") and words like "Women's" are left out. From the daily competitor scan (stores read in the last
// 2 days whose last read worked). Used when the link's store is closed or the product is gone; the owner picks one.
export type SameProduct = { url: string; domain: string; title: string; price: number | null; currency: string | null; last_seen: string; photo: boolean /* the very same product photo, not only the same title */ }
const coreTitle = (t: string) => (t.split("|").pop() || "").toLowerCase().replace(/[’`]/g, "'")
  .replace(/\b(women's|womens|women|ladies|men's|mens|men)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim()
export async function sameProductElsewhere(url: string, store?: string): Promise<SameProduct[]> {
  const u = new URL(url)
  const domain = u.hostname.replace(/^www\./, "").toLowerCase()
  const handle = (u.pathname.split("/products/")[1] || "").split(/[/?#]/)[0].replace(/\.(json|js)$/, "")
  if (!handle) return []
  const db = getServiceClient()
  const { data: saved } = await db.from("competitor_products").select("title,image").eq("competitor_domain", domain).eq("handle", handle).limit(1)
  const core = coreTitle(saved?.[0]?.title || handle.replace(/-/g, " "))
  const file = String(saved?.[0]?.image || "").split("?")[0].split("/").pop()?.replace(/\.[a-z0-9]+$/i, "") || ""
  if (core.split(" ").length < 3 && file.length < 12) return []
  const since = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10)
  const cols = "competitor_domain,title,url,image,price,currency,last_seen"
  const [byTitle, byImage] = await Promise.all([
    core.split(" ").length >= 3 ? db.from("competitor_products").select(cols).ilike("title", `%${core.split(" ").join("%")}%`).gte("last_seen", since).neq("competitor_domain", domain).limit(50) : Promise.resolve({ data: [] }),
    file.length >= 12 ? db.from("competitor_products").select(cols).ilike("image", `%/${file}%`).gte("last_seen", since).neq("competitor_domain", domain).limit(50) : Promise.resolve({ data: [] }),
  ])
  type Row = { competitor_domain: string; title: string; url: string; image: string | null; price: number | null; currency: string | null; last_seen: string }
  // Best first: same photo and same English title, a known currency (else no launch price), the store's own currency
  const want = store ? STORE_CURRENCY[store] : undefined
  const imageHit = new Set(((byImage.data || []) as Row[]).map((r) => r.url))
  const rows = [...((byImage.data || []) as Row[]), ...((byTitle.data || []) as Row[])].filter((r) => imageHit.has(r.url) || coreTitle(r.title) === core)
  if (!rows.length) return []
  const score = (r: Row) => (imageHit.has(r.url) ? 2 : 0) + (coreTitle(r.title) === core ? 2 : 0) + (r.currency ? 1 : 0) + (want && r.currency === want ? 1 : 0)
  rows.sort((a, b) => score(b) - score(a) || String(b.last_seen).localeCompare(String(a.last_seen)))
  const domains = Array.from(new Set(rows.map((r) => r.competitor_domain)))
  const { data: state } = await db.from("competitor_scan_state").select("domain,last_ok").in("domain", domains)
  const ok = new Set(((state || []) as { domain: string; last_ok: boolean | null }[]).filter((x) => x.last_ok).map((x) => x.domain))
  const seen = new Set<string>()
  return rows
    .filter((r) => ok.has(r.competitor_domain) && r.url && !seen.has(r.competitor_domain) && (seen.add(r.competitor_domain), true))
    .slice(0, 5)
    .map((r) => ({ url: r.url, domain: r.competitor_domain, title: r.title, price: r.price != null ? Number(r.price) : null, currency: r.currency, last_seen: r.last_seen, photo: imageHit.has(r.url) }))
}

// ── 2. After: Ascend listing SOP via Claude (first 4 images are sent so attributes come from what's visible)
export async function generateListing(src: SourceProduct, store: string, extraNotes?: string, fix?: { previous: GeneratedListing; problems: string[] }): Promise<GeneratedListing> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set in Vercel.")
  const client = new Anthropic()
  const text = [
    `Product information (from the source store):`,
    `Title: ${src.title}`,
    `Description: ${src.description.slice(0, 4000)}`,
    src.productType ? `Product type: ${src.productType}` : "",
    src.options.length ? `Options: ${src.options.map((o) => `${o.name}: ${o.values.join(", ")}`).join(" | ")}` : "",
    `Target store: ${storeLabel(store)}`,
    extraNotes ? `Extra notes from the store owner: ${extraNotes}` : "",
    `The images of the product are attached. Only describe what is visible or stated above.`,
    fix ? [
      ``,
      `Your previous listing for this product:`,
      `Title: ${fix.previous.title}`,
      `Description: ${fix.previous.description}`,
      `Key Features:\n${fix.previous.features.join("\n")}`,
      `File Names:\n${fix.previous.fileNames.join("\n")}`,
      ``,
      `A second check found these problems. Fix every one of them, keep everything else that was right, and return the complete listing in the required output format:`,
      ...fix.problems.map((p) => `- ${p}`),
    ].join("\n") : "",
  ].filter(Boolean).join("\n")

  // Image URL blocks may be newer than the installed SDK types; the whole params object is cast below.
  const content = [
    ...src.images.slice(0, 4).map((url) => ({ type: "image" as const, source: { type: "url" as const, url } })),
    { type: "text" as const, text },
  ]

  // output_config (effort) is newer than the installed SDK types, so the params are cast; the SDK sends them as-is.
  const params = {
    model: LISTING_MODEL,
    max_tokens: 4000,
    system: LISTING_SOP_PROMPT,
    output_config: { effort: "low" },
    messages: [{ role: "user", content }],
  } as unknown as Anthropic.MessageCreateParamsNonStreaming

  const response = await client.messages.create(params)
  if ((response.stop_reason as string) === "refusal") throw new Error("Claude declined to write this listing.")
  const raw = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
  return parseListing(raw)
}

export function parseListing(raw: string): GeneratedListing {
  // Markdown bold ("**Title:**") left the title as "**" (S&A bestseller duplicate, 16 Dec 2026): strip it first
  const text = raw.replace(/\*\*/g, "")
  const titleMatch = text.match(/Title:\s*(.+?)(?:\n|$)/)
  const descMatch = text.match(/Description:\s*([\s\S]+?)(?=\n\s*Key Features:|$)/)
  const featuresMatch = text.match(/Key Features:\s*([\s\S]+?)(?=\n\s*File Names:|$)/)
  const filesMatch = text.match(/File Names:\s*([\s\S]+?)$/)
  const lines = (m: RegExpMatchArray | null) =>
    m ? m[1].trim().split("\n").map((l) => l.replace(/^[-*•]\s*/, "").trim()).filter(Boolean) : []
  return {
    title: titleMatch ? titleMatch[1].trim() : "",
    description: descMatch ? descMatch[1].trim() : "",
    features: lines(featuresMatch),
    fileNames: lines(filesMatch).filter((l) => !/^\.\.\./.test(l)),
  }
}

// ── Shopify helpers
async function shopify(store: string, query: string, variables: Record<string, unknown>) {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) throw new Error(`Unknown store ${store}`)
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error(`No Shopify token for ${store}. Add ${cfg.envKey} in Vercel (scopes: write_products, write_publications).`)
  const res = await fetch(`https://${cfg.domain}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
    // Without a limit a lost answer held the run until it was cut off. Safe for making drafts because the next try first
    // looks for the draft Shopify may still have made (findLostDraft; audit, 22 Dec 2026)
    signal: AbortSignal.timeout(45_000),
  }).catch((e) => { throw e instanceof Error && e.name === "TimeoutError" ? new Error("Shopify didn't answer within 45 s") : e })
  const json = await res.json()
  if (!res.ok || json.errors) throw new Error(`Shopify ${res.status}: ${JSON.stringify(json.errors || json).slice(0, 300)}`)
  return json.data
}

export function adminUrl(store: string, productGid: string) {
  const cfg = SHOPIFY_STORES[store]
  const handle = cfg?.domain.replace(".myshopify.com", "")
  return `https://admin.shopify.com/store/${handle}/products/${productGid.split("/").pop()}`
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

// ── 3. Create in Shopify as DRAFT (Drafting SOP: import new products as draft)
// The product page text: the description, then the key features as a list (also when it's edited on Product Launch)
export const listingHtml = (after: Pick<GeneratedListing, "description" | "features">) =>
  `<p>${esc(after.description)}</p>` +
  (after.features.length ? `<ul>${after.features.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : "")

// Shopify answered that it did not make the product, so there is no lost draft to look for
export class DraftRefused extends Error {}
// Too busy, or a request it turned down (4xx): not made either, so the next try doesn't have to wait 3 minutes
// (audit, 22 Dec 2026). No answer or a Shopify fault (5xx) stays unsure.
const refusedOr = (e: unknown) => (e instanceof Error && /^Shopify 4(?!08)\d\d:|"code":"THROTTLED"/.test(e.message) ? new DraftRefused(e.message) : e)

// Give each colour its own photo, like the source (the theme's photo swatches need it). Never fails the draft.
export async function linkSourcePhotos(store: string, productGid: string, url: string) {
  await fetchSourceJson(url).then((src) => linkVariantImages(store, productGid, src)).catch(() => null)
}

// The draft an earlier try made in Shopify without the dashboard knowing (its answer got lost). Reads the store's newest
// products back to that try: the plain list, because Shopify's search can lag behind. Throws when Shopify or the
// dashboard's own list can't be read: then no draft is made at all, rather than maybe a second one.
export async function findLostDraft(store: string, title: string, since: string): Promise<ShopDraft | null> {
  const until = Date.parse(since) - MARGIN_MS
  const found: ShopDraft[] = []
  let after: string | null = null
  for (let page = 0; ; page++) {
    if (page >= 20) throw new Error(`Couldn't check if Shopify already has this draft: look for "${title}" in Shopify first`)
    const d: { products: { nodes: ShopDraft[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await shopify(store,
      `query($after: String) { products(first: 100, after: $after, sortKey: CREATED_AT, reverse: true) { nodes { id title status createdAt } pageInfo { hasNextPage endCursor } } }`, { after })
    const nodes = d.products.nodes
    found.push(...nodes)
    if (!d.products.pageInfo.hasNextPage || !nodes.length || Date.parse(nodes[nodes.length - 1].createdAt) < until) break
    after = d.products.pageInfo.endCursor
  }
  const taken: string[] = []
  // Again after each one that turns out to be another listing's draft with the same title
  for (;;) {
    const hit = lostDraft(found, { title, since, taken })
    if (!hit) return null
    const { data, error } = await getServiceClient().from("listing_jobs").select("id").in("shopify_product_id", [hit.id, hit.id.split("/").pop()!]).limit(1)
    if (error) throw new Error(`Couldn't check if Shopify already has this draft (${error.message})`)
    if (!data?.length) return hit
    taken.push(hit.id)
  }
}

export async function createDraftInShopify(job: {
  store: string
  before: SourceProduct
  after: GeneratedListing
  price: number
  compareAt?: number | null // from the USAdrop quote (Ready for quotation): every variant gets price + this compare-at
  onePrice?: boolean
}): Promise<{ id: string; handle: string; sizes: { option: string; map: Record<string, string> } | null }> {
  const { before, after, price } = job
  const descriptionHtml = listingHtml(after)

  // Variant prices: keep the source's relative price differences, anchored on the chosen price
  const minSrc = before.price || 0
  const srcOptions = before.options.length && !(before.options.length === 1 && before.options[0].name === "Title")
    ? before.options
    : [{ name: "Title", values: ["Default Title"] }]
  // One size format per store (owner, 15 Dec 2026; 17 Dec 2026: these drafts kept the competitor's XXL / "S (UK 36)" /
  // L, M, S order): plain S, M, L, XL, 2XL… in the standard order, the same rule as the Kopy import. Left as it is when
  // it can't be done safely (shoes and waist numbers, labels we can't read, two sizes that would get the same name).
  // Shoes and other numbers: the store's own country (owner, 19 Dec 2026: "make sure the conversion size is always
  // right"): a US 7 is UK 5 here. Country not known = the source's sizes stay and Put live stops (fixDraftSizes).
  const numbers = sizeFixFor(srcOptions, job.store) ? null : await sourceSizePlan(job.store, [after.title, before.title], srcOptions, { url: before.url, currency: before.currency, about: [before.productType, ...(before.tags || [])].join(" ") }).catch(() => null)
  const sz = sizeFixFor(srcOptions, job.store) || (numbers && !("unsure" in numbers) ? numbers : null)
  const sizeVal = (name: string, v: string) => (sz && name === sz.option ? sz.map[v] || v : v)
  const options = sz ? srcOptions.map((o) => (o.name === sz.option ? { ...o, values: sz.to } : o)) : srcOptions
  const sizeAt = sz ? srcOptions.findIndex((o) => o.name === sz.option) : -1
  const rankOf = (v: { options: string[] }) => (sizeAt < 0 ? 0 : SIZE_ORDER.indexOf(sizeVal(sz!.option, v.options[sizeAt] || "")))
  const srcVariants = before.variants.length ? before.variants : [{ title: "Default Title", price: String(price), sku: "", options: ["Default Title"] }]
  const variants = (sz ? [...srcVariants].sort((a, b) => rankOf(a) - rankOf(b)) : srcVariants)
    .map((v) => {
      // Quoted products: one price on every variant (owner rule), compare-at moving with it
      const diff = !job.onePrice && minSrc ? (Number(v.price) || minSrc) - minSrc : 0
      return {
        optionValues: options.map((o, i) => ({ optionName: o.name, name: sizeVal(o.name, v.options[i] || srcOptions[i].values[0]) })),
        price: (price + diff).toFixed(2),
        ...(job.compareAt && job.compareAt > price ? { compareAtPrice: job.compareAt.toFixed(2) } : {}),
        // Every product, every store (owner, 17 Dec 2026): charge taxes off, continue selling when out of stock on
        taxable: false,
        inventoryPolicy: "CONTINUE",
      }
    })

  const ext = (url: string) => (url.split("?")[0].match(/\.(jpe?g|png|webp|gif)$/i)?.[1] || "jpg").toLowerCase()
  const files = before.images.slice(0, 20).map((src, i) => ({
    originalSource: src,
    contentType: "IMAGE",
    alt: after.title,
    ...(after.fileNames[i] ? { filename: `${after.fileNames[i]}.${ext(src)}` } : {}),
  }))

  const run = (withFilenames: boolean) => shopify(job.store, `
    mutation productSet($input: ProductSetInput!) {
      productSet(synchronous: true, input: $input) {
        product { id handle }
        userErrors { field message }
      }
    }`, {
    input: {
      title: after.title,
      descriptionHtml,
      productType: draftType(after.title, before.productType || "", job.store) || undefined,
      // Not the competitor's own "Women" or "men-coats": those tags are our collections, and only our own sorting adds them
      // (owner, 31 Dec 2026). A men's product with the tag Women stood in both, and counted as sorted
      tags: before.tags.filter((t) => !GENDER_TAG.test(t.trim()) && !CATEGORY_TAG.test(t.trim())),
      status: "DRAFT", // owner rule: every upload goes in as a draft; only the Publish click makes it live
      productOptions: options.map((o, i) => ({ name: o.name, position: i + 1, values: o.values.map((v) => ({ name: v })) })),
      variants,
      files: withFilenames ? files : files.map(({ originalSource, contentType, alt }) => ({ originalSource, contentType, alt })),
    },
  }).catch((e) => { throw refusedOr(e) })
  let data
  try {
    data = await run(true)
  } catch (e) {
    // If this API version doesn't take custom file names, create it without them rather than fail
    if (e instanceof Error && /filename/i.test(e.message)) data = await run(false)
    else throw e
  }
  const r = data.productSet
  if (r.userErrors?.length) throw new DraftRefused(r.userErrors.map((e: { message: string }) => e.message).join("; "))
  if (before.url) await linkSourcePhotos(job.store, r.product.id, before.url)
  // sizes = the size names that were changed for this store, for a chart or photos that go by the old names
  return { id: r.product.id, handle: r.product.handle, sizes: sz ? { option: sz.option, map: sz.map } : null }
}

// ── 4. Publish: set ACTIVE and publish to every sales channel (Online Store, Google & YouTube, ...) and every catalog
// (owner, 17 Dec 2026: "only when turned on live it goes to all channels and all catalogs"), read back per publication
export async function publishInShopify(store: string, productGid: string): Promise<string[]> {
  const r = await publishEverywhere(store, productGid)
  return [...r.on, ...(r.missing.length ? [`NOT on: ${r.missing.join(", ")}`] : []), ...(r.note ? [r.note] : [])]
}

// Read back after publishing: status + the channels the product is really on
export async function liveState(store: string, productGid: string): Promise<{ status: string; channels: string[] }> {
  const d = await shopify(store, `query($id: ID!) { product(id: $id) { status resourcePublicationsV2(first: 20) { nodes { isPublished publication { name } } } } }`, { id: productGid })
  const p = d.product as { status: string; resourcePublicationsV2: { nodes: { isPublished: boolean; publication: { name: string } }[] } } | null
  if (!p) throw new Error("Product not found in Shopify")
  return { status: p.status, channels: p.resourcePublicationsV2.nodes.filter((n) => n.isPublished).map((n) => n.publication.name) }
}

// ── 5. Real status in Shopify (for the importer's sync): ACTIVE / DRAFT / ARCHIVED, null = deleted
export async function shopifyStatuses(store: string, productGids: string[]): Promise<Record<string, "ACTIVE" | "DRAFT" | "ARCHIVED" | null>> {
  const out: Record<string, "ACTIVE" | "DRAFT" | "ARCHIVED" | null> = {}
  const ids = productGids.map((g) => (g.startsWith("gid://") ? g : `gid://shopify/Product/${g}`))
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100)
    const data = await shopify(store, `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id status } } }`, { ids: chunk })
    const nodes = (data.nodes || []) as ({ id: string; status: "ACTIVE" | "DRAFT" | "ARCHIVED" } | null)[]
    chunk.forEach((id, k) => { out[id] = nodes[k]?.status ?? null })
  }
  return out
}

// The real price of each Shopify draft (lowest and highest variant price), so Product Launch shows what the draft
// really has and not only what the dashboard last wrote (owner, 17 Dec 2026: "how can i see if they have price
// already corrected based on usadrop quote"). The price range is one cheap field per product.
export async function shopifyPrices(store: string, productGids: string[]): Promise<Record<string, { min: number; max: number } | null>> {
  const out: Record<string, { min: number; max: number } | null> = {}
  const ids = productGids.map((g) => (g.startsWith("gid://") ? g : `gid://shopify/Product/${g}`))
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100)
    const data = await shopify(store, `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id priceRangeV2 { minVariantPrice { amount } maxVariantPrice { amount } } } } }`, { ids: chunk })
    const nodes = (data.nodes || []) as ({ id: string; priceRangeV2?: { minVariantPrice: { amount: string }; maxVariantPrice: { amount: string } } } | null)[]
    chunk.forEach((id, k) => {
      const r = nodes[k]?.priceRangeV2
      const min = Number(r?.minVariantPrice?.amount), max = Number(r?.maxVariantPrice?.amount)
      out[id] = r && Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null
    })
  }
  return out
}

// ── 6. Collections: a new draft goes into its right collections at once (owner, 17 Dec 2026: "for the new products it
// also goes to the right collections immediately"). The Google stores sort by tags: the gender collection ("Women",
// "Men": tag women / men) and one category collection ("Women's Dresses": tag women-dresses). Claude picks from the
// store's own collections; the product gets the tag(s) of each pick (hand-picked collections get the product added),
// then the collections are read back from Shopify. Home page, sale, price, gift and holiday collections are never
// chosen, nor a "New In" one. What Claude leaves out is filled in from the title (lib/collection-pick.ts; owner, 31 Dec
// 2026: "always already auto sort them in the right collections when importing"). Never throws.
const SKIP_COLLECTION = /home ?page|sale|clearance|under\s*[$£€]?\d|gift|christmas|stocking|black friday|best ?seller|^best$|\bnew (?:in|arrivals?|season)\b|what['’]?s new|just in\b/i
type ColRule = { column: string; relation: string; condition: string }
type StoreCol = { id: string; title: string; ruleSet: { appliedDisjunctively: boolean; rules: ColRule[] } | null }
type ColOption = PickOption & { label: string }
type Sortable = { title: string; productType: string; tags: string[] }
const said = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200)

// One more try after 2 s when Shopify or Claude was only busy (too many requests, an error at their side, no connection).
// Not after a slow first try: making a draft has 120 s in all, and the hourly job sorts what is left.
const BUSY = /^Shopify (?:429|5\d\d)|THROTTLED|didn't answer|too busy|overloaded|fetch failed|connection error|not valid JSON|unexpected token/i
async function twice<T>(work: () => Promise<T>, wrong: (r: T) => string | null = () => null): Promise<T> {
  const t0 = Date.now()
  const again = (m: string | null) => !!m && BUSY.test(m) && Date.now() - t0 < 30_000
  try {
    const r = await work()
    if (!again(wrong(r))) return r
  } catch (e) { if (!again(said(e))) throw e }
  await new Promise((r) => setTimeout(r, 2000))
  return work()
}

const readStoreCols = async (store: string): Promise<StoreCol[]> =>
  (await shopify(store, `{ collections(first: 250) { nodes { id title ruleSet { appliedDisjunctively rules { column relation condition } } } } }`, {})).collections.nodes || []

async function askPick(options: ColOption[], listing: Sortable): Promise<ColOption[]> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY missing")
  const res = await askSonnet(new Anthropic(), {
    model: "claude-sonnet-5-5",
    max_tokens: 300,
    system: `You sort a new fashion product into a store's collections. Pick ONLY option numbers from the list.
Pick: the gender collection ("Women" or "Men"; both only for a unisex product) and the ONE category collection that matches the product (e.g. "Women's Dresses"); when a collection has several tags, pick the tag that fits the product.
Never pick a collection for the other gender or a different product category. If nothing fits a step, skip it.
Return JSON only: {"pick": [1, 4]}`,
    messages: [{ role: "user", content: `Product title: ${listing.title}\nProduct type: ${listing.productType || "-"}\n\nOptions:\n${options.map((o, i) => `${i + 1}. ${o.label}`).join("\n")}` }],
  } as unknown as Anthropic.MessageCreateParamsNonStreaming, 20_000) // two tries (twice) = the 40 s one try had
  const out = (res.content as Anthropic.ContentBlock[]).filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("")
  let pick: unknown = null
  try { pick = JSON.parse(out.match(/\{[\s\S]*\}/)?.[0] || "null")?.pick } catch { /* said below */ }
  // No list = no answer, never "nothing fits"
  if (!Array.isArray(pick)) throw new Error("Claude's answer couldn't be read")
  return Array.from(new Set(pick.map(Number))).map((n) => options[n - 1]).filter((o): o is ColOption => !!o)
}

// The pick only (nothing changes): which collections and tags. Used by the draft step and by the Product Launch fix,
// which shows the pick first and then adds exactly those tags. own = the tags the product has in Shopify: a gender or
// category it already has is not picked again. missing + why = what no collection was found for; failed = Claude didn't
// answer, so the missing one isn't "nothing fits" but still to be looked at.
export type CollectionPlan = {
  want: string[]; tags: string[]; manual: { id: string; title: string }[]
  missing: ("gender" | "category")[]; why: string | null; needs: string | null; failed: string | null
  list: string | null // the store's sorting collections it was picked from; null = this store doesn't sort by gender + category tags
} | { error: string }
export async function planCollections(store: string, listing: Sortable, own: string[] = []): Promise<CollectionPlan> {
  try {
    const all = await readStoreCols(store)
    const sort = sortColsOf(store, all) // the back-check below sees a new collection at once too
    const usable = all.filter((c) => !SKIP_COLLECTION.test(c.title))
    // One option per way in: a hand-picked collection, or the tag(s) that put the product in a tag collection
    const options: ColOption[] = []
    for (const c of usable) {
      if (!c.ruleSet) { options.push({ label: `"${c.title}" (hand-picked)`, title: c.title, collectionId: c.id }); continue }
      const rules = c.ruleSet.rules || []
      if (!rules.length || !rules.every((r) => r.column === "TAG" && r.relation === "EQUALS")) continue // fills itself (price, title, …)
      if (c.ruleSet.appliedDisjunctively) for (const r of rules) options.push({ label: `"${c.title}" via tag ${r.condition}`, title: c.title, tags: [r.condition] })
      else options.push({ label: `"${c.title}" via tags ${rules.map((r) => r.condition).join(" + ")}`, title: c.title, tags: rules.map((r) => r.condition) })
    }
    if (!options.length) return { error: "the store has no tag or hand-picked collections to sort into" }
    let claude: ColOption[] = []
    let failed: string | null = null
    try { claude = await askPick(options, listing) } catch (e) { failed = said(e) }
    // One gender and one category (owner rule "1 gender + 1 category tag"; audit, 20 Dec 2026: a reply like [1, 5, 9]
    // put a draft in two category collections): the first of each Claude picked, both genders only for a unisex title
    const tagged = sortsByTag(options)
    if (!tagged && failed) return { error: failed }
    const r = tagged ? fillPick(options, claude, listing, own) : { picked: onePerKind(claude, listing.title), missing: [], why: null, needs: null }
    if (!tagged && !r.picked.length) return { error: "none matched, add it by hand" }
    return {
      want: Array.from(new Set(r.picked.map((o) => o.title))),
      tags: Array.from(new Set(r.picked.flatMap((o) => o.tags || []))),
      manual: r.picked.filter((o) => o.collectionId).map((o) => ({ id: o.collectionId!, title: o.title })),
      missing: r.missing, why: r.why, needs: r.needs, failed: r.missing.length ? failed : null, // the title knew both: Claude wasn't needed
      list: tagged ? sort.list : null,
    }
  } catch (e) {
    return { error: said(e) }
  }
}
// What is still missing, in the words of the notes and the pick list. "" = nothing, or a store that isn't sorted by tag
export const missingText = (p: Exclude<CollectionPlan, { error: string }>): string =>
  !p.missing.length ? "" : `NO ${p.missing.join(" and NO ")}: ${p.failed || p.why}`

// text = for the notes: which collections, and whether gender and category are both set. why = nothing in the store fits
// (not a failure); failed = Shopify or Claude didn't work, so it has to be tried again.
export type Sorted = { text: string; missing: ("gender" | "category")[]; why: string | null; failed: string | null; skipped?: boolean }
// listing null = the title and type the product has in Shopify now. draftOnly: a product that isn't a draft (any more) is
// left alone, checked right before anything is added (the hourly job never touches a live product).
export async function addToCollections(store: string, productGid: string, listing: Sortable | null, opts: { draftOnly?: boolean } = {}): Promise<Sorted> {
  const result = (text: string, more: Partial<Sorted> = {}): Sorted => ({ text: `collections: ${text}`, missing: [], why: null, failed: null, ...more })
  const both: Sorted["missing"] = ["gender", "category"]
  try {
    type Own = { status: string; title: string; productType: string; tags: string[] }
    const read = async () => (await twice(() => shopify(store, `query($id: ID!) { product(id: $id) { status title productType tags } }`, { id: productGid }))).product as Own | null | undefined
    const p = await read()
    if (opts.draftOnly && p?.status !== "DRAFT") return result("not a draft any more, left alone", { skipped: true })
    const about = listing || (p ? { title: p.title, productType: p.productType, tags: p.tags } : null)
    if (!about) return result("not in Shopify any more", { skipped: true })
    const plan = await twice(() => planCollections(store, about, p?.tags || []), (x) => ("error" in x ? x.error : x.failed))
    if ("error" in plan) return result(plan.error, { missing: both, failed: plan.error })
    const { tags, want, missing } = plan
    if (opts.draftOnly && want.length) { // Claude took a while: put live, or sorted by hand meanwhile = left alone
      const now = await read()
      if (now?.status !== "DRAFT" || now.tags.length !== p?.tags.length) return result("changed in Shopify meanwhile, left alone", { skipped: true })
    }
    if (tags.length) {
      const r = await twice(() => shopify(store, `mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`, { id: productGid, tags }))
      if (r.tagsAdd.userErrors?.length) {
        const no = `Shopify refused the tags (${r.tagsAdd.userErrors.map((e: { message: string }) => e.message).join("; ")})`
        return result(`${no}, add it by hand`, { missing: both, failed: no })
      }
    }
    for (const m of plan.manual) await twice(() => shopify(store, `mutation($id: ID!, $p: [ID!]!) { collectionAddProducts(id: $id, productIds: $p) { userErrors { message } } }`, { id: m.id, p: [productGid] }))
    // Read back: tag collections can take a moment to pick the product up
    let inNow: string[] = []
    let onNow: string[] = []
    let unread: string | null = null // the tags are added by now: a failed read back only says so
    try {
      for (let i = 0; want.length && i < 4; i++) {
        const d = await twice(() => shopify(store, `query($id: ID!) { product(id: $id) { tags collections(first: 30) { nodes { title } } } }`, { id: productGid }))
        inNow = ((d.product?.collections?.nodes || []) as { title: string }[]).map((c) => c.title)
        onNow = ((d.product?.tags || []) as string[]).map((t) => t.toLowerCase())
        if (want.every((t) => inNow.includes(t))) break
        await new Promise((r) => setTimeout(r, 2000))
      }
    } catch (e) { unread = said(e) }
    const lost = unread ? [] : tags.filter((t) => !onNow.includes(t.toLowerCase()))
    if (lost.length) return result(`tags ${lost.join(", ")} added, but not on the product when read back`, { missing: both, failed: "the tags aren't on the product" })
    // Only a real "nothing fits" is remembered: then it isn't asked again every hour
    if (missing.length && !plan.failed && plan.list) await rememberNoFit(productGid, { at: new Date().toISOString(), list: plan.list, why: plan.why || "", needs: plan.needs })
    const waiting = want.filter((t) => !inNow.includes(t)), there = want.filter((t) => inNow.includes(t)).join(", ")
    const where = !want.length ? "" : unread ? `${want.join(", ")} added, not read back (${unread})` : !waiting.length ? `${there} (read back)`
      : tags.length
        // Shopify sorts tag collections a few minutes after the tag is added (seen 17 Dec 2026), so a missing one here is normal
        ? `${there || "none yet"}; tags ${tags.join(", ")} added, Shopify adds it to ${waiting.join(", ")} within a few minutes`
        : `${there || "none yet"}; NOT yet in ${waiting.join(", ")}`
    const set = !plan.list || (unread && !missing.length) ? "" : missing.length ? missingText(plan) : "gender and category both set"
    return result([where, set].filter(Boolean).join("; "), { missing, why: plan.failed ? null : plan.why, failed: plan.failed })
  } catch (e) {
    return result(said(e), { missing: both, failed: said(e) })
  }
}

// Drafts nothing in the store fits (gloves in a store without accessories), so Claude isn't asked the same every hour: not
// again for 24 hours, unless the store's collections changed. One key in sync_status; Product Launch shows the reason.
const NO_FIT_KEY = "collections-no-fit"
type NoFit = { at: string; list: string; why: string; needs: string | null }
const NO_FIT_MS = 24 * 3_600_000
async function readNoFit(): Promise<Record<string, NoFit>> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", NO_FIT_KEY).maybeSingle()
  if (error) throw new Error(`Which drafts were already looked at couldn't be read: ${error.message}`)
  return (data?.result as Record<string, NoFit> | null) || {}
}
let savingNoFit: Promise<unknown> = Promise.resolve() // one after the other: the hourly job sorts a few at the same time
function rememberNoFit(gid: string, v: NoFit) {
  savingNoFit = savingNoFit.then(async () => {
    const fresh = Object.entries(await readNoFit()).filter(([, x]) => Date.now() - Date.parse(x.at) < NO_FIT_MS)
    await getServiceClient().from("sync_status").upsert({ key: NO_FIT_KEY, ran_at: v.at, ok: true, result: { ...Object.fromEntries(fresh), [gid]: v } }, { onConflict: "key" })
  }).catch(() => {}) // not saved = asked once more next hour
  return savingNoFit
}

// ── 6b. Collections back-check (owner, 17 Dec 2026: "Yes, add the check"): every Shopify draft is read on each Product
// Launch load: is it in a gender collection (tag women / men) and in a category collection (tag women-… / men-…)?
// "tagged" = it has the tag but Shopify hasn't sorted it yet (that takes ~2 minutes); "missing" = no tag, nothing will
// put it there. A store without such tag collections isn't checked (never a guess).
type SortCols = { gender: Map<string, string[]>; category: Map<string, string[]>; list: string } // collection title -> its tags; list = all of it as one short code, another code = the collections changed
const sortCache = new Map<string, { at: number; v: SortCols }>()
async function sortCollections(store: string): Promise<SortCols> {
  const hit = sortCache.get(store)
  if (hit && Date.now() - hit.at < 10 * 60000) return hit.v
  return sortColsOf(store, await readStoreCols(store))
}
function sortColsOf(store: string, all: StoreCol[]): SortCols {
  const v: SortCols = { gender: new Map(), category: new Map(), list: "" }
  for (const c of all) {
    if (SKIP_COLLECTION.test(c.title) || !c.ruleSet) continue
    const rules = c.ruleSet.rules || []
    if (!rules.length || !rules.every((r) => r.column === "TAG" && r.relation === "EQUALS")) continue
    const tags = rules.map((r) => r.condition.toLowerCase())
    if (tags.every((t) => GENDER_TAG.test(t))) v.gender.set(c.title, tags)
    else if (tags.some((t) => CATEGORY_TAG.test(t))) v.category.set(c.title, tags)
  }
  const text = [...Array.from(v.gender), ...Array.from(v.category)].map(([t, tags]) => `${t}=${tags.join("+")}`).sort().join("|")
  let code = 5381
  for (let i = 0; i < text.length; i++) code = ((code * 33) ^ text.charCodeAt(i)) >>> 0
  v.list = `${v.gender.size + v.category.size}-${code.toString(36)}`
  sortCache.set(store, { at: Date.now(), v })
  return v
}
export type ColState = "in" | "tagged" | "missing"
// why = looked at in the last 24 hours and nothing in the store fits; empty on a missing one = the hourly job sorts it
export type ColCheck = ColInfo & { gender: ColState; category: ColState }
export async function draftCollections(store: string, productGids: string[]): Promise<Record<string, ColCheck>> {
  const sort = await sortCollections(store)
  if (!sort.gender.size || !sort.category.size) return {}
  const out: Record<string, ColCheck> = {}
  const ids = productGids.map((g) => (g.startsWith("gid://") ? g : `gid://shopify/Product/${g}`))
  const state = (inCols: string[], tags: string[], kind: Map<string, string[]>): ColState =>
    inCols.some((t) => kind.has(t)) ? "in" : Array.from(kind.values()).some((ts) => ts.some((t) => tags.includes(t))) ? "tagged" : "missing"
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50)
    const data = await shopify(store, `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id tags collections(first: 30) { nodes { title } } } } }`, { ids: chunk })
    const nodes = (data.nodes || []) as ({ id: string; tags: string[]; collections: { nodes: { title: string }[] } } | null)[]
    chunk.forEach((id, k) => {
      const n = nodes[k]
      if (!n?.collections) return
      const inCols = n.collections.nodes.map((c) => c.title)
      const tags = (n.tags || []).map((t) => t.toLowerCase())
      out[id] = { gender: state(inCols, tags, sort.gender), category: state(inCols, tags, sort.category), in: inCols }
    })
  }
  const lost = Object.entries(out).filter(([, c]) => c.gender === "missing" || c.category === "missing")
  const seen = lost.length ? await readNoFit() : {}
  for (const [id, c] of lost) {
    const m = seen[id]
    if (m && m.list === sort.list && Date.now() - Date.parse(m.at) < NO_FIT_MS) Object.assign(c, { why: m.why, needs: m.needs, at: m.at })
  }
  return out
}

// ── 2b. Second check: run the GMC/SOP check on the new listing and send every text problem back to Claude
// to fix (max 2 rounds). Keeps the version with the fewest problems, so a listing reaches Check already clean.
const TEXT_FIELDS = new Set(["Title", "Description", "Key features", "File names", "Text"])
export async function writeAndCheckListing(
  src: SourceProduct, store: string, extraNotes: string | undefined,
  check: (l: GeneratedListing) => { level: string; field: string; message: string }[],
): Promise<GeneratedListing> {
  const t0 = Date.now()
  let best = await generateListing(src, store, extraNotes)
  const problemsOf = (l: GeneratedListing) => check(l).filter((i) => TEXT_FIELDS.has(i.field))
  let problems = problemsOf(best)
  const first = problems.length
  let rounds = 0
  // max 2 fix rounds, and none that would start after 70 s (the route stops at 120 s)
  while (problems.length && rounds < 2 && Date.now() - t0 < 70_000) {
    rounds++
    const next = await generateListing(src, store, extraNotes, { previous: best, problems: problems.map((p) => `${p.field}: ${p.message}`) }).catch(() => null)
    if (!next || !next.title) break
    const np = problemsOf(next)
    if (np.length <= problems.length) { best = next; problems = np }
  }
  best.check = first === 0
    ? "Second check: no problems found."
    : problems.length === 0
      ? `Second check: found ${first} problem${first === 1 ? "" : "s"} and fixed ${first === 1 ? "it" : "all"} (${rounds} round${rounds === 1 ? "" : "s"}).`
      : `Second check: fixed ${Math.max(0, first - problems.length)} of ${first}; ${problems.length} left after ${rounds} rounds, see below.`
  return best
}

// ── 7. Photo check right after the draft: did Shopify process every photo, and is each big enough for
// Google (clothing: at least 250 × 250)? A photo Shopify couldn't process is what Merchant Center later
// reports as "Image not processed". Waits up to ~12 s for processing. Never throws.
export async function checkPhotos(store: string, productGid: string): Promise<string> {
  try {
    type M = { status: string; image?: { width: number; height: number } | null }
    let media: M[] = []
    for (let i = 0; i < 4; i++) {
      const d = await shopify(store, `query($id: ID!) { product(id: $id) { media(first: 50) { nodes { status ... on MediaImage { image { width height } } } } } }`, { id: productGid })
      media = d.product?.media?.nodes || []
      if (!media.some((m) => m.status === "UPLOADED" || m.status === "PROCESSING")) break
      await new Promise((r) => setTimeout(r, 3000))
    }
    if (!media.length) return "photos: none in Shopify, add photos before publishing"
    const failed = media.filter((m) => m.status === "FAILED").length
    const busy = media.filter((m) => m.status === "UPLOADED" || m.status === "PROCESSING").length
    const small = media.filter((m) => m.image && (m.image.width < 250 || m.image.height < 250)).length
    const ok = media.length - failed - busy
    const parts = [`photos: ${ok} of ${media.length} ready`]
    if (failed) parts.push(`${failed} failed to process (remove or replace before publishing)`)
    if (busy) parts.push(`${busy} still processing`)
    if (small) parts.push(`${small} smaller than 250 px (Google may reject)`)
    return parts.join(", ")
  } catch (e) {
    return `photos: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200)
  }
}
