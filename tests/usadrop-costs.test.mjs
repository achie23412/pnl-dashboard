// Cost per USAdrop order and per ShipGoods order. Real files; Shopify, ShipGoods and the database are fake.
// (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const WF = "Walsh & Farley", CC = "Carter & Collins"
const DAY = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10)
const shop = { orders: {}, sent: {}, down: new Set(), asked: [] }
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "test" })
fake("@/lib/shopify-direct", {
  gql: async (domain, _t, query, vars) => {
    if (/ianaTimezone/.test(query)) return { shop: { ianaTimezone: "UTC" } }
    if (shop.down.has(domain)) throw new Error("HTTP 429")
    if (/fulfillments/.test(query)) { shop.asked.push(vars.id); return { order: { fulfillments: shop.sent[vars.id] || [] } } }
    return { orders: { nodes: shop.orders[domain] || [], pageInfo: { hasNextPage: false, endCursor: null } } }
  },
})
const sg = { orders: [], bills: [] }
fake("@/lib/shipgoods", { fetchOrders: async () => sg.orders, fetchOrderCostItems: async () => sg.bills, fetchProducts: async () => [] })
fake("@/lib/quote-sheet", { fetchShipgoodsSheet: async () => [], isOverQuote: () => false, isUnderQuote: () => false, fetchQuotes: async () => [] })
fake("@/lib/pnl-refresh", { kickPnl: async () => null })
fake("@/lib/auth-role", { getRole: async () => "owner" })
fake("@/lib/case-run", { casesNow: async () => null })
fake("@/lib/usadrop-invoice-prices", { syncInvoicePrices: async () => ({}), syncAgreedPrices: async () => 0, billedWithQuotes: async () => [] })
const { SHOPIFY_STORES } = await import("../src/lib/constants.ts")
const { usadropOrderCosts } = await import("../src/lib/usadrop-cogs.ts")
const { orderCogsForDay } = await import("../src/lib/order-cogs.ts")
const { fetchQuotedDailyCogs } = await import("../src/lib/quoted-cogs.ts")
const { GET } = await import("../src/app/api/usadrop-invoices/route.ts")
const { NextRequest } = await import("next/server")

const db = () => fakeDb({
  store_settings: [{ store: WF, usadrop_from_order: "#1133", usadrop_from_date: "2026-12-01" }, { store: CC, usadrop_from_order: "#1064", usadrop_from_date: "2026-12-01" }],
  usadrop_prices: [{ store: WF, product_id: "11", title: "Coat", price_usd: 20, updated_at: "2026-12-10" }, { store: WF, product_id: "12", title: "Scarf", price_usd: 5, updated_at: "2026-12-10" }],
  usadrop_invoice_orders: [], sync_status: [],
})
const line = (id, product, quantity, currentQuantity) => ({ id: `line/${id}`, title: product === 11 ? "Coat" : "Scarf", variantTitle: "S", quantity, currentQuantity, product: { handle: `p${product}`, legacyResourceId: String(product) } })
const order = (no, status, lines) => ({ id: `order/${no}`, name: `#${no}`, legacyResourceId: String(no), createdAt: `${DAY}T10:00:00Z`, test: false, cancelledAt: null, displayFulfillmentStatus: status, displayFinancialStatus: "PAID", lineItems: { nodes: lines } })

test("an item taken off before shipping costs nothing; an item sent back after shipping still does", async () => {
  db()
  shop.orders = { [SHOPIFY_STORES[WF].domain]: [
    order(1274, "UNFULFILLED", [line(1, 11, 1, 1), line(2, 12, 1, 0)]), // scarf removed: coat only
    order(1275, "FULFILLED", [line(3, 11, 1, 0), line(4, 12, 2, 1)]), // coat returned after shipping; 1 scarf never sent
    order(1276, "FULFILLED", [line(5, 11, 1, 1)]), // nothing taken off: no extra question to Shopify
  ] }
  shop.sent = { "order/1275": [{ status: "SUCCESS", fulfillmentLineItems: { nodes: [{ quantity: 1, lineItem: { id: "line/3" } }, { quantity: 1, lineItem: { id: "line/4" } }] } }] }
  const { orders, failed } = await usadropOrderCosts(DAY, DAY)
  assert.deepEqual(failed, [])
  assert.deepEqual(Object.fromEntries(orders.map((o) => [o.order, o.cogs_usd])), { "#1274": 20, "#1275": 25, "#1276": 20 }) // was 25, 30, 20
  assert.deepEqual(shop.asked, ["order/1275"])
})

test("a store Shopify can't answer for is named next to the open USAdrop orders", async () => {
  db()
  shop.orders = { [SHOPIFY_STORES[WF].domain]: [order(1280, "UNFULFILLED", [line(9, 11, 1, 1)])] }
  shop.down = new Set([SHOPIFY_STORES[CC].domain])
  const j = await (await GET(new NextRequest("http://x/api/usadrop-invoices"))).json()
  assert.deepEqual(j.open.map((o) => o.order), ["#1280"])
  assert.match(j.open_error, /Carter & Collins: HTTP 429/) // had no word about it
  assert.deepEqual(j.open_failed, [CC])
  shop.down = new Set()
})

test("marks or cancels that can't be read stop the cost answer instead of counting those orders", async () => {
  const d = db()
  const { loadNotOurs } = await import("../src/lib/usadrop-not-ours.ts")
  const late = Date.now
  Date.now = () => late() + 5 * 60_000 // past the one-minute memory copies
  try {
    d.fail = (t) => (t === "sync_status" ? "timeout" : null)
    await assert.rejects(loadNotOurs(), /timeout/)
    await assert.rejects(usadropOrderCosts(DAY, DAY), /timeout/)
  } finally { Date.now = late }
})

test("a fully refunded ShipGoods order costs $0, and the P&L number is the same as before", async () => {
  db()
  shop.orders = {}
  const bill = (order_id, amount, row_type) => ({ shop_admin_id: 16918, order_id, order_id_in_shop: order_id, bill_date: DAY, ledger_date: DAY, row_type, amount, items: row_type === "refund" ? null : [{ product_id: "1", title: "Semi", quantity: 1, unit_cost: -amount }] })
  const o = (order_id) => ({ order_id, external_order_no: order_id, shop_admin_id: 16918, status: "shipped", created_at: `${DAY}T18:00:00Z`, amounts: { charged: 12 } })
  sg.orders = [o("a"), o("b"), o("c"), o("d")]
  // a: billed 12 and refunded 12 · b: billed 12, 5 back · c: billed $0 so far · d: no bill yet
  sg.bills = [bill("a", -12, "order_charge"), bill("a", 12, "refund"), bill("b", -12, "order_charge"), bill("b", 5, "refund"), bill("c", 0, "order_charge")]
  const [row] = await orderCogsForDay(DAY)
  assert.equal(row.cogs_usd, 0 + 7 + 12 + 12) // was 12 + 7 + 12 + 12
  assert.equal(row.priced, 4)
  assert.deepEqual(await fetchQuotedDailyCogs(DAY, DAY), [{ date: DAY, store: "LUMEGLASSES", cogs: 7 }])
})
