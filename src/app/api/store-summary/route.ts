// Sidebar "All stores" card: active stores, all products (drafts included) and live (active)
// products per store from Shopify, plus products in each Google Merchant Center feed.
import { NextResponse } from "next/server"
import { SHOPIFY_STORES, STOPPED_STORES } from "@/lib/constants"
import { gql } from "@/lib/shopify-direct"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"

export const maxDuration = 30
export const revalidate = 0

const COUNT_Q = `query { all: productsCount(limit: null) { count } live: productsCount(query: "status:active", limit: null) { count } }`

const EXCLUDED = new Set(["LUMEGLASSES"])
const SHOPPING_CONTEXTS = new Set(["SHOPPING_ADS", "FREE_LISTINGS", "UNKNOWN"])

type Counts ={ all: { count: number }; live: { count: number } }

export async function GET() {
  const stores = Object.entries(SHOPIFY_STORES).filter(([s]) => !STOPPED_STORES[s] && !EXCLUDED.has(s))
  const [perStore, gmc] = await Promise.all([
    Promise.all(
      stores.map(async ([store, cfg]) => {
        try {
          const token = await getShopifyToken(cfg.domain, cfg.envKey)
          if (!token) throw new Error("no Shopify credentials")
          const c = await gql<Counts>(cfg.domain, token, COUNT_Q, {})
          return { store, products: c.all.count, live: c.live.count, error: null as string | null }
        } catch (e) {
          return { store, products: null, live: null, error: e instanceof Error ? e.message : String(e) }
        }
      }),
    ),
    getServiceClient().from("gmc_settings").select("store,feed_products"),
  ])
  // A product (Shopify parent) with any variant disapproved for Shopping ads or free listings doesn't
  // count as live. Disapprovals that only hit other ad types (Demand Gen, Discovery) are left out,
  // the same as GMC's own "Niet goedgekeurd" count.
  const db = getServiceClient()
  const { data: issues } = await db
    .from("gmc_issues")
    .select("store,product_id,contexts")
    .eq("severity", "DISAPPROVED")
    .is("resolved_on", null)
    .limit(10000)
  const disapproved = new Map<string, Set<string>>()
  for (const i of (issues || []) as { store: string; product_id: string; contexts: string[] | null }[]) {
    if (i.contexts && !i.contexts.some((c) => SHOPPING_CONTEXTS.has(c))) continue
    if (!disapproved.has(i.store)) disapproved.set(i.store, new Set())
    disapproved.get(i.store)!.add(i.product_id)
  }
  const gmcBy = new Map((gmc.data || []).map((r: { store: string; feed_products: number | null }) => [r.store, r.feed_products]))
  const rows = perStore.map((r) => {
    const rejected = disapproved.get(r.store)?.size || 0
    return { ...r, live: r.live == null ? null : Math.max(0, r.live - rejected), disapproved: rejected, gmc: gmcBy.get(r.store) ?? null }
  })
  const sum = (k: "products" | "live" | "gmc" | "disapproved") => rows.reduce((n, r) => n + (r[k] || 0), 0)
  return NextResponse.json({
    stores: rows.length,
    products: sum("products"),
    live: sum("live"),
    disapproved: sum("disapproved"),
    gmc: sum("gmc"),
    perStore: rows,
  })
}
