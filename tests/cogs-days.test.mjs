// The day and the age of a supplier cost (31 Dec 2026): Home and the Daily Report (order-cogs.ts) against Profit & Loss
// (daily_cogs, pnl-refresh.ts). Real files; Shopify, ShipGoods and the database are fake, all orders and amounts made up.
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const LUME = "LUMEGLASSES", WF = "Walsh & Farley", CC = "Carter & Collins"
const ago = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const shop = { orders: {}, down: new Set() }
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "test" })
fake("@/lib/shopify-direct", {
  gql: async (domain, _t, query) => {
    if (/ianaTimezone/.test(query)) return { shop: { ianaTimezone: "UTC" } }
    if (shop.down.has(domain)) throw new Error("HTTP 429")
    return { orders: { nodes: shop.orders[domain] || [], pageInfo: { hasNextPage: false, endCursor: null } } }
  },
})
// The rows by ledger day, as ShipGoods gives them
const sg = { orders: [], bills: [], asked: [], down: false, sheet: [] }
fake("@/lib/shipgoods", {
  fetchOrders: async () => sg.orders, fetchProducts: async () => [],
  fetchOrderCostItems: async (a, b) => {
    sg.asked.push([a, b])
    if (sg.down && b < ago(30)) { if (sg.down === "hangs") await new Promise(() => {}); throw new Error("ShipGoods 429") }
    return sg.bills.filter((r) => r.ledger_date >= a && r.ledger_date <= b)
  },
})
fake("@/lib/quote-sheet", { fetchShipgoodsSheet: async () => sg.sheet, isOverQuote: () => false, isUnderQuote: () => false, fetchQuotes: async () => [] })
const { SHOPIFY_STORES } = await import("../src/lib/constants.ts")
const { orderCogsForDay, orderCogsByDay } = await import("../src/lib/order-cogs.ts")
const { fetchQuotedDailyCogs } = await import("../src/lib/quoted-cogs.ts")
const { refreshDailyCogs } = await import("../src/lib/pnl-refresh.ts")
const { clearUsadropSwitchCache } = await import("../src/lib/usadrop-switch.ts")
const { clearUsadropPrices } = await import("../src/lib/usadrop-prices.ts")

const SHOP = { [LUME]: 16918, [WF]: 18253 }
const bill = (id, day, amount, o = {}) => ({ shop_admin_id: SHOP[o.store || LUME], order_id: id, order_id_in_shop: o.no || id, bill_date: day, ledger_date: day, row_type: amount < 0 ? "refund" : "order_charge", amount: -amount, items: amount < 0 ? null : [{ product_id: o.product || "1", title: "Frame", quantity: 1, unit_cost: amount }] })
const sgOrder = (id, at, o = {}) => ({ order_id: id, external_order_no: o.no || id, shop_admin_id: SHOP[o.store || LUME], status: o.status || "shipped", created_at: at.length > 10 ? at : `${at}T12:00:00+08:00`, amounts: { charged: o.charged ?? 10 } })
let world = 0
const reset = (tables = {}, start = {}) => {
  const updated_at = `2026-12-10T00:00:${10 + ++world}Z` // another price time each test: the costs keep a copy for 10 minutes
  clearUsadropSwitchCache(); clearUsadropPrices()
  Object.assign(sg, { orders: [], bills: [], asked: [], down: false, sheet: [] }); Object.assign(shop, { orders: {}, down: new Set() })
  return fakeDb({
    store_settings: Object.entries(start).map(([store, [no, date]]) => ({ store, usadrop_from_order: no, usadrop_from_date: date })),
    usadrop_prices: [{ store: WF, product_id: "11", title: "Coat", price_usd: 20, updated_at }, { store: CC, product_id: "11", title: "Coat", price_usd: 9, updated_at }],
    usadrop_invoice_orders: [], sync_status: [], own_products: [], daily_cogs: [], ...tables,
  })
}
const pl = async (day, store = LUME) => (await fetchQuotedDailyCogs(day, ago(0))).find((r) => r.date === day && r.store === store)?.cogs

// ── Home and the Daily Report ──
test("money ShipGoods paid back 12 days later also counts when only the old day is open", async () => {
  reset()
  const day = ago(20)
  sg.orders = [sgOrder("a", day), sgOrder("b", day)]
  sg.bills = [bill("a", day, 10), bill("a", ago(8), -10), bill("b", day, 7)]
  const [one] = await orderCogsForDay(day)
  assert.equal(one.cogs_usd, 7) // was 17: the money back of day 12 was outside the bills it read
  assert.equal((await orderCogsByDay(ago(29), ago(0))).find((r) => r.date === day).cogs_usd, 7, "the same as in the 30-day view")
})

