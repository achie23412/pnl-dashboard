// Dispute checks (audit, 22 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { couldNotCheck, disputeId, isBusyError, NOT_ACTIVE, notChecked, openOnes, openOnesFor, reasonRecord, unreadDisputeStores, whopOpenOf } from "../src/lib/dispute-rules.ts"

test("one id per dispute, whichever way Shopify gave it", () => {
  assert.equal(disputeId("gid://shopify/OrderDisputeSummary/5"), "gid://shopify/ShopifyPaymentsDispute/5")
  assert.equal(disputeId("gid://shopify/ShopifyPaymentsDispute/5"), "gid://shopify/ShopifyPaymentsDispute/5")
})

test("open disputes: only the ones still to be decided", () => {
  assert.deepEqual(openOnes([{ status: "NEEDS_RESPONSE", initiatedAs: "CHARGEBACK" }, { status: "WON", initiatedAs: "CHARGEBACK" }]), [{ status: "NEEDS_RESPONSE", type: "CHARGEBACK" }])
})

test("an order Shopify doesn't give us is found by its number; an open dispute without an order = can't say", () => {
  const list = [{ status: "NEEDS_RESPONSE", type: "CHARGEBACK", order: { name: "#1042" } }, { status: "LOST", type: "CHARGEBACK", order: { name: "#1043" } }]
  assert.equal(openOnesFor(list, "1042").length, 1)
  assert.deepEqual(openOnesFor(list, "1043"), [])
  assert.deepEqual(openOnesFor(list, "104"), [])
  assert.equal(openOnesFor([...list, { status: "UNDER_REVIEW", order: null }], "1043"), null)
  assert.deepEqual(openOnesFor([{ status: "WON", order: null }], "1043"), [])
})

test("Whop: open = all undecided, to answer = only the ones that wait for us", () => {
  const w = whopOpenOf([{ id: "d1", status: "needs_response" }, { id: "d2", status: "under_review" }, { id: "d3", status: "warning_needs_response" }, { id: "d4", status: "won" }])
  assert.deepEqual(w, { needs_answer: ["d1", "d3"], open: 3 })
})

test("stores whose disputes were not read are named; no Shopify Payments and a missing permission are not", () => {
  const s = (store, error) => ({ store, error })
  assert.deepEqual(unreadDisputeStores([
    s("A", null), s("B", NOT_ACTIVE), s("C", "HTTP 429"), s("D", "dispute details unavailable: Access denied for dispute field."),
    s("E", "dispute details unavailable: HTTP 429"), s("F", "only the first 100 disputes were read: HTTP 429"), s("G", "no Shopify token"),
  ]), ["C", "E", "F", "G"])
  assert.deepEqual(unreadDisputeStores(undefined), [])
  // A stopped store whose app is gone isn't named for ever; when it was only busy it is
  assert.deepEqual(unreadDisputeStores([s("Old", "no Shopify token"), s("Old", "HTTP 401")], ["Old"]), [])
  assert.deepEqual(unreadDisputeStores([s("Old", "HTTP 429")], ["Old"]), ["Old"])
  assert.deepEqual(["HTTP 429", "HTTP 503", "Shopify didn't answer", "Throttled"].map(isBusyError), [true, true, true, true])
  assert.deepEqual([undefined, "HTTP 403", "Access denied for shopifyPaymentsAccount field."].map(isBusyError), [false, false, false])
})

