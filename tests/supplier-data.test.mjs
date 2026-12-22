// /api/supplier-data (Supplier Costs, COGS Invoices, the sidebar number) with the real route file, a fake database and
// fake ShipGoods / USAdrop answers. (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const WF = "Walsh & Farley", LUME = "LUMEGLASSES"
const sg = { rows: [], reads: 0 }
const ud = { orders: [], errors: [], failed: [] }
const live = new Map([[WF, new Map([["wool coat", { id: "11", price: 40 }]])]])
fake("@/lib/shipgoods", { fetchOrderCostItems: async () => { sg.reads++; return structuredClone(sg.rows) }, fetchProducts: async () => [], fetchSummary: async () => null, mapStoreName: (s) => s })
fake("@/lib/quote-sheet", { fetchQuotes: async () => [], findQuote: () => null, isOverQuote: () => false, isUnderQuote: () => false })
fake("@/lib/compare-at", { liveCompareAt: async () => live, normTitle: (t) => t.trim().toLowerCase() })
fake("@/lib/google-product-metrics", { GOOGLE_STORES: [WF, "Carter & Collins", "Susan & Allen", "Helen Downey"] })
fake("@/lib/usadrop-cogs", { usadropOnlyOrders: async () => structuredClone(ud) })
fake("@/lib/qc-trigger", { NOT_A_PRODUCT: /shipping protection/i })
globalThis.fetch = async () => Response.json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } })

const charge = (id, usd) => ({ id, row_type: "order_charge", bill_date: day(2), store_name: LUME, order_id_in_shop: String(id), order_number: `L${id}`, amount: -usd, product_total: usd, discount: 0, items: [{ product_id: "1", variant_id: "1", title: "Semi", variant_title: "Black", quantity: 1, unit_cost: usd, product_cost: usd, sold_price: 50 }] })
const refund = (id, usd) => ({ id, row_type: "refund", bill_date: day(1), store_name: LUME, order_id_in_shop: String(id), order_number: `L${id}`, amount: usd, product_total: null, discount: null, items: null })
const coat = { store: WF, date: day(3), order: "#1140", supplier_cancelled: false, items: [{ product_id: "11", handle: "wool-coat", title: "Wool Coat", variant: "S", qty: 2, cost_usd: 40, quoted: true }] }
const PRICES = [{ store: WF, product_id: "11", title: "Wool Coat", price_usd: 20, updated_at: day(5), updated_by: null }]
const KEY = "supplier-data-last-good"

// A new server: the route file is loaded again, so its memory is empty
let n = 0
const server = async () => { const { GET } = await import(`../src/app/api/supplier-data/route.ts?server=${++n}`); return async (q = "") => (await GET(new Request(`http://x/api/supplier-data${q}`))).json() }
const setup = async (tables = {}) => {
  Object.assign(sg, { rows: [charge(1, 12), charge(2, 8)], reads: 0 })
  Object.assign(ud, { orders: [coat], errors: [], failed: [] })
  ;(await import("../src/lib/usadrop-prices.ts")).clearUsadropPrices()
  return fakeDb({ usadrop_prices: structuredClone(PRICES), own_products: [], todos: [], sync_status: [], ...tables })
}
const wool = (j) => j.products.filter((p) => p.title === "Wool Coat")

test("a ShipGoods refund is a credit: it comes off the total and is no order, unit or cost", async () => {
  await setup()
  sg.rows.push(refund(3, 5))
  const j = await (await server())()
  assert.equal(j.summary.total_invoiced_30d, 15) // 12 + 8 − 5, was 25
  assert.equal(j.summary.total_invoiced_7d, 15)
  assert.equal(j.summary.total_invoices_30d, 2)
  const credit = j.invoices.find((i) => i.id === 3)
  assert.deepEqual([credit.amount, credit.quote_status, credit.product_total, credit.items], [-5, "credit", 0, []])
  assert.equal(j.products.find((p) => p.title === "Semi").total_qty, 2)
})

