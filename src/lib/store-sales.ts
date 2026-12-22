// One saved copy of a store's Shopify orders, from which every sales period is worked out (owner, 20 Dec 2026: "Faster
// Product Actions: read Shopify sales once"). Before, each period (7, 14, 30, 60, 90 days, since live...) read all its
// orders from Shopify again; seven at once made Shopify answer "too many requests" and sales looked too low (19 Dec 2026).
// This file only counts; reading and saving is in store-sales-server.ts. Tests: tests/store-sales.test.mjs.

export interface ApiOrder {
  id: number
  created_at: string
  cancelled_at: string | null
  line_items: ({ product_id?: number | null; variant_id?: number | null; variant_title?: string | null; title: string; quantity: number; price: string } & LineDiscount)[]
}

// What Shopify says was taken off one order line: discount code, automatic discount, its share of an order discount
export interface LineDiscount { discount_allocations?: { amount?: string | null }[] | null; total_discount?: string | null }

/** Money taken off a whole order line (all its units), in the shop's currency. The line's own `price` is before discount,
 *  so product sales were 3 to 6% above what customers paid (audit, 22 Dec 2026). Never a refund: those stay out of sales. */
export function lineDiscount(line: LineDiscount & { quantity: number; price: string }): number {
  const off = line.discount_allocations?.length ? line.discount_allocations.reduce((s, a) => s + (parseFloat(a.amount || "") || 0), 0) : parseFloat(line.total_discount || "") || 0
  return Math.min(Math.max(off, 0), Math.max((parseFloat(line.price) || 0) * line.quantity, 0))
}

// Kept small: every product once in `products`, the orders point to it. Cancelled orders are not in it.
export interface OrderCopy {
  v: 1
  from: string // orders made from this day (UTC) on
  synced: string // everything Shopify changed before this moment is in here
  full: string // last time every order was read again
  products: [title: string, id: string][]
  orders: [id: number, day: string, items: [product: number, qty: number, price: number, variant?: number, discount?: number][]][] // newest first
  // Size / colour of each order line (Insights page, owner 21 Dec 2026: "make an own version of Adgain"): an index into
  // `variants`, -1 = the line has none (deleted variant). detail = every order in the copy carries it; a copy made before
  // it doesn't, until its next full read (syncStoreOrders does that first).
  variants?: [title: string, id: string][]
  detail?: boolean
  // The discount of each order line (5th value, only when there is one). net = every order in the copy was read with it; a
  // copy made before it counts the full price until its next full read, never half of each (audit, 22 Dec 2026).
  net?: boolean
}

// revenue = after discount (what the customer paid for the item); discount = what was taken off, only there when it's more
// than 0: revenue + discount is the listed price, which the price rules need
export interface ProductSales { qty: number; revenue: number; productIds: string[]; discount?: number }
export type SalesMap = Map<string, ProductSales>

const utcDay = (iso: string) => new Date(iso).toISOString().slice(0, 10)

/** The copy with these orders in it: new ones added, changed ones replaced, cancelled ones taken out. */
export function mergeOrders(old: OrderCopy | null, read: ApiOrder[], meta: { from: string; synced: string }): OrderCopy {
  const products = old ? [...old.products] : []
  const place = new Map(products.map(([title, id], i) => [`${id}|${title}`, i]))
  const variants = old?.variants ? [...old.variants] : []
  const vPlace = new Map(variants.map(([, id], i) => [id, i]))
  const newest = new Map<string, string>() // variant id → day of the newest order line read now that names it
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
      const vid = it.variant_id ? String(it.variant_id) : ""
      let v = vid ? vPlace.get(vid) : -1
      if (v === undefined) {
        v = variants.push([it.variant_title || "", vid]) - 1
        vPlace.set(vid, v)
      } else if (v >= 0 && it.variant_title && variants[v][0] !== it.variant_title && day >= (newest.get(vid) || "")) variants[v] = [it.variant_title, vid] // the newest name wins
      if (vid && day > (newest.get(vid) || "")) newest.set(vid, day)
      const off = Math.round(lineDiscount(it) * 100) / 100
      return off > 0 ? [p, it.quantity, parseFloat(it.price), v, off] : [p, it.quantity, parseFloat(it.price), v]
    })])
  }
  return {
    v: 1, from: meta.from, synced: meta.synced, full: old?.full || meta.synced, products, orders: Array.from(orders.values()).sort((a, b) => b[0] - a[0]),
    variants, detail: old ? old.detail === true : true, net: old ? old.net === true : true,
  }
}

