// Sidebar "All stores" card: active stores, all products (drafts included) and live (active)
// products per store from Shopify, plus products in each Google Merchant Center feed.
import { NextResponse } from "next/server"
import { SHOPIFY_STORES, STOPPED_STORES } from "@/lib/constants"
import { gql } from "@/lib/shopify-direct"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"
import { disapprovedProducts } from "@/lib/gmc-health"
import { memo } from "@/lib/memo"
import { OLD_RANGE, oldOff } from "@/lib/old-range"

export const maxDuration = 30
export const revalidate = 0

const COUNT_Q = `query { all: productsCount(limit: null) { count } live: productsCount(query: "status:active", limit: null) { count } }`
// The same, plus how the products of the store's old range stand now (they don't count while they are off)
const COUNT_OLD_Q = `query($old: [ID!]!) { all: productsCount(limit: null) { count } live: productsCount(query: "status:active", limit: null) { count } old: nodes(ids: $old) { ... on Product { status } } }`

const EXCLUDED = new Set(["LUMEGLASSES"])

type Counts = { all: { count: number }; live: { count: number }; old?: ({ status?: string } | null)[] }

// The sidebar card is on every page: one copy per server for 2 minutes (it took 4-8 s per page, dashboard check
// 16 Dec 2026), and the Shopify counts and the Google rejections are read at the same time
export async function GET() {
  return NextResponse.json(await memo("store-summary", 120_000, build))
}

async function build() {
  const stores = Object.entries(SHOPIFY_STORES).filter(([s]) => !STOPPED_STORES[s] && !EXCLUDED.has(s))
  const [perStore, gmc, rejected] = await Promise.all([
    Promise.all(
      stores.map(async ([store, cfg]) => {
        try {
          const token = await getShopifyToken(cfg.domain, cfg.envKey)
          if (!token) throw new Error("no Shopify credentials")
          const old = OLD_RANGE[store]
          const c = old ? await gql<Counts>(cfg.domain, token, COUNT_OLD_Q, { old: old.map((id) => `gid://shopify/Product/${id}`) }) : await gql<Counts>(cfg.domain, token, COUNT_Q, {})
          return { store, products: c.all.count - oldOff(c.old), live: c.live.count, error: null as string | null }
        } catch (e) {
          return { store, products: null, live: null, error: e instanceof Error ? e.message : String(e) }
        }
      }),
    ),
    getServiceClient().from("gmc_settings").select("store,merchant_id,feed_products"),
    disapprovedProducts().catch(() => []),
  ])
  // A product (Shopify parent) with any variant disapproved for Shopping ads or free listings doesn't
  // count as live. Disapprovals that only hit other ad types (Demand Gen, Discovery) are left out,
  // the same as GMC's own "Niet goedgekeurd" count.
  // Only products still live in Shopify (drafted ones are already out of the live count).
  const disapproved = new Map<string, Set<string>>()
  for (const i of rejected) {
    if (!disapproved.has(i.store)) disapproved.set(i.store, new Set())
    disapproved.get(i.store)!.add(i.product_id)
  }
  // No Merchant Center linked = no feed to count
  const gmcBy = new Map((gmc.data || []).map((r: { store: string; merchant_id: string | null; feed_products: number | null }) => [r.store, r.merchant_id ? r.feed_products : null]))
  const rows = perStore.map((r) => {
    const rejected = disapproved.get(r.store)?.size || 0
    return { ...r, live: r.live == null ? null : Math.max(0, r.live - rejected), disapproved: rejected, gmc: gmcBy.get(r.store) ?? null }
  })
  const sum = (k: "products" | "live" | "gmc" | "disapproved") => rows.reduce((n, r) => n + (r[k] || 0), 0)
  return {
    stores: rows.length,
    products: sum("products"),
    live: sum("live"),
    disapproved: sum("disapproved"),
    gmc: sum("gmc"),
    perStore: rows,
  }
}
