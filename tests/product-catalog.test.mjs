// The real product catalog answer with a fake Shopify and database: sales are what customers paid, a list that could not be
// read is named and never saved, and the change to "after discount" never counts half (audit, 22 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json, DOMAIN } from "./_fake-world.mjs"

testEnv()
const STORE = "Carter & Collins"
const at = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString()
const sold = (id, daysAgo, off) => ({ id, created_at: at(daysAgo), cancelled_at: null, line_items: [{ title: "Test Coat", product_id: 11, variant_id: 111, variant_title: "M", quantity: 1, price: "50.00", discount_allocations: off ? [{ amount: off }] : [] }] })
const ORDERS = [sold(1, 5, "10.00"), sold(2, 1, "20.00")]
// updated_at_min = only what changed since the last look: here the newest order
const shopify = (answer = (url) => json({ orders: url.searchParams.has("updated_at_min") ? [ORDERS[1]] : ORDERS })) => (url, body, init) =>
  !/orders\.json/.test(url.pathname) ? json({}) : url.hostname.startsWith(DOMAIN[STORE]) ? answer(url, init) : json({ orders: [] })
const world = (o = {}) => fakeWorld({
  tables: { usadrop_prices: [{ store: STORE, product_id: "11", title: "Test Coat", price_usd: 15, updated_at: at(3) }], sync_status: [], ...o.tables }, keys: { sync_status: ["key"] }, fail: o.fail,
  hosts: { "myshopify.com": o.shopify || shopify(), "frankfurter.dev": () => json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } }), "windsor.ai": o.windsor || (() => json({ data: [] })) },
})
const catalog = async (qs = "store=all") => {
  const { clearUsadropPrices } = await load("lib/usadrop-prices.ts")
  clearUsadropPrices()
  globalThis.__cache?.clear()
  const { GET } = await load("app/api/product-catalog/route.ts")
  const body = await (await GET(new Request(`http://dash.test/api/product-catalog?${qs}`))).json()
  return { body, coat: body.products.find((p) => p.product_name === "Test Coat"), saved: Array.from(globalThis.__cache.keys()).some((k) => k.startsWith("product-catalog-")) }
}
// Saved before 22 Dec 2026: no discounts in it
const oldCopy = async () => {
  const { LIFE_FROM } = await load("lib/product-alerts.ts")
  const synced = at(0.1)
  return { key: `sales:${STORE}`, ran_at: synced, ok: true, result: { v: 1, from: LIFE_FROM, synced, full: synced, products: [["Test Coat", "11"]], variants: [["M", "111"]], detail: true, orders: [[1, at(5).slice(0, 10), [[0, 1, 50, 0]]]] } }
}
const copyOf = (w) => w.tables.sync_status.find((r) => r.key === `sales:${STORE}`).result

test("a normal day: sales after discount, the shop price known, saved; a store without sales is no error", async () => {
  world()
  const { body, coat, saved } = await catalog()
  assert.deepEqual([coat.units_sold, coat.sales_revenue, coat.list_revenue, coat.cogs_usd], [2, 70, 100, 15])
  assert.equal(saved, true)
  assert.deepEqual(body.incomplete_sales, [])
  assert.ok(body.stores.some((s) => s.store === "Helen Downey"))
  assert.deepEqual(body.errors.filter((e) => !e.startsWith("ShipGoods")), [])
})

test("each part it can't do without: named with its own word when it can't be read, and not saved", async () => {
  const { CATALOG_PARTS, spendNotRead } = await load("lib/catalog-save.ts")
  world({ windsor: () => json({ error: "no access" }, 401) })
  const spend = await catalog()
  assert.match(spendNotRead(spend.body) || "", /ad spend per product could not be read just now \(.*401.*\)/)
  assert.deepEqual([spend.coat.ad_spend, spend.coat.roas, spend.saved], [null, null, false]) // unknown, never 0
  for (const [part, table] of [["refunds", "cs_refunds"], ["own", "own_products"], ["usadrop", "usadrop_prices"], ["fees", "store_settings"]]) {
    world({ fail: (t) => (t === table ? "timeout" : null) })
    const { body, saved } = await catalog()
    assert.ok(body.errors.some((e) => e.startsWith(`${CATALOG_PARTS[part]}: `)), `${part}: ${JSON.stringify(body.errors)}`)
    assert.equal(saved, false, part)
  }
})

test("USAdrop prices not read: named, and that answer is not saved", async () => {
  world({ fail: (table) => (table === "usadrop_prices" ? "timeout" : null) })
  const { body, coat, saved } = await catalog()
  assert.ok(body.errors.some((e) => e.startsWith("COGS: ") && /timeout/.test(e)), JSON.stringify(body.errors))
  assert.equal(coat.cogs_usd, null)
  assert.equal(saved, false)
})

test("a copy from before the discounts: full prices everywhere until the hourly full read, then what was paid", async () => {
  const w = world({ tables: { sync_status: [await oldCopy()] } })
  const first = await catalog()
  assert.deepEqual([first.coat.units_sold, first.coat.sales_revenue, first.coat.list_revenue], [2, 100, undefined]) // not 80
  const { syncStoreOrders } = await load("lib/store-sales-server.ts")
  assert.match((await syncStoreOrders(Date.now() + 5000))[STORE], /2 orders, all read again/)
  assert.equal(copyOf(w).net, true)
  const next = await catalog()
  assert.deepEqual([next.coat.sales_revenue, next.coat.list_revenue], [70, 100])
  assert.doesNotMatch((await syncStoreOrders(Date.now() + 5000))[STORE], /all read again/) // once, then only the changes
})

test("a page that saves its older copy after the full read: the next hourly run reads in full again", async () => {
  let release
  const wait = new Promise((r) => { release = r })
  const w = world({ tables: { sync_status: [await oldCopy()] }, shopify: shopify(async (url) => {
    if (url.searchParams.has("updated_at_min")) { await wait; return json({ orders: [ORDERS[1]] }) }
    return json({ orders: ORDERS })
  }) })
  const { storeOrders, syncStoreOrders } = await load("lib/store-sales-server.ts")
  const page = storeOrders(STORE, `${DOMAIN[STORE]}.myshopify.com`, "x", Date.now() + 5000)
  await new Promise((r) => setTimeout(r, 20))
  await syncStoreOrders(Date.now() + 5000)
  assert.equal(copyOf(w).net, true)
  release()
  await page
  assert.equal(copyOf(w).net, false) // one row in it has no discount: it says so
  await syncStoreOrders(Date.now() + 5000)
  assert.deepEqual([copyOf(w).net, copyOf(w).orders.length], [true, 2])
})

test("Shopify stops halfway through the full read: the old copy stays as it was", async () => {
  const w = world({ tables: { sync_status: [await oldCopy()] }, shopify: shopify((url) => url.searchParams.has("page_info") ? json({ errors: "no access" }, 403)
    : new Response(JSON.stringify({ orders: [ORDERS[1]] }), { headers: { link: `<https://${DOMAIN[STORE]}.myshopify.com/admin/api/2024-10/orders.json?page_info=2>; rel="next"` } })) })
  const before = structuredClone(copyOf(w))
  const { syncStoreOrders } = await load("lib/store-sales-server.ts")
  assert.match((await syncStoreOrders(Date.now() + 5000))[STORE], /HTTP 403/)
  assert.deepEqual(copyOf(w), before)
})
