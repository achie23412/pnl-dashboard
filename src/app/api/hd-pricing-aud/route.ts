import { NextRequest, NextResponse } from "next/server"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"

// Helen Downey repricing in AUD (user decision 2026-12-01):
//   selling price = competitor's price (per variant) converted to AUD at the latest ECB rate,
//   rounded to the nearest x4.95 / x9.95.
//   "was" price = same discount tier the product already has (40/50/60/70%), recomputed from the new price.
// GET = dry run (nothing written). POST { confirm: true, offset?, limit? } = apply in batches.

export const maxDuration = 60
export const dynamic = "force-dynamic"

const API_VERSION = "2026-10"
const STORE = "Helen Downey"

// Base currency of each source shop (from each shop's /meta.json, checked 2026-12-01)
const SOURCE_CURRENCY: Record<string, "AUD" | "USD" | "GBP"> = {
  "goldensandsboutique.com": "AUD", "driftandtide.com": "AUD", "cocosydney.co": "AUD", "byemiliarose.com": "AUD",
  "aussie-flair.com": "AUD", "aureliasun.com": "AUD", "adrielfashion.com": "AUD", "byseabourne.com": "AUD",
  "sydneyambrose.co": "AUD", "ellenausley.com": "AUD", "sage-sydney.co": "AUD",
  "chatham-heritage.com": "USD", "theodoretownsend.com": "USD", "danielandcharles.com": "USD",
  "buchanan-albert.com": "USD", "williamthorne.com": "USD", "wear-clo.com": "USD", "arthurhendon.com": "USD",
  "richardandclarke.com": "GBP", "audreycalvero.com": "GBP",
}
const TIERS = [40, 50, 60, 70] as const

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

// Nearest x4.95 or x9.95
const round95 = (p: number) => Math.max(4.95, Math.round((p + 0.05) / 5) * 5 - 0.05)
const money = (n: number) => Math.round(n * 100) / 100

async function audRates(): Promise<{ date: string; fx: Record<string, number> }> {
  const xml = await (await fetch("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", { cache: "no-store" })).text()
  const rate = (c: string) => Number(xml.match(new RegExp(`currency='${c}' rate='([\\d.]+)'`))?.[1])
  const aud = rate("AUD"), usd = rate("USD"), gbp = rate("GBP")
  if (!aud || !usd || !gbp) throw new Error("ECB rates not available")
  return { date: xml.match(/time='([\d-]+)'/)?.[1] || "", fx: { AUD: 1, USD: aud / usd, GBP: aud / gbp } }
}

type Variant = { id: string; title: string; price: string; compareAtPrice: string | null }
type Product = { id: string; title: string; variants: { nodes: Variant[] } }
type Job = { shopify_product_id: string; source_url: string; before: { price: number | null; variants: { title: string; price: string }[] } | null }

async function fetchProducts(): Promise<Product[]> {
  const all: Product[] = []
  let cursor: string | null = null
  for (let page = 0; page < 20; page++) {
    const data = await shopifyGql(
      `query($after: String) { products(first: 100, after: $after) {
        nodes { id title variants(first: 100) { nodes { id title price compareAtPrice } } }
        pageInfo { hasNextPage endCursor } } }`,
      { after: cursor },
    )
    all.push(...data.products.nodes)
    if (!data.products.pageInfo.hasNextPage) break
    cursor = data.products.pageInfo.endCursor
  }
  return all
}

type Plan = {
  id: string; title: string; source: string; currency: string; tier: number
  variants: { id: string; title: string; oldPrice: number; oldCompareAt: number | null; sourcePrice: number | null; price: number; compareAt: number | null }[]
  error?: string
}

