// Product URLs the dashboard changed itself (USAdrop Issues, owner 23 Dec 2026: the URL must not name a material either).
// Shoppers and Google are sent on by Shopify; this list is for our own lookups that find a product by its link: the
// ShipGoods quotation sheet and launch sheets (quote-sheet.ts) and USAdrop's sheet (usadrop-quote-sheet.ts). Server only.
import { getServiceClient } from "./supabase"

export type UrlChange = { store: string; product_id: string; from: string; to: string; at: string }
const KEY = "product-url-changes"

export async function loadUrlChanges(): Promise<UrlChange[]> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KEY).maybeSingle()
  if (error) throw new Error(`Changed product URLs: ${error.message}`)
  return (data?.result as { items?: UrlChange[] } | null)?.items || []
}

export async function saveUrlChange(c: Omit<UrlChange, "at">): Promise<void> {
  const at = new Date().toISOString()
  const items = [...(await loadUrlChanges()), { ...c, at }]
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KEY, ran_at: at, ok: true, result: { items } }, { onConflict: "key" })
  if (error) throw new Error(`Changed product URLs: ${error.message}`)
}

// The URL a product has now for a link from before (oldest change first; changed and put back = the first one again)
export const urlNow = (list: UrlChange[], store: string, handle: string) =>
  list.reduce((h, c) => (c.store === store && c.from === h ? c.to : h), handle.toLowerCase())
