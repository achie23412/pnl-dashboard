// Every sales period comes from one saved copy of the store's orders (owner, 20 Dec 2026). The numbers must be exactly
// what reading each period from Shopify gave before.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeOrders, salesOf, unitsOf, variantSalesOf, lineDiscount, needsPaid, paidOnly, moneyBack } from "../src/lib/store-sales.ts"

const FROM = "2026-08-01"
const order = (id, created_at, items, cancelled_at = null) => ({ id, created_at, cancelled_at, line_items: items.map(([title, product_id, quantity, price]) => ({ title, product_id, quantity, price })) })

// How product-catalog counted one period before: straight from Shopify's orders
function before(all, from, to) {
  const sales = new Map()
  for (const o of [...all].sort((a, b) => b.id - a.id)) {
    const at = new Date(o.created_at).getTime()
    if (at < Date.parse(`${from}T00:00:00Z`) || at > Date.parse(`${to}T23:59:59Z`) || o.cancelled_at) continue
    for (const it of o.line_items) {
      const s = sales.get(it.title) || { qty: 0, revenue: 0, productIds: [] }
      s.qty += it.quantity
      s.revenue += parseFloat(it.price) * it.quantity
      if (it.product_id && !s.productIds.includes(String(it.product_id))) s.productIds.push(String(it.product_id))
      sales.set(it.title, s)
    }
  }
  return sales
}

// Same numbers every run
function random(seed) { return () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 }

test("every period gives exactly the old numbers, also after new, changed and cancelled orders", () => {
  const r = random(7)
  const all = []
  const make = (id, day) => order(id, new Date(Date.parse("2026-08-01T00:00:00Z") + (day + r()) * 864e5).toISOString().slice(0, 19) + "Z",
    Array.from({ length: 1 + Math.floor(r() * 3) }, () => { const p = Math.floor(r() * 40); return [`Product ${p % 35}`, p === 39 ? null : 1000 + p, 1 + Math.floor(r() * 2), (20 + p + 0.95).toFixed(2)] }))
  for (let i = 0; i < 1500; i++) all.push(make(i, (i / 1500) * 140))
  all[10].cancelled_at = "2026-08-03T00:00:00Z"
  let copy = mergeOrders(null, all, { from: FROM, synced: "2026-12-19T00:00:00Z" })
  const periods = [["2026-12-13", "2026-12-19"], ["2026-12-06", "2026-12-12"], ["2026-12-06", "2026-12-19"], ["2026-11-20", "2026-12-19"], ["2026-10-21", "2026-12-19"], ["2026-09-21", "2026-12-19"], [FROM, "2026-12-19"]]
  const same = () => periods.forEach(([a, b]) => assert.deepEqual(Array.from(salesOf(copy, a, b)), Array.from(before(all, a, b)), `${a} to ${b}`))
  same()
  // The next look brings only what changed: an old and a new order cancelled, one edited, two new ones
  all[40].cancelled_at = "2026-12-19T09:00:00Z"
  all[1490].cancelled_at = "2026-12-19T09:00:00Z"
  all[700].line_items.push({ title: "Product 3", product_id: 1003, quantity: 2, price: "23.95" })
  all.push(make(1500, 140.2), make(1501, 140.4))
  const changed = [40, 1490, 700, 1500, 1501].map((i) => all[i])
  copy = mergeOrders(copy, changed, { from: FROM, synced: "2026-12-19T10:00:00Z" })
  same()
  assert.deepEqual(mergeOrders(copy, changed, { from: FROM, synced: "2026-12-19T10:00:00Z" }), copy) // read twice = counted once
})

test("a day counts in UTC, like Shopify's own filter", () => {
  const copy = mergeOrders(null, [order(1, "2026-12-01T00:30:00+01:00", [["Coat", 5, 1, "49.95"]]), order(2, "2026-07-31T23:00:00-05:00", [["Coat", 5, 2, "49.95"]])], { from: FROM, synced: "2026-12-02T00:00:00Z" })
  assert.equal(salesOf(copy, "2026-11-30", "2026-11-30").get("Coat").qty, 1)
  assert.equal(salesOf(copy, "2026-12-01", "2026-12-01").size, 0)
  assert.equal(salesOf(copy, FROM, FROM).get("Coat").qty, 2)
})

test("the copy stays small enough to read for every period", () => {
  const many = Array.from({ length: 5000 }, (_, i) => order(6000000000000 + i, "2026-12-01T10:00:00Z", [[`Women's Long Wool Blend Winter Coat ${i % 300}`, 11506157125959 + (i % 300), 1, "129.95"]]))
  assert.ok(JSON.stringify(mergeOrders(null, many, { from: FROM, synced: "2026-12-02T00:00:00Z" })).length < 400_000)
})

