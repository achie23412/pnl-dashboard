import { NextRequest, NextResponse } from "next/server"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"

export const maxDuration = 60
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

// Round to nearest x4.95 or x9.95 (spaced 5 apart)
function roundTo95(price: number): number {
  const n = Math.round((price + 0.05) / 5)
  return Math.max(4.95, n * 5 - 0.05)
}

// Discount tiers: 40%, 50%, 60%, 70% off, or none
type Tier = 40 | 50 | 60 | 70 | 0
const TIERS: Tier[] = [40, 50, 60, 70, 0]
const WEIGHTS = [20, 20, 20, 20, 20] // even distribution across products

function pickTier(index: number, total: number): Tier {
  // Deterministic distribution based on position
  const cumulative = WEIGHTS.reduce<number[]>((acc, w, i) => [...acc, (acc[i - 1] || 0) + w], [])
  const bucket = ((index * 100) / total) % 100
  for (let i = 0; i < cumulative.length; i++) {
    if (bucket < cumulative[i]) return TIERS[i]
  }
  return 0
}

function compareAtPrice(salePrice: number, discountPct: Tier): number | null {
  if (discountPct === 0) return null
  const raw = salePrice / (1 - discountPct / 100)
  return roundTo95(raw)
}

type Variant = { id: string; price: string; compareAtPrice: string | null }
type Product = {
  id: string
  title: string
  handle: string
  variants: { edges: { node: Variant }[] }
}

async function fetchAllProducts(): Promise<Product[]> {
  const all: Product[] = []
  let cursor: string | null = null
  for (let page = 0; page < 50; page++) {
    const after = cursor ? `, after: "${cursor}"` : ""
    const data = await shopifyGql(`{
      products(first: 50, query: "vendor:Helen Downey"${after}) {
        edges {
          node {
            id title handle
            variants(first: 100) { edges { node { id price compareAtPrice } } }
          }
          cursor
        }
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

// GET: preview the pricing changes (dry run)
export async function GET() {
  const products = await fetchAllProducts()
  const preview: {
    title: string; id: string
    currentPrice: number; newPrice: number
    tier: Tier; compareAt: number | null
    variantCount: number
  }[] = []

  // Shuffle deterministically for a natural mix
  const shuffled = products.map((p, i) => ({ p, i }))
  shuffled.sort((a, b) => {
    const ha = a.p.handle.charCodeAt(0) * 1000 + a.p.handle.charCodeAt(1)
    const hb = b.p.handle.charCodeAt(0) * 1000 + b.p.handle.charCodeAt(1)
    return ha - hb
  })

  for (let idx = 0; idx < shuffled.length; idx++) {
    const { p } = shuffled[idx]
    const variants = p.variants.edges.map((e) => e.node)
    const minPrice = Math.min(...variants.map((v) => Number(v.price)).filter((n) => n > 0))
    if (!minPrice || !isFinite(minPrice)) continue
    const newPrice = roundTo95(minPrice)
    const tier = pickTier(idx, shuffled.length)
    const cmp = compareAtPrice(newPrice, tier)

    preview.push({
      title: p.title,
      id: p.id,
      currentPrice: minPrice,
      newPrice,
      tier,
      compareAt: cmp,
      variantCount: variants.length,
    })
  }

  const tierCounts = { 0: 0, 40: 0, 50: 0, 60: 0, 70: 0 }
  for (const p of preview) tierCounts[p.tier]++

  return NextResponse.json({
    total: preview.length,
    tierDistribution: tierCounts,
    priceRange: {
      min: Math.min(...preview.map((p) => p.newPrice)),
      max: Math.max(...preview.map((p) => p.newPrice)),
      avgCompareAt: Math.round(preview.filter((p) => p.compareAt).reduce((s, p) => s + p.compareAt!, 0) / preview.filter((p) => p.compareAt).length * 100) / 100,
    },
    sample: preview.slice(0, 20),
  })
}

// POST { confirm: true, offset?: number, limit?: number } — apply pricing to Shopify in batches
// Default batch size 40 to stay within 60s Hobby limit
export async function POST(req: NextRequest) {
  const body = await req.json()
  if (!body.confirm) return NextResponse.json({ error: "Pass { confirm: true } to apply pricing" }, { status: 400 })

  const products = await fetchAllProducts()
  const shuffled = products.map((p, i) => ({ p, i }))
  shuffled.sort((a, b) => {
    const ha = a.p.handle.charCodeAt(0) * 1000 + a.p.handle.charCodeAt(1)
    const hb = b.p.handle.charCodeAt(0) * 1000 + b.p.handle.charCodeAt(1)
    return ha - hb
  })

  const batchOffset = body.offset ?? 0
  const batchLimit = body.limit ?? 40
  const slice = shuffled.slice(batchOffset, batchOffset + batchLimit)

  const db = getServiceClient()
  let updated = 0
  let errors = 0

  for (let i = 0; i < slice.length; i++) {
    const idx = batchOffset + i
    const { p } = slice[i]
    const variants = p.variants.edges.map((e) => e.node)
    const minPrice = Math.min(...variants.map((v) => Number(v.price)).filter((n) => n > 0))
    if (!minPrice || !isFinite(minPrice)) continue

    const newPrice = roundTo95(minPrice)
    const tier = pickTier(idx, shuffled.length)
    const cmp = compareAtPrice(newPrice, tier)

    const variantUpdates = variants.map((v) => {
      const origPrice = Number(v.price) || minPrice
      const diff = origPrice - minPrice
      const vPrice = roundTo95(newPrice + diff)
      const vCmp = cmp ? roundTo95(cmp + diff) : null
      return {
        id: v.id,
        price: vPrice.toFixed(2),
        compareAtPrice: vCmp && vCmp > vPrice ? vCmp.toFixed(2) : null,
      }
    })

    try {
      await shopifyGql(`
        mutation($variants: [ProductVariantsBulkInput!]!, $productId: ID!) {
          productVariantsBulkUpdate(variants: $variants, productId: $productId) {
            userErrors { field message }
          }
        }
      `, { productId: p.id, variants: variantUpdates })

      await db
        .from("listing_jobs")
        .update({ price: newPrice, updated_at: new Date().toISOString() })
        .eq("shopify_product_id", p.id)
        .eq("store", STORE)

      updated++
    } catch (e) {
      errors++
      if (errors > 10) break
    }
  }

  const nextOffset = batchOffset + batchLimit
  return NextResponse.json({
    updated, errors, total: shuffled.length,
    batch: { offset: batchOffset, limit: batchLimit, processed: slice.length },
    next: nextOffset < shuffled.length ? nextOffset : null,
  })
}
