// Refunded orders the supplier still has to cancel (owner, 23 Dec 2026). Real files; Shopify, 17TRACK, Slack and the
// database are fake, nothing is posted. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const WF = "Walsh & Farley"
const shop = { orders: {}, timeline: {}, noTimeline: false, down: false, asked: [] }
const carrier = { delivered: [] }
fake("@/lib/gmc-health", { shopifyGql: async (_s, _q, v) => { shop.asked.push(v.ids.length); if (shop.down) throw new Error("HTTP 503"); if (/events\(/.test(_q)) { if (shop.noTimeline) throw new Error("HTTP 503"); return { nodes: v.ids.map((id) => shop.timeline[id.split("/").pop()] || null) } } return { nodes: v.ids.map((id) => shop.orders[id.split("/").pop()] || null) } }, shopify: async () => ({}) })
fake("@/lib/seventeen-track", { carrierTracks: async (ns, register) => { assert.equal(register, false); return { tracks: new Map(ns.filter((n) => carrier.delivered.includes(n)).map((n) => [n, { status: "Delivered" }])), errors: [], registered: 0 } }, has17track: () => true })
const { refundState, cancelFields, refundedReply, isDispute, cogAgreed, refundsToCheck, needsYou } = await import("../src/lib/refund-cancel-rules.ts")
const { refundsToCancel, cancelRefunded, deliveredCancels, autoCancelRefunded } = await import("../src/lib/refund-cancel.ts")
const { applyReplyTo, render } = await import("../src/lib/slack-cases.ts")
const { stopOrder } = await import("../src/lib/slack-lists.ts")
const { clearUsadropSwitchCache } = await import("../src/lib/usadrop-switch.ts")
const { loadSupplierCancels } = await import("../src/lib/supplier-cancels.ts")
const { buildIssueTodos } = await import("../src/lib/issue-todos.ts")
const { groupMustDos } = await import("../src/lib/todo-group.ts")

const eur = (n) => ({ shopMoney: { amount: String(n), currencyCode: "EUR" } })
const parcel = (number, x = {}) => ({ status: "SUCCESS", displayStatus: "IN_TRANSIT", deliveredAt: null, trackingInfo: [{ number }], ...x })
// An order refunded in full by Disputifier: an amount, no product picked, still pending
const order = (id, x = {}) => ({
  legacyResourceId: String(id), name: `#${id}`, test: false, displayFulfillmentStatus: "FULFILLED", totalPriceSet: eur(80), totalRefundedSet: eur(0),
  transactions: [{ kind: "SALE", status: "SUCCESS", createdAt: "2026-12-13T10:00:00Z", amountSet: eur(80) }, { kind: "REFUND", status: "PENDING", createdAt: "2026-12-23T08:45:00Z", amountSet: eur(80) }],
  lineItems: { nodes: [{ title: "Test Trousers", variantTitle: "Green / L", quantity: 1, currentQuantity: 1 }] }, fulfillments: [parcel("UL123456789YQ")], refunds: [{ createdAt: "2026-12-23T08:45:00Z", note: "Ethoca Alert" }], ...x,
})
const refund = (status, n) => ({ kind: "REFUND", status, createdAt: "2026-12-23T08:45:00Z", amountSet: eur(n) })

test("a full refund counts, also while it is pending; a part, a failed one or a test order doesn't", () => {
  const s = refundState(order(1195))
  assert.deepEqual([s.on_the_way, s.to_ship, s.pending, s.amount, s.tracking], [true, false, true, 80, ["UL123456789YQ"]])
  assert.equal(refundState(order(1195, { transactions: [refund("PENDING", 30)] })), null)
  assert.equal(refundState(order(1195, { transactions: [refund("FAILURE", 80)] })), null)
  assert.equal(refundState(order(1195, { test: true })), null)
  assert.equal(refundState(order(1195, { transactions: [refund("SUCCESS", 80)], totalRefundedSet: eur(80) })).pending, false)
  // Two payments (an upsell) = two refunds that add up
  assert.equal(refundState(order(1196, { transactions: [refund("PENDING", 50), refund("PENDING", 30)] })).amount, 80)
  // Every product given back, only the shipping kept
  assert.ok(refundState(order(1197, { totalRefundedSet: eur(75), transactions: [refund("SUCCESS", 75)], lineItems: { nodes: [{ title: "Test Trousers", variantTitle: null, quantity: 1, currentQuantity: 0 }, { title: "Shipping protection", variantTitle: null, quantity: 1, currentQuantity: 1 }] } })))
})

test("not shipped, on the way, partly shipped and delivered are told apart", () => {
  const at = (x) => { const s = refundState(order(1, x)); return s && s !== "delivered" ? [s.to_ship, s.on_the_way] : s }
  assert.deepEqual(at({ fulfillments: [], displayFulfillmentStatus: "UNFULFILLED" }), [true, false])
  assert.deepEqual(at({ fulfillments: [parcel("A1", { status: "CANCELLED" })], displayFulfillmentStatus: "UNFULFILLED" }), [true, false])
  assert.deepEqual(at({ displayFulfillmentStatus: "PARTIALLY_FULFILLED" }), [true, true])
  assert.equal(at({ fulfillments: [parcel("A1", { deliveredAt: "2026-12-20T10:00:00Z" })] }), "delivered")
  assert.deepEqual(at({ fulfillments: [parcel("A1", { displayStatus: "NOT_DELIVERED" })] }), [false, true])
  assert.equal(refundState(order(1), (n) => n === "UL123456789YQ"), "delivered") // the carrier says so, Shopify doesn't
})

const caseOf = (s, x = {}) => ({ kind: "change", supplier: "usadrop", status: "waiting_supplier", title: "Order #1195 (Walsh & Farley) — Cancel", fields: cancelFields(s, "USAdrop"), data: { refunded: true, cog: true, on_the_way: s.on_the_way }, ...x })
test("the exact Slack texts: cancel it, COG back, dispute risk, customer already refunded", () => {
  assert.equal(render(caseOf(refundState(order(1195)))), [
    "*CHANGE* · Order 1195 (Walsh & Farley)", "Request: Cancel this order and refund the COG", "Current order: Test Trousers (Green / L) ×1", "Reason: dispute risk order, the customer is already refunded", "Tracking: UL123456789YQ",
    "Action required: USAdrop, this order needs to be cancelled and we need the COG refunded. It's already on its way, so stop the parcel or get it back. Confirm both here: order cancelled and COG refunded", "Status: waiting for USAdrop", "_Answer in this thread._"].join("\n"))
  assert.match(render(caseOf(refundState(order(1195, { fulfillments: [], displayFulfillmentStatus: "UNFULFILLED" })))), /Action required: USAdrop, this order needs to be cancelled: don't ship it\. If we already paid it, we need the COG refunded\. Confirm here that it's cancelled/)
  assert.match(render(caseOf(refundState(order(1195, { displayFulfillmentStatus: "PARTIALLY_FULFILLED" })))), /Don't ship the rest, and stop the parcel that is already on its way or get it back\. Confirm both here/)
})

test("dispute risk is only said when Shopify shows it", () => {
  for (const n of ["Ethoca Alert", "RDR", "Visa CDRN", "Disputifier", "chargeback", "Dispute won't be fought"]) assert.ok(isDispute(n), n)
  for (const n of [null, "", "Customer changed mind", "wrong size", "By hand in Shopify", "refund via cards"]) assert.ok(!isDispute(n), String(n))
  assert.match(render(caseOf(refundState(order(1195, { refunds: [{ createdAt: "x", note: "wrong size" }] })))), /Reason: the customer is already refunded\n/)
})

const status = (p) => [p?.status, p?.note, !!p?.data?.credit]
test("the answer: agreed = COG on the credits list; not agreed = to Keano, never just closed", () => {
  const moving = caseOf(refundState(order(1195))), waiting = caseOf(refundState(order(1195, { fulfillments: [], displayFulfillmentStatus: "UNFULFILLED" })))
  const say = (c, raw, supplier_confirmed) => applyReplyTo(c, { raw, ...(supplier_confirmed ? { supplier_confirmed } : {}) }, true, undefined)
  assert.deepEqual(status(say(moving, "done", "Yes")), ["resolved", "cancelled, COG to be taken off the next invoice", true])
  assert.deepEqual(status(say(waiting, "done", "Yes")), ["resolved", "cancelled, COG to be taken off the next invoice if it was billed", true])
  for (const t of ["Sorry, we can't stop it", "we cannot intercept the parcel", "it's too late", "we can’t get it back"]) assert.deepEqual(status(say(moving, t)), ["waiting_keano", "can't be stopped, COG refund still open", false], t)
  for (const [t, y] of [["cancelled, but we can't refund the COG", "Yes"], ["no refund for this one"], ["we will not credit it"], ["cancelled but unable to give a refund", "Yes"]]) assert.deepEqual(status(say(moving, t, y)), ["waiting_keano", "COG not refunded", false], t)
  assert.equal(say(moving, "cancelled, no problem we will refund the COG", "Yes").status, "resolved")
  assert.equal(say(moving, "It is already shipped", "No, shipped"), null) // we said that ourselves: a person reads it
  assert.deepEqual(status(say(waiting, "already shipped UL1", "No, shipped UL1")), ["waiting_keano", "already shipped, COG refund still open", false])
  assert.equal(say(moving, "we cannot get hold of the courier today"), null)
  assert.equal(refundedReply(moving, { raw: "can't they stop it?" }, false, "team"), undefined) // our own words
  // The bot's own STOP message (no COG asked) and a normal cancel stay as they were
  assert.deepEqual(status(say({ ...waiting, data: { refunded: true } }, "done", "Yes")), ["resolved", "cancelled, the customer is already refunded", false])
  const plain = (Reason) => ({ ...waiting, data: {}, fields: [{ k: "Request", v: "Cancel" }, { k: "Reason", v: Reason }] })
  for (const r of ["-", "customer wants to be refunded", "ordered twice"]) assert.match(say(plain(r), "done", "Yes").note, /refund the order in Shopify/, r)
  // Asked before the bot kept "already refunded" on the case (#121169): its reason says it
  assert.deepEqual(status(say(plain("refunded, not shipped in time"), "done", "Yes")), ["resolved", "cancelled, the customer is already refunded", false])
  // A tick in Slack = agreed, unless they said no
  const tick = (c, v) => cogAgreed({ ...c, fields: c.fields.map((f) => (f.k === "Supplier confirmed" ? { ...f, v } : f)) })
  assert.deepEqual([tick(moving, "-"), tick(moving, "Yes"), tick(moving, "No: can't be stopped"), tick(moving, "No COG refund"), tick({ ...moving, data: { refunded: true } }, "-")], [true, true, false, false, false])
})

const base = async (tables = {}) => {
  clearUsadropSwitchCache()
  Object.assign(shop, { orders: {}, timeline: {}, noTimeline: false, down: false, asked: [] }); carrier.delivered = []
  const db = fakeDb({ store_settings: [{ store: WF, usadrop_from_order: "#1133", usadrop_from_date: "2026-12-01" }], slack_cases: [], sync_status: [], ...tables })
  await loadSupplierCancels(true)
  return db
}
const asked = (order_number, x = {}) => ({ id: Number(order_number.replace(/\D/g, "")), kind: "change", key: `k${order_number}`, store: WF, order_number, fields: [{ k: "Request", v: "Cancel" }], ts: "1.2", data: {}, closed_at: null, ...x })
const ref = (order_id, store = WF) => ({ store, order_id: String(order_id) })

test("only orders the supplier wasn't asked about; the refund log alone told nobody", async () => {
  await base({
    slack_cases: [asked("1201"), asked("#1202", { ts: null, data: { dashboard_only: true, thread: { ts: "3" } } }), asked("1203", { ts: null, closed_at: "x", data: { dashboard_only: true } }), asked("1204", { fields: [{ k: "Request", v: "Change" }] })],
    sync_status: [{ key: "supplier-cancelled", ran_at: "x", result: { rows: [{ store: WF, order: "#1205", supplier: "usadrop", by: "x", at: "2026-12-22T00:00:00Z", text: "" }] } }],
  })
  for (const n of [1200, 1201, 1202, 1203, 1204, 1205]) shop.orders[n] = order(n)
  shop.orders[1206] = order(1206, { fulfillments: [], displayFulfillmentStatus: "UNFULFILLED" })
  shop.orders[1207] = order(1207, { fulfillments: [parcel("GONE12345")] }); carrier.delivered = ["GONE12345"]
  const r = await refundsToCancel([1200, 1201, 1202, 1203, 1204, 1205, 1206, 1207, 1200].map((n) => ref(n)).concat(ref(9, "Blinky")))
  assert.deepEqual(r.orders.map((o) => o.order), ["#1206", "#1200", "#1203", "#1204"]) // not shipped first
  assert.equal(r.orders[0].supplier, "USAdrop")
  assert.deepEqual(r.unread, [])
})

test("Shopify or the cases not readable is said, never 'nothing to cancel'", async () => {
  const db = await base()
  shop.down = true
  assert.deepEqual(await refundsToCancel([ref(1200)]), { orders: [], unread: [WF] })
  assert.match((await cancelRefunded([ref(1200)], "Keano"))[0].error, /didn't answer/)
  shop.down = false
  db.fail = (t) => (t === "slack_cases" ? "timeout" : null)
  await assert.rejects(refundsToCancel([ref(1200)]))
})

test("the button checks Shopify again, opens one case per order and never a second", async () => {
  const db = await base()
  shop.orders[1200] = order(1200); shop.orders[1201] = order(1201, { transactions: [] }); shop.orders[1202] = order(1202, { fulfillments: [parcel("A1", { displayStatus: "DELIVERED" })] })
  const r = await cancelRefunded([ref(1200), ref(1201), ref(1202)], "Keano")
  assert.deepEqual(r.map((x) => x.error || "ok"), ["ok", "Shopify doesn't show it as fully refunded", "already delivered, nothing to stop"])
  assert.equal(db.tables.slack_cases.length, 1)
  const c = db.tables.slack_cases[0]
  assert.deepEqual([c.key, c.supplier, c.order_number, c.data.on_the_way, c.data.cog], [`${WF}|1200|stop`, "usadrop", "1200", true, true])
  assert.match((await cancelRefunded([ref(1200)], "Keano"))[0].error, /already asked/)
  assert.equal(db.tables.slack_cases.length, 1)
})

// ---- By itself (owner, 23 Dec 2026: "it should be done automatically direct when you see it's refunded") ----
const today = new Date().toISOString().slice(0, 10)
const row = (id, order_id, x = {}) => ({ id, source: "shopify", store: WF, order_id: String(order_id), amount: 80, date: today, ...x })

test("by itself: every new full refund is asked once; a part is looked at again only when more is refunded", async () => {
  const db = await base({ refunds: [row(1, 1200), row(2, 1201), row(3, 1202, { amount: 20 }), row(4, 1203), row(5, 1204, { date: "2026-01-02" }), row(6, 1205, { source: "manual" })] })
  shop.orders[1200] = order(1200)
  shop.orders[1201] = order(1201, { fulfillments: [], displayFulfillmentStatus: "UNFULFILLED" })
  shop.orders[1202] = order(1202, { transactions: [refund("SUCCESS", 20)] })
  shop.orders[1203] = order(1203, { fulfillments: [parcel("A1", { displayStatus: "DELIVERED" })] })
  for (const n of [1204, 1205]) shop.orders[n] = order(n)
  const cases = () => db.tables.slack_cases.map((c) => c.order_number).sort()
  const first = await autoCancelRefunded()
  assert.deepEqual([first.checked, first.errors, cases()], [4, [], ["1200", "1201"]]) // not the part, the delivered one, the old one or a hand-typed one
  assert.equal(db.tables.slack_cases[0].history[0].by, "bot")
  assert.equal(db.tables.slack_cases[0].fields.find((f) => f.k === "Reason").v, "dispute risk order, the customer is already refunded")
  shop.asked = []
  assert.deepEqual(await autoCancelRefunded(), { checked: 0, case_ids: [], errors: [] })
  assert.deepEqual(shop.asked, []) // nothing new = Shopify isn't asked again
  shop.orders[1202] = order(1202); db.tables.refunds.push(row(7, 1202, { amount: 60 }))
  assert.equal((await autoCancelRefunded()).checked, 1)
  assert.deepEqual(cases(), ["1200", "1201", "1202"])
})

test("by itself: Shopify not answering is tried again; the cases or refunds not readable is an error", async () => {
  const db = await base({ refunds: [row(1, 1200)] })
  shop.orders[1200] = order(1200); shop.down = true
  assert.match((await autoCancelRefunded()).errors[0], /didn't answer/)
  shop.down = false
  assert.equal((await autoCancelRefunded()).checked, 1)
  assert.equal(db.tables.slack_cases.length, 1)
  for (const t of ["refunds", "slack_cases", "sync_status"]) {
    const x = await base({ refunds: [row(1, 1200)] })
    x.fail = (name) => (name === t ? "timeout" : null)
    await assert.rejects(autoCancelRefunded(), undefined, t)
    assert.equal(x.tables.slack_cases.length, 0)
  }
})

test("by itself: nobody is asked twice, and 'please ship today' stops at once", async () => {
  const open = (kind, n, id) => ({ id, kind, key: `${WF}|${n}`, store: WF, order_number: String(n), supplier: "usadrop", status: "waiting_supplier", title: `Order #${n}`, fields: [], data: {}, history: [], ts: "1.1", closed_at: null, updated_at: "2026-12-23T10:00:00Z" })
  const db = await base({ refunds: [row(1, 1200), row(2, 1201), row(3, 1202)], slack_cases: [open("not_shipped", 1200, 901), open("not_shipped", 1299, 902), { ...asked("#1201", { ts: null, data: { dashboard_only: true, thread: { ts: "3" } } }), id: 903 }] })
  shop.orders[1200] = order(1200, { fulfillments: [], displayFulfillmentStatus: "UNFULFILLED" }); shop.orders[1201] = order(1201); shop.orders[1202] = order(1202)
  await autoCancelRefunded()
  const by = (n) => db.tables.slack_cases.filter((c) => c.order_number.replace("#", "") === String(n)).map((c) => `${c.kind}:${c.status || "asked"}`)
  assert.deepEqual([by(1200), by(1201), by(1202), by(1299)], [["not_shipped:refunded", "change:waiting_supplier"], ["change:asked"], ["change:waiting_supplier"], ["not_shipped:waiting_supplier"]]) // 1201: a teammate asked
  // The 2-hourly run closing an order later neither asks again nor makes the first text softer
  const text = JSON.stringify(db.tables.slack_cases.find((c) => c.key === `${WF}|1200|stop`).fields)
  await stopOrder({ store: WF, order_number: "1200", supplier: "usadrop" }, "refunded, not shipped in time")
  await stopOrder({ store: WF, order_number: "#1201", supplier: "usadrop" }, "refunded")
  assert.equal(db.tables.slack_cases.length, 5)
  assert.equal(JSON.stringify(db.tables.slack_cases.find((c) => c.key === `${WF}|1200|stop`).fields), text)
  await stopOrder({ store: WF, order_number: "1299", supplier: "usadrop" }, "customer cancelled")
  assert.equal(db.tables.slack_cases.length, 6) // an order nobody asked about still goes out
})

test("what is looked at, and what still needs you", () => {
  const rows = [row(1, 1200, { amount: 30 }), row(2, 1200, { amount: 50 }), row(3, 1201)]
  assert.deepEqual(refundsToCheck(rows, {}).map((x) => x.sig), ["2:80.00", "1:80.00"])
  assert.deepEqual(refundsToCheck(rows, { [`${WF}|1200`]: "2:80.00", [`${WF}|1201`]: "1:20.00" }).map((x) => x.order_id), ["1201"])
  const now = Date.parse("2026-12-23T12:00:00Z")
  assert.deepEqual(["2026-12-23T11:45:00Z", "2026-12-23T11:00:00Z", null].map((at) => needsYou(at, now)), [false, true, true])
})

test("a refund without a note: Disputifier made it = dispute risk; by hand or timeline not readable = not said", async () => {
  const made = (app) => ({ refunds: [{ createdAt: "2026-12-23T08:45:00Z" }], events: { nodes: [{ createdAt: "2026-12-23T08:45:20Z", message: `${app || "Keano"} refunded €80.00`, appTitle: app, attributeToApp: !!app, attributeToUser: !app }] } })
  const db = await base()
  for (const n of [1210, 1211, 1212]) shop.orders[n] = order(n, { refunds: [{ createdAt: "2026-12-23T08:45:00Z", note: null }] })
  shop.timeline = { 1210: made("Disputifier: Smart Chargebacks"), 1211: made(null) }
  await cancelRefunded([ref(1210), ref(1211)], "Keano")
  shop.noTimeline = true
  const blind = await cancelRefunded([ref(1212)], "Keano")
  assert.equal(blind[0].error, undefined)
  assert.deepEqual(db.tables.slack_cases.map((c) => c.fields.find((f) => f.k === "Reason").v), ["dispute risk order, the customer is already refunded", "the customer is already refunded", "the customer is already refunded"])
})

test("delivered after all: goes to Keano once, COG still open; a refund that failed or an unread store changes nothing", async () => {
  const open = (n) => ({ ...asked(String(n)), status: "waiting_supplier", title: `Order #${n}`, history: [], updated_at: "2026-12-23T10:00:00Z", data: { refunded: true, cog: true, on_the_way: true, order_id: String(n) } })
  const db = await base({ slack_cases: [open(1200), open(1201), open(1202)] })
  shop.orders[1200] = order(1200, { fulfillments: [parcel("A1", { displayStatus: "DELIVERED" })] })
  shop.orders[1201] = order(1201); shop.orders[1202] = order(1202, { transactions: [] })
  assert.equal((await deliveredCancels()).delivered, 1)
  assert.deepEqual(db.tables.slack_cases.map((c) => c.status), ["waiting_keano", "waiting_supplier", "waiting_supplier"])
  assert.equal(db.tables.slack_cases[0].data.note, "delivered, COG refund still open")
  assert.equal((await deliveredCancels()).delivered, 0)
  shop.down = true
  const again = await deliveredCancels()
  assert.deepEqual([again.delivered, again.errors.length], [0, 2])
})

test("the to-do: one line per order, one row for all, under Orders", () => {
  const o = (n, x) => ({ ...refundState(order(n, x)), store: WF, supplier: "USAdrop", old: n === 1196 })
  const list = buildIssueTodos({ refundsToCancel: [o(1195), o(1196, { fulfillments: [], displayFulfillmentStatus: "UNFULFILLED" })] })
  assert.deepEqual(list.map((t) => t.title), ["Cancel #1195 at USAdrop: refunded, already shipped", "Cancel #1196 at USAdrop: refunded, not shipped yet"])
  assert.match(list[0].why, /80\.00 EUR back on 23 Dec \(still processing\)\. A parcel is on its way and not delivered \(UL123456789YQ\)\./)
  assert.match(list[0].why, /wasn't asked to cancel it: it should have gone by itself and didn't\.$/)
  assert.match(list[1].why, /wasn't asked to cancel it: only refunds of the last 3 days go by themselves\.$/)
  assert.deepEqual(list[0].cancel, { store: WF, order_id: "1195", order: "#1195" })
  const [g, ...rest] = groupMustDos(list.map((t) => ({ ...t, done: false })))
  assert.deepEqual([g.title, g.area, g.where, rest.length], ["Cancel 2 refunded orders at the supplier", "orders", "W&F", 0])
  assert.equal(buildIssueTodos({ refundsToCancel: null }).length, 0)
})
