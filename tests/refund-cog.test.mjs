// The COG of every refunded order is asked back (owner, 24 Dec 2026: "this should be COG need to be recovered. Add all
// refunds, sent a message in Slack about it that we need COG refunded also"). Real files; Shopify, the suppliers' bills,
// Slack and the database are fake, nothing is posted. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const none = async () => null, list = async () => []
const WF = "Walsh & Farley", SA = "Susan & Allen", L = "LUMEGLASSES"
const DAY = 86400_000
const ago = (n) => new Date(Date.now() - n * DAY).toISOString()
fake("@/lib/coach-report", { slackApi: async () => ({}), slackPaused: async () => true, setSlackPaused: none, postText: none })
fake("@/lib/slack-channels", { channelId: async () => "C1", channelName: () => "c", supplierForOrder: () => "usadrop" })
const shop = { orders: {}, down: null, cancelled: [], read: 0 }
fake("@/lib/gmc-health", { shopify: async (_s, path) => ({ orders: path.includes("status=cancelled") ? shop.cancelled : [] }), shopifyGql: async (s, q, v) => { shop.read += v.ids.length; if (shop.down === s) throw new Error("HTTP 503"); return { nodes: v.ids.map((id) => (/events\(/.test(q) ? null : shop.orders[id.split("/").pop()] || null)) } } })
fake("@/lib/usadrop-agreed", { findAboveAgreed: list, titleKey: (t) => t })
fake("@/lib/usadrop-invoice-prices", { billedWithQuotes: list })
const ud = { invoices: [], down: false }
fake("@/lib/usadrop-invoices", { readInvoiceCredits: list, readInvoiceOrders: async () => { if (ud.down) throw new Error("timeout"); return { orders: ud.invoices } } })
fake("@/lib/usadrop-order-quotes", { loadOrderQuotes: async () => new Map() })
fake("@/lib/usadrop-prices", { loadUsadropPrices: async () => ({ rows: [], map: new Map() }) })
fake("@/lib/usadrop-quote-sheet", { QUOTE_SHEET_ID: "x" })
fake("@/lib/address-slack", { shopifyAddressErrors: none })
fake("@/lib/dispute-comms", { addressCaseComms: none })
fake("@/lib/seventeen-track", { carrierTracks: async () => ({ tracks: new Map(), errors: [], registered: 0 }), has17track: () => true })
fake("@/lib/usadrop-cogs", { usadropOrderCosts: none, fetchUsadropQuotes: none, usadropQuoteForHandle: none })
const sg = { bills: [], down: false, from: [] }
fake("@/lib/shipgoods", { fetchOrderCostItems: async (from) => { sg.from.push(from); if (sg.down) throw new Error("HTTP 429"); return sg.bills }, mapStoreName: (s) => s })
const supplier = { invoices: [] }
globalThis.fetch = async () => Response.json(supplier)
const { syncCreditCases } = await import("../src/lib/case-sources.ts")
const { cancelRefunded, autoCancelRefunded, refundsToCancel } = await import("../src/lib/refund-cancel.ts")
const { cogLookup } = await import("../src/lib/refund-cog.ts")
const { billOf, cogClaim, cogInfo, cogLine, refundPart } = await import("../src/lib/refund-cancel-rules.ts")
const { oneClaimPerOrder } = await import("../src/lib/case-rules.ts")
const { clearUsadropSwitchCache } = await import("../src/lib/usadrop-switch.ts")
const { loadSupplierCancels } = await import("../src/lib/supplier-cancels.ts")

const eur = (n) => ({ shopMoney: { amount: String(n), currencyCode: "EUR" } })
const line = (title, quantity = 1, currentQuantity = quantity) => ({ title, variantTitle: "M", quantity, currentQuantity })
// Refunded in full 10 days ago and delivered, unless x says otherwise
const order = (id, name, x = {}) => ({
  legacyResourceId: String(id), name, test: false, createdAt: ago(30), displayFulfillmentStatus: "FULFILLED", totalPriceSet: eur(80), totalRefundedSet: eur(80), refunds: [],
  transactions: [{ kind: "REFUND", status: "SUCCESS", createdAt: ago(10), amountSet: eur(80) }], lineItems: { nodes: [line("Test Coat")] },
  fulfillments: [{ status: "SUCCESS", displayStatus: "DELIVERED", deliveredAt: ago(12), trackingInfo: [{ number: `T${id}` }] }], ...x,
})
const moving = (n) => ({ fulfillments: [{ status: "SUCCESS", displayStatus: "IN_TRANSIT", deliveredAt: null, trackingInfo: [{ number: n }] }] })
const part = (nodes, n = 30) => ({ totalRefundedSet: eur(n), transactions: [{ kind: "REFUND", status: "SUCCESS", createdAt: ago(10), amountSet: eur(n) }], lineItems: { nodes } })
const row = (order_id, store, x = {}) => ({ id: Number(order_id), source: "shopify", store, order_id: String(order_id), amount: 80, date: ago(10).slice(0, 10), ...x })
let n = 0
const bill = (order_id, amount, items = [["Test Coat", 1, -amount]]) => ({ id: ++n, order_id: String(order_id), amount, bill_date: "2026-12-02", items: amount < 0 ? items.map(([title, quantity, product_cost]) => ({ title, quantity, product_cost })) : [] })
const invoice = (store, no, usd, lines = [{ title: "Test Coat", qty: 1, unit_usd: usd }]) => ({ store, order_key: String(no), order_name: `#${no}`, billed_usd: usd, file: "invoice-7.xlsx", order_date: "2026-12-10", paid_date: "2026-12-14", uploaded_at: ago(9), lines })
const own = (id, store, no, x = {}) => ({ id, kind: "change", key: `${store}|${no}|stop`, supplier: "shipgoods", store, order_number: String(no), title: `Order #${no} — Cancel`, status: "waiting_supplier", fields: [{ k: "Request", v: "Cancel this order and refund the COG" }, { k: "Supplier confirmed", v: "-" }], data: { cog: true, refunded: true }, history: [], ts: null, opened_at: ago(2), updated_at: ago(2), closed_at: null, ...x })

let db
const start = async (tables = {}) => {
  clearUsadropSwitchCache()
  Object.assign(shop, { orders: {}, down: null, cancelled: [], read: 0 }); Object.assign(ud, { invoices: [], down: false }); Object.assign(sg, { bills: [], down: false, from: [] }); supplier.invoices = []
  db = fakeDb({ store_settings: [{ store: WF, usadrop_from_order: "#1133", usadrop_from_date: "2026-12-01" }, { store: SA, usadrop_from_order: "#51037", usadrop_from_date: "2026-12-01" }], refunds: [], cs_refunds: [], slack_cases: [], sync_status: [], cs_product_flags: [], todos: [], ...tables })
  let id = 5000
  db.defaults = { slack_cases: () => ({ id: ++id, data: {}, fields: [], history: [] }) }
  await loadSupplierCancels(true)
  return db
}
const credits = () => db.tables.slack_cases.filter((c) => c.kind === "credits")
const lines = () => credits().flatMap((c) => c.data.items.map((i) => i.text))
const run = async () => (await syncCreditCases("http://x", {})).errors
const states = () => Object.fromEntries(Object.values(db.tables.sync_status.find((r) => r.key === "refund-cog").result.orders).map((x) => [x.order, x.s]))
const kase = (id) => db.tables.slack_cases.find((c) => c.id === id)

test("every refund: delivered, one product, only money back, paid back, never billed", async () => {
  await start({ refunds: [row(1, L), row(2, WF), row(3, L), row(4, WF), row(5, WF), row(6, SA), row(7, L)] })
  shop.orders = {
    1: order(1, "#120298"), 2: order(2, "#1047", { ...moving("T2"), ...part([line("Knit A"), line("Knit B", 1, 0), line("Knit C")]) }), 3: order(3, "#120022", part([line("Test Coat")], 24)),
    4: order(4, "#1016"), 5: order(5, "#1009"), 6: order(6, "#51091", moving("T6")), 7: order(7, "#119738", { totalRefundedSet: eur(75), lineItems: { nodes: [line("Test Coat", 1, 0)] } }),
  }
  sg.bills = [bill(1, -18.38), bill(2, -64.62, [["Knit A", 1, 28], ["Knit B", 1, 20.31], ["Knit C", 1, 20.31]]), bill(3, -9), bill(4, -70), bill(4, 70), bill(7, -30.32)]
  ud.invoices = [invoice(SA, 51091, 17.5)]
  assert.deepEqual(await run(), [])
  assert.deepEqual(lines().sort(), [
    "#1047 (Walsh & Farley), Knit B M: the customer is already refunded for this, we need the COG refunded: $18.31 (billed 2 Dec)",
    "#119738 (Lumé), Test Coat M: the customer is already refunded, we need the COG refunded: $30.32 (billed 2 Dec)",
    "#120298 (Lumé), Test Coat M: the customer is already refunded, we need the COG refunded: $18.38 (billed 2 Dec)",
    "#51091 (Susan & Allen), Test Coat M: the customer is already refunded, we need the COG refunded: $17.50 (invoice-7.xlsx)",
  ])
  assert.deepEqual(states(), { "#120298": "claim", "#1047": "claim", "#120022": "kept", "#1016": "back", "#1009": "unbilled", "#51091": "claim", "#119738": "claim" })
  assert.deepEqual(credits().map((c) => [c.supplier, c.fields.find((f) => f.k === "COG to refund").v, c.fields.find((f) => f.k === "Paid too much").v]).sort(),
    [["shipgoods", "$67.01 for 3 orders, the customers are already refunded", "-"], ["usadrop", "$17.50 for 1 order, the customer is already refunded", "-"]])
  // Bills are read from the day of the oldest order, and nothing is asked twice
  assert.equal(sg.from[0], ago(30).slice(0, 10))
  shop.read = 0
  assert.deepEqual([await run(), lines().length, shop.read], [[], 4, 1]) // only the one that isn't billed yet is looked at again
  // On a credits message = not a to-do "cancel it at the supplier" anymore
  assert.deepEqual((await refundsToCancel([{ store: WF, order_id: "2" }, { store: SA, order_id: "6" }])).orders, [])
})

test("paid back or not billed: no \"supplier's fault\" line either; cancelled before it shipped: not here while its own message waits", async () => {
  const fault = (id, no) => own(id, WF, no, { kind: "stuck", key: `s${no}`, title: `Order #${no} (Walsh & Farley) — Never received`, data: { credit: true }, status: "resolved", closed_at: ago(1) })
  await start({ refunds: [row(16, WF), row(17, WF), row(18, SA)], slack_cases: [fault(1, 1116), fault(2, 1117), own(3, SA, 51118, { supplier: "usadrop" })] })
  shop.orders = { 16: order(16, "#1116"), 17: order(17, "#1117"), 18: order(18, "#51118", { fulfillments: [], displayFulfillmentStatus: "UNFULFILLED" }) }
  shop.cancelled = [{ id: 18, name: "#51118", cancelled_at: ago(3), fulfillments: [] }]
  sg.bills = [bill(16, -14), bill(16, 14)]; ud.invoices = [invoice(SA, 51118, 12)]
  assert.deepEqual([await run(), lines()], [[], []])
  // Not known what was asked = the cancelled order waits too
  db.tables.slack_cases = []
  db.fail = (t) => (t === "refunds" ? "timeout" : null); await run()
  assert.deepEqual(lines(), [])
  db.fail = () => null; await run()
  assert.deepEqual(lines().map((l) => l.slice(0, 6)), ["#51118"])
})

test("one message per order: waiting on its own message = not here; a no = your call; can't be stopped = here, and that message closes", async () => {
  await start({
    refunds: [11, 12, 13, 14, 15].map((i) => row(i, WF)),
    slack_cases: [own(1, WF, 1111), own(2, WF, 1112, { status: "waiting_keano", fields: [{ k: "Supplier confirmed", v: "No COG refund" }] }), own(3, WF, 1113, { status: "waiting_keano", fields: [{ k: "Supplier confirmed", v: "No: can't be stopped" }] }),
      own(4, WF, 1114, { status: "resolved", closed_at: ago(1), fields: [{ k: "Supplier confirmed", v: "Yes" }] }), own(5, WF, 1115, { status: "resolved", closed_at: ago(4), fields: [{ k: "Supplier confirmed", v: "Yes" }] })],
  })
  for (const i of [11, 12, 13, 14, 15]) { shop.orders[i] = order(i, `#11${i}`, moving(`T${i}`)); sg.bills.push(bill(i, -20 - i)) }
  assert.deepEqual(await run(), [])
  assert.deepEqual(lines().map((l) => l.slice(0, 5)), ["#1113", "#1115"]) // agreed yesterday: their bill gets 3 days to show it
  assert.deepEqual(states(), { "#1111": "asked", "#1112": "refused", "#1113": "claim", "#1114": "asked", "#1115": "claim" })
  assert.deepEqual([kase(1).status, kase(2).status, kase(3).status], ["waiting_supplier", "waiting_keano", "resolved"])
  assert.match(kase(3).data.note, /^COG asked back on Supplier credits, week \d\d$/)
  // Their bill shows it: the open question closes by itself
  sg.bills.push(bill(11, 31))
  await run()
  assert.deepEqual([kase(1).status, kase(1).data.note], ["resolved", "COG refunded: $31.00, seen on the bill"])
})

test("a refund of today that can still be stopped gets its own message, not a line here; delivered goes on the line at once", async () => {
  await start({ refunds: [row(21, SA), row(22, SA)] })
  const now = [{ kind: "REFUND", status: "SUCCESS", createdAt: ago(0.1), amountSet: eur(80) }]
  shop.orders = { 21: order(21, "#51121", { ...moving("T21"), transactions: now }), 22: order(22, "#51122", { transactions: now }) }
  ud.invoices = [invoice(SA, 51121, 15), invoice(SA, 51122, 16)]
  assert.deepEqual(await run(), [])
  assert.deepEqual(lines().map((l) => l.slice(0, 6)), ["#51122"])
})

test("something can't be read = said, asked next run, never 'nothing to ask' and never twice", async () => {
  const again = async (break_, says) => {
    await start({ refunds: [row(31, WF)], slack_cases: [] })
    shop.orders = { 31: order(31, "#1031") }; sg.bills = [bill(31, -12)]
    break_()
    assert.match((await run()).join(), says)
    assert.deepEqual(lines(), [])
    Object.assign(shop, { down: null }); Object.assign(sg, { down: false }); Object.assign(ud, { down: false }); db.fail = () => null
    await run()
    assert.deepEqual(lines().map((l) => l.slice(0, 5)), ["#1031"])
  }
  await again(() => { shop.down = WF }, /Walsh & Farley: Shopify didn't answer/)
  await again(() => { sg.down = true }, /ShipGoods bills of refunded orders: HTTP 429/)
  await again(() => { ud.down = true }, /USAdrop invoices of refunded orders: timeout/)
  await again(() => { db.fail = (t) => (t === "refunds" ? "timeout" : null) }, /COG of refunded orders: .*timeout/)
  await again(() => { db.fail = (t) => (t === "cs_refunds" ? "timeout" : null) }, /COG of refunded orders: .*timeout/)
  // Meanwhile the "supplier's fault" line of that order waits too: it would go out without the exact amount
  await start({ refunds: [row(31, WF)], slack_cases: [own(7, WF, 1031, { kind: "stuck", key: "s", title: "Order #1031 (Walsh & Farley) — Never received", data: { credit: true } })] })
  shop.orders = { 31: order(31, "#1031") }; sg.bills = [bill(31, -12)]; shop.down = WF
  await run(); assert.deepEqual(lines(), [])
  shop.down = null
  await run(); assert.match(lines().join(), /^#1031 \(Walsh & Farley\), Test Coat M: .* \$12\.00 \(billed 2 Dec\)$/)
})

test("what was already asked back for the order (billed too much) is taken off, at both suppliers", async () => {
  const old = (id, supplier, items) => ({ id, kind: "credits", key: `${supplier}|2026-W40`, supplier, title: "x", fields: [], history: [], status: "waiting_supplier", closed_at: null, opened_at: ago(12), updated_at: ago(12), data: { items } })
  await start({ refunds: [row(41, SA), row(42, WF)] })
  shop.orders = { 41: order(41, "#51141"), 42: order(42, "#1042") }
  ud.invoices = [invoice(SA, 51141, 30)]; sg.bills = [bill(42, -25)]
  db.tables.slack_cases.push(old(1, "usadrop", [{ key: `usd-over:${SA}:51141`, text: "x", amount: 4.5, paid: true }]), old(2, "shipgoods", [{ key: `over:${sg.bills[0].id}`, text: "x", amount: 3, paid: true }]))
  await run()
  assert.deepEqual(lines().filter((l) => l !== "x").map((l) => l.replace(/^.*COG refunded: /, "")).sort(), [
    "$25.00 (billed 2 Dec). $3.00 of it was already asked back on an earlier message, so please credit the other $22.00",
    "$30.00 (invoice-7.xlsx). $4.50 of it was already asked back on an earlier message, so please credit the other $25.50",
  ])
})

test("a refund that is only in the refund log is asked too; rejected ones and a stopped store aren't", async () => {
  const log = (id, x = {}) => ({ id, store: L, shopify_order_id: String(id), amount: 80, refund_date: "2026-10-09", approval_status: "approved", ...x })
  await start({ cs_refunds: [log(51), log(52, { approval_status: "rejected" })], refunds: [row(53, "Blinky")] })
  for (const i of [51, 52, 53]) { shop.orders[i] = order(i, `#1192${i}`); sg.bills.push(bill(i, -12.68)) }
  await run()
  assert.deepEqual(lines().map((l) => l.slice(0, 8)), ["#119251 "])
})

test("their own bill shows the money: the credits message is done, and it doesn't ask again", async () => {
  await start({ refunds: [row(61, WF), row(62, WF)] })
  shop.orders = { 61: order(61, "#1061"), 62: order(62, "#1062") }; sg.bills = [bill(61, -20), bill(62, -10)]
  supplier.invoices = [{ id: 900, date: ago(0).slice(0, 10), order_id_in_shop: "1", discount: 0, items: [] }]
  await run()
  sg.bills.push(bill(61, 20)); await run()
  assert.deepEqual([credits()[0].status, credits()[0].data.credit_check.seen], ["waiting_supplier", 20])
  sg.bills.push(bill(62, 10)); await run()
  assert.deepEqual([credits().length, credits()[0].status, credits()[0].data.note], [1, "resolved", "credit seen on the invoice: $30.00"])
  // A part was paid back before we asked: that doesn't count as an answer
  await start({ refunds: [row(63, WF)] })
  shop.orders = { 63: order(63, "#1063") }; sg.bills = [bill(63, -20), bill(63, 8)]
  supplier.invoices = [{ id: 900, date: ago(0).slice(0, 10), order_id_in_shop: "1", discount: 0, items: [] }]
  await run(); await run()
  assert.deepEqual([credits()[0].data.items[0].amount, credits()[0].status, credits()[0].data.credit_check.seen], [12, "waiting_supplier", 0])
})

test("before its own message goes out: their bills first (#1095 was paid back two days before we asked)", async () => {
  const fresh = { transactions: [{ kind: "REFUND", status: "SUCCESS", createdAt: ago(0), amountSet: eur(80) }] }
  await start({ refunds: [71, 72, 73].map((i) => row(i, WF, { date: ago(0).slice(0, 10) })) })
  shop.orders = { 71: order(71, "#1095", { ...fresh, ...moving("T71") }), 72: order(72, "#1096", { ...fresh, ...moving("T72") }), 73: order(73, "#1097", { ...fresh, fulfillments: [], displayFulfillmentStatus: "UNFULFILLED" }) }
  sg.bills = [bill(71, -20.72), bill(71, 20.72), bill(72, -11), bill(73, -9)]
  const asked = () => db.tables.slack_cases.map((c) => c.order_number).sort()
  // Bills not readable: a parcel on its way waits for the next run, one that can still be stopped doesn't
  sg.down = true
  assert.equal((await autoCancelRefunded()).errors.length, 2)
  assert.deepEqual(asked(), ["1097"])
  sg.down = false
  assert.deepEqual((await autoCancelRefunded()).errors, [])
  assert.deepEqual(asked(), ["1096", "1097"])
  assert.deepEqual((await refundsToCancel([{ store: WF, order_id: "71" }])).orders, []) // no to-do for it
  assert.equal((await cancelRefunded([{ store: WF, order_id: "71" }], "Keano"))[0].case_id, undefined) // the button neither
})

test("one product: exactly what they pay back for it, and no guess", () => {
  const one = (title, qty = 1) => ({ full: false, lines: [{ title, variant: null, qty }] })
  const b = billOf([bill(1, -48.46, [["A", 1, 25.23], ["B", 1, 25.23]])])
  assert.deepEqual(cogClaim(one("A"), b), { state: "claim", amount: 23.23 }) // #1031: what ShipGoods paid back
  assert.deepEqual(cogClaim(one("A"), { ...b, back: 23.23 }), { state: "paid_back" })
  assert.deepEqual(cogClaim(one("Another name"), b), { state: "claim", amount: null })
  assert.deepEqual(cogClaim(one("Free Polo"), billOf([bill(1, -21, [["A", 1, 21], ["Free Polo", 1, 0]])])), { state: "not_billed" })
  assert.deepEqual(cogClaim({ full: true, lines: [] }, { billed: 20, back: 8, lines: [] }), { state: "claim", amount: 12 })
  assert.deepEqual([cogClaim(one("A"), null), cogClaim({ full: true, lines: [] }, { billed: 0, back: 9, lines: [] })], [{ state: "not_billed" }, { state: "paid_back" }])
  assert.equal(refundPart(order(1, "#1", part([line("A")], 10))), null) // money only
  assert.match(cogLine({ order: "#1", store: "W", what: "A", full: false, amount: null, on: "" }), /^#1 \(W\), A: the customer is already refunded for this, we need the COG refunded: what you billed for it$/)
  const keys = (items, already = [], partly = []) => oneClaimPerOrder(items, new Set(already), new Set(partly)).map((x) => x.key)
  const i = (key) => ({ key, order: "W|1" })
  assert.deepEqual([keys([i("refund:1"), i("cogpart:W:1:1")]), keys([i("cogpart:W:1:1")], ["W|1"]), keys([i("refund:1")], [], ["W|1"]), keys([i("cancel:W:1")], [], ["W|1"])], [["cogpart:W:1:1"], [], [], ["cancel:W:1"]])
})

test("the Refunds page: what happens with the COG, in plain words", async () => {
  const st = (s, x = {}) => ({ sig: "", order: "#1", s, at: "", ...x })
  const c = (v, x = {}) => ({ kind: "change", status: "waiting_supplier", closed_at: null, opened_at: "2026-12-24T19:32:00Z", fields: [{ k: "Supplier confirmed", v }], data: { cog: true }, ...x })
  const say = (...a) => { const i = cogInfo(...a); return [i.recover, i.text] }
  assert.deepEqual(say(undefined, c("-")), [true, "asked in Slack on 24 Dec, no answer yet"])
  assert.deepEqual(say(st("claim"), undefined, { week: "52", closed: false }), [true, "asked in Slack, Supplier credits week 52"])
  assert.deepEqual(say(st("back", { back: 20.72 }), c("-")), [false, "COG paid back ($20.72)"])
  assert.deepEqual(say(st("kept"), undefined, { week: "51", closed: false }), [false, "the customer keeps the item, credit asked in Slack (Supplier credits week 51)"])
  assert.deepEqual(say(st("kept")), [false, "the customer keeps the item, no COG to recover"])
  assert.deepEqual(say(st("refused"), c("No COG refund", { status: "waiting_keano" })), [true, "the supplier said no: your decision, on Supplier chats"])
  assert.deepEqual(say(st("unbilled")), [true, "not billed yet, asked in Slack as soon as it is"])
  assert.deepEqual(say(st("unbilled"), c("Yes", { status: "resolved", closed_at: "x" })), [false, "cancelled, never billed"])
  assert.deepEqual(say(undefined), [true, "asked in Slack by itself at the next check"])
  // By Shopify's order id; an order that wasn't checked yet by its number
  await start({ slack_cases: [own(1, SA, 51124)] })
  const look = await cogLookup()
  assert.equal(look(SA, null, "#51124").info.recover, true)
  assert.match(look(SA, "9", "#51124").info.text, /^asked in Slack on /)
})
