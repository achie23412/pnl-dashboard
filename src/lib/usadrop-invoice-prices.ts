// Billed invoice prices become USAdrop prices (owner, 12 Dec 2026: "build both"). Real data only: each product billed on
// an uploaded USAdrop invoice gets the unit price USAdrop actually charged, so the price rules can use it (C&C had 37
// products sold and only 1 USAdrop price). Rules:
//  - a price entered as a USAdrop quote (updated_by anything but "invoice" / "agreed") is never overwritten
//  - priority (owner, 12 Dec 2026): quote > billed on an invoice > agreed price. A billed price replaces an agreed one
//    (it's what we actually pay); an agreed price only fills a product that has no price at all (syncAgreedPrices)
//  - one price per product: the highest unit price on the invoices when the product gets its FIRST price. After that it
//    is locked (owner, 13 Dec 2026: "once a product is priced thats also the quote so if we sell it more it should
//    still be the same quote/price as first time"): a later invoice never changes it; billing more than it is an overpay
//  - the product is found by its title in the store's own products (exact, or one unique 40+ letter prefix match);
//    no unique match = not saved, listed as unmatched
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { readInvoiceOrders } from "@/lib/usadrop-invoices"
import { clearUsadropPrices } from "@/lib/usadrop-prices"
import { loadAgreed } from "@/lib/usadrop-agreed"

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
    if (e && e.updated_by !== "invoice" && e.updated_by !== "agreed") { keptQuote++; continue }
    if (e && e.updated_by === "invoice") { unchanged++; continue } // first billed price is the quote: locked
    up.push({ store: b.store, product_id: b.id, title: b.title, price_usd: b.usd, updated_at: now, updated_by: "invoice" })
  }
  if (up.length) {
    const { error } = await db.from("usadrop_prices").upsert(up, { onConflict: "store,product_id" })
    if (error) throw new Error(error.message)
    clearUsadropPrices()
  }
  return { saved: up.length, unchanged, kept_quote: keptQuote, unmatched: Array.from(unmatched).slice(0, 50) }
}

// Agreed USAdrop prices (owner's list) fill products without any USAdrop price (owner, 12 Dec 2026: "use agreed").
// Found by handle in the store's own products, else by title (exact or one unique 40+ letter prefix). An existing
// "agreed" row follows a changed agreed price; a quote or a billed price is never touched.
export type AgreedPriceSync = { saved: number; unchanged: number; has_price: number; unmatched: string[] }
export async function syncAgreedPrices(): Promise<AgreedPriceSync> {
  const db = getServiceClient()
  const [agreed, own, existing] = await Promise.all([
    loadAgreed(),
    selectAll<{ store: string; shopify_product_id: string; title: string; handle: string | null }>(db, "own_products", "store,shopify_product_id,title,handle", undefined, "id"),
    db.from("usadrop_prices").select("store,product_id,price_usd,updated_by").then((r) => {
      if (r.error) throw new Error(r.error.message)
      return (r.data || []) as { store: string; product_id: string; price_usd: number; updated_by: string | null }[]
    }),
  ])
  const ex = new Map(existing.map((e) => [`${e.store}|${e.product_id}`, e]))
  const up: { store: string; product_id: string; title: string; price_usd: number; updated_at: string; updated_by: string }[] = []
  const unmatched: string[] = []
  let unchanged = 0, hasPrice = 0
  const now = new Date().toISOString()
  for (const a of agreed) {
    const mine = own.filter((p) => p.store === a.store)
    let p = a.handle ? mine.find((o) => String(o.handle || "").toLowerCase() === a.handle.toLowerCase()) : undefined
    if (!p) {
      const k = key(a.title)
      const exact = mine.filter((o) => key(o.title) === k)
      const pre = k.length >= 40 ? mine.filter((o) => { const ok = key(o.title); return ok.length >= 40 && (ok.startsWith(k) || k.startsWith(ok)) }) : []
      p = exact.length === 1 ? exact[0] : pre.length === 1 ? pre[0] : undefined
    }
    if (!p) { unmatched.push(`${a.store}: ${a.title}`); continue }
    const e = ex.get(`${a.store}|${p.shopify_product_id}`)
    if (e && e.updated_by !== "agreed") { hasPrice++; continue }
    if (e && Math.abs(Number(e.price_usd) - a.price_usd) < 0.005) { unchanged++; continue }
    up.push({ store: a.store, product_id: String(p.shopify_product_id), title: p.title, price_usd: r2(a.price_usd), updated_at: now, updated_by: "agreed" })
  }
  if (up.length) {
    const { error } = await db.from("usadrop_prices").upsert(up, { onConflict: "store,product_id" })
    if (error) throw new Error(error.message)
    clearUsadropPrices()
  }
  return { saved: up.length, unchanged, has_price: hasPrice, unmatched }
}