// Price Ladder orders by the product's Shopify ids (audit, 20 Dec 2026): a GMC SEO rename doesn't split its orders
test("a ladder counts the orders of its product before and after a rename", () => {
  const OLD = "Men's Leather Cowboy Ankle Boots", NEW = "Men's Leather Cowboy Ankle Boots – Pointed Toe, Western Stitching"
  const copy = mergeOrders(null, [
    order(1, "2026-12-02T10:00:00Z", [[OLD, 7, 1, "89.95"]]),
    order(2, "2026-12-03T10:00:00Z", [[OLD, 7, 2, "89.95"], ["Wool Coat", 8, 1, "99.95"]]),
    order(3, "2026-12-12T10:00:00Z", [[NEW, 7, 1, "94.95"]]),
    order(4, "2026-12-13T10:00:00Z", [[NEW, 7, 1, "94.95"]]),
  ], { from: FROM, synced: "2026-12-14T00:00:00Z" })
  // Ladder made under the old name: the orders after the rename count (before: 0, a 100% drop)
  assert.equal(unitsOf(copy, OLD, "2026-12-10", "2026-12-13"), 2)
  assert.equal(unitsOf(copy, OLD, "2026-12-01", "2026-12-09"), 3)
  // Ladder made under the new name: the orders before the rename count too (before: 0, so "orders went up")
  assert.equal(unitsOf(copy, NEW, "2026-12-01", "2026-12-09"), 3)
  assert.equal(unitsOf(copy, "Wool Coat", FROM, "2026-12-13"), 1)
  assert.equal(unitsOf(copy, "Silk Scarf", FROM, "2026-12-13"), 0)
})

test("a ladder under the new name that never sold under it takes the short name only when it is one product", () => {
  const NEW = "Chelsea Boots – Suede, Elastic Side"
  const one = mergeOrders(null, [order(1, "2026-12-02T10:00:00Z", [["Chelsea Boots", 5, 2, "59.95"]])], { from: FROM, synced: "2026-12-14T00:00:00Z" })
  assert.equal(unitsOf(one, NEW, FROM, "2026-12-13"), 2)
  // Two different products carry that short name: never a guess between them
  const two = mergeOrders(null, [order(1, "2026-12-02T10:00:00Z", [["Chelsea Boots", 5, 2, "59.95"], ["Chelsea Boots", 6, 1, "59.95"]])], { from: FROM, synced: "2026-12-14T00:00:00Z" })
  assert.equal(unitsOf(two, NEW, FROM, "2026-12-13"), 0)
})

// One row per product after a rename (audit, 22 Dec 2026): the old title kept its sales, the new title got all the ad spend
test("a renamed product is one row, under its newest title, in every period", () => {
  const OLD = "Men's Suede Clogs", NEW = "Men's Suede Clogs – Buckle, Cork Sole"
  const copy = mergeOrders(null, [
    order(1, "2026-12-02T10:00:00Z", [[OLD, 7, 2, "89.95"]]),
    order(2, "2026-12-03T10:00:00Z", [[OLD, 7, 1, "89.95"], ["Wool Coat", 8, 1, "99.95"]]),
    order(3, "2026-12-12T10:00:00Z", [[NEW, 7, 1, "89.95"]]),
  ], { from: FROM, synced: "2026-12-14T00:00:00Z" })
  const all = salesOf(copy, "2026-12-01", "2026-12-13")
  assert.deepEqual(Array.from(all.keys()), [NEW, "Wool Coat"])
  assert.equal(all.get(NEW).qty, 4)
  assert.equal(Math.round(all.get(NEW).revenue * 100) / 100, 359.8)
  assert.deepEqual(all.get(NEW).productIds, ["7"])
  // a period from before the rename has the same name, so the 7 / 14 / 30-day lists match each other
  assert.equal(salesOf(copy, "2026-12-01", "2026-12-09").get(NEW).qty, 3)
})

test("two different products with one title stay one row, a line without a product id keeps its own title", () => {
  const copy = mergeOrders(null, [
    order(1, "2026-12-02T10:00:00Z", [["Chelsea Boots", 5, 2, "59.95"], ["Chelsea Boots", 6, 1, "59.95"], ["Deleted Scarf", null, 1, "19.95"]]),
  ], { from: FROM, synced: "2026-12-14T00:00:00Z" })
  const s = salesOf(copy, FROM, "2026-12-13")
  assert.equal(s.size, 2)
  assert.deepEqual(s.get("Chelsea Boots").productIds, ["5", "6"])
  assert.equal(s.get("Chelsea Boots").qty, 3)
  assert.equal(s.get("Deleted Scarf").qty, 1)
})

