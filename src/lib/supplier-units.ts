// Units and cost per product and size for /api/supplier-data: what ShipGoods billed plus what went through USAdrop, last
// 30 days. Until 20 Dec 2026 only ShipGoods was counted, so a Google product that sold through USAdrop was missing on
// Supplier Costs (103 of 235) and none would have been left 30 days after the stores switched.
// Pure (no server imports), so tests/supplier-units.test.mjs can run it.
import type { UsadropOrderCost } from "./usadrop-cogs"

export type ProductAgg = {
  title: string
  variant_title: string
  store: string
  product_id: string // Shopify product id (ShipGoods uses the same one)
  variant_id: string
  total_qty: number
  total_cogs: number // known costs only
  cost_qty: number // units with a known cost
  total_sold: number // shop currency; ShipGoods lines only (USAdrop lines carry no sold price)
  sold_qty: number // units with a known sold price
  unit_costs: number[] // per order line with a known cost
  shipgoods_qty: number // ShipGoods' part: Price Deductions adds the USAdrop orders itself
  shipgoods_cogs: number
  shipgoods_costs: number[] // what ShipGoods billed per unit (the quote check is about ShipGoods bills only)
  orders: number
  last_order_date: string
  quote_price: number | null
}
export type ProductMap = Map<string, ProductAgg>

type Line = { store: string; title: string; variant: string; product_id: string; variant_id?: string; qty: number; date: string }

const rowKey = (store: string, title: string, variant: string) => `${title}::${variant}::${store}`

function row(map: ProductMap, l: Line): ProductAgg {
  const k = rowKey(l.store, l.title, l.variant)
  let p = map.get(k)
  if (!p) {
    p = { title: l.title, variant_title: l.variant, store: l.store, product_id: l.product_id, variant_id: l.variant_id || "", total_qty: 0, total_cogs: 0, cost_qty: 0, total_sold: 0, sold_qty: 0, unit_costs: [], shipgoods_qty: 0, shipgoods_cogs: 0, shipgoods_costs: [], orders: 0, last_order_date: "", quote_price: null }
    map.set(k, p)
  }
  p.total_qty += l.qty
  p.orders += 1
  if (l.date > p.last_order_date) p.last_order_date = l.date
  return p
}

export function addShipgoodsLine(map: ProductMap, l: Line & { unit_cost: number; product_cost: number; sold_price: number }): ProductAgg {
  const p = row(map, l)
  p.total_cogs += l.product_cost
  p.cost_qty += l.qty
  p.unit_costs.push(l.unit_cost)
  p.total_sold += l.sold_price * l.qty
  p.sold_qty += l.qty
  p.shipgoods_qty += l.qty
  p.shipgoods_cogs += l.product_cost
  p.shipgoods_costs.push(l.unit_cost)
  return p
}

// Adds the USAdrop orders, after the ShipGoods lines. The same product is found by its Shopify id, so a product renamed in
// between stays one product (under the name already in the list, else its newest name). An item USAdrop hasn't priced or
// billed, or an order it cancelled, counts its units but never a cost (owner: no estimates).
// skip: lines that are no product (shipping protection, tips).
export function addUsadropOrders(map: ProductMap, orders: Pick<UsadropOrderCost, "store" | "date" | "order" | "supplier_cancelled" | "items">[], skip: (title: string) => boolean = () => false) {
  const titleOf = new Map<string, string>()
  map.forEach((p) => { if (p.product_id) titleOf.set(`${p.store}|${p.product_id}`, p.title) })
  const num = (o: { order: string }) => Number(o.order.replace(/\D/g, "")) || 0
  const newestFirst = [...orders].sort((a, b) => b.date.localeCompare(a.date) || num(b) - num(a))
  for (const o of newestFirst) {
    for (const li of o.items || []) {
      if (!(li.qty > 0) || !li.title || skip(li.title)) continue
      const id = li.product_id || ""
      const title = (id && titleOf.get(`${o.store}|${id}`)) || li.title
      if (id) titleOf.set(`${o.store}|${id}`, title)
      const p = row(map, { store: o.store, title, variant: li.variant === "Default Title" ? "" : li.variant, product_id: id, qty: li.qty, date: o.date })
      if (!p.product_id) p.product_id = id
      if (!o.supplier_cancelled && li.quoted && li.cost_usd > 0) {
        p.total_cogs += li.cost_usd
        p.cost_qty += li.qty
        p.unit_costs.push(li.cost_usd / li.qty)
      }
    }
  }
}
