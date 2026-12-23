// USAdrop prices kept in the dashboard (table usadrop_prices, supabase/usadrop-prices.sql), per store + Shopify
// product id, in USD. Owner (10 Dec 2026): "this will all be in the dashboard now", not a Google Sheet.
// They are the COGS from now on: product catalog (price rules) and USAdrop order costs use them first.
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"

export type UsadropPrice = { store: string; product_id: string; title: string | null; price_usd: number; updated_at: string; updated_by?: string | null } // updated_by "invoice" = highest billed on an uploaded invoice

// Every row, 1,000 per page in a fixed order (store, product id = the primary key). A plain select stops at 1,000 rows
// and the rows past that came back in no fixed order, so other quotes went missing on each read: counted as "no USAdrop
// price" ($0) or overwritten by an invoice price (audit, 20 Dec 2026). Throws when a page can't be read.
export const selectUsadropPrices = <T>(columns: string) =>
  selectAll<T>(getServiceClient(), "usadrop_prices", columns, (q) => q.order("store").order("product_id"))

let cache: { at: number; map: Map<string, number>; rows: UsadropPrice[]; error: string | null } | null = null
export const clearUsadropPrices = () => { cache = null }

// fresh = read the table now. For answers that are kept for 15-30 minutes (product list, price advice): another server
// could still have the prices of a minute ago, so an invoice's new prices only showed half an hour later (23 Dec 2026).
export async function loadUsadropPrices(fresh = false): Promise<{ map: Map<string, number>; rows: UsadropPrice[]; error: string | null }> {
  if (!fresh && cache && Date.now() - cache.at < 60 * 1000) return cache
  let rows: UsadropPrice[] = []
  let error: string | null = null
  try {
    rows = (await selectUsadropPrices<UsadropPrice>("store,product_id,title,price_usd,updated_at,updated_by")).map((r) => ({ ...r, price_usd: Number(r.price_usd) }))
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    error = /relation|does not exist|schema cache/i.test(msg) ? "Run supabase/usadrop-prices.sql in Supabase first" : msg
  }
  const map = new Map(rows.map((r) => [`${r.store}|${r.product_id}`, r.price_usd]))
  const out = { at: Date.now(), map, rows, error }
  // A failed read isn't kept: the next call reads again (audit, 20 Dec 2026)
  if (!error) cache = out
  return out
}

export const usadropPriceOf = (map: Map<string, number>, store: string, productIds: (string | null | undefined)[]) =>
  productIds.map((id) => (id ? map.get(`${store}|${id}`) : undefined)).find((v) => v != null) ?? null