test("cancelled at ShipGoods but billed and not paid back is a cost, as in Profit & Loss", async () => {
  reset()
  const day = ago(5), c = { status: "cancelled" }
  sg.orders = [sgOrder("ok", day), sgOrder("kept", day, c), sgOrder("part", day, c), sgOrder("back", day, c), sgOrder("never", day, c)]
  sg.bills = [bill("ok", day, 10), bill("kept", day, 12), bill("part", day, 9), bill("part", day, -4), bill("back", day, 8), bill("back", day, -8)]
  const [row] = await orderCogsForDay(day)
  assert.equal(row.cogs_usd, 10 + 12 + 5) // was 10
  assert.deepEqual([row.priced, row.pending], [3, 0], "paid back in full, or never billed: not in the list")
  assert.equal(await pl(day), 27)
})

test("cancelled and paid back in full costs nothing, also when the quote isn't what was billed", async () => {
  const day = ago(5)
  reset({ own_products: [{ id: 1, store: LUME, shopify_product_id: "77", handle: "frame" }] })
  sg.sheet = [{ store: LUME, handle: "frame", cog_usd: 9 }]
  sg.orders = [sgOrder("ok", day), sgOrder("back", day, { status: "cancelled" })]
  sg.bills = [bill("ok", day, 10), bill("back", day, 8, { product: "77" }), bill("back", day, -8)]
  const [row] = await orderCogsForDay(day)
  assert.deepEqual([row.cogs_usd, row.priced], [10, 1])
})

test("an order counts on the day ShipGoods writes, the day it bills", async () => {
  reset()
  const day = ago(6), next = ago(5)
  sg.orders = [sgOrder("early", `${day}T02:10:00+08:00`), sgOrder("late", `${day}T22:40:00+08:00`), sgOrder("next", `${next}T09:00:00+08:00`)]
  sg.bills = [bill("early", day, 5), bill("late", day, 6), bill("next", next, 7)]
  const by = Object.fromEntries((await orderCogsByDay(ago(8), ago(0))).map((r) => [r.date, r.cogs_usd]))
  assert.deepEqual(by, { [day]: 11, [next]: 7 }) // "early" and "next" went to the day before
  for (const d of [day, next]) assert.equal(await pl(d), by[d])
})

// ── Profit & Loss: USAdrop days older than 30 days ──
const line = (product = 11) => ({ id: `line/${product}`, title: "Coat", variantTitle: "S", quantity: 1, currentQuantity: 1, product: { handle: `p${product}`, legacyResourceId: String(product) } })
const order = (no, day, o = {}) => ({ id: `order/${no}`, name: `#${no}`, legacyResourceId: String(no), createdAt: `${day}T10:00:00Z`, test: false, cancelledAt: null, displayFulfillmentStatus: "UNFULFILLED", displayFinancialStatus: "PAID", lineItems: { nodes: [line()] }, ...o })
const saved = (db) => Object.fromEntries(db.tables.daily_cogs.map((r) => [`${r.store} ${r.date}`, r.cogs]))
const put = (rows) => rows.map(([store, date, cogs]) => ({ store, date, cogs }))
const START = { [WF]: ["#1133", ago(45)] }

test("an invoice, a price or a cancel that comes in after 30 days still reaches Profit & Loss", async () => {
  const db = reset({
    usadrop_invoice_orders: [{ store: WF, order_key: "1201", order_name: "#1201", billed_usd: 33, uploaded_at: ago(0), file: "a.xlsx" }],
    daily_cogs: put([[WF, ago(35), 20], [WF, ago(40), 0], [WF, ago(41), 20], [WF, ago(3), 1]]),
  }, START)
  shop.orders = { [SHOPIFY_STORES[WF].domain]: [order(1201, ago(35)), order(1190, ago(40)), order(1189, ago(41), { cancelledAt: `${ago(1)}T00:00:00Z` }), order(1300, ago(3))] }
  const r = await refreshDailyCogs()
  assert.deepEqual(r.errors, [])
  // billed 33 instead of the price of 20; a price that came later; cancelled = no cost; the last 30 days as before
  assert.deepEqual(saved(db), { [`${WF} ${ago(35)}`]: 33, [`${WF} ${ago(40)}`]: 20, [`${WF} ${ago(3)}`]: 20 })
  assert.equal(db.log.filter((l) => l.table === "sync_status" && l.values.key === "live-cogs").length, 2, "open pages load again after both parts")
})

test("an old ShipGoods day keeps its saved cost, whatever the quote or the bill says today", async () => {
  const before = put([[LUME, ago(35), 10], [LUME, ago(36), 4], [WF, ago(50), 15], [WF, ago(52), 8], ["Susan & Allen", ago(35), 6]])
  const db = reset({ daily_cogs: structuredClone(before), own_products: [{ id: 1, store: WF, shopify_product_id: "77", handle: "coat" }] }, { ...START, [CC]: ["#1064", ago(55)] })
  sg.sheet = [{ store: WF, handle: "coat", cog_usd: 99 }]
  sg.bills = [bill("l1", ago(35), 12), bill("w1", ago(50), 15, { store: WF, no: "1100", product: "77" })]
  await refreshDailyCogs()
  // Lumé isn't on USAdrop, Walsh & Farley's days are before its own start (Carter & Collins started earlier), Susan & Allen
  // has no start here: none changed or removed
  assert.deepEqual(db.tables.daily_cogs, before)
})

