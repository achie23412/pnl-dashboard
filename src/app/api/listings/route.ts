import { sizeFixFor, type SizeFix } from "@/lib/size-format"
import { sizeTodoFor, type SizeTodo } from "@/lib/size-todo"
import { NextResponse } from "next/server"
import { SHOPIFY_STORES } from "@/lib/constants"
import { checkLiveProduct, type LiveIssue } from "@/lib/gmc-check"
import { disapprovedProducts, type DisapprovedProduct } from "@/lib/gmc-health"
import { getServiceClient } from "@/lib/supabase"
import { followCompareAt, alignedCompareAt, offPct, MAX_OFF } from "@/lib/sale-cap"

export const maxDuration = 60
export const dynamic = "force-dynamic"

// Live = published to the Online Store; read from each store's public products feed (no API key needed).
const GOOGLE_STORES: Record<string, string> = {
  "Walsh & Farley": "walshandfarley.com",
  "Carter & Collins": "carterandcollins.com",
  "Susan & Allen": "susanandallen.com",
  "Helen Downey": "helendowney.com",
}

export type LiveListing = {
  id: number
  store: string
  title: string
  handle: string
  url: string
  adminUrl: string
  image: string | null
  images: number
  productType: string
  price: number
  compareAt: number | null
  variants: number
  inStock: number
  publishedAt: string
  issues: LiveIssue[]
  alsoOn: string[]
  // Set when the variants have different prices or a sale shows more than 70% off (owner, 11 Dec 2026)
  priceFix: PriceFix | null
  // Set when the size labels aren't in the store's one format (owner, 15 Dec 2026; lib/size-format.ts)
  sizeFix: SizeFix | null
  // Checked size corrections: wrong shoe numbers, sizes the competitor doesn't sell (lib/size-todo.ts, 19 Dec 2026)
  sizeTodo: SizeTodo | null
}

export type PriceFix = {
  prices: number[] // the different variant prices now, low to high
  maxOff: number // highest % off now
  target: number // the one price every variant gets
  targetFrom: string // where that price comes from
  compareAfter: number | null // highest compare-at after the fix
  compares?: (number | null)[] // set when the variants show different compare-at prices (null = no sale), low to high
  compareTarget?: number | null // the one compare-at every variant gets then
}

type RawProduct = {
  id: number
  title: string
  handle: string
  body_html: string | null
  product_type: string
  published_at: string
  created_at?: string
  images: { src: string }[]
  variants: { price: string; compare_at_price: string | null; available: boolean }[]
  options?: { name: string; values: string[] }[]
}

async function fetchStore(store: string, domain: string): Promise<{ products: RawProduct[]; error?: string; readAt?: string }> {
  const products: RawProduct[] = []
  let readAt: string | undefined
  try {
    for (let page = 1; page <= 40; page++) {
      const res = await fetch(`https://${domain}/products.json?limit=250&page=${page}`, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; pnl-dashboard)" },
        // 15 min cache, keeps us under Shopify's rate limit. Tagged so an applied Product Action refreshes it at once.
        next: { revalidate: 900, tags: ["listings"] },
      })
      if (!res.ok) return { products, error: `${store}: feed returned ${res.status}` }
      // When Shopify really sent this page (a cached copy keeps Shopify's own Date header): a fix applied after this
      // time is not in these numbers yet, so Product Actions doesn't offer it again (owner, 15 Dec 2026)
      const d = Date.parse(res.headers.get("date") || "")
      if (isFinite(d) && (!readAt || new Date(d).toISOString() < readAt)) readAt = new Date(d).toISOString()
      const batch: RawProduct[] = (await res.json()).products || []
      products.push(...batch)
      if (batch.length < 250) break
    }
    return { products, readAt }
  } catch (e) {
    return { products, readAt, error: `${store}: ${e instanceof Error ? e.message : String(e)}` }
  }
}

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

// Last price the dashboard set per product (Price Suggestions / Price Ladder / Product Actions), newest first
async function lastPrices(): Promise<Map<string, { price: number; at: string; rule: string }>> {
  const out = new Map<string, { price: number; at: string; rule: string }>()
  const { data } = await getServiceClient().from("price_changes").select("store,product_name,new_price,applied_at,rule,status")
    .in("store", Object.keys(GOOGLE_STORES)).not("applied_at", "is", null).neq("rule", "duplicate").order("applied_at", { ascending: false }).limit(5000)
  for (const r of data || []) {
    const k = `${r.store}|${norm(String(r.product_name || ""))}`
    if (!out.has(k) && Number(r.new_price) > 0) out.set(k, { price: Number(r.new_price), at: String(r.applied_at).slice(0, 10), rule: String(r.rule || "") })
  }
  return out
}

