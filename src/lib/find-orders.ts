// Find orders by number, customer name or email in every store's Shopify (read-only). Used by the order lookup on
// Supplier Chats and by the search in the menu (owner, 19 Dec 2026: "type an order number, customer or product").
import { findOrder, parcelsOf, type Parcel } from "./refund-link"
import { shopifyGql } from "./gmc-health"
import { SHOPIFY_STORES } from "./constants"

export const ORDER_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey", "LUMEGLASSES"]
export const STORE_NAME: Record<string, string> = { LUMEGLASSES: "Lumé" }
export const orderDigits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
export type FoundOrderRow = { store: string; id: string; name: string; created_at: string; email: string | null; customer: string | null; fulfilled: boolean; cancelled: boolean; partly: boolean; parcels: Parcel[]; items: string[] }

async function byNumber(n: string): Promise<FoundOrderRow[]> {
  const out = await Promise.all(ORDER_STORES.map(async (store) => {
    // ShipGoods writes Lumé's numbers without Shopify's leading "1" (#20877 = Shopify #120877)
    const o = (await findOrder(store, n).catch(() => null)) || (store === "LUMEGLASSES" && n.length <= 5 ? await findOrder(store, `1${n}`).catch(() => null) : null)
    if (!o) return null
    return { store, id: o.id, name: o.name, created_at: o.created_at, email: o.email, customer: null, fulfilled: o.fulfilled, cancelled: o.cancelled, partly: o.partly, parcels: o.parcels, items: o.items.map((i) => `${i.qty} × ${i.title}${i.variant ? ` (${i.variant})` : ""}`) } as FoundOrderRow
  }))
  return out.filter((x): x is FoundOrderRow => !!x)
}

type GqlOrders = { orders: { nodes: { id: string; name: string; createdAt: string; email: string | null; cancelledAt: string | null; displayFulfillmentStatus: string; fulfillments: { status: string; createdAt: string; trackingInfo: { number: string | null; company: string | null; url: string | null }[] }[]; customer: { displayName: string } | null; lineItems: { nodes: { title: string; quantity: number; variantTitle: string | null }[] } }[] } }
async function byCustomer(q: string): Promise<FoundOrderRow[]> {
  const query = q.includes("@") ? `email:${q.replace(/["\\]/g, "")}` : `"${q.replace(/["\\]/g, "")}"`
  const out = await Promise.all(ORDER_STORES.map(async (store) => {
    const d = await shopifyGql<GqlOrders>(store, `query($q: String!) { orders(first: 5, query: $q, sortKey: CREATED_AT, reverse: true) { nodes { id name createdAt email cancelledAt displayFulfillmentStatus fulfillments(first: 10) { status createdAt trackingInfo(first: 5) { number company url } } customer { displayName } lineItems(first: 10) { nodes { title quantity variantTitle } } } } }`, { q: query }).catch(() => null)
    return (d?.orders.nodes || []).map((o) => ({
      store, id: o.id.split("/").pop() || "", name: o.name, created_at: o.createdAt, email: o.email, customer: o.customer?.displayName || null,
      fulfilled: /FULFILLED/.test(o.displayFulfillmentStatus) && !/UNFULFILLED/.test(o.displayFulfillmentStatus), cancelled: !!o.cancelledAt,
      partly: o.displayFulfillmentStatus === "PARTIALLY_FULFILLED", parcels: parcelsOf((o.fulfillments || []).map((f) => ({ status: f.status, at: f.createdAt, tracking: f.trackingInfo || [] }))),
      items: o.lineItems.nodes.map((i) => `${i.quantity} × ${i.title}${i.variantTitle ? ` (${i.variantTitle})` : ""}`),
    }) as FoundOrderRow)
  }))
  return out.flat()
}

// "#1197" or "51096" = an order number; anything else = the customer's name or email
export const orderNumberOf = (q: string) => q.match(/^#?\s*(\d{3,7})$/)?.[1] || null
export async function findOrders(q: string): Promise<FoundOrderRow[]> {
  const num = orderNumberOf(q)
  return num ? byNumber(num) : byCustomer(q)
}

export function shopifyAdminUrl(store: string, path: string): string | null {
  const cfg = SHOPIFY_STORES[store]
  return cfg ? `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/${path}` : null
}
