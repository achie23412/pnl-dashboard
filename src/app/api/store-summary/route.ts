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
  const gmcBy = new Map((gmc.data || []).map((r: { store: string; feed_products: number | null }) => [r.store, r.feed_products]))
  const rows = perStore.map((r) => ({ ...r, gmc: gmcBy.get(r.store) ?? null }))
  const sum = (k: "products" | "live" | "gmc") => rows.reduce((n, r) => n + (r[k] || 0), 0)
  return NextResponse.json({
    stores: rows.length,
    products: sum("products"),
    live: sum("live"),
    gmc: sum("gmc"),
    perStore: rows,
  })
}
