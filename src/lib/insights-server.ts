// Reads the Insights numbers (insights.ts): Google per size / colour from Windsor, Shopify's sales per size / colour from
// the saved order copy (store-sales-server.ts, the same copy Product Actions counts from: no extra Shopify read).
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { STORE_CURRENCY, fetchLatestEurRatesStrict } from "./currency"
import { GMC_STORES } from "./gmc-health"
import { getShopifyToken } from "./shopify-sessions"
import { storeOrders } from "./store-sales-server"
import { variantSalesOf } from "./store-sales"
import { refundsOf } from "./performance"
import { productVariants } from "./product-variants"
import { fetchGoogleVariantRows } from "./windsor"
import { LIFE_FROM } from "./product-alerts"
import { joinVariants, type InsightVariant } from "./insights"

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
export async function storeInsights(store: string, from: string, to: string): Promise<StoreInsights> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg || !INSIGHT_STORES.includes(store)) throw new Error(`${store} is not a Google store`)
  const errors: string[] = []
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error(`${store}: no Shopify token`)
  const [copy, rows, perEur] = await Promise.all([
    from >= LIFE_FROM ? storeOrders(store, cfg.domain, token, Date.now() + 40_000) : Promise.resolve(null),
    fetchGoogleVariantRows(from, to),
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
// from Shopify when a product is opened (owner, 21 Dec 2026, first live check)
/** Shopify's own name of every variant of one product ("L / Navy") and its colour; {} when the product no longer exists. */
export async function variantNames(store: string, productId: string): Promise<{ names: Record<string, string>; colours: Record<string, string> }> {
  if (!INSIGHT_STORES.includes(store)) throw new Error(`${store} is not a Google store`)
  const all = (await productVariants(store, productId))?.variants || []
  return { names: Object.fromEntries(all.map((v) => [v.id, v.title])), colours: Object.fromEntries(all.flatMap((v) => (v.colour ? [[v.id, v.colour]] : []))) }
}