test("ShipGoods' last bills on a store's first USAdrop day stay in that day", async () => {
  const day = ago(45), db = reset({ daily_cogs: put([[WF, day, 7]]) }, START)
  sg.bills = [bill("w1", day, 7, { store: WF, no: "1132" })]
  shop.orders = { [SHOPIFY_STORES[WF].domain]: [order(1133, day)] }
  await refreshDailyCogs()
  assert.deepEqual(saved(db), { [`${WF} ${day}`]: 27 })
})

test("a ShipGoods row of an older ledger day doesn't overwrite a day in the last 30 days", async () => {
  const day = ago(29), db = reset({}, START)
  sg.bills = [{ ...bill("w1", day, 7, { store: WF, no: "1100" }), ledger_date: ago(31) }]
  shop.orders = { [SHOPIFY_STORES[WF].domain]: [order(1250, day)] }
  await refreshDailyCogs()
  assert.deepEqual(saved(db), { [`${WF} ${day}`]: 20 })
})

test("Shopify or ShipGoods can't be read: the older days stay as they are, with an error", async () => {
  const rows = put([[WF, ago(35), 20], [CC, ago(35), 5]])
  const db = reset({ daily_cogs: structuredClone(rows) }, { ...START, [CC]: ["#1064", ago(45)] })
  shop.orders = { [SHOPIFY_STORES[CC].domain]: [order(1070, ago(35))] }; shop.down = new Set([SHOPIFY_STORES[WF].domain])
  const r = await refreshDailyCogs()
  assert.match(r.errors.join(), /Walsh & Farley/)
  assert.deepEqual(saved(db), { [`${WF} ${ago(35)}`]: 20, [`${CC} ${ago(35)}`]: 9 })
  const two = reset({ daily_cogs: structuredClone(rows) }, START)
  sg.down = true; shop.orders = { [SHOPIFY_STORES[WF].domain]: [order(1201, ago(35))] }
  assert.match((await refreshDailyCogs()).errors.join(), /older than 30 days: ShipGoods 429/)
  assert.deepEqual(two.tables.daily_cogs, rows)
})

test("only days Shopify still gives whole, and nothing is read when no store is that long on USAdrop", async () => {
  const db = reset({ daily_cogs: put([[WF, ago(59), 5], [WF, ago(58), 5]]) }, { [WF]: ["#1001", ago(200)] })
  await refreshDailyCogs()
  assert.deepEqual(saved(db), { [`${WF} ${ago(59)}`]: 5 }, "day 59 can be there in part: not touched")
  assert.deepEqual(sg.asked.at(-1), [ago(58), ago(31)])
  for (const start of [{}, { [WF]: ["#1133", ago(20)] }]) { reset({}, start); await refreshDailyCogs(); assert.equal(sg.asked.length, 1) }
})

test("the older days never hold up the run: after 50 seconds it stops with an error, the last 30 days are saved", async (t) => {
  const db = reset({ daily_cogs: put([[WF, ago(35), 20]]) }, START)
  shop.orders = { [SHOPIFY_STORES[WF].domain]: [order(1300, ago(3))] }; sg.down = "hangs" // it never answers
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let r = null
  refreshDailyCogs().then((x) => { r = x })
  for (let s = 0; s < 55 && !r; s++) { for (let i = 0; i < 30; i++) await new Promise((x) => setImmediate(x)); t.mock.timers.tick(1000) }
  assert.match(r?.errors.join(), /older than 30 days: no answer within/)
  assert.deepEqual(saved(db), { [`${WF} ${ago(35)}`]: 20, [`${WF} ${ago(3)}`]: 20 })
})

// ── Sold without a USAdrop price (the to-do list) ──
test("only orders that count an item at $0 are on the list of missing prices, not the ones with a bill or their own quote", async () => {
  const { usadropOrderCosts } = await import("../src/lib/usadrop-cogs.ts")
  reset({
    usadrop_invoice_orders: [{ store: WF, order_key: "1201", order_name: "#1201", billed_usd: 33, uploaded_at: ago(0), file: "a.xlsx" }],
    sync_status: [{ key: "usadrop-order-quotes", result: { orders: [{ store: WF, order_key: "1202", amount_usd: 25, quoted_at: ago(1) }] } }],
  }, START)
  const two = { lineItems: { nodes: [line(11), line(12)] } } // 11 has a price, 12 hasn't
  shop.orders = { [SHOPIFY_STORES[WF].domain]: [order(1201, ago(3), two), order(1202, ago(3), two), order(1203, ago(3), two), order(1204, ago(2), two)] }
  const { orders, missing } = await usadropOrderCosts(ago(5), ago(0))
  assert.deepEqual(missing.map((m) => [m.product_id, m.variant, m.qty]), [["12", "S", 2]]) // 1203 and 1204
  // What the Daily Report and Profit & Loss count with is the same as before
  assert.deepEqual(orders.map((o) => [o.order, o.cogs_usd, o.unquoted, !!o.needs_quote]), [["#1201", 33, 0, false], ["#1202", 25, 0, false], ["#1203", 20, 1, true], ["#1204", 20, 1, true]])
})
