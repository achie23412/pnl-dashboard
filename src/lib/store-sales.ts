// One saved copy of a store's Shopify orders, from which every sales period is worked out (owner, 20 Dec 2026: "Faster
// Product Actions: read Shopify sales once"). Before, each period (7, 14, 30, 60, 90 days, since live...) read all its
// orders from Shopify again; seven at once made Shopify answer "too many requests" and sales looked too low (19 Dec 2026).
// This file only counts; reading and saving is in store-sales-server.ts. Tests: tests/store-sales.test.mjs.

export interface ApiOrder {
  id: number
  created_at: string
  cancelled_at: string | null
  line_items: { product_id?: number | null; title: string; quantity: number; price: string }[]
}

// Kept small: every product once in `products`, the orders point to it. Cancelled orders are not in it.
export interface OrderCopy {
  v: 1
  from: string // orders made from this day (UTC) on
  synced: string // everything Shopify changed before this moment is in here
  full: string // last time every order was read again
  products: [title: string, id: string][]
  orders: [id: number, day: string, items: [product: number, qty: number, price: number][]][] // newest first
}

export type SalesMap = Map<string, { qty: number; revenue: number; productIds: string[] }>

const utcDay = (iso: string) => new Date(iso).toISOString().slice(0, 10)

/** The copy with these orders in it: new ones added, changed ones replaced, cancelled ones taken out. */
export function mergeOrders(old: OrderCopy | null, read: ApiOrder[], meta: { from: string; synced: string }): OrderCopy {
  const products = old ? [...old.products] : []
  const place = new Map(products.map(([title, id], i) => [`${id}|${title}`, i]))
  const orders = new Map((old?.orders || []).map((o) => [o[0], o]))
  for (const o of read) {
    orders.delete(o.id)
    const day = utcDay(o.created_at)
    if (o.cancelled_at || day < meta.from) continue
    orders.set(o.id, [o.id, day, (o.line_items || []).map((it) => {
      const id = it.product_id ? String(it.product_id) : ""
      const key = `${id}|${it.title}`
      let p = place.get(key)
      if (p === undefined) {
        p = products.push([it.title, id]) - 1
        place.set(key, p)
      }
      return [p, it.quantity, parseFloat(it.price)]
    })])
  }
  return { v: 1, from: meta.from, synced: meta.synced, full: old?.full || meta.synced, products, orders: Array.from(orders.values()).sort((a, b) => b[0] - a[0]) }
}

/** Units and revenue per product title, from `from` to `to` (both days included, UTC like Shopify's own filter). */
export function salesOf(copy: OrderCopy, from: string, to: string): SalesMap {
  const sales: SalesMap = new Map()
  for (const [, day, items] of copy.orders) {
    if (day < from || day > to) continue
    for (const [p, qty, price] of items) {
      const [title, id] = copy.products[p]
      const s = sales.get(title) || { qty: 0, revenue: 0, productIds: [] }
      s.qty += qty
      s.revenue += price * qty
      if (id && !s.productIds.includes(id)) s.productIds.push(id)
      sales.set(title, s)
    }
  }
  return sales
}
