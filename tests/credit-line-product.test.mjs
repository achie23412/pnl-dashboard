// Every line on the "Supplier credits" message names its product (owner, 22 Dec 2026: ShipGoods asked "Which product is it
// that isn't consistent?" about "#120510 (Lumé): Not as described, customer refunded"). Real files; the database and
// Shopify are fake, nothing is posted.
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"
import { oneClaimPerOrder, productList, refundedLines } from "../src/lib/case-rules.ts"

const none = async () => null
const WF = "Walsh & Farley"
fake("@/lib/coach-report", { slackApi: async () => ({}), slackPaused: async () => true, setSlackPaused: none, postText: none })
fake("@/lib/slack-channels", { channelId: async () => "C1", channelName: () => "c", supplierForOrder: () => "usadrop" })
const shop = { order: null, down: false, reads: 0 }
fake("@/lib/gmc-health", { shopify: async (_s, path) => { shop.reads++; if (shop.down) throw new Error("Shopify 503"); return { orders: path.includes("name=") && shop.order ? [shop.order] : shop.cancelled && path.includes("status=cancelled") ? [shop.cancelled] : [] } }, shopifyGql: none })
fake("@/lib/usadrop-switch", { loadUsadropSwitch: async () => ({}), isUsadropOrderNo: () => true, isUsadropOrder: () => true, hasSwitched: () => true, clearUsadropSwitchCache: none })
const from = { over: [], billed: [], invoices: [] }
fake("@/lib/usadrop-agreed", { findAboveAgreed: async () => from.over, titleKey: (t) => t })
fake("@/lib/usadrop-invoice-prices", { billedWithQuotes: async () => from.billed })
fake("@/lib/usadrop-invoices", { readInvoiceCredits: async () => [], readInvoiceOrders: async () => ({ orders: from.invoices }) })
fake("@/lib/usadrop-order-quotes", { loadOrderQuotes: async () => new Map() })
fake("@/lib/usadrop-prices", { loadUsadropPrices: async () => ({ rows: [], map: new Map() }) })
fake("@/lib/usadrop-quote-sheet", { QUOTE_SHEET_ID: "x" })
fake("@/lib/address-slack", { shopifyAddressErrors: none })
fake("@/lib/dispute-comms", { addressCaseComms: none })
fake("@/lib/supplier-cancels", { markSupplierCancelled: none })
for (const [name, names] of Object.entries({ "seventeen-track": ["carrierTracks", "has17track"], "usadrop-cogs": ["usadropOrderCosts", "fetchUsadropQuotes", "usadropQuoteForHandle"] })) fake(`@/lib/${name}`, Object.fromEntries(names.map((n) => [n, none])))
const sg = { bills: [], down: false }
fake("@/lib/shipgoods", { fetchOrderCostItems: async () => { if (sg.down) throw new Error("HTTP 429"); return sg.bills }, mapStoreName: (s) => s })
const supplier = { invoices: [] }
globalThis.fetch = async () => Response.json(supplier)
const { syncCreditCases } = await import("../src/lib/case-sources.ts")

const NOW = new Date().toISOString()
const refund = (item, x = {}) => ({ id: 7, kind: "bad_item", key: "LUMEGLASSES|120510", supplier: "shipgoods", store: "LUMEGLASSES", order_number: "120510", product: null, title: "Order #120510 (Lumé) — Not as described", fields: [{ k: "Item", v: item }], status: "resolved", channel: null, ts: null, data: { credit: true }, history: [], reminders: 0, opened_at: NOW, updated_at: NOW, closed_at: NOW, ...x })
const pair = { title: "Chromen", variant_title: "black/silver - LOW STOCK", quantity: 1 }
const run = async (cases = []) => {
  const db = fakeDb({ slack_cases: cases, sync_status: [], cs_product_flags: [], todos: [] })
  const { errors } = await syncCreditCases("http://x", {})
  const lines = db.tables.slack_cases.filter((c) => c.kind === "credits").flatMap((c) => c.data.items.map((i) => i.text))
  return { errors, lines, db }
}

test("a refund line names the product, also when the refund log has none (cashback)", async () => {
  shop.order = { id: 1, name: "#120510", line_items: [pair, pair, { title: "Shipping Protection", quantity: 1 }] }
  for (const item of ["-", "Chromen (black/silver - LOW STOCK)"]) {
    const { lines, errors } = await run([refund(item)])
    assert.deepEqual([lines, errors], [["#120510 (Lumé), Chromen black/silver ×2: Not as described, customer refunded. Credit what you billed for this order"], []])
  }
})