// Sales after discount (audit, 22 Dec 2026): Shopify's line price is before discount codes and automatic discounts
const sold = (price, quantity, more = {}) => ({ title: "Coat", product_id: 5, variant_id: 51, variant_title: "M", quantity, price, ...more })
const orderOf = (id, day, ...line_items) => ({ id, created_at: `${day}T10:00:00Z`, cancelled_at: null, line_items })

test("the discount of a line: what Shopify gave it, never below 0 or above the line", () => {
  assert.equal(lineDiscount(sold("50.00", 2, { discount_allocations: [{ amount: "10.00" }, { amount: "5.00" }], total_discount: "10.00" })), 15)
  assert.equal(lineDiscount(sold("50.00", 2, { discount_allocations: [], total_discount: "7.50" })), 7.5)
  assert.equal(lineDiscount(sold("50.00", 2)), 0)
  assert.equal(lineDiscount(sold("50.00", 1, { discount_allocations: [{ amount: "80.00" }] })), 50)
  assert.equal(lineDiscount(sold("50.00", 1, { total_discount: "-3" })), 0)
})

test("product and size sales are what customers paid; the listed price stays known", () => {
  const copy = mergeOrders(null, [
    orderOf(1, "2026-12-01", sold("50.00", 2, { discount_allocations: [{ amount: "20.00" }] })),
    orderOf(2, "2026-12-02", sold("50.00", 1)),
  ], { from: FROM, synced: "2026-12-03T00:00:00Z" })
  assert.deepEqual(salesOf(copy, FROM, "2026-12-02").get("Coat"), { qty: 3, revenue: 130, productIds: ["5"], discount: 20 })
  assert.deepEqual(salesOf(copy, "2026-12-02", "2026-12-02").get("Coat"), { qty: 1, revenue: 50, productIds: ["5"] })
  assert.equal(variantSalesOf(copy, FROM, "2026-12-02").get("51").revenue, 130)
})

test("a copy saved before discounts were kept counts full prices until its full read, never half of each", () => {
  const old = { v: 1, from: FROM, synced: "2026-12-01T00:00:00Z", full: "2026-12-01T00:00:00Z", products: [["Coat", "5"]], variants: [["M", "51"]], detail: true, orders: [[1, "2026-11-30", [[0, 1, 50, 0]]]] }
  const newOrder = orderOf(2, "2026-12-01", sold("50.00", 1, { discount_allocations: [{ amount: "20.00" }] }))
  const next = mergeOrders(old, [newOrder], { from: FROM, synced: "2026-12-02T00:00:00Z" })
  assert.equal(next.net, false) // syncStoreOrders reads it in full on this
  assert.equal(salesOf(next, FROM, "2026-12-02").get("Coat").revenue, 100)
  assert.equal(variantSalesOf(next, FROM, "2026-12-02").get("51").revenue, 100)
  const full = mergeOrders(null, [orderOf(1, "2026-11-30", sold("50.00", 1, { discount_allocations: [{ amount: "10.00" }] })), newOrder], { from: FROM, synced: "2026-12-02T00:00:00Z" })
  assert.equal(full.net, true)
  assert.equal(salesOf(full, FROM, "2026-12-02").get("Coat").revenue, 70)
  assert.equal(mergeOrders(full, [], { from: FROM, synced: "2026-12-03T00:00:00Z" }).net, true)
})

// Items the customer never paid, and the money that really went back (31 Dec 2026: Product Performance to the cent)
const item = (id, product_id, price, quantity = 1, more = {}) => ({ id, title: `Product ${product_id}`, product_id, variant_id: product_id * 10, variant_title: "M", quantity, price, discount_allocations: [], ...more })
const taken = (id, ...lines) => ({ id, refund_line_items: lines.map(([line_item_id, quantity, subtotal, total_tax = 0]) => ({ line_item_id, quantity, subtotal, total_tax, restock_type: "cancel" })), transactions: [] })
const refund = (id, amounts, ...lines) => ({ ...taken(id, ...lines), transactions: amounts.map(([amount, status = "success", currency = "EUR", kind = "refund"]) => ({ kind, status, amount, currency })) })
const shop = (id, total_price, line_items, refunds = [], more = {}) => ({ id, created_at: "2026-12-05T10:00:00Z", cancelled_at: null, currency: "EUR", total_price, line_items, refunds, ...more })
const units = (o) => o.line_items.map((l) => [l.id, l.quantity])
const META = { from: FROM, synced: "2026-12-31T00:00:00Z" }