export async function GET() {
  const [results, gmc, last] = await Promise.all([
    Promise.all(Object.entries(GOOGLE_STORES).map(async ([store, domain]) => ({ store, domain, ...(await fetchStore(store, domain)) }))),
    disapprovedProducts().catch(() => [] as DisapprovedProduct[]),
    lastPrices().catch(() => new Map<string, { price: number; at: string; rule: string }>()),
  ])
  // Disapproved in Merchant Center = must fix, with the link to the fix on GMC Health
  const gmcBy = new Map(gmc.map((d) => [`${d.store}|${d.product_id}`, d]))
  const gmcIssue = (d: DisapprovedProduct): LiveIssue => ({
    level: "critical",
    field: "Google Merchant Center",
    message: `Disapproved: ${d.reasons.join(", ") || d.codes.join(", ")} (${d.variants} variant${d.variants === 1 ? "" : "s"}${d.colours.length ? `: ${d.colours.join(", ")}` : ""})`,
    fix: d.fix,
    source: "GMC, synced hourly",
    link: { href: d.fix_url, label: "Fix disapproved product →" },
  })

  // Coverage: same handle or same title in another store
  const where = new Map<string, Set<string>>()
  for (const r of results) for (const p of r.products) {
    for (const k of [`h:${p.handle}`, `t:${norm(p.title)}`]) {
      if (!where.has(k)) where.set(k, new Set())
      where.get(k)!.add(r.store)
    }
  }

  const listings: LiveListing[] = []
  for (const r of results) {
    const adminHandle = SHOPIFY_STORES[r.store]?.domain.replace(".myshopify.com", "")
    for (const p of r.products) {
      const variants = (p.variants || []).map((v) => ({
        price: Number(v.price) || 0,
        compareAt: v.compare_at_price ? Number(v.compare_at_price) : null,
        available: !!v.available,
      }))
      const descriptionText = (p.body_html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim()
      const issues = checkLiveProduct({ title: p.title, descriptionText, productType: p.product_type || "", images: p.images?.length || 0, variants, createdAt: p.created_at || p.published_at })
      const dis = gmcBy.get(`${r.store}|${p.id}`)
      if (dis) issues.unshift(gmcIssue(dis))
      const others = new Set<string>()
      for (const k of [`h:${p.handle}`, `t:${norm(p.title)}`]) where.get(k)?.forEach((s) => { if (s !== r.store) others.add(s) })
      const prices = variants.map((v) => v.price).filter((x) => x > 0)
      const compare = variants.map((v) => v.compareAt).filter((x): x is number => !!x)
      // One price for every variant, max 70% off: the dashboard's last price change if there was one (and it's one of
      // the prices now or the product has only one price), otherwise the lowest price (what Google and the collection show)
      let priceFix: PriceFix | null = null
      const uniq = Array.from(new Set(prices.map((x) => Math.round(x * 100) / 100))).sort((a, b) => a - b)
      const maxOff = Math.max(0, ...variants.map((v) => offPct(v.price, v.compareAt)))
      // Owner, 13 Dec 2026 ("align them"): every variant also shows the same compare-at ("was" price)
      const cmpKey = (v: { price: number; compareAt: number | null }) => (v.compareAt && v.compareAt > v.price + 0.005 ? Math.round(v.compareAt * 100) / 100 : null)
      const cmpUniq = Array.from(new Set(variants.filter((v) => v.price > 0).map(cmpKey))).sort((a, b) => (a ?? 0) - (b ?? 0))
      if (uniq.length > 1 || maxOff > MAX_OFF * 100 + 0.05 || cmpUniq.length > 1) {
        const lp = last.get(`${r.store}|${norm(p.title)}`)
        const target = lp ? lp.price : uniq[0]
        const followed = variants.map((v) => followCompareAt(v.price, v.compareAt, target))
        const after = followed.filter((x): x is number => x != null)
        // The product's original % off (what most variants show), scaled to the price: same rule as every price change
        const compareTarget = cmpUniq.length > 1 ? alignedCompareAt(variants, target) : undefined
        priceFix = {
          prices: uniq, maxOff: Math.round(maxOff), target,
          targetFrom: lp ? `the dashboard's last price change (${lp.at})` : "the lowest variant price (what Google and the collection page show)",
          compareAfter: compareTarget !== undefined ? compareTarget : after.length ? Math.max(...after) : null,
          ...(compareTarget !== undefined ? { compares: cmpUniq, compareTarget } : {}),
        }
      }
      listings.push({
        id: p.id,
        store: r.store,
        title: p.title,
        handle: p.handle,
        url: `https://${r.domain}/products/${p.handle}`,
        adminUrl: `https://admin.shopify.com/store/${adminHandle}/products/${p.id}`,
        image: p.images?.[0]?.src || null,
        images: p.images?.length || 0,
        productType: p.product_type || "",
        price: prices.length ? Math.min(...prices) : 0,
        compareAt: compare.length ? Math.max(...compare) : null,
        variants: variants.length,
        inStock: variants.filter((v) => v.available).length,
        publishedAt: p.published_at,
        issues,
        alsoOn: Array.from(others),
        priceFix,
        sizeFix: sizeFixFor(p.options),
        sizeTodo: sizeTodoFor(r.store, p.id, p.options),
      })
    }
  }

  return NextResponse.json({
    fetchedAt: new Date().toISOString(),
    stores: results.map((r) => ({ store: r.store, domain: r.domain, count: r.products.length, error: r.error || null, readAt: r.readAt || null })),
    listings,
  })
}
