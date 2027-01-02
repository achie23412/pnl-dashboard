// Lost chargebacks on Profit & Loss: which ones count, on which day, and what was already refunded (owner, 2 Jan 2027:
// "go fix all"). Made-up disputes. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import "./fake-app.mjs"
const { lostChargebacks, lostIn, lostLine, lostOrderIds } = await import("../src/lib/lost-chargebacks.ts")

const LU = "LUMEGLASSES", CC = "Carter & Collins", WF = "Walsh & Farley"
const currencyOf = { [LU]: "USD", [CC]: "GBP", [WF]: "EUR", Blinky: "EUR" }
const rates = { fallback: false, dates: ["2026-12-01", "2026-12-10"], byDate: { "2026-12-01": { USD: 1.25, GBP: 0.8, AUD: 1.6 }, "2026-12-10": { USD: 1.2, GBP: 0.8, AUD: 1.6 } } }
const FIRST = "2026-10-27"
const d = (o) => ({ store: LU, type: "CHARGEBACK", status: "LOST", amount: 120, currency: "USD", initiated_at: "2026-11-20T10:00:00Z", finalized_on: "2026-12-10", order_id: "gid://shopify/Order/71", ...o })
const ok = [LU, CC, WF].map((store) => ({ store, source: "payments", error: null }))
const run = (disputes, refunds = [], stores = ok) => lostChargebacks({ disputes, stores, refunds, currencyOf, rates, first: FIRST })
const all = () => true
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.005, `${a} is not ${b}`)
const DEC = [[LU, CC, WF], "2026-12-01", "2026-12-31", FIRST]

test("only a lost chargeback counts: not won, open or prevented, and not an inquiry", () => {
  const l = run([d({}), d({ status: "WON" }), d({ status: "NEEDS_RESPONSE" }), d({ status: "UNDER_REVIEW" }), d({ status: "PREVENTED" }), d({ status: "ACCEPTED" }), d({ type: "INQUIRY" })])
  assert.equal(l.rows.length, 1)
})

test("on the day the dispute was closed, at that day's rate, per store", () => {
  const l = run([d({}), d({ finalized_on: "2026-12-02T09:00:00Z" }), d({ store: CC, currency: "GBP", amount: 40, order_id: null })])
  near(lostIn(l, [LU], (x) => x === "2026-12-10"), 100) // 120 / 1.2
  near(lostIn(l, [LU], (x) => x === "2026-12-02"), 96) // 120 / 1.25
  near(lostIn(l, [CC], all), 50)
  assert.equal(lostIn(l, [WF], all), 0)
  assert.equal(lostIn(null, [LU], all), 0)
})

test("the part that was already refunded on that order is left out, each euro once", () => {
  const part = run([d({})], [{ store: LU, order_id: "71", amount: 30 }])
  near(part.rows[0].eur, 75)
  near(part.rows[0].refunded, 25)
  const full = run([d({})], [{ store: LU, order_id: "71", amount: "200.00" }])
  assert.equal(full.rows[0].eur, 0) // never below zero
  assert.equal(lostLine(full, ...DEC), null) // nothing lost on top of the refund: no line
  const other = run([d({})], [{ store: CC, order_id: "71", amount: 30 }, { store: LU, order_id: "72", amount: 30 }])
  near(other.rows[0].eur, 100) // another store or another order
  const two = run([d({ amount: 60 }), d({ amount: 60 })], [{ store: LU, order_id: "71", amount: 72 }])
  near(two.rows[0].eur + two.rows[1].eur, 40) // 100 lost, 60 refunded
})

test("a dispute in another currency than the store's: both at the rate of the closing day", () => {
  const l = run([d({ amount: 80, currency: "GBP" })], [{ store: LU, order_id: "71", amount: 60 }])
  near(l.rows[0].eur, 50) // €100 − $60 at 1.2
})

