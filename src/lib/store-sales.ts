// One saved copy of a store's Shopify orders, from which every sales period is worked out (owner, 20 Dec 2026: "Faster
// Product Actions: read Shopify sales once"). Before, each period (7, 14, 30, 60, 90 days, since live...) read all its
// orders from Shopify again; seven at once made Shopify answer "too many requests" and sales looked too low (19 Dec 2026).
// This file only counts; reading and saving is in store-sales-server.ts. Tests: tests/store-sales.test.mjs.

export interface ApiOrder {
  id: number
  created_at: string
  cancelled_at: string | null
  line_items: ({ id?: number; product_id?: number | null; variant_id?: number | null; variant_title?: string | null; title: string; quantity: number; price: string } & LineDiscount)[]
  currency?: string // the shop's own
  total_price?: string // never goes down when an item is taken off
  refunds?: ApiRefund[]
}
// One refund, or items taken off the order without money (then `transactions` is empty)
export interface ApiRefund {
  id: number
  refund_line_items?: { line_item_id: number; quantity: number; subtotal?: number | string | null; total_tax?: number | string | null }[]
  transactions?: { kind: string; status: string; amount?: string | null; currency?: string | null }[]
  shop_amount?: number // paid back in another currency: Shopify's own amount in the shop's currency (paidOrders)
}

// What Shopify says was taken off one order line: discount code, automatic discount, its share of an order discount
export interface LineDiscount { discount_allocations?: { amount?: string | null }[] | null; total_discount?: string | null }

/** Money taken off a whole order line (all its units), in the shop's currency. The line's own `price` is before discount,
 *  so product sales were 3 to 6% above what customers paid (audit, 22 Dec 2026). Never a refund: those stay out of sales. */
export function lineDiscount(line: LineDiscount & { quantity: number; price: string }): number {
  const off = line.discount_allocations?.length ? line.discount_allocations.reduce((s, a) => s + (parseFloat(a.amount || "") || 0), 0) : parseFloat(line.total_discount || "") || 0
  return Math.min(Math.max(off, 0), Math.max((parseFloat(line.price) || 0) * line.quantity, 0))
}

// ---- What the customer never paid, and what really went back (owner, 31 Dec 2026: Product Performance to the cent, so
// Adgain can go) ----
const cents = (v: string | number | null | undefined) => Math.round((parseFloat(String(v ?? "")) || 0) * 100)
const valueOf = (l: { subtotal?: number | string | null; total_tax?: number | string | null }) => cents(l.subtotal) + cents(l.total_tax)
// Only money that really went back: a pending or failed refund isn't money back
const paidBack = (r: ApiRefund) => (r.transactions || []).filter((t) => (t.kind === "refund" || t.kind === "suggested_refund") && t.status === "success")
const takenOff = (r: ApiRefund) => !!r.refund_line_items?.length && !r.transactions?.length
const otherCurrency = (o: ApiOrder, r: ApiRefund) => paidBack(r).some((t) => t.currency !== o.currency)

/** Orders whose lines alone don't say enough: Shopify is asked what was received, and what went back in the shop's currency. */
export const needsPaid = (o: ApiOrder): boolean => !o.cancelled_at && (o.refunds || []).some((r) => takenOff(r) || otherCurrency(o, r))
export interface PaidFacts { received: number; refunds: Record<string, number> } // refund id → amount, shop currency

/** The order without the items the customer never paid. Aftersell adds an upsell after checkout and takes it off again when
 *  it isn't paid; Shopify keeps the line, so five of them counted as sold in December (W&F #1274: €128.06, paid €64.35).
 *  Only when the unpaid part of the order covers the item: an item taken off that was paid for stays a sale, like a
 *  refunded one. Biggest first, and never more than the unpaid part covers. */
export function paidOnly(o: ApiOrder, facts: PaidFacts): ApiOrder {
  let unpaid = facts.received > 0 ? cents(o.total_price) - cents(facts.received) : 0
  const gone = new Map<number, number>() // order line → units never paid
  const off = (o.refunds || []).filter(takenOff).map((r) => ({ lines: r.refund_line_items || [], value: (r.refund_line_items || []).reduce((s, l) => s + valueOf(l), 0) }))
  for (const r of off.sort((a, b) => b.value - a.value)) {
    if (r.value <= 0 || r.value > unpaid + 1) continue // 1 cent of rounding; an item worth 0 proves nothing
    unpaid -= r.value
    for (const l of r.lines) gone.set(l.line_item_id, (gone.get(l.line_item_id) || 0) + l.quantity)
  }
  const line_items: ApiOrder["line_items"] = []
  for (const l of o.line_items || []) {
    const left = l.quantity - (gone.get(l.id ?? -1) || 0)
    if (left === l.quantity) line_items.push(l)
    else if (left > 0) line_items.push({ ...l, quantity: left, discount_allocations: [{ amount: ((lineDiscount(l) * left) / l.quantity).toFixed(2) }], total_discount: null })
  }
  return { ...o, line_items, refunds: (o.refunds || []).map((r) => (otherCurrency(o, r) ? { ...r, shop_amount: facts.refunds[String(r.id)] } : r)) }
}

