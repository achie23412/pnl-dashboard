// The checks before a refund is logged or raised: store credit the order already got, and an open bank dispute (31 Dec
// 2026). Made-up orders, nothing leaves this computer. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const W = "Walsh & Farley"
const OURS = "CREDIT-2222-3333"
let role, order, disputes, asked, db
fake("@/lib/auth-role", { getRole: async () => role })
fake("@/lib/case-run", { casesNow: async () => null })
fake("@/lib/store-credit", { makeCode: async () => { throw new Error("not here") }, setCode: async () => null })
fake("@/lib/refund-link", { findOrder: async () => order })
const open = async () => { asked++; return disputes }
fake("@/lib/refund-control", { approvalFor: () => "not_needed", openDisputes: open, openDisputesByNumber: open, refundedInShopify: async () => ({ total: 0, pending: 0 }) })
fake("@/lib/whop", { whopAccounts: () => [] })
const route = await import("../src/app/api/cs-log/route.ts")

beforeEach(() => {
  role = "cs"; disputes = []; asked = 0
  order = { id: "9", name: "#1042", total: 100, currency: "EUR", email: "test@example.test", items: [{ title: "Coat", qty: 1, price: 100 }] }
  db = fakeDb({ cs_refunds: [], cs_store_credits: [], cs_refund_history: [] })
  db.defaults = { cs_refunds: () => ({ id: 1 }) }
})
const credit = (o = {}) => ({ id: 1, store: W, order_number: "#1042", amount: 80, currency: "EUR", code: OURS, status: "issued", ...o })
const send = async (method, q, b) => {
  const r = await route[method](new Request(`http://x/api/cs-log?kind=refund${q}`, { method, body: JSON.stringify(b) }))
  return { status: r.status, ...(await r.json()) }
}
const log = (o = {}) => send("POST", "", { store: W, order_number: "1042", refund_date: "2026-12-31", refund_type: "full", reason: "size_too_small", reason_note: "Coat M is too small at the chest, photo in the ticket", amount: "100", currency: "EUR", items: [], ...o })
const saved = (o = {}) => { db.tables.cs_refunds = [{ id: 5, store: W, order_number: "#1042", shopify_order_id: "9", amount: 10, currency: "EUR", order_total: 100, refund_type: "partial", reason: "size_too_small", reason_note: "Too small at the chest", approval_status: "not_needed", threat: false, ...o }] }
const edit = (b) => send("PATCH", "&id=5", { action: "edit", by: "Test", ...b })

test("an order that got store credit: no refund above what is left, and the code is named", async () => {
  db.tables.cs_store_credits = [credit()]
  const r = await log()
  assert.equal(r.status, 400)
  assert.match(r.error, /at most EUR 20\.00/)
  assert.match(r.error, /This order got store credit: €80\.00 \(CREDIT-2222-3333\)\. Not used yet\? Set CREDIT-2222-3333 to Expired on Store Credit first\. Only the Owner/)
  assert.equal(db.tables.cs_refunds.length, 0)
  assert.equal((await log({ amount: "20", refund_type: "partial" })).status, 200) // together exactly what they paid
})

test("typed as #1042 or not: the credit is found by Shopify's own order number", async () => {
  db.tables.cs_store_credits = [credit()]
  assert.equal((await log({ order_number: "# 1042" })).status, 400)
})

test("an expired code, another order or another store doesn't count", async () => {
  db.tables.cs_store_credits = [credit({ status: "expired" }), credit({ order_number: "#1043" }), credit({ store: "Carter & Collins" })]
  assert.equal((await log()).status, 200)
})

test("a used code can't be taken back, a code made by hand is switched off in Shopify itself", async () => {
  db.tables.cs_store_credits = [credit({ status: "used" })]
  const used = await log()
  assert.match(used.error, /CREDIT-2222-3333/)
  assert.doesNotMatch(used.error, /Expired/)
  db.tables.cs_store_credits = [credit({ code: "GIFT-1" })]
  const byHand = (await log()).error
  assert.match(byHand, /Switch GIFT-1 off in Shopify and set it to Expired/)
  assert.doesNotMatch(byHand, /Set GIFT-1/)
})

test("only the Owner goes over it; never over what is logged as refunds alone", async () => {
  db.tables.cs_store_credits = [credit()]
  role = "owner"
  assert.equal((await log()).status, 200)
  assert.match((await log({ extra_refund: true })).error, /already logged/)
  role = "coach"
  db.tables.cs_refunds = []
  assert.equal((await log()).status, 400)
})

test("the credits can't be read: nothing is saved, also not for the Owner", async () => {
  role = "owner"
  db.fail = (t, a) => (t === "cs_store_credits" && a === "select" ? "down" : null)
  const r = await log()
  assert.equal(r.status, 500)
  assert.match(r.error, /Could not check for store credit.*Nothing is saved/)
  assert.equal(db.tables.cs_refunds.length, 0)
})

test("the order total isn't known (over 60 days old): with store credit on it only the Owner logs a refund", async () => {
  order = null
  assert.equal((await log({ no_shopify_order: true })).status, 200)
  db.tables = Object.assign(db.tables, { cs_refunds: [], cs_store_credits: [credit()] })
  const r = await log({ no_shopify_order: true })
  assert.match(r.error, /order total isn't known\. This order got store credit: €80\.00/)
})

test("raising a logged refund counts the store credit too", async () => {
  saved()
  db.tables.cs_store_credits = [credit()]
  assert.match((await edit({ amount: "100" })).error, /store credit: €80\.00/)
  assert.equal(db.tables.cs_refunds[0].amount, 10)
  assert.equal((await edit({ amount: "20" })).status, 200)
})

test("raising the amount asks the bank dispute check, like a new refund; the same or a lower amount doesn't", async () => {
  saved()
  disputes = [{ status: "NEEDS_RESPONSE", type: "CHARGEBACK" }]
  const r = await edit({ amount: "100" })
  assert.equal(r.status, 409)
  assert.match(r.error, /open bank dispute.*Never refund it/)
  assert.equal(db.tables.cs_refunds[0].amount, 10)
  disputes = null
  assert.equal((await edit({ amount: "100" })).code, "dispute_unknown")
  assert.equal((await edit({ amount: "100", dispute_checked: true })).status, 200)
  asked = 0; saved()
  assert.equal((await edit({ amount: "5" })).status, 200)
  assert.equal((await edit({ reason_note: "Too small at the chest and sleeves" })).status, 200)
  assert.equal(asked, 0)
})
