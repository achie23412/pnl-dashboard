// Reads the Insights numbers (insights.ts): Google per size / colour from Windsor, Shopify's sales per size / colour from
// the saved order copy (store-sales-server.ts, the same copy Product Actions counts from: no extra Shopify read).
import { unstable_cache } from "next/cache"
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { STORE_CURRENCY, fetchLatestEurRatesStrict } from "./currency"
import { GMC_STORES } from "./gmc-health"
import { getShopifyToken } from "./shopify-sessions"
import { gql } from "./shopify-direct"
import { storeOrders } from "./store-sales-server"
import { variantSalesOf } from "./store-sales"
import { refundsOf } from "./performance"
import { fetchGoogleVariantRows } from "./windsor"
import { LIFE_FROM } from "./product-alerts"
import { joinVariants, sizeOut, SIZE_OUT_ROAS, SIZE_OUT_SPEND_EUR, type InsightVariant, type SizeOutInput } from "./insights"

export const INSIGHT_STORES = GMC_STORES.filter((s) => SHOPIFY_STORES[s] && !STOPPED_STORES[s])

export type StoreInsights = { store: string; from: string; to: string; currency: string; sizes: boolean; variants: InsightVariant[]; errors: string[]
  refunds: Record<string, number> | null } // per product id ("t:" + title without one), store currency; null = not read yet

async function perEurOf(store: string): Promise<number> {
  const cur = STORE_CURRENCY[store] || "EUR"
  if (cur === "EUR") return 1
  const r = await fetchLatestEurRatesStrict()
  return r[cur as "USD" | "GBP" | "AUD"]
}

/** One store's sizes and colours for a period. Throws when Shopify's orders or Google's numbers can't be read. */
export async function storeInsights(store: string, from: string, to: string, google?: Awaited<ReturnType<typeof fetchGoogleVariantRows>>): Promise<StoreInsights> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg || !INSIGHT_STORES.includes(store)) throw new Error(`${store} is not a Google store`)
  const errors: string[] = []
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error(`${store}: no Shopify token`)
  const [copy, rows, perEur] = await Promise.all([
    from >= LIFE_FROM ? storeOrders(store, cfg.domain, token, Date.now() + 40_000) : Promise.resolve(null),
    google ? Promise.resolve(google) : fetchGoogleVariantRows(from, to),
    perEurOf(store),
  ])
  const shop = copy ? variantSalesOf(copy, from, to) : null
  if (!copy) errors.push(`Shopify sizes start on ${LIFE_FROM}`)
  else if (!shop) errors.push("Sizes and colours from Shopify come with the next hourly Shopify read")
  // The same refunds as Product Performance: Shopify's own, on the day of the order (owner, 31 Dec 2026)
  const refunds = copy?.paid ? Object.fromEntries(Array.from(refundsOf(copy, [from, to], (id, title) => id || `t:${title.trim()}`))) : null
  if (copy && !refunds) errors.push("Refunds from Shopify come with the next hourly Shopify read")
  const variants = joinVariants(rows.filter((g) => g.store === store), shop, perEur)
  return { store, from, to, currency: STORE_CURRENCY[store] || "EUR", sizes: !!shop, variants, errors, refunds }
}

// Google's titles carry the size only (every colour of a coat showed as "L"), so the page names each size / colour
// from Shopify when a product is opened: one read per click (owner, 21 Dec 2026, first live check)
const Q_NAMES = `query($id: ID!) { product(id: $id) { variants(first: 250) { nodes { legacyResourceId title } } } }`

/** Shopify's own name of every variant of one product ("L / Navy"); {} when the product no longer exists. */
export async function variantNames(store: string, productId: string): Promise<Record<string, string>> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg || !INSIGHT_STORES.includes(store)) throw new Error(`${store} is not a Google store`)
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error(`${store}: no Shopify token`)
  const j = await gql<{ product: { variants: { nodes: { legacyResourceId: string; title: string }[] } } | null }>(cfg.domain, token, Q_NAMES, { id: `gid://shopify/Product/${productId}` })
  return Object.fromEntries((j.product?.variants.nodes || []).map((v) => [v.legacyResourceId, v.title]))
}

const Q_LIVE = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id title status variants(first: 250) { nodes { id title availableForSale } } } } }`
type LiveNode = { id: string; title: string; status: string; variants: { nodes: { id: string; title: string; availableForSale: boolean }[] } } | null

/** Every Google store's sizes / colours the Drafting SOP takes out (since live: €30+ spend, ROAS under 0.7) that Shopify
 *  still sells, for Product Actions. A store whose Shopify sizes aren't read yet is left out, never guessed. */
async function readSizeOuts(): Promise<{ items: SizeOutInput[]; errors: string[] }> {
  const today = new Date().toISOString().slice(0, 10)
  const items: SizeOutInput[] = []
  const errors: string[] = []
  const google = await fetchGoogleVariantRows(LIFE_FROM, today)
  for (const store of INSIGHT_STORES) {
    try {
      const ins = await storeInsights(store, LIFE_FROM, today, google)
      if (!ins.sizes) { errors.push(`${store}: ${ins.errors[0] || "no sizes yet"}`); continue }
      const byProduct = new Map<string, InsightVariant[]>()
      for (const v of ins.variants.filter(sizeOut)) byProduct.set(v.product_id, [...(byProduct.get(v.product_id) || []), v])
      if (!byProduct.size) continue
      // Only what Shopify still sells: a size already taken out (or a drafted product) isn't offered again
      const cfg = SHOPIFY_STORES[store]
      const token = await getShopifyToken(cfg.domain, cfg.envKey)
      if (!token) { errors.push(`${store}: no Shopify token`); continue }
      const ids = Array.from(byProduct.keys())
      for (let i = 0; i < ids.length; i += 50) {
        const part = ids.slice(i, i + 50)
        const j = await gql<{ nodes: LiveNode[] }>(cfg.domain, token, Q_LIVE, { ids: part.map((id) => `gid://shopify/Product/${id}`) })
        for (const n of j.nodes || []) {
          if (!n || n.status !== "ACTIVE") continue
          const pid = n.id.split("/").pop() || ""
          const onSale = n.variants.nodes.filter((x) => x.availableForSale)
          const flagged = (byProduct.get(pid) || []).map((v) => ({ v, live: onSale.find((x) => x.id.split("/").pop() === v.variant_id) })).filter((x) => x.live)
          if (!flagged.length) continue
          items.push({
            store, product_id: pid, title: n.title, from: LIFE_FROM, spend_min_eur: SIZE_OUT_SPEND_EUR, roas_under: SIZE_OUT_ROAS,
            variants: flagged.map(({ v, live }) => ({ id: v.variant_id, title: live!.title, spend_eur: v.spend_eur, roas: v.roas ?? 0 })),
            all: flagged.length === onSale.length,
          })
        }
      }
    } catch (e) {
      errors.push(`${store}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { items, errors }
}

// Product Actions opens often: the list is kept 30 minutes (Windsor's own numbers refresh hourly)
export const sizeOuts = unstable_cache(readSizeOuts, ["insights-size-outs-v2"], { revalidate: 1800, tags: ["insights"] })
