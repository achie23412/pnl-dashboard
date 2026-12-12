// Billed invoice prices become USAdrop prices (owner, 12 Dec 2026: "build both"). Real data only: each product billed on
// an uploaded USAdrop invoice gets the unit price USAdrop actually charged, so the price rules can use it (C&C had 37
// products sold and only 1 USAdrop price). Rules:
//  - a price entered as a USAdrop quote (updated_by anything but "invoice") is never overwritten
//  - one price per product: the HIGHEST unit price billed so far. All variants sell at one price (owner rule), and the
//    invoice doesn't show the size/colour, so the highest billed cost keeps every variant within the COGS target
//  - the product is found by its title in the store's own products (exact, or one unique 40+ letter prefix match);
//    no unique match = not saved, listed as unmatched
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { readInvoiceOrders } from "@/lib/usadrop-invoices"
import { clearUsadropPrices } from "@/lib/usadrop-prices"

const key = (t: string) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "")
const r2 = (n: number) => Math.round(n * 100) / 100

export type InvoicePriceSync = { saved: number; unchanged: number; kept_quote: number; unmatched: string[] }

export async function syncInvoicePrices(): Promise<InvoicePriceSync> {
  const db = getServiceClient()
  const [{ orders }, own, existing] = await Promise.all([
    readInvoiceOrders(),
    selectAll<{ store: string; shopify_product_id: string; title: string }>(db, "own_products", "store,shopify_product_id,title", undefined, "id"),
    db.from("usadrop_prices").select("store,product_id,price_usd,updated_by").then((r) => {
      if (r.error) throw new Error(r.error.message)
      return (r.data || []) as { store: string; product_id: string; price_usd: number; updated_by: string | null }[]
    }),
  ])
  const byStore = new Map<string, { id: string; k: string; title: string }[]>()
  for (const p of own) {
    const list = byStore.get(p.store) || []
    list.push({ id: String(p.shopify_product_id), k: key(p.title), title: p.title })
    byStore.set(p.store, list)
  }
  const match = (store: string, title: string) => {
    const list = byStore.get(store) || []
    const k = key(title)
    const exact = list.filter((p) => p.k === k)
    if (exact.length === 1) return exact[0]
    if (k.length < 40) return null
    const pre = list.filter((p) => p.k.length >= 40 && (p.k.startsWith(k) || k.startsWith(p.k)))
    return pre.length === 1 ? pre[0] : null
  }

  // Highest billed unit price per store + product
  const best = new Map<string, { store: string; id: string; title: string; usd: number }>()
  const unmatched = new Set<string>()
  for (const o of orders) {
    for (const l of o.lines || []) {
      if (!(l.unit_usd > 0)) continue
      const p = match(o.store, l.title)
      if (!p) { unmatched.add(`${o.store}: ${l.title}`); continue }
      const k = `${o.store}|${p.id}`
      const cur = best.get(k)
      if (!cur || l.unit_usd > cur.usd) best.set(k, { store: o.store, id: p.id, title: p.title, usd: r2(l.unit_usd) })
    }
  }

  const ex = new Map(existing.map((e) => [`${e.store}|${e.product_id}`, e]))
  const up: { store: string; product_id: string; title: string; price_usd: number; updated_at: string; updated_by: string }[] = []
  let unchanged = 0, keptQuote = 0
  const now = new Date().toISOString()
  for (const [k, b] of Array.from(best)) {
    const e = ex.get(k)
    if (e && e.updated_by !== "invoice") { keptQuote++; continue }
    if (e && Number(e.price_usd) >= b.usd - 0.005) { unchanged++; continue }
    up.push({ store: b.store, product_id: b.id, title: b.title, price_usd: b.usd, updated_at: now, updated_by: "invoice" })
  }
  if (up.length) {
    const { error } = await db.from("usadrop_prices").upsert(up, { onConflict: "store,product_id" })
    if (error) throw new Error(error.message)
    clearUsadropPrices()
  }
  return { saved: up.length, unchanged, kept_quote: keptQuote, unmatched: Array.from(unmatched).slice(0, 50) }
}
