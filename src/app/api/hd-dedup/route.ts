import { NextRequest, NextResponse } from "next/server"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"

export const maxDuration = 300
export const dynamic = "force-dynamic"

const API_VERSION = "2026-10"
const STORE = "Helen Downey"

async function shopifyGql(query: string, variables: Record<string, unknown>) {
  const cfg = SHOPIFY_STORES[STORE]
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error("No Shopify token for Helen Downey")
  const res = await fetch(`https://${cfg.domain}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  })
  const json = await res.json()
  if (!res.ok || json.errors) throw new Error(`Shopify ${res.status}: ${JSON.stringify(json.errors || json).slice(0, 500)}`)
  return json.data
}

type Product = { id: string; title: string; handle: string; createdAt: string; status: string }

async function fetchAllProducts(): Promise<Product[]> {
  const all: Product[] = []
  let cursor: string | null = null
  for (let page = 0; page < 50; page++) {
    const after = cursor ? `, after: "${cursor}"` : ""
    const data = await shopifyGql(`{
      products(first: 50, query: "vendor:Helen Downey"${after}) {
        edges { node { id title handle createdAt status } cursor }
        pageInfo { hasNextPage }
      }
    }`, {})
    const edges = data.products.edges || []
    for (const e of edges) {
      all.push(e.node)
      cursor = e.cursor
    }
    if (!data.products.pageInfo.hasNextPage) break
  }
  return all
}

// GET: scan for duplicates (dry run)
export async function GET() {
  const products = await fetchAllProducts()
  const byTitle = new Map<string, Product[]>()
  for (const p of products) {
    const key = p.title.trim().toLowerCase()
    byTitle.set(key, [...(byTitle.get(key) || []), p])
  }
  const dupes: { title: string; count: number; keep: string; delete: string[] }[] = []
  let deleteCount = 0
  for (const group of Array.from(byTitle.values())) {
    if (group.length <= 1) continue
    group.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const keep = group[0]
    const toDelete = group.slice(1)
    dupes.push({ title: keep.title, count: group.length, keep: keep.id, delete: toDelete.map((p) => p.id) })
    deleteCount += toDelete.length
  }
  return NextResponse.json({
    total_products: products.length,
    unique_titles: byTitle.size,
    duplicate_groups: dupes.length,
    products_to_delete: deleteCount,
    products_to_keep: products.length - deleteCount,
    dupes: dupes.slice(0, 20),
  })
}

// POST { confirm: true } — actually delete the duplicates
export async function POST(req: NextRequest) {
  const body = await req.json()
  if (!body.confirm) return NextResponse.json({ error: "Pass { confirm: true } to actually delete duplicates" }, { status: 400 })

  const products = await fetchAllProducts()
  const byTitle = new Map<string, Product[]>()
  for (const p of products) {
    const key = p.title.trim().toLowerCase()
    byTitle.set(key, [...(byTitle.get(key) || []), p])
  }

  const db = getServiceClient()
  let deleted = 0
  let errors = 0
  const results: { title: string; kept: string; deleted: string[]; errors: string[] }[] = []

  for (const group of Array.from(byTitle.values())) {
    if (group.length <= 1) continue
    group.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const keep = group[0]
    const toDelete = group.slice(1)
    const deletedIds: string[] = []
    const errs: string[] = []

    // Update listing_jobs: point any rows referencing deleted products to the kept one
    for (const dup of toDelete) {
      await db
        .from("listing_jobs")
        .update({ shopify_product_id: keep.id, updated_at: new Date().toISOString() })
        .eq("shopify_product_id", dup.id)
        .eq("store", STORE)
    }

    // Delete duplicates from Shopify (batch up to 10 per mutation)
    for (const dup of toDelete) {
      try {
        await shopifyGql(`mutation($id: ID!) { productDelete(input: { id: $id }) { deletedProductId userErrors { message } } }`, { id: dup.id })
        deletedIds.push(dup.id)
        deleted++
      } catch (e) {
        errs.push(`${dup.id}: ${e instanceof Error ? e.message : String(e)}`)
        errors++
      }
    }
    results.push({ title: keep.title, kept: keep.id, deleted: deletedIds, errors: errs })
  }

  // Also clean up import_jobs that reference deleted products
  const deletedGids = results.flatMap((r) => r.deleted)
  if (deletedGids.length) {
    await db.from("import_jobs").delete().in("shopify_product_id", deletedGids).eq("store", STORE)
  }

  return NextResponse.json({ deleted, errors, kept: products.length - deleted, results: results.slice(0, 20) })
}