async function buildPlans() {
  const { date, fx } = await audRates()
  const db = getServiceClient()
  const { data: jobs, error } = await db.from("listing_jobs").select("shopify_product_id, source_url, before").eq("store", STORE)
  if (error) throw new Error(`listing_jobs: ${error.message}`)
  const byId = new Map((jobs as Job[]).filter((j) => j.shopify_product_id).map((j): [string, Job] => [j.shopify_product_id, j]))
  const products = await fetchProducts()
  const plans: Plan[] = []
  for (const p of products) {
    const job = byId.get(p.id)
    if (!job?.before) continue // not imported through the listing workflow: leave alone
    const domain = new URL(job.source_url).hostname.replace(/^www\./, "")
    const currency = SOURCE_CURRENCY[domain]
    const vs = p.variants.nodes
    const plan: Plan = { id: p.id, title: p.title, source: domain, currency: currency || "?", tier: 0, variants: [] }
    if (!currency) { plans.push({ ...plan, error: `unknown currency for ${domain}` }); continue }
    // Current tier, read from the cheapest variant's price and "was" price
    const cheapest = vs.reduce((a, b) => (Number(b.price) < Number(a.price) ? b : a))
    const cp = Number(cheapest.price), cc = Number(cheapest.compareAtPrice)
    if (cc > cp) {
      const pct = (1 - cp / cc) * 100
      plan.tier = TIERS.reduce((a, b) => (Math.abs(b - pct) < Math.abs(a - pct) ? b : a))
    }
    const srcByTitle = new Map((job.before.variants || []).map((v): [string, number] => [v.title.trim().toLowerCase(), Number(v.price)]))
    const srcMin = job.before.price || Math.min(...Array.from(srcByTitle.values()).filter((n) => n > 0))
    const curMin = Math.min(...vs.map((v) => Number(v.price)).filter((n) => n > 0))
    for (const v of vs) {
      const src = srcByTitle.get(v.title.trim().toLowerCase()) || null
      // Variant not found in the source: keep its current gap above the cheapest variant
      const aud = src ? src * fx[currency] : srcMin * fx[currency] + (Number(v.price) - curMin)
      const price = round95(aud)
      const cmp = plan.tier ? round95(price / (1 - plan.tier / 100)) : null
      plan.variants.push({
        id: v.id, title: v.title, oldPrice: Number(v.price), oldCompareAt: v.compareAtPrice ? Number(v.compareAtPrice) : null,
        sourcePrice: src, price, compareAt: cmp && cmp > price ? cmp : null,
      })
    }
    plans.push(plan)
  }
  return { date, fx, plans }
}

export async function GET() {
  try {
    const { date, fx, plans } = await buildPlans()
    const ok = plans.filter((p) => !p.error)
    const changed = ok.filter((p) => p.variants.some((v) => v.price !== v.oldPrice || v.compareAt !== v.oldCompareAt))
    return NextResponse.json({
      ecbDate: date, fx: Object.fromEntries(Object.entries(fx).map(([k, v]) => [k, money(v)])),
      products: plans.length, changed: changed.length, errors: plans.filter((p) => p.error).map((p) => ({ id: p.id, error: p.error })),
      plans: ok.map((p) => ({
        id: p.id, title: p.title, source: p.source, currency: p.currency, tier: p.tier,
        from: Math.min(...p.variants.map((v) => v.oldPrice)), to: Math.min(...p.variants.map((v) => v.price)),
        wasFrom: p.variants[0]?.oldCompareAt ?? null, wasTo: p.variants[0]?.compareAt ?? null,
        unmatchedVariants: p.variants.filter((v) => v.sourcePrice === null).length,
      })),
    })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  if (!body.confirm) return NextResponse.json({ error: "Pass { confirm: true } to apply" }, { status: 400 })
  const offset = Number(body.offset) || 0
  const limit = Math.min(Number(body.limit) || 40, 60)
  try {
    const { date, plans } = await buildPlans()
    const ok = plans.filter((p) => !p.error)
    const slice = ok.slice(offset, offset + limit)
    const db = getServiceClient()
    const results: { id: string; title: string; ok: boolean; error?: string }[] = []
    for (const p of slice) {
      try {
        const data = await shopifyGql(
          `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
            productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } } }`,
          {
            productId: p.id,
            variants: p.variants.map((v) => ({ id: v.id, price: v.price.toFixed(2), compareAtPrice: v.compareAt ? v.compareAt.toFixed(2) : null })),
          },
        )
        const ue = data.productVariantsBulkUpdate.userErrors
        if (ue?.length) throw new Error(ue.map((u: { message: string }) => u.message).join("; "))
        await db.from("listing_jobs").update({ price: Math.min(...p.variants.map((v) => v.price)), updated_at: new Date().toISOString() })
          .eq("shopify_product_id", p.id).eq("store", STORE)
        results.push({ id: p.id, title: p.title, ok: true })
      } catch (e) {
        results.push({ id: p.id, title: p.title, ok: false, error: (e as Error).message.slice(0, 200) })
      }
    }
    const next = offset + limit < ok.length ? offset + limit : null
    return NextResponse.json({ ecbDate: date, total: ok.length, updated: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok), next })
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