// COGS Invoices page (Kevin, 14 Dec 2026: "fill in the quote after the invoice; I drop the Excel in and it reads all
// lines"): every billed USAdrop order with each line next to the product's USAdrop quote (usadrop_prices, locked first
// price). No quote = shown as missing, never guessed.
export type BilledLine = { title: string; qty: number; unit_usd: number; quote_usd: number | null; quote_src?: string | null; quote_at?: string | null; product_id: string | null; status: "over" | "under" | "ok" | "no_quote" | "no_product" }
export type BilledOrder = { store: string; order_key: string; order_name: string; order_date: string | null; paid_date: string | null; billed_usd: number; quoted_usd: number | null; file: string; uploaded_at: string; lines: BilledLine[]; status: "over" | "under" | "ok" | "partial" | "no_quote" | "no_lines" }

export async function billedWithQuotes(limit = 400): Promise<BilledOrder[]> {
  const db = getServiceClient()
  const [{ orders }, own, prices] = await Promise.all([
    readInvoiceOrders(),
    selectAll<{ store: string; shopify_product_id: string; title: string }>(db, "own_products", "store,shopify_product_id,title", undefined, "id"),
    db.from("usadrop_prices").select("store,product_id,price_usd").then((r) => new Map(((r.data || []) as { store: string; product_id: string; price_usd: number }[]).map((p) => [`${p.store}|${p.product_id}`, Number(p.price_usd)]))),
  ])
  // Where each quote came from: USAdrop's quote list, the agreed list, typed in by the owner, or the first billed price
  const srcOf = await db.from("usadrop_prices").select("store,product_id,updated_by,updated_at").then((r) => new Map(((r.data || []) as { store: string; product_id: string; updated_by: string | null; updated_at: string | null }[]).map((p) => [`${p.store}|${p.product_id}`, p])))
  const byStore = new Map<string, { id: string; k: string }[]>()
  for (const p of own) {
    const list = byStore.get(p.store) || []
    list.push({ id: String(p.shopify_product_id), k: key(p.title) })
    byStore.set(p.store, list)
  }
  const match = (store: string, title: string) => {
    const list = byStore.get(store) || []
    const k = key(title)
    const exact = list.filter((p) => p.k === k)
    if (exact.length === 1) return exact[0].id
    if (k.length < 40) return null
    const pre = list.filter((p) => p.k.length >= 40 && (p.k.startsWith(k) || k.startsWith(p.k)))
    return pre.length === 1 ? pre[0].id : null
  }
  // Same tolerance as ShipGoods: over $0.50 per unit counts as a difference (owner, 15 Dec 2026: no 3% part)
  const diff = (billed: number, quote: number) => Math.abs(billed - quote) > 0.5
  const out: BilledOrder[] = orders.map((o) => {
    const lines: BilledLine[] = (o.lines || []).map((l) => {
      const pid = match(o.store, l.title)
      const q = pid ? prices.get(`${o.store}|${pid}`) ?? null : null
      const status: BilledLine["status"] = !pid ? "no_product" : q == null ? "no_quote" : diff(l.unit_usd, q) ? (l.unit_usd > q ? "over" : "under") : "ok"
      return { title: l.title, qty: l.qty, unit_usd: r2(l.unit_usd), quote_usd: q, quote_src: pid ? srcOf.get(`${o.store}|${pid}`)?.updated_by ?? null : null, quote_at: pid ? srcOf.get(`${o.store}|${pid}`)?.updated_at ?? null : null, product_id: pid, status }
    })
    const quoted = lines.filter((l) => l.quote_usd != null)
    const status: BilledOrder["status"] = !lines.length ? "no_lines"
      : lines.some((l) => l.status === "over") ? "over"
      : lines.some((l) => l.status === "under") ? "under"
      : quoted.length === lines.length ? "ok" : quoted.length ? "partial" : "no_quote"
    return {
      store: o.store, order_key: o.order_key, order_name: o.order_name, order_date: o.order_date, paid_date: o.paid_date, billed_usd: r2(o.billed_usd),
      quoted_usd: quoted.length === lines.length && lines.length ? r2(lines.reduce((s, l) => s + (l.quote_usd || 0) * l.qty, 0)) : null,
      file: o.file, uploaded_at: (o as { uploaded_at?: string }).uploaded_at || "", lines, status,
    }
  })
  return out.sort((a, b) => String(b.paid_date || b.order_date || "").localeCompare(String(a.paid_date || a.order_date || ""))).slice(0, limit)
}