test("no amount, no closing day or a currency without a rate here: named as not known, not counted", () => {
  const l = run([d({ amount: null, currency: null }), d({ finalized_on: null }), d({ currency: "CHF" })])
  assert.deepEqual([l.rows.length, l.unknown.length], [0, 3])
  const line = lostLine(l, ...DEC)
  assert.equal(line.eur, 0)
  assert.equal(line.note, "3 lost chargebacks without an amount or closing day yet")
  assert.equal(lostLine(l, [LU], "2026-11-01", "2026-11-10", FIRST), null) // they weren't closed yet then
  assert.equal(lostLine(l, [CC], "2026-12-01", "2026-12-31", FIRST), null)
})

test("closed before the first day on the page: not counted, and said in the hover text", () => {
  const l = run([d({ finalized_on: "2026-06-10" }), d({})])
  assert.equal(l.rows.length, 1)
  assert.match(lostLine(l, [LU], "2026-01-02", "2026-12-31", FIRST).title, /1 closed before 27 Oct 2026, the first day on this page, not counted\./)
  assert.doesNotMatch(lostLine(l, ...DEC).title, /closed before/)
})

test("a stopped store drops out from its stop date, like its other numbers", () => {
  const l = run([d({ store: "Blinky", currency: "EUR", finalized_on: "2026-11-20" }), d({ store: "Blinky", currency: "EUR" }), d({ store: "Blinky", finalized_on: null })], [], [{ store: "Blinky", source: null, error: "no Shopify token" }])
  assert.deepEqual(l.rows.map((r) => r.date), ["2026-11-20"])
  assert.deepEqual([l.unknown, l.unread], [[], []])
})

test("the line: what was lost, and what is not in it", () => {
  const l = run([d({}), d({ store: CC, currency: "GBP", amount: 40, order_id: null })], [{ store: LU, order_id: "71", amount: 30 }])
  const line = lostLine(l, ...DEC)
  near(line.eur, 125)
  assert.equal(line.note, null)
  assert.match(line.title, /Lumé €75\.00 \(1\), Carter & Collins €50\.00 \(1\)\./)
  assert.match(line.title, /€25\.00 was already refunded on these orders\. That part is in Refunds, not here\./)
  assert.match(line.title, /1 without an order in Shopify, so a refund on it can't be checked\./)
  assert.match(line.title, /Not in it: the bank's dispute fee and Whop disputes\. The profit above and ROAS don't change\./)
  assert.equal(lostLine(l, [WF], "2026-12-01", "2026-12-31", FIRST), null)
  assert.equal(lostLine(l, [LU], "2026-12-11", "2026-12-31", FIRST), null)
})

test("a store that couldn't be read is named, a store without Shopify Payments is not", () => {
  const stores = [{ store: CC, source: null, error: "HTTP 503" }, { store: WF, source: "payments", error: "Shopify Payments not active (other payment provider)" }, { store: LU, source: "orders", error: null }]
  const l = run([d({})], [], stores)
  const line = lostLine(l, ...DEC)
  assert.equal(line.note, "Lost chargebacks not read: Carter & Collins")
  assert.match(line.title, /Lumé: only orders of the last 90 days could be read\./)
  assert.equal(lostLine(run([], [], stores), [LU, WF], "2026-12-01", "2026-12-31", FIRST), null)
  assert.equal(lostLine(run([], [], stores), ...DEC).note, "Lost chargebacks not read: Carter & Collins")
})

test("refunds are asked for the lost chargebacks' orders only, by the number the refunds are saved under", () => {
  assert.deepEqual(lostOrderIds([d({}), d({}), d({ status: "WON", order_id: "gid://shopify/Order/72" }), d({ order_id: null }), d({ finalized_on: "2026-06-10", order_id: "gid://shopify/Order/73" }), d({ finalized_on: null, order_id: "gid://shopify/Order/74" })], "2026-09-01"), ["71", "74"])
})
