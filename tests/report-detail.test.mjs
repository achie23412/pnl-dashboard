// Daily Report, click on a number: the rows shown add up to the number, and what isn't known is said (owner, 23 Dec 2026).
// Real files; Shopify, ShipGoods and the database are fake.
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const LU = "LUMEGLASSES", WF = "Walsh & Farley", CC = "Carter & Collins", SA = "Susan & Allen"
const DAY = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10)
const shop = { orders: {}, refunds: [], events: [], eventsDown: false }
const { SHOPIFY_STORES } = await import("../src/lib/constants.ts")
const real = await import("../src/lib/finance-guards.ts")
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "test" })
const sg = { orders: [], bills: [] }
fake("@/lib/shipgoods", { fetchOrders: async () => sg.orders, fetchOrderCostItems: async () => sg.bills, fetchProducts: async () => [] })
fake("@/lib/quote-sheet", { fetchShipgoodsSheet: async () => [], isOverQuote: () => false, isUnderQuote: () => false, fetchQuotes: async () => [] })
// Shopify's answers, through the real shopify-direct file
globalThis.fetch = async (url, init) => {
  const { query, variables } = JSON.parse(init.body), domain = new URL(url).hostname
  const ok = (data) => Response.json({ data })
  if (/ianaTimezone/.test(query)) return ok({ shop: { ianaTimezone: "America/New_York" } })
  if (/events\(/.test(query)) return shop.eventsDown ? Response.json({ errors: [{ message: "Access denied for events field" }] }) : ok({ nodes: shop.events })
  if (/nodes\(ids/.test(query)) return ok({ nodes: shop.refunds.filter((o) => variables.ids.some((i) => i.endsWith(`/${o.legacyResourceId}`))) })
  return ok({ orders: { nodes: shop.orders[domain] || [], pageInfo: { hasNextPage: false, endCursor: null } } })
}
const { fetchShopifyDirect } = await import("../src/lib/shopify-direct.ts")
const { saleLines, refundLines, refundMadeBy } = await import("../src/lib/report-lines.ts")
const { orderCogsChecked } = await import("../src/lib/order-cogs.ts")
const { orderCogsDayEur } = await import("../src/lib/cogs-estimate.ts")
const D = await import("../src/lib/report-detail.ts")

const rates = { dates: [DAY], byDate: { [DAY]: { USD: 1.17, GBP: 0.87, AUD: 1.77 } }, fallback: false }
const m = (v) => ({ shopMoney: { amount: String(v) } })
const line = (id, product, quantity, currentQuantity = quantity) => ({ id: `line/${id}`, title: product === 11 ? "Coat" : "Scarf", variantTitle: "S", quantity, currentQuantity, product: { handle: `p${product}`, legacyResourceId: String(product) } })
const order = (no, total, x = {}) => ({ id: `order/${no}`, name: `#${no}`, legacyResourceId: String(no), createdAt: `${DAY}T16:00:00Z`, test: false, cancelledAt: null, displayFulfillmentStatus: "UNFULFILLED", displayFinancialStatus: "PAID", totalPriceSet: m(total), totalReceivedSet: m(total), refunds: [], lineItems: { nodes: [line(no, 11, 1)] }, ...x })
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.005, `${msg || ""} ${a} != ${b}`)
const db = (x = {}) => fakeDb({
  store_settings: [{ store: WF, usadrop_from_order: "#1133", usadrop_from_date: "2026-12-01" }],
  usadrop_prices: [{ store: WF, product_id: "11", title: "Coat", price_usd: 20, updated_at: "2026-12-10" }],
  usadrop_invoice_orders: [{ store: WF, order_key: "1301", order_name: "#1301", billed_usd: 33.4, uploaded_at: "2026-12-20", file: "a.xlsx" }], own_products: [], sync_status: [], refunds: [], cs_refunds: [], ...x,
})

test("the orders behind the revenue follow the same rules and add up to the saved revenue", async () => {
  db()
  shop.orders = { [SHOPIFY_STORES[SA].domain]: [
    order(1, 59.95), order(2, 128.06, { totalReceivedSet: m(64.35) }), // an item was added and never paid
    order(3, 40, { cancelledAt: DAY, displayFinancialStatus: "VOIDED" }), order(4, 30, { cancelledAt: DAY, displayFinancialStatus: "REFUNDED" }), // never paid / paid first
    order(5, 10, { test: true }), order(6, 20, { createdAt: `${DAY}T03:00:00Z` }), // a test order; 22:00 the evening before in New York
  ] }
  const saved = (await fetchShopifyDirect(DAY, DAY)).revenue.find((r) => r.store === SA)
  const rows = D.saleRows(SA, await saleLines(SA, DAY, DAY), rates)
  assert.deepEqual(rows.map((r) => r.name).sort(), ["#1", "#2", "#4"])
  assert.equal(saved.orders, rows.length)
  near(D.sumEur(rows), saved.revenue / 1.17)
  assert.match(rows.find((r) => r.name === "#2").from, /Order total \$128\.06/)
  assert.equal(rows[0].href, `https://admin.shopify.com/store/${SHOPIFY_STORES[SA].domain.replace(".myshopify.com", "")}/orders/${rows[0].key.split("|")[1]}`)
})

test("the orders behind the COGS add up to it, each with where its cost comes from", async () => {
  db()
  shop.orders = { [SHOPIFY_STORES[WF].domain]: [order(1301, 60), order(1302, 60), order(1303, 60, { lineItems: { nodes: [line(1, 11, 2), line(2, 12, 1)] } }), order(1304, 60, { displayFinancialStatus: "REFUNDED" })] }
  const bill = (order_id, amount, row_type) => ({ shop_admin_id: 16918, order_id, order_id_in_shop: order_id, bill_date: DAY, ledger_date: DAY, row_type, amount, items: row_type === "refund" ? null : [{ product_id: "1", title: "Semi", quantity: 1, unit_cost: -amount }] })
  const o = (no, charged) => ({ order_id: `sg${no}`, external_order_no: String(no), shop_admin_id: 16918, status: "shipped", created_at: `${DAY}T18:00:00Z`, amounts: { charged } })
  sg.orders = [o(20510, 12), o(20511, null), o(20512, 9.5)]
  sg.bills = [bill("sg20510", -11.2, "order_charge")]
  const { rows, lines } = await orderCogsChecked(DAY, DAY, true)
  const lume = [order(1, 50, { name: "#120510" }), order(2, 50, { name: "#120511" }), order(3, 50, { name: "#120512" }), order(4, 50, { name: "#120513" })]
  const sale = (x) => ({ id: x.legacyResourceId, name: x.name, date: DAY, time: "11:00", paid: 50, total: 50, status: x.displayFinancialStatus, cancelled: false, shipped: false, items: "1× Semi" })
  const sales = { [LU]: lume.map(sale), [WF]: shop.orders[SHOPIFY_STORES[WF].domain].map(sale) }
  const perDay = orderCogsDayEur(rows, new Map(), rates)
  for (const store of [LU, WF]) {
    const eur = perDay.get(`${store}|${DAY}`).cogs
    const list = D.cogsRows([{ store, date: DAY, eur, from: "supplier", orders: 4 }], lines.filter((l) => l.store === store), { [store]: sales[store] }, rates)
    near(D.sumEur(list), eur, store) // the number that was clicked
    assert.equal(list.length, 4) // every order is there, also the one without a cost
    const of = Object.fromEntries(list.map((r) => [r.name, [r.own, r.from, !!r.warn]]))
    if (store === LU) assert.deepEqual(of, {
      "#120510": ["$11.20", "ShipGoods bill", false], "#120511": [undefined, "No price at ShipGoods yet, counted at €0", true],
      "#120512": ["$9.50", "Price on the ShipGoods order, no bill yet", false], "#120513": [undefined, "No cost from the supplier yet, counted at €0", true],
    })
    else {
      assert.deepEqual(of, {
        "#1301": ["$33.40", "USAdrop invoice", false], "#1302": ["$20.00", "USAdrop price per product", false],
        "#1303": ["$40.00", "1 of 3 items not quoted, at €0", true], "#1304": [undefined, "Refunded before it shipped, no cost", false],
      })
      assert.equal(list.find((r) => r.name === "#1303").what, "No price yet: 1× Scarf (S) · Priced: 2× Coat (S) $40.00")
      assert.equal(list.find((r) => r.name === "#1301").what, "1× Coat (S)") // one bill for the order: never split into made-up item prices
    }
  }
})

test("an order with a price and an item USAdrop hasn't quoted says which item is missing, never that the order isn't quoted", () => {
  const item = (title, variant, qty, usd) => ({ title, variant, qty, usd })
  const row = (from, usd, items) => D.cogsRows([{ store: WF, date: DAY, eur: 1, from: "supplier", orders: 1 }], [{ store: WF, date: DAY, order: "#1302", shopify_id: "1", usd, from, items }], {}, rates)[0]
  const part = row("ud_missing", 22.66, [item("Shirt", "Blue / XL", 1, 11.33), item("Hoodie", "XL / White", 1, null), item("Shirt", "White / XL", 1, 11.33)])
  assert.deepEqual([part.own, part.from, part.warn], ["$22.66", "1 of 3 items not quoted, at €0", true]) // still orange: the cost isn't complete
  assert.equal(part.what, "No price yet: 1× Hoodie (XL / White) · Priced: 1× Shirt (Blue / XL) $11.33, 1× Shirt (White / XL) $11.33") // the missing one first
  const none = row("ud_missing", 0, [item("Dress", "Default Title", 2, null)])
  assert.deepEqual([none.from, none.what, none.warn], ["Not quoted by USAdrop yet", "2× Dress no price yet", true])
  const full = row("ud_prices", 11.33, [item("Shirt", "Blue / XL", 1, 11.33)])
  assert.deepEqual([full.from, full.what, full.warn], ["USAdrop price per product", "1× Shirt (Blue / XL) $11.33", false])
  assert.equal(row("ud_invoice", 30, [item("Shirt", "", 1, null), item("Hoodie", "", 1, null)]).what, "1× Shirt, 1× Hoodie") // one bill, no item prices
})

test("an order number that fits more than one order gets no products and no link", () => {
  const s = (name) => ({ id: name, name, date: DAY, time: "", paid: 1, total: 1, status: "PAID", cancelled: false, shipped: false, items: "x" })
  assert.equal(D.saleOfLine({ order: "#20510", shopify_id: null }, [s("#120510"), s("#220510")]), null)
  assert.equal(D.saleOfLine({ order: "#20510", shopify_id: null }, [s("#20510"), s("#120510")]).name, "#20510")
  assert.equal(D.saleOfLine({ order: "#510", shopify_id: null }, [s("#120510")]), null)
})

test("supplier costs that couldn't be read are never called 'no cost yet'", () => {
  const s = { id: "1", name: "#1", date: DAY, time: "", paid: 1, total: 1, status: "PAID", cancelled: false, shipped: false, items: "x" }
  const day = [{ store: WF, date: DAY, eur: 0, from: "none", orders: 1 }]
  assert.equal(D.cogsRows(day, [], { [WF]: [s] }, rates)[0].from, "No cost from the supplier yet, counted at €0")
  assert.equal(D.cogsRows(day, [], { [WF]: [s] }, rates, () => true)[0].from, "Cost couldn't be read just now, counted at €0")
})

test("a store whose orders weren't read says nothing about orders without a cost; a saved day is one line", () => {
  const days = [{ store: LU, date: DAY, eur: 25.5, from: "saved", orders: 3 }]
  assert.deepEqual(D.cogsRows(days, [], {}, rates).map((r) => [r.eur, r.what, r.from]), [[25.5, "3 orders", "Saved cost of the day"]])
  assert.deepEqual(D.cogsRows([{ ...days[0], from: "none", eur: 0 }], [], { [LU]: undefined }, rates), [])
})

test("the refunds are the ones the P&L counted, with who made them, the note and our own reason", async () => {
  const saved = [
    { id: 1, date: DAY, store: WF, order_id: "13639002290001", amount: 64.95, reason: "Shopify refund 901", source: "shopify", status: "pending" },
    { id: 2, date: DAY, store: WF, order_id: "13639002290001", amount: 38.47, reason: "Shopify refund 902", source: "shopify", status: "pending" },
    { id: 3, date: DAY, store: WF, order_id: "13639002290002", amount: 59.95, reason: "Shopify refund 903", source: "shopify", status: "refunded" },
  ]
  db({ refunds: saved, cs_refunds: [{ id: 1, store: WF, shopify_order_id: "13639002290002", reason: "changed_mind" }] })
  const at = `${DAY}T13:45:10Z`
  const li = { quantity: 1, lineItem: { title: "Coat", variantTitle: "M" } }
  shop.refunds = [
    { legacyResourceId: "13639002290001", name: "#1196", createdAt: `${DAY}T12:00:00Z`, refunds: [{ legacyResourceId: "901", createdAt: at, note: "Ethoca Alert", refundLineItems: { nodes: [li] } }, { legacyResourceId: "902", createdAt: at, note: null, refundLineItems: { nodes: [] } }] },
    { legacyResourceId: "13639002290002", name: "#1014", createdAt: "2026-11-20T12:00:00Z", refunds: [{ legacyResourceId: "903", createdAt: at, note: null, refundLineItems: { nodes: [li] } }] },
  ]
  const ev = (createdAt, message, x) => ({ createdAt, message, appTitle: null, attributeToApp: false, attributeToUser: false, ...x })
  shop.events = [
    { legacyResourceId: "13639002290001", events: { nodes: [ev(`${DAY}T13:45:12Z`, "Disputifier refunded €64.95", { appTitle: "Disputifier", attributeToApp: true }), ev(`${DAY}T13:45:12Z`, "Order email sent", { appTitle: "Klaviyo", attributeToApp: true })] } },
    { legacyResourceId: "13639002290002", events: { nodes: [ev(`${DAY}T13:45:11Z`, "Someone refunded €59.95", { attributeToUser: true, appTitle: "Shopify Web" })] } },
  ]
  const { refunds, note } = await refundLines(WF, DAY, DAY)
  assert.equal(note, null)
  const rows = D.refundRows(saved, new Map(refunds.map((r) => [r.refund_id, r])), rates)
  near(D.sumEur(rows), 64.95 + 38.47 + 59.95)
  const by = Object.fromEntries(rows.map((r) => [r.key.split("|")[1], r]))
  assert.deepEqual([by[901].name, by[901].from, by[901].what], ["#1196", "Disputifier, refund still pending", '1× Coat (M) · note "Ethoca Alert"'])
  assert.equal(by[902].what, "An amount, no product picked")
  assert.equal(by[903].from, "By hand in Shopify")
  assert.match(by[903].what, /our log: .+ · order of 20 Nov/)
  // The timeline can't be read: the refunds still show, and that is said
  shop.eventsDown = true
  const again = await refundLines(WF, DAY, DAY)
  shop.eventsDown = false
  assert.equal(again.refunds.length, 3)
  assert.equal(again.refunds[0].by, null)
  assert.match(again.note, /Who made a refund couldn't be read/)
  // Before the details are in, the amounts already are
  near(D.sumEur(D.refundRows(saved, new Map(), rates)), 163.37)
})

test("who made a refund is only said when the timeline agrees", () => {
  const e = (createdAt, message, appTitle, attributeToApp = true) => ({ createdAt, message, appTitle, attributeToApp, attributeToUser: false })
  assert.equal(refundMadeBy("2026-12-23T08:45:00Z", [e("2026-12-23T08:45:05Z", "x refunded", "Disputifier"), e("2026-12-23T08:45:06Z", "y refunded", "Other app")]), null)
  assert.equal(refundMadeBy("2026-12-23T08:45:00Z", [e("2026-12-23T09:45:05Z", "x refunded", "Disputifier")]), null)
  assert.equal(refundMadeBy("2026-12-23T08:45:00Z", []), null)
})

test("every worked out number is made of the parts it shows", () => {
  const t = { revenue: 434.21, orders: 10, spend: 343.4, cogs: 100.12, refunds: 242.48, txnFee: 16.5, mbFee: 11.01, sessions: 820, cvrOrders: 9 }
  t.profit = t.revenue - t.refunds - t.spend - t.cogs - t.txnFee - t.mbFee
  const num = (v) => Number(v.replace(/[€,x%]/g, "").replace("−", "-"))
  const end = (k, be = null) => D.partsOf(k, t, be).find((p) => p.result)
  const p = D.partsOf("profit", t, null)
  near(p.filter((x) => !x.result).reduce((a, x) => a + (x.sign === "−" ? -1 : 1) * num(x.value), 0), num(end("profit").value))
  assert.ok(p.filter((x) => !x.result).every((x) => x.open)) // each part opens its own rows
  assert.equal(end("roas").value, `${real.roasOf(t.revenue, t.spend).toFixed(2)}x`) // sales ÷ spend, refunds never off it
  assert.equal(end("aov").value, "€43.42")
  assert.equal(end("cvr").value, "1.10%")
  assert.equal(end("cogs_pct").value, "23.1%")
  assert.equal(D.partsOf("be", { ...t, revenue: 0 }, null)[0].value, "—")
  const fees = D.feeParts([{ store: WF, revenue: 200, txnFee: 12, mbFee: 5, txnRate: 0.06, mbBase: [{ rate: 0, spend: 40 }, { rate: 0.1, spend: 50 }] }])
  assert.deepEqual(fees.map((x) => [x.label, x.value, x.note]), [["transaction fee", "€12.00", "6% of €200.00 revenue"], ["media buyer fee", "€5.00", "10% of €50.00 ad spend"], ["Fees", "€17.00", undefined]])
  const ads = D.adParts([{ store: WF, channel: "Google", spend: 110.4, clicks: 200, impressions: 9000 }], 108.2)
  assert.match(ads[0].note, /the store table has €108\.20/)
  assert.deepEqual(ads.filter((x) => x.result).map((x) => x.value), ["2.22%", "€0.55"])
})

test("no ECB rate read is said with the amount", () => {
  const [r] = D.savedDayRows([{ store: CC, date: DAY, revenue: 10, orders: 1 }], { dates: [], byDate: {}, fallback: true })
  assert.match(r.rate, /backup rate/)
})
