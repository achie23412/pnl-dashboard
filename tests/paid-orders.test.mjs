// Product Performance to the cent with Shopify (31 Dec 2026, so Adgain can go): items a customer never paid are no sale
// anywhere order lines are counted, and refunds come from Shopify on the day of the order. The real server files with a fake
// Shopify and database. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json, DOMAIN } from "./_fake-world.mjs"

testEnv()
const STORE = "Walsh & Farley"
const HOST = `${DOMAIN[STORE]}.myshopify.com`
const at = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString()
const day = (daysAgo) => at(daysAgo).slice(0, 10)
const line = (id, product_id, title, price) => ({ id, product_id, variant_id: product_id * 10, variant_title: "M", title, quantity: 1, current_quantity: 0, price, discount_allocations: [] })
const order = (id, daysAgo, total_price, line_items, refunds = []) => ({ id, created_at: at(daysAgo), cancelled_at: null, currency: "EUR", total_price, line_items, refunds })
const back = (id, amount, currency = "EUR", lines = []) => ({ id, refund_line_items: lines, transactions: [{ kind: "refund", status: "success", amount, currency }] })
const upsell = (id, daysAgo) => order(id, daysAgo, "128.06", [line(id * 10, 11, "Test Coat", "64.35"), line(id * 10 + 1, 12, "Test Scarf", "63.71")],
  [{ id: id * 100, refund_line_items: [{ line_item_id: id * 10 + 1, quantity: 1, subtotal: 63.71, total_tax: 0, restock_type: "cancel" }], transactions: [] }])
const ORDERS = [
  upsell(1, 5), // €64.35 paid, the scarf never
  order(2, 4, "54.95", [line(20, 11, "Test Coat", "54.95")], [back(200, "16.48")]), // money without items
  order(3, 3, "50.00", [line(30, 12, "Test Scarf", "50.00")], [back(300, "43.00", "GBP", [{ line_item_id: 30, quantity: 1, subtotal: 50, total_tax: 0 }])]), // paid back in pounds
]
const PAID = { 1: [64.35, {}], 2: [54.95, { 200: 16.48 }], 3: [50, { 300: 49.87 }] }
const node = (id) => /^\d+$/.test(id) && ({ legacyResourceId: id, totalReceivedSet: { shopMoney: { amount: String((PAID[id] || [64.35])[0]) } }, refunds: Object.entries((PAID[id] || [0, {}])[1]).map(([r, a]) => ({ legacyResourceId: r, totalRefundedSet: { shopMoney: { amount: String(a) } } })) })
// Shopify only gives the fields that were asked for
const asked = (o, url) => Object.fromEntries(url.searchParams.get("fields").split(",").map((f) => [f, o[f]]))
const idsOf = (body) => body.variables.ids.map((x) => x.split("/").pop())

// asked = the ids of every payment question; paid = another answer to it
function world({ orders = ORDERS, paid, tables = {}, fail } = {}) {
  const seen = { asked: [], urls: [] }
  const w = fakeWorld({
    tables: { sync_status: [], ...tables }, keys: { sync_status: ["key"] }, fail,
    hosts: {
      "myshopify.com": (url, body) => {
        const mine = url.hostname === HOST
        if (/orders\.json/.test(url.pathname)) { if (mine) seen.urls.push(url); return json({ orders: mine ? orders.map((o) => asked(o, url)) : [] }) }
        if (/totalReceivedSet/.test(body?.query)) { seen.asked.push(idsOf(body)); return paid ? paid(idsOf(body), seen.asked.length) : json({ data: { nodes: idsOf(body).map(node) } }) }
        if (/products\(first/.test(body?.query)) return json({ data: { products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })
        return json({ data: {} })
      },
      "frankfurter.dev": () => json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } }),
      "windsor.ai": () => json({ data: [[11, "Test Coat"], [12, "Test Scarf"]].map(([p, t]) => ({ date: day(2), account_name: STORE, product_item_id: `shopify_ie_${p}_${p}0`, product_title: t, spend: 10, clicks: 5, impressions: 100, conversions: 0 })) }),
    },
  })
  return { ...w, seen }
}
const copyOf = (w) => w.tables.sync_status.find((r) => r.key === `sales:${STORE}`).result
// Saved before 31 Dec 2026: the scarf that was never paid counts, nothing about refunds
const oldCopy = async () => {
  const { LIFE_FROM } = await load("lib/product-alerts.ts")
  const synced = at(0.1)
  return { key: `sales:${STORE}`, ran_at: synced, ok: true, result: { v: 1, from: LIFE_FROM, synced, full: synced, detail: true, net: true, products: [["Test Coat", "11"], ["Test Scarf", "12"]], variants: [["M", "110"], ["M", "120"]],
    orders: [[3, day(3), [[1, 1, 50, 1]]], [2, day(4), [[0, 1, 54.95, 0]]], [1, day(5), [[0, 1, 64.35, 0], [1, 1, 63.71, 1]]]] } }
}
const soon = () => Date.now() + 5000

