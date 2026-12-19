// Search in the menu (owner, 19 Dec 2026): orders (number, customer name, email) and products in all stores, live from
// Shopify. Read-only. Short results only: the order itself opens in "Find an order" on Supplier Chats.
//   GET /api/search?q=51096 | jane | blazer
// Customer service gets orders only; the supplier login gets nothing (middleware).
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { findOrders, orderNumberOf, ORDER_STORES, shopifyAdminUrl, STORE_NAME } from "@/lib/find-orders"
import { shopifyGql } from "@/lib/gmc-health"
import { productQuery, rankProducts, type ProductHit } from "@/lib/search-rank"

export const dynamic = "force-dynamic"
export const maxDuration = 30

type Gql = { products: { nodes: { id: string; title: string; status: string }[] } }

// A store that can't be read is named in `failed`, so "nothing found" is never said about a store we didn't see
async function products(q: string): Promise<{ hits: ProductHit[]; failed: string[] }> {
  const query = productQuery(q)
  if (!query) return { hits: [], failed: [] }
  const failed: string[] = []
  const out = await Promise.all(ORDER_STORES.map(async (store) => {
    const d = await shopifyGql<Gql>(store, `query($q: String!) { products(first: 8, query: $q) { nodes { id title status } } }`, { q: query })
      .catch(() => { failed.push(STORE_NAME[store] || store); return null })
    return (d?.products.nodes || []).map((p) => ({
      store: STORE_NAME[store] || store, title: p.title, live: p.status === "ACTIVE",
      url: shopifyAdminUrl(store, `products/${p.id.split("/").pop()}`) || "",
    }))
  }))
  return { hits: rankProducts(out.flat(), q).slice(0, 8), failed }
}

export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach" && role !== "cs") return NextResponse.json({ error: "Not available" }, { status: 403 })
  const q = String(req.nextUrl.searchParams.get("q") || "").trim().slice(0, 120)
  if (q.length < 3) return NextResponse.json({ q, orders: [], products: [], failed: [] })
  const skipProducts = role === "cs" || !!orderNumberOf(q) || q.includes("@")
  const [orders, prods] = await Promise.all([findOrders(q), skipProducts ? { hits: [], failed: [] } : products(q)])
  return NextResponse.json({
    q,
    orders: orders.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 6).map((o) => ({
      store: STORE_NAME[o.store] || o.store, order: o.name, customer: o.customer, created_at: o.created_at,
      status: o.cancelled ? "Cancelled" : o.fulfilled ? "Shipped" : "Not shipped",
    })),
    products: prods.hits,
    failed: prods.failed,
  })
}