test("only the refunded product of an order with more products", async () => {
  shop.order = { id: 1, name: "#120510", line_items: [pair, { title: "Flare", variant_title: "Red", quantity: 1 }] }
  assert.match((await run([refund("Flare (Red)")])).lines[0], /^#120510 \(Lumé\), Flare Red: /)
  assert.match((await run([refund("-")])).lines[0], /^#120510 \(Lumé\), Chromen black\/silver \+ Flare Red: /)
})

test("Shopify can't be read: the line waits for the next run; the order isn't there: it goes with what the log says", async () => {
  shop.down = true
  const { lines, errors } = await run([refund("-")])
  assert.deepEqual(lines, [])
  assert.match(errors.join(), /#120510 \(Lumé\): products not read, on the credits message next run \(Shopify 503\)/)
  shop.down = false
  shop.order = null
  assert.match((await run([refund("-")])).lines[0], /^#120510 \(Lumé\): Not as described/)
  assert.match((await run([refund("Flare (Red)")])).lines[0], /^#120510 \(Lumé\), Flare \(Red\): Not as described/)
})

test("a refund that is on a credits message already is not posted again, and its order isn't read", async () => {
  shop.reads = 0
  const old = { ...refund("-", { id: 9, kind: "credits", key: "shipgoods|2026-W50", order_number: null, store: null, closed_at: NOW }), data: { items: [{ key: "refund:7", text: "#120510 (Lumé): Not as described, customer refunded.", amount: null, paid: true }] } }
  const { lines } = await run([refund("-"), old])
  assert.deepEqual([lines, shop.reads], [["#120510 (Lumé): Not as described, customer refunded."], 0])
})

test("cancelled, above the order's quote and above quote without a single product over it: all name the product", async () => {
  const at = "2026-12-20"
  from.over = [{ key: "slack:quote:billed:x:1201", kind: "over_quote", store: WF, title: "", order: "#1201", charged: 20, agreed: 15, date: at, lines: [{ title: "Wool Coat – Long", variant: "M", qty: 1 }] }]
  from.billed = [{ store: WF, order_key: "1202", order_name: "#1202", paid_date: at, lines: [{ title: "Knit Set", qty: 2, unit_usd: 10.3, quote_usd: 10, status: "ok" }] }]
  from.invoices = [{ store: WF, order_key: "1203", order_name: "#1203", paid_date: at, billed_usd: 12, file: "inv.xlsx", lines: [{ title: "Suede Loafer", qty: 1, unit_usd: 12 }] }]
  shop.cancelled = { id: 3, name: "#1203", cancelled_at: `${at}T10:00:00Z`, fulfillments: [] }
  const { lines } = await run()
  assert.ok(lines.some((l) => l.startsWith("#1201 (Walsh & Farley), Wool Coat M: billed $20.00")), lines.join("\n"))
  assert.ok(lines.some((l) => l.startsWith("#1202 (Walsh & Farley, 20 Dec), Knit Set ×2: billed $20.60")), lines.join("\n"))
  assert.ok(lines.some((l) => l.startsWith("#1203 (Walsh & Farley), Suede Loafer: cancelled on 20 Dec")), lines.join("\n"))
})

test("the product text: the same item counted once, no shop words, at most five", () => {
  assert.equal(productList([{ title: "Chromen", variant: "Default Title", qty: 1 }, { title: "Chromen", variant: null, qty: 2 }]), "Chromen ×3")
  assert.equal(productList([]), "")
  assert.equal(productList("abcdefg".split("").map((title) => ({ title }))), "a + b + c + d + e and 2 more")
  assert.deepEqual(refundedLines([{ title: "Coat" }, { title: "Hat" }], "Scarf (Red)").length, 2) // not on the order: the whole order
})

test("a refunded order the supplier cancelled, also when it had shipped: asked back once, for exactly what was billed", async () => {
  Object.assign(from, { over: [], billed: [], invoices: [] }); shop.cancelled = null; shop.order = null
  const c = (n, x = {}) => ({ id: n, kind: "change", key: `${WF}|${n}|stop`, supplier: "usadrop", store: WF, order_number: String(n), title: `Order #${n} (${WF}) — Cancel`, fields: [], status: "resolved", history: [], opened_at: NOW, updated_at: NOW, closed_at: NOW, data: { refunded: true, cog: true, credit: true }, ...x })
  const bill = (n) => ({ store: WF, order_key: String(n), order_name: `#${n}`, billed_usd: 21.4, file: "usadrop.xlsx", order_date: "2026-12-14", uploaded_at: NOW, lines: [{ title: "Test Trousers", qty: 1, unit_usd: 21.4 }] })
  from.invoices = [bill(1195), bill(1197)]
  // 1196 isn't on an invoice yet, 1197 wasn't agreed
  const cases = [c(1195), c(1196), c(1197, { status: "waiting_keano", closed_at: null, data: { refunded: true, cog: true } })]
  const { lines, errors, db } = await run([...cases])
  assert.deepEqual(errors, [])
  assert.deepEqual(lines, ["#1195 (Walsh & Farley), Test Trousers: cancelled, customer refunded, but billed $21.40 on usadrop.xlsx. Please credit the full $21.40"])
  const again = await run([...cases, ...db.tables.slack_cases.filter((x) => x.kind === "credits")])
  assert.equal(again.lines.length, 1)
  // ShipGoods: their own bill for the order, like every refund line
  shop.order = { id: 1, name: "#120510", line_items: [pair] }
  const lume = () => run([c(120510, { supplier: "shipgoods", store: "LUMEGLASSES", title: "Order #120510 (Lumé) — Cancel" })])
  const row = (amount) => ({ store_name: "LUMEGLASSES", order_id_in_shop: "120510", amount })
  sg.bills = [row(-14.2), { ...row(-9), order_id_in_shop: "120511" }]
  assert.deepEqual((await lume()).lines, ["#120510 (Lumé), Chromen black/silver: cancelled, customer refunded. Credit what you billed for this order"])
  // Never billed, or already given back ("we did not charge for it", 24 Dec 2026): nothing to ask. Bills not readable: said, and asked again next run
  sg.bills = []; assert.deepEqual((await lume()).lines, [])
  sg.bills = [row(-14.2), row(14.2)]; assert.deepEqual((await lume()).lines, [])
  sg.down = true; const down = await lume(); sg.down = false
  assert.deepEqual([down.lines, down.errors], [[], ["ShipGoods bills of cancelled orders: HTTP 429"]])
})

test("one order = its whole cost asked back once: the cancel wins, and an earlier message counts", () => {
  const i = (key, order) => ({ key, order })
  const keys = (items, already = []) => oneClaimPerOrder(items, new Set(already)).map((x) => x.key)
  assert.deepEqual(keys([i("refund:1", "W|1"), i("cancel:W:1", "W|1"), i("refund:2", "W|2"), i("refund:3", "W|2"), i("usd-over:W:1"), i("over:9")]), ["cancel:W:1", "refund:2", "usd-over:W:1", "over:9"])
  assert.deepEqual(keys([i("cancel:W:1", "W|1"), i("refund:4", "W|4")], ["W|1"]), ["refund:4"])
})

test("a refund line that already went out blocks the cancel line of the same order, also from before lines named their order", async () => {
  const cog = { id: 50, kind: "change", key: `${WF}|1195|stop`, supplier: "usadrop", store: WF, order_number: "1195", title: "Order #1195", fields: [], data: { cog: true, credit: true }, history: [], status: "resolved", closed_at: NOW, updated_at: NOW, opened_at: NOW }
  const fault = { ...cog, id: 7, kind: "stuck", key: `${WF}|1195`, title: "Order #1195 (Walsh & Farley) — Never received", data: { credit: true } }
  const old = { id: 99, kind: "credits", key: "usadrop|2026-W50", supplier: "usadrop", title: "x", fields: [], history: [], status: "waiting_supplier", closed_at: null, updated_at: NOW, opened_at: NOW, data: { items: [{ key: "refund:7", text: "earlier", amount: null, paid: true }] } }
  from.invoices = [{ store: WF, order_key: "1195", order_name: "#1195", billed_usd: 21.4, paid_date: "2026-12-20", order_date: "2026-12-18", lines: [], file: "inv.xlsx" }]
  shop.order = { name: "#1195", line_items: [] }
  assert.deepEqual((await run([cog, fault, old])).lines, ["earlier"])
  const both = await run([cog, fault])
  assert.equal(both.lines.length, 1)
  assert.match(both.lines[0], /billed \$21\.40/)
  from.invoices = []; shop.order = null
})
