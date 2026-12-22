// Saves competitor scan results (from the browser scan or the daily server
// scan): competitor_products (first_seen kept, last_seen = today),
// own_products (replaced per store) and competitor_scan_state.
import type { Db } from "@/lib/opportunity-db"

export interface ScanProduct {
  id: string | number
  handle: string
  title: string
  image?: string | null
  product_type?: string | null
  vendor?: string | null
  tags?: string[]
  price?: number | null
  compare_at_price?: number | null
  published_at?: string | null
  bestseller_rank?: number | null
}

export interface ScanCompetitor {
  domain: string
  name?: string | null
  markets?: string[]
  currency?: string | null
  currency_assumed?: boolean
  products: ScanProduct[]
  ranked?: boolean // its real best-selling order was read (lib/best-selling.ts): older places are cleared
}

export interface OwnScan {
  store: string
  products: { id: string | number; handle?: string; title: string; product_type?: string | null }[]
}

export const MAX_PRODUCTS_PER_REQUEST = 3000

export async function ingestScan(db: Db, body: { competitors?: ScanCompetitor[]; own?: OwnScan[] }) {
  const today = new Date().toISOString().slice(0, 10)
  const rows = (body.competitors || []).flatMap((c) =>
    (c.products || []).map((p) => ({
      competitor_domain: String(c.domain).toLowerCase(),
      competitor_name: c.name || null,
      markets: (c.markets || []).map((m) => String(m).toUpperCase()),
      shopify_product_id: String(p.id),
      handle: String(p.handle),
      title: String(p.title).slice(0, 500),
      url: `https://${String(c.domain).toLowerCase()}/products/${p.handle}`,
      image: p.image || null,
      product_type: p.product_type || null,
      vendor: p.vendor || null,
      tags: (p.tags || []).slice(0, 30),
      price: p.price ?? null,
      compare_at_price: p.compare_at_price ?? null,
      currency: c.currency || null,
      currency_assumed: !!c.currency_assumed,
      published_at: p.published_at || null,
      bestseller_rank: p.bestseller_rank ?? null,
      last_seen: today,
    })),
  )
  if (rows.length > MAX_PRODUCTS_PER_REQUEST) throw new Error(`Too many products in one request (${rows.length}); send in batches`)

  // De-duplicate (same product in the feed and the best-seller list: keep the rank).
  const byKey = new Map<string, (typeof rows)[number]>()
  for (const r of rows) {
    const k = `${r.competitor_domain}:${r.shopify_product_id}`
    const prev = byKey.get(k)
    if (!prev || (r.bestseller_rank != null && (prev.bestseller_rank == null || r.bestseller_rank < prev.bestseller_rank))) byKey.set(k, r)
  }
  const unique = Array.from(byKey.values())
  for (let i = 0; i < unique.length; i += 500) {
    const { error } = await db.from("competitor_products").upsert(unique.slice(i, i + 500), { onConflict: "competitor_domain,shopify_product_id" })
    if (error) throw new Error(`competitor_products: ${error.message}`)
  }

  // A product that fell out of the store's bestsellers keeps no old place (it stayed a "bestseller" for 45 days). Also when
  // the store was read earlier today: only older days were cleared, so this morning's place stayed (22 Dec 2026)
  const ranked = (body.competitors || []).filter((c) => c.ranked).map((c) => String(c.domain).toLowerCase())
  if (ranked.length) {
    const placed = new Set(unique.filter((r) => r.bestseller_rank != null).map((r) => `${r.competitor_domain}:${r.shopify_product_id}`))
    const { data, error } = await db.from("competitor_products").select("id,competitor_domain,shopify_product_id").in("competitor_domain", ranked).not("bestseller_rank", "is", null).limit(1000)
    if (error) throw new Error(`competitor_products: ${error.message}`)
    const out = ((data || []) as { id: number; competitor_domain: string; shopify_product_id: string }[]).filter((p) => !placed.has(`${p.competitor_domain}:${p.shopify_product_id}`)).map((p) => p.id)
    for (let i = 0; i < out.length; i += 200) {
      const { error: e } = await db.from("competitor_products").update({ bestseller_rank: null }).in("id", out.slice(i, i + 200))
      if (e) throw new Error(`competitor_products: ${e.message}`)
    }
  }

  const now = new Date().toISOString()
  const state = (body.competitors || []).map((c) => ({
    domain: String(c.domain).toLowerCase(),
    last_scanned: now,
    last_ok: true,
    last_error: null,
    products_read: (c.products || []).length,
  }))
  if (state.length) await db.from("competitor_scan_state").upsert(state, { onConflict: "domain" })

  let ownRows = 0
  for (const o of body.own || []) {
    if (!o.store || !o.products?.length) continue
    // One row per product: the store feed can list a product on two pages (it shifted while being read), and a
    // batch with the same id twice fails ("ON CONFLICT DO UPDATE command cannot affect row a second time", 16 Dec 2026)
    const list = Array.from(new Map(o.products.map((p) => [String(p.id), {
      store: o.store,
      shopify_product_id: String(p.id),
      handle: p.handle || null,
      title: String(p.title).slice(0, 500),
      product_type: p.product_type || null,
      scanned_at: now,
    }])).values())
    for (let i = 0; i < list.length; i += 500) {
      const { error } = await db.from("own_products").upsert(list.slice(i, i + 500), { onConflict: "store,shopify_product_id" })
      if (error) throw new Error(`own_products: ${error.message}`)
    }
    // The new list is in: only now remove what the store no longer has. Deleting first and then failing halfway left part
    // of a store's products missing for a day, and products we already sell came back as new ideas (audit, 22 Dec 2026)
    const { error: delErr } = await db.from("own_products").delete().eq("store", o.store).lt("scanned_at", now)
    if (delErr) throw new Error(`own_products: ${delErr.message}`)
    ownRows += list.length
  }
  return { competitor_products: unique.length, own_products: ownRows }
}