test("the saved copy: the never-paid item is out, money back per product, only the orders in doubt are asked", async () => {
  const w = world()
  const { storeOrders } = await load("lib/store-sales-server.ts")
  const { salesOf } = await load("lib/store-sales.ts")
  const copy = await storeOrders(STORE, HOST, "x", soon())
  const sales = salesOf(copy, day(6), day(0))
  assert.deepEqual([sales.get("Test Coat").qty, sales.get("Test Scarf").qty, sales.get("Test Scarf").revenue], [2, 1, 50])
  assert.deepEqual(copy.orders.map((o) => [o[0], o[3]]), [[3, [[1, 49.87]]], [2, [[0, 16.48]]], [1, undefined]]) // pounds: Shopify's own euro amount
  assert.deepEqual(w.seen.asked, [["1", "3"]])
  const fields = w.seen.urls[0].searchParams.get("fields").split(",")
  for (const f of ["id", "refunds", "total_price", "currency"]) assert.ok(fields.includes(f), f)
  assert.equal(copyOf(w).paid, true)
})

test("at most 50 orders per question", async () => {
  const w = world({ orders: Array.from({ length: 120 }, (_, i) => upsell(1000 + i, 2)) })
  const { storeOrders } = await load("lib/store-sales-server.ts")
  const copy = await storeOrders(STORE, HOST, "x", soon())
  assert.deepEqual(w.seen.asked.map((a) => a.length), [50, 50, 20])
  assert.ok(copy.orders.every((o) => o[2].length === 1))
})

test("Shopify doesn't answer: tried again, then an error, never half", async () => {
  const { paidOrders } = await load("lib/shopify-orders.ts")
  const waits = []
  const opt = { sleep: async (ms) => { waits.push(ms) } }
  let w = world({ paid: (ids, n) => (n < 3 ? json({ errors: "busy" }, 502) : json({ data: { nodes: ids.map(node) } })) })
  assert.equal((await paidOrders([ORDERS[0]], HOST, "x", Date.now() + 30_000, opt))[0].line_items.length, 1)
  assert.deepEqual([w.seen.asked.length, waits.length], [3, 2])
  w = world({ paid: () => json({ errors: "busy" }, 502) })
  await assert.rejects(paidOrders([ORDERS[0]], HOST, "x", Date.now() + 30_000, opt), /^Error: Shopify orders HTTP 502/)
  assert.equal(w.seen.asked.length, 3)
  // no access stays no access, and nothing is tried again past the deadline: one question each
  w = world({ paid: () => json({ errors: "no access" }, 403) })
  await assert.rejects(paidOrders([ORDERS[0]], HOST, "x", Date.now() + 30_000, opt), /^Error: Shopify orders HTTP 403/)
  assert.equal(w.seen.asked.length, 1)
  w = world({ paid: () => json({ errors: "busy" }, 502) })
  await assert.rejects(paidOrders([ORDERS[0]], HOST, "x", Date.now() + 500, opt), /HTTP 502/)
  assert.equal(w.seen.asked.length, 1)
  // an answer without one of the orders is no answer either
  world({ paid: (ids) => json({ data: { nodes: ids.map((id) => (id === "3" ? null : node(id))) } }) })
  await assert.rejects(paidOrders([ORDERS[0], ORDERS[2]], HOST, "x", Date.now() + 30_000, opt), /^Error: Shopify orders not complete: no payments given for 1 order$/)
  // and the saved copy stays as it was
  const saved = await oldCopy()
  const keep = world({ tables: { sync_status: [saved] }, paid: () => json({ errors: "busy" }, 502) })
  const { storeOrders } = await load("lib/store-sales-server.ts")
  await assert.rejects(storeOrders(STORE, HOST, "x", Date.now() + 500, { full: true }), /HTTP 502/)
  assert.equal(copyOf(keep).paid, undefined)
})

