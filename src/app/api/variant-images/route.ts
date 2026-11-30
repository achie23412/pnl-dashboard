// Backfill: give each colour variant its own photo on products that were imported before the
// importers did this (see src/lib/variant-images.ts). Uses the source link saved on the import job.
//   GET  ?store=Helen%20Downey&offset=0&limit=15   → dry run: what would be linked, nothing written
//   POST { store, confirm: true, offset, limit }     → writes the links for that batch
// Batches keep each call under the 60 s Vercel limit; call again with next_offset until done.
// Only variants without a photo are changed; products stay draft/active as they are.
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { SHOPIFY_STORES } from "@/lib/constants"
import { fetchSourceJson, linkVariantImages, type LinkResult } from "@/lib/variant-images"

export const maxDuration = 60
export const dynamic = "force-dynamic"

type Job = { shopify_product_id: string | null; source_url: string | null }

async function productsFor(store: string) {
  const db = getServiceClient()
  const [a, b] = await Promise.all([
    db.from("listing_jobs").select("shopify_product_id,source_url").eq("store", store).not("shopify_product_id", "is", null),
    db.from("import_jobs").select("shopify_product_id,source_url").eq("store", store).not("shopify_product_id", "is", null),
  ])
  const seen = new Map<string, string>()
  for (const j of [...((a.data || []) as Job[]), ...((b.data || []) as Job[])]) {
    if (!j.shopify_product_id || !j.source_url) continue
    const id = String(j.shopify_product_id).split("/").pop() as string
    if (!seen.has(id)) seen.set(id, j.source_url)
  }
  return Array.from(seen.entries()).map(([id, url]) => ({ id, url }))
}

async function run(store: string, offset: number, limit: number, dryRun: boolean) {
  const all = await productsFor(store)
  const batch = all.slice(offset, offset + limit)
  const results: (LinkResult & { error?: string })[] = []
  for (const p of batch) {
    try {
      const src = await fetchSourceJson(p.url)
      results.push(await linkVariantImages(store, p.id, src, dryRun))
    } catch (e) {
      results.push({ productId: p.id, linked: 0, alreadyLinked: 0, noMatch: 0, error: e instanceof Error ? e.message : String(e) })
    }
  }
  const next = offset + batch.length
  return {
    dry_run: dryRun,
    total_products: all.length,
    offset,
    next_offset: next < all.length ? next : null,
    variants_linked: results.reduce((s, r) => s + r.linked, 0),
    products_changed: results.filter((r) => r.linked > 0).length,
    errors: results.filter((r) => r.error).length,
    results,
  }
}

function params(store: unknown, offset: unknown, limit: unknown) {
  const s = String(store || "")
  if (!SHOPIFY_STORES[s]) throw new Error(`Unknown store "${s}"`)
  return { store: s, offset: Math.max(0, Number(offset) || 0), limit: Math.min(25, Math.max(1, Number(limit) || 15)) }
}

export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams
    const p = params(q.get("store"), q.get("offset"), q.get("limit"))
    return NextResponse.json(await run(p.store, p.offset, p.limit, true))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    if (body.confirm !== true) return NextResponse.json({ error: "Send confirm: true to write. GET is the dry run." }, { status: 400 })
    const p = params(body.store, body.offset, body.limit)
    return NextResponse.json(await run(p.store, p.offset, p.limit, false))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}
