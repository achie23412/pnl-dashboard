// "97 products COGS above 32%" (owner, 2 Jan 2027: "go fix all"): only the products nothing is fixing count, with one
// function for the to-do, the menu and Supplier Costs.
import test from "node:test"
import assert from "node:assert/strict"
import "./fake-app.mjs"
const { beingFixed, cogsToFix, savedFixing, productWho } = await import("../src/lib/cogs-open.ts")
const { buildIssueTodos, cogsHighTodos, cogsHighProducts } = await import("../src/lib/issue-todos.ts")

const SA = "Susan & Allen"
const product = (title, id, x = {}) => ({ title, variant_title: "M", store: SA, cogs_pct: 46.6, cogs_alert: null, price_alert: null, total_qty: 2, cogs_unit: 20, cogs_source: "usadrop", price_now: 42.95, price_now_usd: 42.95, price_now_live: true, sale_currency: "USD", product_ids: [id], ...x })
const ladder = (product_name, x = {}) => ({ store: SA, product_name, status: "active", is_last: false, can_advance: false, ...x })
const change = (product_name, x = {}) => ({ store: SA, product_name, product_ids: [], current_price: 40, suggested_price: 44.95, ...x })
const names = (list) => list.map((t) => t.title.replace(/^.*?: /, ""))

test("a product on a Price Ladder or with a price change lined up is left out; the rest stays", () => {
  const products = [product("Jacket", "1"), product("Coat", "2"), product("Boots", "3")]
  assert.deepEqual(names(cogsToFix(products, beingFixed([ladder("Coat")], [change("Boots")]))), ["Jacket"])
  assert.equal(cogsHighTodos(products).length, 3) // Supplier Costs keeps the whole list
  // A tick on Supplier Costs is the same tick on the to-do list
  assert.equal(cogsToFix(products, [])[0].key, cogsHighTodos(products)[0].key)
})

test("a ladder on its last step, a stopped one, and a change to the same price fix nothing", () => {
  const products = [product("Jacket", "1"), product("Coat", "2"), product("Boots", "3")]
  const fixing = beingFixed([ladder("Jacket", { is_last: true }), ladder("Coat", { status: "paused" })], [change("Boots", { suggested_price: 40 })])
  assert.deepEqual(fixing, [])
  assert.equal(cogsToFix(products, fixing).length, 3)
})

test("found by Shopify id after a rename; another product with the same name keeps its line", () => {
  const products = [product("Men's Vintage Jacket – Hooded", "1"), product("Coat", "2")]
  assert.deepEqual(names(cogsToFix(products, beingFixed([ladder("Old Name", { product_id: "1" })], [change("Coat", { product_ids: ["9"] })]))), ["Coat"])
  // A ladder without an id, saved under the name before the GMC title
  assert.deepEqual(names(cogsToFix(products, beingFixed([ladder("Men's Vintage Jacket")], []))), ["Coat"])
  // The ladder of another store is another product
  assert.equal(cogsToFix(products, beingFixed([ladder("Coat", { store: "Carter & Collins" })], [])).length, 2)
  // All the product's ids, each once (sold under an old id, live under a new one)
  const two = [product("Coat", "2", { product_ids: ["7", "2"] }), product("Coat", "2", { variant_title: "L", product_ids: ["7", "2"] })]
  assert.deepEqual(productWho(cogsHighProducts(two)[0]).ids, ["7", "2"])
})

test("no live price, 32% or less, and Lumé are never on it", () => {
  const products = [product("Offline", "1", { price_now_live: false }), product("Just right", "2", { cogs_pct: 32 }), product("Semi", "3", { store: "LUMEGLASSES" }), product("A bit over", "4", { cogs_pct: 32.1 })]
  assert.deepEqual(names(cogsToFix(products, [])), ["A bit over"])
})

test("ladders or price changes not read: nobody knows what is being fixed, so no list and no number", () => {
  assert.equal(beingFixed(null, []), null)
  assert.equal(beingFixed([], undefined), null)
  assert.deepEqual(beingFixed([], []), [])
  const now = Date.now(), at = (h) => new Date(now - h * 3600_000).toISOString()
  const fixing = [{ store: SA, name: "Coat", ids: ["2"] }]
  assert.deepEqual(savedFixing({ ran_at: at(1), result: { fixing } }, now), fixing)
  assert.equal(savedFixing({ ran_at: at(25), result: { fixing } }, now), null)
  assert.equal(savedFixing(null, now), null)
  assert.equal(savedFixing({ ran_at: at(1), result: {} }, now), null)
})

test("the to-do is that same list, also for a product in a price conversation, and says how to start the fix", () => {
  const products = [product("Jacket", "1")]
  const input = { supplier: { products, invoices: [] }, priceFlags: [{ store: SA, product_title: "Jacket" }] }
  const [t] = buildIssueTodos({ ...input, cogsToFix: cogsToFix(products, []) })
  assert.match(t.title, /^COGS 46\.6%: Jacket/)
  assert.match(t.fix, /No Price Ladder and no price change .*New ladder/)
  assert.equal(t.href, "/price-ladder")
  assert.deepEqual(buildIssueTodos({ ...input, cogsToFix: null }), [])
})

test("charged less than the quote is no to-do; charged more that didn't reach Slack still is", () => {
  const invoices = [
    { id: 1, store: "Walsh & Farley", order_number: "#1", has_price_discrepancy: false, quote_status: "under", charged_quoted_lines: 10, quoted_total: 14 },
    { id: 2, store: "Walsh & Farley", order_number: "#2", has_price_discrepancy: true, quote_status: "over", charged_quoted_lines: 20, quoted_total: 14 },
  ]
  const creditsSync = { ran_at: new Date(Date.now() - 3600_000).toISOString(), result: { shipgoods_over: ["2"] } }
  const keys = buildIssueTodos({ supplier: { products: [], invoices }, overchargePosted: [], creditsSync }).map((t) => t.key.split(":")[1])
  assert.deepEqual(keys, ["over-quote"])
})