test("nothing in doubt: nothing asked", async () => {
  const w = world({ orders: [ORDERS[1]] })
  const { storeOrders } = await load("lib/store-sales-server.ts")
  assert.deepEqual((await storeOrders(STORE, HOST, "x", soon())).orders[0][3], [[0, 16.48]])
  assert.equal(w.seen.asked.length, 0)
})

test("a copy from before 31 Dec 2026 works as before until the hourly full read, once", async () => {
  const w = world({ tables: { sync_status: [await oldCopy()] } })
  const { storeOrders, syncStoreOrders } = await load("lib/store-sales-server.ts")
  const { salesOf } = await load("lib/store-sales.ts")
  const before = await storeOrders(STORE, HOST, "x", soon()) // Shopify gives the changed orders: still counted the old way
  assert.equal(salesOf(before, day(6), day(0)).get("Test Scarf").qty, 2)
  assert.deepEqual([before.paid, before.orders.some((o) => o.length > 3), w.seen.asked.length], [false, false, 0])
  assert.match((await syncStoreOrders(soon()))[STORE], /3 orders, all read again/)
  assert.equal(copyOf(w).paid, true)
  assert.equal(salesOf(copyOf(w), day(6), day(0)).get("Test Scarf").qty, 1)
  assert.doesNotMatch((await syncStoreOrders(soon()))[STORE], /all read again/)
})

test("Product Performance is right from the first load, also on an old copy, and doesn't need the refund log", async () => {
  globalThis.__cache?.clear()
  const w = world({ tables: { sync_status: [await oldCopy()], cs_refunds: [{ id: 1, store: STORE, amount: 999, approval_status: "approved", refund_date: day(1), items: [{ title: "Test Coat", qty: 1, price: 50, product_id: "11" }] }] }, fail: (t) => (t === "cs_refunds" ? "timeout" : null) })
  const { storePerformance, productVariants } = await load("lib/performance-server.ts")
  const p = await storePerformance(STORE, day(7), day(1), false)
  const row = (id) => p.rows.find((r) => r.id === id)
  assert.deepEqual([row("11").p.units, row("11").p.sales, row("11").refunds], [2, 119.3, 16.48])
  assert.deepEqual([row("12").p.units, row("12").p.sales, row("12").refunds], [1, 50, 49.87])
  assert.equal(row("12").p.sales / row("12").p.cost, 5) // the refund is not taken off it
  assert.ok(!p.errors.some((e) => /refund/i.test(e)), JSON.stringify(p.errors))
  assert.equal(w.seen.urls.filter((u) => !u.searchParams.has("updated_at_min")).length, 1) // one full read
  assert.ok(Array.from(globalThis.__cache.keys()).some((k) => k.startsWith("product-performance-v2|"))) // never an answer kept from before
  // its sizes add up to the same numbers
  assert.equal((await productVariants(STORE, "12", day(7), day(1))).reduce((n, v) => n + v.p.units, 0), 1)
})

test("the sizes of a product opened on an old copy are right too", async () => {
  world({ tables: { sync_status: [await oldCopy()] } })
  const { productVariants } = await load("lib/performance-server.ts")
  assert.equal((await productVariants(STORE, "12", day(7), day(1))).reduce((n, v) => n + v.p.units, 0), 1)
})

test("the Drafting System and GMC Health don't count the never-paid item either", async () => {
  world()
  const { googleProductMetrics } = await load("lib/google-product-metrics.ts")
  const facts = await googleProductMetrics()
  assert.deepEqual(facts.incomplete, [])
  const m = facts.rows.find((r) => r.store === STORE && r.id === "12").metrics
  assert.deepEqual([m.sales_7d, m.revenue_7d, m.roas_7d], [1, 50, 5])
  const { storeUnits30d } = await load("lib/gmc-health-stats.ts")
  assert.deepEqual(await storeUnits30d(STORE), { 11: 2, 12: 1 })
})

test("payments not read: GMC Health says so instead of a number, the Drafting System marks the store as not complete", async () => {
  world({ paid: () => json({ errors: "no access" }, 403) })
  const { storeUnits30d } = await load("lib/gmc-health-stats.ts")
  await assert.rejects(storeUnits30d(STORE), /Walsh & Farley: Shopify orders HTTP 403/)
  const { googleProductMetrics } = await import(`${new URL("../src/lib/google-product-metrics.ts", import.meta.url).href}?again`) // without its 10-minute memory
  const facts = await googleProductMetrics()
  assert.deepEqual(facts.incomplete, [STORE])
  assert.ok(facts.errors.some((e) => /sales not complete \(Shopify orders HTTP 403/.test(e)), JSON.stringify(facts.errors))
})
