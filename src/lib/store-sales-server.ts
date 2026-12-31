// Reads and saves the order copy of store-sales.ts. One row per store in sync_status ("sales:<store>"): Vercel's own saved
// copies don't work inside each other (the product catalog is one already), so they would have saved nothing here.
import { getServiceClient } from "@/lib/supabase"
import { paidOrders, shopifyOrdersPage } from "@/lib/shopify-orders"
import { mergeOrders, unitsOf, type ApiOrder, type OrderCopy } from "@/lib/store-sales"
import type { Units } from "@/lib/price-ladder-check"
import { LIFE_FROM } from "@/lib/product-alerts"
import { SHOPIFY_STORES, STOPPED_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"

const FRESH_MS = 60_000 // a copy from the last minute is used as it is
const OVERLAP_MS = 5 * 60_000 // ask a bit further back, so nothing falls between two looks
const MAX_PAGES = 80 // 20,000 orders

const keyOf = (store: string) => `sales:${store}`

// Every order made since `from`, or only what changed since `changedSince`, without the items the customer never paid
// (asIs = with them, for a copy from before 31 Dec 2026). Throws when not everything could be read.
export async function readShopifyOrders(domain: string, token: string, deadline: number, q: { from: string; to?: string; changedSince?: string; asIs?: boolean }): Promise<ApiOrder[]> {
  const out: ApiOrder[] = []
  let url: string | null = `https://${domain}/admin/api/2024-10/orders.json?status=any&created_at_min=${q.from}T00:00:00Z${q.to ? `&created_at_max=${q.to}T23:59:59Z` : ""}${q.changedSince ? `&updated_at_min=${encodeURIComponent(q.changedSince)}` : ""}&limit=250&fields=id,created_at,line_items,cancelled_at,refunds,total_price,currency`
  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES) throw new Error("Shopify orders too many pages")
    const res: Response = await shopifyOrdersPage(url, token, deadline)
    out.push(...(((await res.json()).orders || []) as ApiOrder[]))
    url = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] || null
  }
  return q.asIs ? out : paidOrders(out, domain, token, deadline)
}

async function load(store: string): Promise<OrderCopy | null> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", keyOf(store)).maybeSingle()
  const c = data?.result as OrderCopy | undefined
  return c?.v === 1 && c.from === LIFE_FROM && Date.parse(c.synced) > 0 && Array.isArray(c.orders) ? c : null
}

/** The store's orders since LIFE_FROM, up to date. Only what changed since the last look is asked from Shopify; `full`
 *  reads every order again (the hourly warm-up does that once a day, for orders deleted in Shopify). Throws when Shopify
 *  doesn't give everything: half the sales is never an answer. */
export async function storeOrders(store: string, domain: string, token: string, deadline: number, opt: { full?: boolean; freshMs?: number } = {}): Promise<OrderCopy> {
  const old = opt.full ? null : await load(store).catch(() => null)
  const now = Date.now()
  if (old && now - Date.parse(old.synced) < (opt.freshMs ?? FRESH_MS)) return old
  const read = await readShopifyOrders(domain, token, deadline, { from: LIFE_FROM, changedSince: old ? new Date(Date.parse(old.synced) - OVERLAP_MS).toISOString() : undefined, asIs: !!old && !old.paid })
  const copy = mergeOrders(old, read, { from: LIFE_FROM, synced: new Date(now).toISOString() })
  // Two loads at the same moment may both save: each copy carries its own "synced", so the next look fills any gap
  const { error } = await getServiceClient().from("sync_status").upsert({ key: keyOf(store), ran_at: copy.synced, ok: true, result: copy }, { onConflict: "key" })
  if (error) console.error(`sales copy of ${store} not saved: ${error.message}`)
  return copy
}

/** Brings the copy of every store up to date before the hourly warm-up builds its periods; once a day from scratch. */
export async function syncStoreOrders(deadline: number): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  await Promise.all(Object.keys(SHOPIFY_STORES).filter((s) => !STOPPED_STORES[s]).map(async (store) => {
    try {
      const cfg = SHOPIFY_STORES[store]
      const token = await getShopifyToken(cfg.domain, cfg.envKey)
      if (!token) return void (out[store] = "no Shopify token")
      const old = await load(store).catch(() => null)
      // A copy without every order's size / colour (made before 21 Dec 2026), discount (before 22 Dec 2026) or refunds
      // (before 31 Dec 2026) is read in full once, like the daily read
      const full = !old?.full || !old.detail || !old.net || !old.paid || Date.now() - Date.parse(old.full) > 22 * 3600_000
      const copy = await storeOrders(store, cfg.domain, token, deadline, { full, freshMs: 0 })
      out[store] = `${copy.orders.length} orders${full ? ", all read again" : ""}`
    } catch (e) {
      out[store] = e instanceof Error ? e.message : String(e)
    }
  }))
  return out
}

/** Units sold of one product per store and period, for the Price Ladder check (before: a whole product catalog per ladder
 *  and period). null = Shopify didn't give all orders: half of them would look like a drop, or a rise. */
export function storeUnits(): Units {
  const deadline = Date.now() + 35_000
  const copies = new Map<string, Promise<OrderCopy | null>>()
  return async (store, product, from, to) => {
    if (from < LIFE_FROM) return null
    if (!copies.has(store)) copies.set(store, (async () => {
      const cfg = SHOPIFY_STORES[store]
      const token = cfg && (await getShopifyToken(cfg.domain, cfg.envKey))
      return token ? storeOrders(store, cfg.domain, token, deadline) : null
    })().catch(() => null))
    const copy = await copies.get(store)!
    // By the product's Shopify ids, so a GMC SEO rename doesn't split its orders in two (audit, 20 Dec 2026)
    return copy ? unitsOf(copy, product, from, to) : null
  }
}
