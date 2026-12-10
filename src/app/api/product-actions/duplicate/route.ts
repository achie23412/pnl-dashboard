// Bestseller duplicate (coach Kevin, 10 Dec 2026): copy a top-10 bestseller of a Google store into a NEW product at
// a higher price (~30% COGS), with a slightly different title and description written by the owner's GMC SEO listing
// prompt (word for word, lib/listing-sop.ts). Always created as a DRAFT (owner rule); the original is not touched.
// A draft is not in the Google feed, so it uses no feed room until it is published. Owner only.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { shopify, isGoogleStore } from "@/lib/gmc-health"
import { findProductIds } from "@/lib/product-apply"
import { generateListing, createDraftInShopify, adminUrl, type SourceProduct } from "@/lib/listing-workflow"
import { getServiceClient } from "@/lib/supabase"

export const maxDuration = 300

type RestProduct = {
  title: string; body_html: string | null; vendor: string; product_type: string; tags: string
  images: { src: string }[]; options: { name: string; values: string[] }[]
  variants: { title: string; price: string; sku: string | null; option1: string | null; option2: string | null; option3: string | null }[]
}
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const { store, product_name, price } = await req.json().catch(() => ({}))
  const newPrice = Number(price)
  if (!store || !product_name || !(newPrice > 0)) return NextResponse.json({ error: "store, product_name and price are needed" }, { status: 400 })
  if (!isGoogleStore(store)) return NextResponse.json({ error: "Bestseller duplicates are for the Google stores only" }, { status: 400 })
  try {
    const ids = await findProductIds(store, product_name, [])
    if (!ids.length) return NextResponse.json({ error: "Product not found in Shopify by its title" }, { status: 404 })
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
      images: (p.images || []).map((i) => i.src),
      options: (p.options || []).map((o) => ({ name: o.name, values: o.values || [] })),
      variants,
      price: minPrice !== null && Number.isFinite(minPrice) ? minPrice : null,
    }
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
    return NextResponse.json({ ok: true, title: listing.title, url: adminUrl(store, draft.id) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
