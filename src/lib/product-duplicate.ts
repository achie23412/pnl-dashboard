// Bestseller duplicate (coach Kevin, 10 Dec 2026): copy a top-10 bestseller of a Google store into a NEW product at
// a higher price (~30% COGS), with a slightly different title and description written by the owner's GMC SEO listing
// prompt (word for word, lib/listing-sop.ts). Created as a draft first (photos are added to the draft); Product Actions
// then puts it live right away, because the owner approved it there (owner, 16 Dec 2026). The original is not touched.
// A draft is not in the Google feed, so it uses no feed room until it is published. Run from Today's batch
// (Approve and apply, kind "duplicate").
import { SIZE_OPTION } from "@/lib/size-format"
import { sizeTodoFor } from "@/lib/size-todo"
import { foundSizes, foundTodo } from "@/lib/size-check"
import { shopify } from "@/lib/gmc-health"
import { findProductIds } from "@/lib/product-apply"
import { generateListing, createDraftInShopify, adminUrl, type SourceProduct } from "@/lib/listing-workflow"
import { getServiceClient } from "@/lib/supabase"
import { newAngles, higgsfieldConfigured, isNoCredits } from "@/lib/higgsfield"
import { newAnglesOpenAI, openaiImagesConfigured } from "@/lib/openai-images"

type RestProduct = {
  title: string; body_html: string | null; vendor: string; product_type: string; tags: string
  images: { src: string }[]; options: { name: string; values: string[] }[]
  variants: { title: string; price: string; sku: string | null; option1: string | null; option2: string | null; option3: string | null }[]
}
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

// Photos (owner, 10 Dec 2026, after Kevin: changing photos is optional): the copy keeps the original's photos in the
// same order. Higgsfield adds a side and a back view when the Higgsfield account has credits; otherwise OpenAI's image
// model (ChatGPT) makes them, when OPENAI_API_KEY is set (owner, 10 Dec 2026). Neither → no new photos.
export async function createBestsellerDuplicate(store: string, product_name: string, newPrice: number): Promise<{ title: string; url: string; gid: string; aiPhotos: number; aiNote: string; aiBy: string }> {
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
  src.images = (p.images || []).map((i) => i.src)
  // The original still has wrong size numbers: the copy starts with the right ones (19 Dec 2026)
  const todo = sizeTodoFor(store, ids[0], src.options) || foundTodo(await foundSizes(), store, ids[0], src.options)
  if (todo?.kind === "numbers" && !todo.optional) {
    const at = src.options.findIndex((o) => SIZE_OPTION.test(o.name))
    src.options[at] = { ...src.options[at], values: src.options[at].values.map((v) => todo.map[v] || v) }
    for (const v of src.variants) v.options[at] = todo.map[v.options[at]] || v.options[at]
  }
  const notes = `This is a second listing of a product that already sells in this store, at a higher price. Write a clearly different title (other wording and word order, same product facts) and a different description from the current ones. Current title: "${p.title}".`
  const listing = await generateListing(src, store, notes)
  if (!listing.title || !/[a-z]{3}/i.test(listing.title)) throw new Error("No usable title came back from the listing prompt")
  if (norm(listing.title) === norm(p.title)) throw new Error("The new title is the same as the original; try again")
  const draft = await createDraftInShopify({ store, before: src, after: listing, price: newPrice })
  const old = src.price || 0
  // This row is what stops a second copy later: tried twice, and when it still isn't saved the result says so (audit, 22 Dec 2026)
  const saveCopy = () => getServiceClient().from("price_changes").insert({
    product_name, store, old_price: old, new_price: newPrice, change_pct: old ? Math.round(((newPrice - old) / old) * 1000) / 10 : null,
    rule: "duplicate", status: "duplicated", applied_at: new Date().toISOString(),
  })
  const notSaved = (await saveCopy()).error && (await saveCopy()).error
  // New angles: Higgsfield first; no credits (or not connected) → OpenAI (ChatGPT images). Owner choice: 2 per copy.
  let aiPhotos = 0, aiNote = "", aiBy = ""
  const own = (p.images || []).map((i) => i.src)
  const pid = draft.id.split("/").pop()
  const add = async (image: Record<string, string>, label: string, errs: string[]) => {
    try {
      await shopify(store, `products/${pid}/images.json`, { method: "POST", body: { image: { ...image, alt: `${listing.title} - ${label}` } } })
      aiPhotos++
    } catch (e) { errs.push(`${label}: adding to Shopify failed (${e instanceof Error ? e.message.slice(0, 80) : String(e)})`) }
  }
  let hfSkipped = !higgsfieldConfigured()
  const aiNotes: string[] = notSaved ? [`copy made, but not saved in the list (${notSaved.message}): don't approve it again`] : []
  if (!hfSkipped) {
    const r = await newAngles(own.slice(0, 3)).catch((e) => ({ photos: [], errors: [e instanceof Error ? e.message : String(e)] }))
    for (const ph of r.photos) await add({ src: ph.url }, ph.label, r.errors)
    if (r.photos.length) aiBy = "Higgsfield"
    // No credits: skipped, nothing charged, not an error
    if (r.errors.some(isNoCredits)) { hfSkipped = true; aiNotes.push("Higgsfield skipped: no credits") }
    else if (r.errors.length) aiNotes.push(`Higgsfield ${r.errors.join("; ")}`)
  }
  if (hfSkipped && !aiPhotos && openaiImagesConfigured()) {
    const r = await newAnglesOpenAI(own.slice(0, 3))
    for (const ph of r.photos) await add({ attachment: ph.attachment, filename: `${pid}-${ph.label.replace(/\s+/g, "-")}.png` }, ph.label, r.errors)
    if (r.photos.length) aiBy = "ChatGPT (OpenAI)"
    if (r.errors.length) aiNotes.push(`OpenAI ${r.errors.join("; ")}`)
  } else if (hfSkipped && !aiPhotos) aiNotes.push("no new angles: no Higgsfield credits and OpenAI isn't connected")
  aiNote = aiNotes.join(" · ")
  return { title: listing.title, url: adminUrl(store, draft.id), gid: draft.id, aiPhotos, aiNote, aiBy }
}