/** One name per product id: the newest title it sold under, from the whole copy (orders are newest first). A GMC SEO rename
 *  put a product's old sales on one row and all its ad spend on the other, so a good seller got "Draft" (audit, 22 Dec 2026). */
function newestTitles(copy: OrderCopy): Map<string, string> {
  const names = new Map<string, string>()
  for (const [, , items] of copy.orders) for (const [p] of items) {
    const [title, id] = copy.products[p]
    if (id && !names.has(id)) names.set(id, title)
  }
  return names
}

/** Units and revenue per product (by its newest title), from `from` to `to` (both days included, UTC like Shopify's own filter). */
export function salesOf(copy: OrderCopy, from: string, to: string): SalesMap {
  const sales: SalesMap = new Map()
  const names = newestTitles(copy)
  for (const [, day, items] of copy.orders) {
    if (day < from || day > to) continue
    for (const [p, qty, price, , discount] of items) {
      const [sold, id] = copy.products[p]
      const title = (id && names.get(id)) || sold
      const s: ProductSales = sales.get(title) || { qty: 0, revenue: 0, productIds: [] }
      const off = copy.net ? discount || 0 : 0
      s.qty += qty
      s.revenue += price * qty - off
      if (off) s.discount = (s.discount || 0) + off
      if (id && !s.productIds.includes(id)) s.productIds.push(id)
      sales.set(title, s)
    }
  }
  return sales
}

/** Units and revenue per variant (size / colour), from `from` to `to`. null = the copy doesn't have every order's variant
 *  yet (made before 21 Dec 2026 and not read in full since): half the sizes is never an answer. */
export type VariantSales = Map<string, { qty: number; revenue: number; productId: string; title: string; variant: string }>
export function variantSalesOf(copy: OrderCopy, from: string, to: string): VariantSales | null {
  if (!copy.detail || !copy.variants) return null
  const out: VariantSales = new Map()
  for (const [, day, items] of copy.orders) {
    if (day < from || day > to) continue
    for (const [p, qty, price, v, discount] of items) {
      if (v === undefined || v < 0) continue
      const [vTitle, vid] = copy.variants[v]
      const [title, id] = copy.products[p]
      const s = out.get(vid) || { qty: 0, revenue: 0, productId: id, title, variant: vTitle }
      s.qty += qty
      s.revenue += price * qty - (copy.net ? discount || 0 : 0)
      out.set(vid, s)
    }
  }
  return out
}

// Same name check as findProductIds (product-apply.ts): lower case, only letters and digits
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
// The name before a GMC SEO tail: "Men's Cowboy Boots – Pointed Toe, Western Stitching" → "men s cowboy boots"
const shortName = (t: string) => norm(t.split(/\s[–—-]\s/)[0])

/** Units of one product (a Price Ladder's product_name) from `from` to `to`, whatever title its order lines carry
 *  (audit, 20 Dec 2026). A GMC SEO rename changes the title on new orders, so counting by title alone gave a ladder made
 *  under the old name 0 orders after the rename (a 100% drop every morning, never stepped) and one made under the new
 *  name 0 before it (orders "went up", so it stepped while sales fell). The product's Shopify ids come from the lines
 *  with its exact name, else (never sold under it yet) from lines whose short name matches, only when that is exactly one
 *  product (never a guess between two, like findProductIds); every line with one of those ids counts. A line without an
 *  id (deleted product) counts by its exact name, as before. */
export function unitsOf(copy: OrderCopy, product: string, from: string, to: string): number {
  const want = norm(product)
  const idsOf = (rows: [string, string][]) => new Set(rows.map(([, id]) => id).filter(Boolean))
  let ids = idsOf(copy.products.filter(([title]) => norm(title) === want))
  if (!ids.size) {
    const near = idsOf(copy.products.filter(([title]) => shortName(title) === want || norm(title) === shortName(product)))
    if (near.size === 1) ids = near
  }
  let qty = 0
  for (const [, day, items] of copy.orders) {
    if (day < from || day > to) continue
    for (const [p, n] of items) {
      const [title, id] = copy.products[p]
      if (id ? ids.has(id) : norm(title) === want) qty += n
    }
  }
  return qty
}
