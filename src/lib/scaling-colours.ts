// Reads which colours of a store waste ad spend (coach Kevin, 31 Dec 2026; the rule itself: wastedColours in
// scaling-marks.ts). Units per variant come from the saved order copy, colours from Shopify, and only for the products that
// spent enough without a sale: a handful per store.
import { SHOPIFY_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { storeOrders } from "./store-sales-server"
import { variantUnitsOf } from "./store-sales"
import { productVariants } from "./product-variants"
import { withTimeLimit } from "./time-limit"
import { addDays } from "./gmc-health"
import { wastedColours, wasteProducts, type Sold } from "./scaling-marks"
import type { ProductRow } from "./google-scaling"

async function read(store: string, rows: ProductRow[], to: string): Promise<ProductRow[]> {
  const cfg = SHOPIFY_STORES[store]
  const token = cfg && (await getShopifyToken(cfg.domain, cfg.envKey))
  if (!token) throw new Error("no Shopify token")
  // Up to today: a colour that sold this morning isn't one without a sale
  const sold: Sold | null = variantUnitsOf(await storeOrders(store, cfg.domain, token, Date.now() + 15_000), wasteProducts(rows, null), addDays(to, -31), to)
  if (!sold) throw new Error("the saved orders have no sizes yet")
  const ids = wasteProducts(rows, sold), out: ProductRow[] = []
  for (let i = 0; i < ids.length; i += 5) {
    out.push(...(await Promise.all(ids.slice(i, i + 5).map(async (id) => {
      const p = await productVariants(store, id)
      return p ? wastedColours(rows.filter((r) => r.productId === id), p.title, Object.fromEntries(p.variants.map((v) => [v.id, v.colour || ""])), sold[id] || {}) : []
    }))).flat())
  }
  return out.sort((a, b) => b.spend30 - a.spend30)
}

/** The colours to exclude, most spend first; null = Shopify's sales or colours couldn't be read. to = tomorrow, so today counts in every time zone. */
export async function wastedIn(store: string, rows: ProductRow[], to: string): Promise<ProductRow[] | null> {
  if (!wasteProducts(rows, null).length) return []
  try { return await withTimeLimit(read(store, rows, to), 20_000) }
  catch (e) { console.error(`Colours to exclude, ${store}:`, e instanceof Error ? e.message : String(e)); return null }
}