test("an upsell taken off and never paid is no sale: €128.06 ordered, €64.35 paid", () => {
  const o = shop(1, "128.06", [item(1, 5, "64.35"), item(2, 6, "63.71")], [taken(9, [2, 1, 63.71])])
  assert.equal(needsPaid(o), true)
  const copy = mergeOrders(null, [paidOnly(o, { received: 64.35, refunds: {} })], META)
  assert.deepEqual(Array.from(salesOf(copy, FROM, "2026-12-31")), [["Product 5", { qty: 1, revenue: 64.35, productIds: ["5"] }]])
  assert.deepEqual(Array.from(variantSalesOf(copy, FROM, "2026-12-31").keys()), ["50"])
  assert.equal(unitsOf(copy, "Product 6", FROM, "2026-12-31"), 0)
  assert.equal(copy.orders[0].length, 3) // no money back
})

test("not proven = it stays a sale: paid in full, nothing received yet, or too little unpaid", () => {
  const o = shop(1, "128.06", [item(1, 5, "64.35"), item(2, 6, "63.71")], [taken(9, [2, 1, 63.71])])
  for (const received of [128.06, 0, 70]) assert.deepEqual(units(paidOnly(o, { received, refunds: {} })), [[1, 1], [2, 1]], `received ${received}`)
  assert.deepEqual(units(paidOnly(o, { received: 64.36, refunds: {} })), [[1, 1]]) // one cent of rounding
  assert.deepEqual(units(paidOnly(o, { received: 64.37, refunds: {} })), [[1, 1], [2, 1]])
  // the tax of the item counts too
  const tax = shop(1, "110.00", [item(1, 5, "50.00"), item(2, 6, "50.00")], [taken(9, [2, 1, 50, 5])])
  assert.deepEqual(units(paidOnly(tax, { received: 55, refunds: {} })), [[1, 1]])
  assert.deepEqual(units(paidOnly(tax, { received: 58, refunds: {} })), [[1, 1], [2, 1]])
  // an item worth nothing proves nothing
  assert.deepEqual(units(paidOnly(shop(1, "50.00", [item(1, 5, "50.00"), item(2, 6, "0.00")], [taken(9, [2, 1, 0])]), { received: 50, refunds: {} })), [[1, 1], [2, 1]])
})

test("several items taken off: only as many as the unpaid part covers", () => {
  const lines = [item(1, 5, "50.00"), item(2, 6, "20.00"), item(3, 7, "63.71")]
  const o = shop(1, "133.71", lines, [taken(8, [2, 1, 20]), taken(9, [3, 1, 63.71])])
  assert.deepEqual(units(paidOnly(o, { received: 70, refunds: {} })), [[1, 1], [2, 1]]) // the 20.00 was paid
  assert.deepEqual(units(paidOnly(o, { received: 50, refunds: {} })), [[1, 1]])
})

test("a line partly taken off keeps its other units, with its part of the discount", () => {
  const o = shop(1, "50.00", [item(1, 5, "20.00", 3, { discount_allocations: [{ amount: "6.00" }, { amount: "4.00" }] })], [taken(9, [1, 1, 16.67])])
  const copy = mergeOrders(null, [paidOnly(o, { received: 33.33, refunds: {} })], META)
  assert.deepEqual(copy.orders[0][2], [[0, 2, 20, 0, 6.67]])
  assert.equal(Math.round(salesOf(copy, FROM, "2026-12-31").get("Product 5").revenue * 100), 3333)
  // two of three units, in one go or one by one
  const three = (...refunds) => units(paidOnly(shop(1, "60.00", [item(1, 5, "20.00", 3)], refunds), { received: 20, refunds: {} }))
  assert.deepEqual(three(taken(9, [1, 2, 40])), [[1, 1]])
  assert.deepEqual(three(taken(8, [1, 1, 20]), taken(9, [1, 1, 20])), [[1, 1]])
})

test("a refunded item stays a sale; the money back is on its own product, to the cent", () => {
  const o = shop(1, "100.00", [item(1, 5, "60.00"), item(2, 6, "40.00")], [refund(9, [["40.00"]], [2, 1, 40])])
  assert.equal(needsPaid(o), false) // the lines say enough: nothing is asked
  const copy = mergeOrders(null, [o], META)
  assert.equal(salesOf(copy, FROM, "2026-12-31").get("Product 6").qty, 1)
  assert.deepEqual(copy.orders[0][3], [[1, 40]])
  assert.equal(copy.paid, true)
})

