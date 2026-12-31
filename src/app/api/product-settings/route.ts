// Product settings in every store (owner, 17 Dec 2026: "charge taxes is off, and continue selling when out of stock on
// always … all new and old products all stores. and only when turned on live it goes to all channels and all catalogs").
// GET ?store=<name>[&channels=0]: read-only scan of one store (or every store without ?store): products with charge taxes
//   on or "continue selling" off, and live products missing a sales channel or catalog. Nothing changes.
// POST { store, ids }: charge taxes off + continue selling on for those products (max 40 per call), read back. Owner only.
// POST { store, ids, channels: true }: those live products onto every sales channel and catalog (max 40), read back.
// POST { store, ids, collections: true[, dry: true] }: those products into their right collections, the same step a new
//   draft gets (max 15 per call); dry = only say what it would add.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { scanStore, scanSettings, applySettings, publishLiveEverywhere, collectionsReport, addApprovedTags } from "@/lib/product-settings"
import { SHOPIFY_STORES } from "@/lib/constants"
import { addToCollections, missingText, planCollections } from "@/lib/listing-workflow"
import { shopify } from "@/lib/gmc-health"

export const dynamic = "force-dynamic"
export const maxDuration = 300

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const store = req.nextUrl.searchParams.get("store")
  const channels = req.nextUrl.searchParams.get("channels") !== "0"
  try {
    if (store) {
      if (!SHOPIFY_STORES[store]) return NextResponse.json({ error: `Unknown store ${store}` }, { status: 400 })
      // ?collections=1: every collection with its rules + which collections each product is in (read-only)
      if (req.nextUrl.searchParams.get("collections") === "1") return NextResponse.json(await collectionsReport(store))
      return NextResponse.json({ stores: [await scanStore(store, channels)] })
    }
    return NextResponse.json({ stores: await scanSettings(channels) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const body = (await req.json().catch(() => ({}))) as { store?: string; ids?: unknown[]; channels?: boolean; collections?: boolean; dry?: boolean; tags?: { id: string; tags: string[]; want: string[] }[] }
  if (!body.store || !SHOPIFY_STORES[body.store]) return NextResponse.json({ error: "Pick a store" }, { status: 400 })
  // { store, tags: [{ id, tags, want }] }: the exact tags from a list the owner approved, collections read back (max 20)
  if (Array.isArray(body.tags)) {
    const items = body.tags.filter((t) => /^\d{6,}$/.test(String(t.id)) && Array.isArray(t.tags) && t.tags.every((x) => typeof x === "string" && x.length < 60))
      .map((t) => ({ id: String(t.id), tags: t.tags, want: Array.isArray(t.want) ? t.want.map(String) : [] }))
    if (!items.length) return NextResponse.json({ error: "No products" }, { status: 400 })
    try { return NextResponse.json({ results: await addApprovedTags(body.store, items), left: Math.max(0, items.length - 20) }) }
    catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
  }
  const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter((x) => /^\d{6,}$/.test(x))
  if (!ids.length) return NextResponse.json({ error: "No product ids" }, { status: 400 })
  try {
    if (body.collections) {
      const store = body.store
      const out: { id: string; title: string; result: string; plan?: { want: string[]; tags: string[] } | { error: string } }[] = []
      for (const id of ids.slice(0, 15)) {
        const j = await shopify<{ product?: { title: string; product_type: string; tags: string } }>(store, `products/${id}.json?fields=id,title,product_type,tags`).catch(() => ({ product: undefined }))
        if (!j.product) { out.push({ id, title: "", result: "not in Shopify" }); continue }
        const listing = { title: j.product.title, productType: j.product.product_type, tags: j.product.tags.split(",").map((t) => t.trim()).filter(Boolean) }
        // dry: the pick only (the page shows it, then adds exactly those tags with { tags })
        if (body.dry) {
          const plan = await planCollections(store, listing, listing.tags)
          out.push({ id, title: j.product.title, result: "error" in plan ? plan.error : [plan.want.length ? `would add ${plan.want.join(", ")}` : "", missingText(plan)].filter(Boolean).join("; ") || "already in its collections", plan })
          continue
        }
        const { text: result } = await addToCollections(store, `gid://shopify/Product/${id}`, listing)
        out.push({ id, title: j.product.title, result })
      }
      return NextResponse.json({ results: out, left: Math.max(0, ids.length - 15) })
    }
    return NextResponse.json(body.channels ? await publishLiveEverywhere(body.store, ids) : await applySettings(body.store, ids))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
