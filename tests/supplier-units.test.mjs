// Supplier Costs counts ShipGoods and USAdrop orders together (20 Dec 2026). Made-up products and orders.
import { test } from "node:test"
import assert from "node:assert/strict"
import { addShipgoodsLine, addUsadropOrders } from "../src/lib/supplier-units.ts"

const S = "Walsh & Farley"
const sg = (title, variant, product_id, qty, unit, sold, date = "2026-11-28", store = S) => ({ store, title, variant, product_id, qty, date, unit_cost: unit, product_cost: unit * qty, sold_price: sold })
const li = (title, variant, product_id, qty, cost, quoted = true) => ({ title, variant, product_id, qty, cost_usd: cost, quoted, handle: "" })
const ud = (order, date, items, extra = {}) => ({ store: S, order, date, items, ...extra })
const units = (m, f = () => true) => [...m.values()].filter(f).reduce((a, p) => a + p.total_qty, 0)

test("a product that sold only through USAdrop is on the list, with its units and what it cost", () => {
  const m = new Map()
  addUsadropOrders(m, [ud("#9001", "2026-12-10", [li("Linen Trousers", "Beige / M", "11", 2, 30)]), ud("#9002", "2026-12-12", [li("Linen Trousers", "Beige / M", "11", 1, 15)])])
  const p = m.get(`Linen Trousers::Beige / M::${S}`)
  assert.equal(p.total_qty, 3)
  assert.equal(p.orders, 2)
  assert.equal(p.total_cogs, 45)
  assert.equal(p.cost_qty, 3)
  assert.equal(p.product_id, "11")
  assert.equal(p.last_order_date, "2026-12-12")
  assert.equal(p.sold_qty, 0) // sold price not known: never shown as 0
})

test("the same product and size from both suppliers is one line; ShipGoods' part stays apart", () => {
  const m = new Map()
  addShipgoodsLine(m, sg("Wool Coat", "Black / L", "12", 2, 20, 79.95))
  addUsadropOrders(m, [ud("#9003", "2026-12-11", [li("Wool Coat", "Black / L", "12", 3, 66)])])
  assert.equal(m.size, 1)
  const [p] = m.values()
  assert.equal(p.total_qty, 5)
  assert.equal(p.total_cogs, 106)
  assert.deepEqual([p.shipgoods_qty, p.shipgoods_cogs], [2, 40]) // what Price Deductions reads, as before
  assert.deepEqual(p.shipgoods_costs, [20]) // the quote check never sees USAdrop's cost
  assert.equal(p.total_sold / p.sold_qty, 79.95) // not watered down by units without a sold price
})

test("a renamed product stays one product, found by its Shopify id", () => {
  const m = new Map()
  addShipgoodsLine(m, sg("Slim Shirt", "White / S", "13", 1, 10, 39.95))
  addUsadropOrders(m, [ud("#9004", "2026-12-18", [li("Slim Shirt – Long Sleeve", "White / S", "13", 1, 11), li("Slim Shirt – Long Sleeve", "White / M", "13", 1, 11)])])
  assert.deepEqual([...new Set([...m.values()].map((p) => p.title))], ["Slim Shirt"])
  // Only on USAdrop: its newest name, whatever order the orders come in
  const n = new Map()
  addUsadropOrders(n, [ud("#9005", "2026-12-01", [li("Old Name", "S", "14", 1, 9)]), ud("#9006", "2026-12-19", [li("New Name", "S", "14", 1, 9)])])
  assert.deepEqual([...n.values()].map((p) => [p.title, p.total_qty]), [["New Name", 2]])
})

test("no USAdrop price or a cancelled order: units count, a cost is never made up", () => {
  const m = new Map()
  addUsadropOrders(m, [
    ud("#9007", "2026-12-10", [li("Scarf", "", "15", 2, 0, false)]),
    ud("#9008", "2026-12-11", [li("Scarf", "Default Title", "15", 1, 0, true)]), // on a billed order without its own price
    ud("#9009", "2026-12-12", [li("Scarf", "", "15", 1, 0, true)], { supplier_cancelled: true }),
  ])
  const [p] = m.values()
  assert.equal(m.size, 1)
  assert.equal(p.total_qty, 4)
  assert.deepEqual([p.cost_qty, p.total_cogs, p.unit_costs.length], [0, 0, 0])
})

test("lines that are no product are left out, and a deleted product (no id) still counts under its name", () => {
  const m = new Map()
  addUsadropOrders(m, [ud("#9010", "2026-12-10", [li("Shipping Protection", "", "16", 1, 0, false), li("Gone Boots", "40", null, 1, 22), li("Gone Boots", "40", null, 0, 0)])], (t) => /protection/i.test(t))
  assert.deepEqual([...m.values()].map((p) => [p.title, p.total_qty]), [["Gone Boots", 1]])
})

test("all units = ShipGoods units + USAdrop units, per store", () => {
  const m = new Map()
  addShipgoodsLine(m, sg("A", "S", "21", 4, 10, 40))
  addShipgoodsLine(m, sg("B", "S", "22", 1, 10, 40, "2026-11-28", "LUMEGLASSES"))
  addUsadropOrders(m, [ud("#9011", "2026-12-10", [li("A", "S", "21", 2, 20), li("C", "S", "23", 5, 50)]), { ...ud("#8001", "2026-12-10", [li("A", "S", "21", 3, 30)]), store: "Carter & Collins" }])
  assert.equal(units(m), 15)
  assert.equal(units(m, (p) => p.store === S), 11)
  assert.equal(units(m, (p) => p.store === "Carter & Collins"), 3) // the same id in another store is another product
  assert.equal([...m.values()].reduce((a, p) => a + p.shipgoods_qty, 0), 5)
})