/** The money back per product, shop currency, adding up to the refunds to the cent. A refund of items belongs to those
 *  items; money without items (e.g. 30% back to keep it) to everything on the order, by what was paid for it.
 *  productOf = the product of each order line. */
export function moneyBack(o: ApiOrder, productOf: number[]): [product: number, amount: number][] {
  const back = new Map<number, number>()
  for (const r of o.refunds || []) {
    if (!paidBack(r).length) continue
    if (otherCurrency(o, r) && r.shop_amount === undefined) throw new Error(`Shopify orders not complete: the amount of refund ${r.id}, paid in another currency, was not read`) // never a converted guess
    const total = otherCurrency(o, r) ? cents(r.shop_amount) : paidBack(r).reduce((s, t) => s + cents(t.amount), 0)
    const share = (worth: (l: ApiOrder["line_items"][number]) => number) => {
      const by = new Map<number, number>()
      ;(o.line_items || []).forEach((l, i) => { const w = worth(l); if (w > 0) by.set(productOf[i], (by.get(productOf[i]) || 0) + w) })
      return Array.from(by).sort((a, b) => b[1] - a[1])
    }
    const own = share((l) => (r.refund_line_items || []).filter((x) => x.line_item_id === l.id).reduce((s, x) => s + valueOf(x), 0))
    const paid = own.length ? own : share((l) => cents(l.price) * l.quantity - cents(lineDiscount(l)))
    const parts = paid.length ? paid : share(() => 1) // everything on the order was free
    const sum = parts.reduce((s, [, w]) => s + w, 0)
    const split = parts.map(([, w]) => Math.round((total * w) / sum))
    if (split.length) split[0] += total - split.reduce((s, c) => s + c, 0) // rounding goes on the largest
    parts.forEach(([p], i) => back.set(p, (back.get(p) || 0) + split[i]))
  }
  return Array.from(back).filter(([, c]) => c !== 0).map(([p, c]) => [p, c / 100])
}

// Kept small: every product once in `products`, the orders point to it. Cancelled orders are not in it.
export interface OrderCopy {
  v: 1
  from: string // orders made from this day (UTC) on
  synced: string // everything Shopify changed before this moment is in here
  full: string // last time every order was read again
  products: [title: string, id: string][]
  // newest first. back = the money refunded per product (moneyBack), only there when something was refunded
  orders: [id: number, day: string, items: [product: number, qty: number, price: number, variant?: number, discount?: number][], back?: [product: number, amount: number][]][]
  // Size / colour of each order line (Insights page, owner 21 Dec 2026: "make an own version of Adgain"): an index into
  // `variants`, -1 = the line has none (deleted variant). detail = every order in the copy carries it; a copy made before
  // it doesn't, until its next full read (syncStoreOrders does that first).
  variants?: [title: string, id: string][]
  detail?: boolean
  // The discount of each order line (5th value, only when there is one). net = every order in the copy was read with it; a
  // copy made before it counts the full price until its next full read, never half of each (audit, 22 Dec 2026).
  net?: boolean
  // paid = every order in the copy was read with its refunds: items never paid are out, money back is in. A copy made before
  // it (31 Dec 2026) works as before until its next full read, never half of each.
  paid?: boolean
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
  const paid = old ? old.paid === true : true
  for (const o of read) {
    orders.delete(o.id)
    const day = utcDay(o.created_at)
    if (o.cancelled_at || day < meta.from) continue
    const items = (o.line_items || []).map((it): OrderCopy["orders"][number][2][number] => {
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
    })
    const back = paid ? moneyBack(o, items.map(([p]) => p)) : []
    orders.set(o.id, back.length ? [o.id, day, items, back] : [o.id, day, items])
  }
  return {
    v: 1, from: meta.from, synced: meta.synced, full: old?.full || meta.synced, products, orders: Array.from(orders.values()).sort((a, b) => b[0] - a[0]),
    variants, detail: old ? old.detail === true : true, net: old ? old.net === true : true, paid,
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

/** Units sold per variant of these products, from `from` to `to`; "" = a line without its variant. null as above. */
export function variantUnitsOf(copy: OrderCopy, products: string[], from: string, to: string): Record<string, Record<string, number>> | null {
  if (!copy.detail || !copy.variants) return null
  const out: Record<string, Record<string, number>> = Object.fromEntries(products.map((id) => [id, {}]))
  for (const [, day, items] of copy.orders) {
    if (day < from || day > to) continue
    for (const [p, qty, , v] of items) {
      const of = out[copy.products[p][1]], vid = v !== undefined && v >= 0 ? copy.variants[v][1] : ""
      if (of) of[vid] = (of[vid] || 0) + qty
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
