// Keep the refund log in sync with Shopify by itself:
// 1. A refund CS logged without "Find" (no Shopify order linked) is looked up by store + order number,
//    and gets the Shopify order id, products, customer and order total.
// 2. When CS logged a refund AND the Shopify import added the same refund, they become one row: CS's
//    reason, note, name and ticket stay; amount, date and products come from Shopify (Shopify is the
//    truth). The import's copy is removed.
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { mergePair } from "@/lib/refund-rows"

const digits = (s: string | null) => String(s || "").replace(/\D/g, "")

type Item = { title: string; variant: string | null; qty: number; price: number; product_id: string | null }
export type FoundOrder = { id: string; name: string; created_at: string; total: number; currency: string; email: string | null; items: Item[]; fulfilled: boolean; cancelled: boolean; partly: boolean; parcels: Parcel[] }

// What was really sent, for "Find an order" (owner, 2 Jan 2027: "go fix all"): one line per tracking number, oldest first.
// A shipment that was undone doesn't count; one without a number is there with number null. `fulfilled` keeps meaning
// "something was sent" (also when it's only a part): refunds and cancels decide with it. `partly` only says it on the page.
export type Parcel = { number: string | null; carrier: string | null; url: string | null; shipped_at: string }
type Shipment = { status: string | null | undefined; at: string; tracking: { number?: string | null; company?: string | null; url?: string | null }[] }
export function parcelsOf(shipments: Shipment[]): Parcel[] {
  const out: Parcel[] = []
  for (const s of shipments.filter((x) => !/^(cancelled|error|failure)$/i.test(x.status || "")).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const named = s.tracking.filter((t) => String(t.number || "").trim())
    if (!named.length) out.push({ number: null, carrier: null, url: null, shipped_at: s.at })
    for (const t of named) {
      const number = String(t.number).trim()
      // "Other" is Shopify's word for a carrier it doesn't know
      if (!out.some((p) => p.number === number)) out.push({ number, carrier: t.company && !/^other$/i.test(t.company) ? t.company : null, url: t.url || null, shipped_at: s.at })
    }
  }
  return out
}

// null = Shopify answered and doesn't have this order. No answer (or no login for the store) THROWS: it used to be null
// too, so a slow Shopify looked like "this order isn't in Shopify" (audit, 22 Dec 2026).
export async function findOrder(store: string, orderDigits: string): Promise<FoundOrder | null> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg || !orderDigits) return null
  const token = await getShopifyToken(cfg.domain, cfg.envKey).catch(() => null)
  if (!token) throw new Error(`no Shopify login for ${store}`)
  const res = await fetch(`https://${cfg.domain}/admin/api/2024-10/orders.json?status=any&name=${encodeURIComponent("#" + orderDigits)}&fields=id,name,created_at,total_price,currency,email,line_items,fulfillment_status,fulfillments,cancelled_at`, {
    headers: { "X-Shopify-Access-Token": token }, cache: "no-store", signal: AbortSignal.timeout(10000),
  }).catch(() => null)
  if (!res?.ok) throw new Error(`Shopify didn't answer for ${store}${res ? ` (${res.status})` : ""}`)
  type L = { title: string; variant_title: string | null; quantity: number; price: string; product_id: number | null }
  type F = { status?: string | null; created_at: string; tracking_company?: string | null; tracking_numbers?: string[] | null; tracking_urls?: string[] | null }
  const o = ((await res.json()).orders || []).find((x: { name: string }) => digits(x.name) === orderDigits)
  if (!o) return null
  return {
    id: String(o.id), name: String(o.name), created_at: String(o.created_at), fulfilled: o.fulfillment_status === "fulfilled" || o.fulfillment_status === "partial", cancelled: !!o.cancelled_at,
    partly: o.fulfillment_status === "partial",
    parcels: parcelsOf(((o.fulfillments || []) as F[]).map((f) => {
      const urls = f.tracking_urls || [], numbers = f.tracking_numbers || []
      // As many links as numbers = they belong together; otherwise no link, never the link of another parcel
      return { status: f.status, at: f.created_at, tracking: numbers.map((number, i) => ({ number, company: f.tracking_company, url: urls.length === numbers.length ? urls[i] : null })) }
    })),
    total: parseFloat(o.total_price) || 0, currency: o.currency, email: o.email || null,
    items: ((o.line_items || []) as L[]).map((li) => ({ title: li.title, variant: li.variant_title, qty: li.quantity, price: parseFloat(li.price) || 0, product_id: li.product_id ? String(li.product_id) : null })),
  }
}