test("money without items goes over what was paid for each item, rounding on the largest", () => {
  const one = shop(1, "54.95", [item(1, 5, "54.95")], [refund(9, [["16.48"]])])
  assert.deepEqual(moneyBack(one, [0]), [[0, 16.48]])
  const back = moneyBack(shop(1, "100.00", [item(1, 5, "30.00"), item(2, 6, "30.00"), item(3, 7, "50.00", 1, { discount_allocations: [{ amount: "10.00" }] })], [refund(9, [["10.01"]])]), [0, 1, 2])
  assert.deepEqual(back, [[2, 4.01], [0, 3], [1, 3]])
  // two lines of one product are one product
  assert.deepEqual(moneyBack(shop(1, "90.00", [item(1, 5, "30.00"), item(2, 6, "30.00"), item(3, 6, "30.00")], [refund(9, [["10.00"]])]), [0, 1, 1]), [[1, 6.67], [0, 3.33]])
  // all units of a line count, not one
  assert.deepEqual(moneyBack(shop(1, "80.00", [item(1, 5, "20.00", 3), item(2, 6, "20.00")], [refund(9, [["8.00"]])]), [0, 1]), [[0, 6], [1, 2]])
  // only shipping was paid: still in the total, on what was ordered
  assert.deepEqual(moneyBack(shop(1, "4.95", [item(1, 5, "0.00")], [refund(9, [["4.95"]])]), [0]), [[0, 4.95]])
  // never onto the item that was never paid
  const upsell = paidOnly(shop(1, "118.66", [item(1, 5, "54.95"), item(2, 6, "63.71")], [taken(8, [2, 1, 63.71]), refund(9, [["16.48"]])]), { received: 54.95, refunds: {} })
  assert.deepEqual(moneyBack(upsell, [0]), [[0, 16.48]])
})

test("several payments back add up; pending, failed and other payments are not money back", () => {
  const o = (...amounts) => shop(1, "100.00", [item(1, 5, "100.00")], [refund(9, amounts, [1, 1, 100])])
  assert.deepEqual(moneyBack(o(["30.10"], ["20.05"], ["9.99", "pending"], ["5.00", "failure"], ["7.00", "success", "EUR", "void"]), [0]), [[0, 50.15]])
  assert.deepEqual(moneyBack(o(["10.00", "success", "EUR", "suggested_refund"]), [0]), [[0, 10]])
  assert.deepEqual(moneyBack(o(["100.00", "pending"]), [0]), [])
  assert.equal(needsPaid(o(["100.00", "pending"])), false) // it has a payment, so it isn't "taken off without money"
})

test("a refund in the customer's own currency uses Shopify's amount in the shop's currency, never a converted guess", () => {
  const o = shop(1, "100.00", [item(1, 5, "100.00")], [refund(9, [["85.00", "success", "GBP"]], [1, 1, 100])])
  assert.equal(needsPaid(o), true)
  assert.deepEqual(moneyBack(paidOnly(o, { received: 100, refunds: { 9: 99.12 } }), [0]), [[0, 99.12]])
  assert.throws(() => moneyBack(o, [0]), /not read/)
  assert.throws(() => moneyBack(paidOnly(o, { received: 100, refunds: {} }), [0]), /not read/)
  assert.equal(needsPaid({ ...o, cancelled_at: "2026-12-06T00:00:00Z" }), false) // not counted at all
})

test("a copy saved before refunds were read has none until its full read, never half", () => {
  const old = { v: 1, from: FROM, synced: "2026-12-30T00:00:00Z", full: "2026-12-30T00:00:00Z", products: [["Product 5", "5"]], variants: [["M", "50"]], detail: true, net: true, orders: [[1, "2026-12-01", [[0, 1, 100, 0]]]] }
  const o = shop(2, "100.00", [item(1, 5, "100.00")], [refund(9, [["40.00"]], [1, 1, 100])])
  const next = mergeOrders(old, [o], META)
  assert.deepEqual([next.paid, next.net, next.orders[0]], [false, true, [2, "2026-12-05", [[0, 1, 100, 0]]]])
  const full = mergeOrders(null, [o], META)
  assert.deepEqual([full.paid, full.orders[0][3]], [true, [[0, 40]]])
  // refunded later: the changed order replaces the old one
  const more = mergeOrders(full, [{ ...o, refunds: [...o.refunds, refund(10, [["60.00"]], [1, 1, 100])] }], META)
  assert.deepEqual([more.paid, more.orders[0][3]], [true, [[0, 100]]])
})
