import { NextResponse } from "next/server"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import type { OrderLookup, OrderItem } from "@/lib/cs-log"
import { openDisputes } from "@/lib/refund-control"
import { whopAccounts } from "@/lib/whop"

export const dynamic = "force-dynamic"

// GET /api/shopify-order?store=Blinky&order=1042 → the order with its line items,
// so CS can tick which products are refunded. Uses the store's Admin API token.
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams
  const store = sp.get("store") || ""
  const raw = (sp.get("order") || "").trim().replace(/^#/, "")
  const byId = (sp.get("id") || "").replace(/\D/g, "")
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) return NextResponse.json({ error: "Pick a store first." }, { status: 400 })
  if (!raw && !byId) return NextResponse.json({ error: "Enter an order number." }, { status: 400 })

  try {
    const token = await getShopifyToken(cfg.domain, cfg.envKey)
    if (!token) return NextResponse.json({ error: `No Shopify token for ${store}.` }, { status: 400 })
    const fields = "id,name,created_at,email,currency,total_price,financial_status,line_items,refunds,presentment_currency,total_price_set,fulfillment_status"
    const url = byId
      ? `https://${cfg.domain}/admin/api/2024-10/orders.json?status=any&ids=${byId}&fields=${fields}`
      : `https://${cfg.domain}/admin/api/2024-10/orders.json?status=any&name=${encodeURIComponent("#" + raw)}&fields=${fields}`
    const res = await fetch(
      url,
      { headers: { "X-Shopify-Access-Token": token }, cache: "no-store", signal: AbortSignal.timeout(12000) },
    )
    if (res.status === 403) {
      return NextResponse.json({ error: `${store}: the Shopify app has no read_orders permission. Add it in Shopify, or fill in the products by hand.` }, { status: 403 })
    }
    if (!res.ok) return NextResponse.json({ error: `Shopify answered ${res.status}.` }, { status: 502 })
    const { orders } = await res.json()
    const o = (orders || []).find((x: { name: string }) => byId || x.name.replace(/^#/, "") === raw) || orders?.[0]
    if (!o) return NextResponse.json({ error: `Order ${raw ? "#" + raw : byId} not found in ${store}.` }, { status: 404 })

    type Line = { id: number; title: string; variant_title: string | null; quantity: number; price: string; total_discount: string; product_id: number | null; discount_allocations?: { amount: string }[] }
    // Price paid per unit: list price minus every discount Shopify allocated to the line (discount codes and automatic
    // discounts, order-level ones included; owner, 17 Dec 2026: W&F #1047's lines added up to €151.61 on a €141.12 order).
    // total_discount only when Shopify sends no allocations.
    const lineDiscount = (l: Line) => (l.discount_allocations?.length ? l.discount_allocations.reduce((a, d) => a + (parseFloat(d.amount) || 0), 0) : parseFloat(l.total_discount) || 0)
    const items: OrderItem[] = (o.line_items as Line[]).map((l) => ({
      title: l.title,
      variant: l.variant_title,
      qty: l.quantity,
      price: Math.round(((parseFloat(l.price) || 0) - lineDiscount(l) / Math.max(1, l.quantity)) * 100) / 100,
      product_id: l.product_id ? String(l.product_id) : null,
      line_item_id: l.id ? String(l.id) : null,
    }))
    type Refund = { transactions?: { amount: string; kind: string; status: string }[] }
    const txs = ((o.refunds || []) as Refund[]).flatMap((r) => r.transactions || []).filter((t) => t.kind === "refund")
    const refunded = txs.filter((t) => t.status === "success").reduce((a, t) => a + (parseFloat(t.amount) || 0), 0)
    const pendingRefund = txs.filter((t) => t.status === "pending").reduce((a, t) => a + (parseFloat(t.amount) || 0), 0)

    const out: OrderLookup = {
      store,
      order_number: o.name,
      shopify_order_id: String(o.id),
      created_at: o.created_at,
      customer_email: o.email || null,
      currency: o.currency,
      total: parseFloat(o.total_price) || 0,
      refunded: Math.round(refunded * 100) / 100,
      financial_status: o.financial_status,
      items,
      admin_url: `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/orders/${o.id}`,
      open_disputes: await openDisputes(store, String(o.id)).catch(() => null), // null = could not check, not "none" (audit, 22 Dec 2026)
      whop_store: whopAccounts().some((a) => a.label === store),
      customer_currency: o.presentment_currency || o.currency,
      customer_total: parseFloat(o.total_price_set?.presentment_money?.amount) || undefined,
      pending_refund: Math.round(pendingRefund * 100) / 100,
      fulfillment_status: o.fulfillment_status || null,
    }
    return NextResponse.json(out)
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