type Row = {
  id: number; created_at: string; store: string; order_number: string; shopify_order_id: string | null; logged_by: string | null
  reason_note: string | null; amount: number; percentage: number | null; refund_type: string; refund_date: string
  items: Item[] | null; customer_email: string | null; order_total: number | null; amount_eur: number | null
  shopify_status: string; shopify_refunded: number | null; shopify_refunded_at: string | null; shopify_checked_at: string | null
}

export async function linkAndMergeRefunds(limit = 25): Promise<{ linked: number; merged: number; notFound: number }> {
  const db = getServiceClient()
  const now = new Date().toISOString()
  let linked = 0, merged = 0, notFound = 0

  // 1) Link rows that have no Shopify order (least recently tried first)
  const { data: loose, error: looseError } = await db.from("cs_refunds").select("*").is("shopify_order_id", null)
    .order("shopify_checked_at", { ascending: true, nullsFirst: true }).limit(limit)
  if (looseError) throw new Error(`refund log: ${looseError.message}`)
  for (const r of (loose || []) as Row[]) {
    const o = await findOrder(r.store, digits(r.order_number)).catch(() => undefined)
    if (o === undefined) {
      // No answer isn't "not in Shopify": keep the status, only let the next rows have their turn (audit, 22 Dec 2026)
      await db.from("cs_refunds").update({ shopify_checked_at: now }).eq("id", r.id)
      continue
    }
    if (!o) {
      notFound++
      await db.from("cs_refunds").update({ shopify_status: "no_order", shopify_checked_at: now }).eq("id", r.id)
      continue
    }
    const upd: Record<string, unknown> = { shopify_order_id: o.id, shopify_status: "checking", shopify_checked_at: null, updated_at: now }
    if (!r.items?.length) upd.items = o.items
    if (!r.customer_email && o.email) upd.customer_email = o.email
    if (r.order_total == null) upd.order_total = o.total
    if (!(Number(r.amount) > 0) && r.percentage != null) upd.amount = Math.round(o.total * r.percentage) / 100
    const res = await db.from("cs_refunds").update(upd).eq("id", r.id)
    if (!res.error) linked++
  }

  // 2) Merge a CS row and the import's copy of the same refund (one of each on an order, and not a second refund:
  // mergePair, refund-rows.ts). All rows, page by page: Supabase gives at most 1,000 at once and a failed read stops
  // here (audit, 22 Dec 2026)
  const since = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10)
  const recent = await selectAll<Row>(db, "cs_refunds", "*", (q) => q.gte("refund_date", since).not("shopify_order_id", "is", null), "id")
  const groups = new Map<string, Row[]>()
  for (const r of recent) {
    const k = `${r.store}|${r.shopify_order_id}`
    groups.set(k, [...(groups.get(k) || []), r])
  }
  for (const list of Array.from(groups.values())) {
    const pair = mergePair(list)
    if (!pair) continue
    const { imp, cs } = pair
    const tag = (imp.reason_note || "").match(/\[shopify-refund:[^\]]+\]/)?.[0] || ""
    const differs = Math.abs((Number(cs.amount) || 0) - (Number(imp.amount) || 0)) > 0.01
    const extra = differs ? ` (CS logged ${Number(cs.amount).toFixed(2)}, Shopify refunded ${Number(imp.amount).toFixed(2)})` : ""
    const upd: Record<string, unknown> = {
      amount: imp.amount, amount_eur: imp.amount_eur, percentage: imp.percentage, refund_type: imp.refund_type,
      refund_date: imp.refund_date, order_total: cs.order_total ?? imp.order_total, customer_email: cs.customer_email || imp.customer_email,
      items: imp.items?.length ? imp.items : cs.items,
      shopify_status: imp.shopify_status, shopify_refunded: imp.shopify_refunded, shopify_refunded_at: imp.shopify_refunded_at, shopify_checked_at: imp.shopify_checked_at,
      reason_note: `${(cs.reason_note || "").trim()}${extra} ${tag}`.trim(),
      updated_at: now,
    }
    const u = await db.from("cs_refunds").update(upd).eq("id", cs.id)
    if (u.error) continue
    const d = await db.from("cs_refunds").delete().eq("id", imp.id)
    if (!d.error) merged++
  }
  return { linked, merged, notFound }
}
