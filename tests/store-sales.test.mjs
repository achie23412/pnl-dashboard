// Every sales period comes from one saved copy of the store's orders (owner, 20 Dec 2026). The numbers must be exactly
// what reading each period from Shopify gave before.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeOrders, salesOf } from "../src/lib/store-sales.ts"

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