test("USAdrop prices not readable: the last good lines stay, the page is told, and the copy lives 10 minutes", async () => {
  const db = await setup()
  assert.equal(wool(await (await server())())[0].cogs_unit, 20)
  const good = structuredClone(db.tables.sync_status.find((r) => r.key === KEY))
  ;(await import("../src/lib/usadrop-prices.ts")).clearUsadropPrices()
  db.fail = (t) => (t === "usadrop_prices" ? "timeout" : null)
  const get = await server(), j = await get("?fresh=1")
  assert.match(j.usadrop_errors.join(), /USAdrop prices: .*timeout/)
  assert.equal(wool(j).length, 1)
  assert.equal(wool(j)[0].cogs_unit, 20) // was null: "no USAdrop price"
  assert.equal(j.usadrop_unread[WF], good.result.generated_at)
  assert.equal(j.usadrop_unread["Helen Downey"], null) // nothing sold: no older lines
  // 11 minutes later it is read again; a complete copy would still be shown
  db.fail = () => null
  const row = db.tables.sync_status.find((r) => r.key === KEY)
  row.ran_at = new Date(Date.now() - 11 * 60_000).toISOString()
  sg.reads = 0
  const later = await (await server())()
  assert.equal(sg.reads, 1)
  assert.deepEqual(later.usadrop_errors, [])
  row.ran_at = new Date(Date.now() - 11 * 60_000).toISOString()
  assert.equal((await (await server())()).from_saved_copy, true)
  assert.equal(sg.reads, 1)
})

test("one store's orders not readable: its products stay from the last good copy, with the time they were read", async () => {
  const db = await setup()
  await (await server())()
  const at = db.tables.sync_status.find((r) => r.key === KEY).result.generated_at
  Object.assign(ud, { orders: [], errors: [`${WF}: HTTP 429`], failed: [WF] })
  await (await server())("?fresh=1")
  const j = await (await server())("?fresh=1") // failing twice keeps the first time, so old lines can't look new
  assert.equal(wool(j)[0]?.total_qty, 2)
  assert.equal(j.usadrop_unread[WF], at)
})

test("Refresh reads now, and another server then shows the new numbers too", async () => {
  await setup()
  const a = await server(), b = await server()
  assert.equal((await a()).summary.total_invoiced_30d, 20)
  assert.equal((await b()).summary.total_invoiced_30d, 20)
  sg.rows.push(charge(4, 30))
  await new Promise((r) => setTimeout(r, 5))
  assert.equal((await a("?fresh=1")).summary.total_invoiced_30d, 50)
  assert.equal((await b()).summary.total_invoiced_30d, 50) // was 20 for up to 70 minutes
})

test("Refresh also reads a USAdrop price saved seconds ago (this server's prices are kept a minute)", async () => {
  const db = await setup()
  const get = await server()
  assert.equal(wool(await get())[0].cogs_unit, 20)
  db.tables.usadrop_prices[0].price_usd = 12
  assert.equal(wool(await get("?fresh=1"))[0].cogs_unit, 12)
})

test("a tick changes the sidebar number in the saved copy; unreadable ticks keep the old number", async () => {
  const db = await setup()
  const get = await server()
  assert.equal((await get()).summary.cogs_list_open, 1) // 20 / 44 = 45% COGS
  const { cogsHighTodos } = await import("../src/lib/issue-todos.ts")
  const saved = db.tables.sync_status.find((r) => r.key === KEY).result
  db.tables.todos.push({ auto_key: cogsHighTodos(saved.products)[0].key, source: "auto", done: true })
  const j = await get()
  assert.deepEqual([j.from_saved_copy, j.summary.cogs_list_open], [true, 0])
  db.fail = (t) => (t === "todos" ? "timeout" : null)
  assert.equal((await get()).summary.cogs_list_open, 1)
})