test("the to-do list names every half answer and failed database read", () => {
  const ok = { error: null }, bad = { error: { message: "timeout" } }
  assert.deepEqual(notChecked({ reads: [{ name: "Refunds", result: ok }] }), [])
  assert.deepEqual(notChecked({ disputes: null, inbox: null, reads: [] }), []) // a page that failed as a whole is named by the route
  assert.deepEqual(notChecked({
    disputes: { stores: [{ store: "Test Store", error: "HTTP 429" }], whop: [{ account: "Test Store", error: "Whop 500" }, { account: "Other", error: null }] },
    inbox: { rows: [], pending: 12, errors: ["token 2: 500"] },
    reads: [{ name: "Refunds", result: bad }, { name: "Refunds", result: bad }, { name: "Price Deductions", result: ok }],
  }), ["Refunds", "Disputes (Test Store)", "Whop disputes (Test Store)", "Inbox Queue (12 tickets not read yet)", "Inbox Queue (a part could not be read)"])
  assert.deepEqual(notChecked({ inbox: { rows: [], pending: 1 }, reads: [] }), ["Inbox Queue (1 ticket not read yet)"])
})

test("the 'Could not check' line: the page's own list and the other pages, also when those didn't answer", () => {
  assert.equal(couldNotCheck(false, []), null)
  assert.equal(couldNotCheck(false, ["sales", "Disputes"]), "Could not check (did not load): sales, Disputes.")
  assert.equal(couldNotCheck(true, []), "Could not check the other pages right now. Try again later.")
  assert.equal(couldNotCheck(true, ["sales"]), "Could not check the other pages right now. Try again later. Could not check (did not load): sales.")
})

// The real result with a reason, instead of a guessed win chance (owner, 2 Jan 2027: "go fix all")
const L = "LUMEGLASSES", G = ["Walsh & Farley", "Carter & Collins"]
const closed = (status, o = {}) => ({ store: L, type: "CHARGEBACK", status, reason: "FRAUDULENT", evidence_sent_on: "2026-12-01", ...o })
const whole = [L, ...G].map((store) => ({ store, source: "payments", error: null }))

test("won X of Y: only closed chargebacks with the same reason where evidence was sent", () => {
  const five = [closed("WON"), closed("WON"), closed("LOST"), closed("LOST"), closed("LOST")]
  assert.deepEqual(reasonRecord("FRAUDULENT", [L], five, whole), { won: 2, of: 5 })
  const others = [closed("WON", { evidence_sent_on: null }), closed("WON", { type: "INQUIRY" }), closed("WON", { reason: "DUPLICATE" }), closed("WON", { store: G[0] }), ...["NEEDS_RESPONSE", "UNDER_REVIEW", "ACCEPTED", "PREVENTED", "CHARGE_REFUNDED"].map((s) => closed(s))]
  assert.deepEqual(reasonRecord("FRAUDULENT", [L], [...five, ...others], whole), { won: 2, of: 5 })
  assert.deepEqual(reasonRecord("FRAUDULENT", [L], Array(5).fill(closed("LOST")), whole), { won: 0, of: 5 }) // never won is a result too
})

test("won X of Y: nothing under 5 results, and nothing without a reason", () => {
  const four = [closed("WON"), closed("WON"), closed("WON"), closed("LOST")]
  assert.equal(reasonRecord("FRAUDULENT", [L], four, whole), null)
  assert.equal(reasonRecord("FRAUDULENT", [L], [...four, closed("WON", { evidence_sent_on: null })], whole), null)
  assert.equal(reasonRecord(null, [L], Array(6).fill(closed("WON", { reason: null })), whole), null)
})

test("won X of Y: the stores of a group count together, and a list that wasn't read in full says nothing", () => {
  const list = [...Array(3).fill(closed("WON", { store: G[0] })), ...Array(2).fill(closed("LOST", { store: G[1] }))]
  const rec = (second) => reasonRecord("FRAUDULENT", G, list, [whole[1], ...(second ? [{ store: G[1], ...second }] : [])])
  assert.deepEqual(rec({ source: "payments", error: null }), { won: 3, of: 5 })
  assert.deepEqual(rec({ source: "payments", error: NOT_ACTIVE }), { won: 3, of: 5 }) // no Shopify Payments = nothing to read
  for (const bad of [undefined, { source: null, error: "no Shopify token" }, { source: "payments", error: "only the first 100 disputes were read: HTTP 429" }, { source: "orders", error: null }]) assert.equal(rec(bad), null, JSON.stringify(bad))
})
