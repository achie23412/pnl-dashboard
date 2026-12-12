// USAdrop prices kept in the dashboard (table usadrop_prices, supabase/usadrop-prices.sql), per store + Shopify
// product id, in USD. Owner (10 Dec 2026): "this will all be in the dashboard now", not a Google Sheet.
// They are the COGS from now on: product catalog (price rules) and USAdrop order costs use them first.
import { getServiceClient } from "@/lib/supabase"

export type UsadropPrice = { store: string; product_id: string; title: string | null; price_usd: number; updated_at: string; updated_by?: string | null } // updated_by "invoice" = highest billed on an uploaded invoice

let cache: { at: number; map: Map<string, number>; rows: UsadropPrice[]; error: string | null } | null = null
export const clearUsadropPrices = () => { cache = null }

export async function loadUsadropPrices(): Promise<{ map: Map<string, number>; rows: UsadropPrice[]; error: string | null }> {
  if (cache && Date.now() - cache.at < 60 * 1000) return cache
  const { data, error } = await getServiceClient().from("usadrop_prices").select("store,product_id,title,price_usd,updated_at,updated_by")
  const rows = ((data || []) as UsadropPrice[]).map((r) => ({ ...r, price_usd: Number(r.price_usd) }))
  const map = new Map(rows.map((r) => [`${r.store}|${r.product_id}`, r.price_usd]))
  cache = { at: Date.now(), map, rows, error: error ? (/relation|does not exist|schema cache/i.test(error.message) ? "Run supabase/usadrop-prices.sql in Supabase first" : error.message) : null }
  return cache
}

export const usadropPriceOf = (map: Map<string, number>, store: string, productIds: (string | null | undefined)[]) =>
  productIds.map((id) => (id ? map.get(`${store}|${id}`) : undefined)).find((v) => v != null) ?? null
