// To-dos for refunds and disputes (audit, 22 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { buildIssueTodos } from "../src/lib/issue-todos.ts"
import { groupMustDos } from "../src/lib/todo-group.ts"

const refund = (id, shopify_status, x = {}) => ({ id, store: "Susan & Allen", order_number: `#${1000 + id}`, amount: 30, currency: "USD", amount_eur: 27, approval_status: "not_needed", shopify_status, threat: false, ...x })
const of = (items, type) => items.filter((t) => t.key.startsWith(`issue:${type}:`))
const rows = (items) => groupMustDos(items.map((t) => ({ ...t, done: false }))).map((g) => g.title)

test("a partly paid refund is a to-do, like one that isn't paid at all", () => {
  const t = of(buildIssueTodos({ refunds: [refund(1, "partial"), refund(2, "not_refunded"), refund(3, "pending"), refund(4, "refunded")] }), "refund-not-done")
  assert.equal(t.length, 1)
  assert.equal(t[0].title, "2 logged refunds not (fully) refunded in Shopify")
  assert.match(t[0].why, /#1001 \(partly\), #1002\./)
})

test("an order Shopify can't find gets its own to-do, until someone confirms the refund", () => {
  const t = of(buildIssueTodos({ refunds: [refund(1, "no_order")] }), "refund-no-order")
  assert.equal(t[0].title, "Check 1 refund by hand: order not in Shopify")
  assert.equal(t[0].href, "/refunds?store=Susan%20%26%20Allen&order=%231001")
  assert.equal(of(buildIssueTodos({ refunds: [refund(1, "no_order", { refund_confirmed_by: "Tester", refund_confirmed_at: "2026-12-21T10:00:00Z" }), refund(2, "no_order", { approval_status: "rejected" }), refund(3, "no_order", { store: "Blinky" })] }), "refund-no-order").length, 0)
  // Two stores = one row that adds the refunds up
  assert.deepEqual(rows(buildIssueTodos({ refunds: [refund(1, "no_order"), refund(2, "no_order", { store: "Walsh & Farley" })] })), ["Check 2 refunds by hand: order not in Shopify"])
})

test("a threat whose refund is on its way isn't asked again; a part or a failed one still is", () => {
  const threat = (status) => of(buildIssueTodos({ refunds: [refund(1, status, { approval_status: "flagged", threat: true })] }), "refund-threat").length
  assert.equal(threat("pending"), 0)
  assert.equal(threat("refunded"), 0)
  assert.equal(threat("partial"), 1)
  assert.equal(threat("not_refunded"), 1)
  assert.equal(threat("no_order"), 1)
})

test("two disputes on the same day read 'Answer 2 disputes', one keeps its order number", () => {
  const due = new Date(Date.now() + 2.5 * 86400000).toISOString()
  const d = (id, order_name) => ({ key: `Susan & Allen:${id}`, store: "Susan & Allen", id: String(id), status: "NEEDS_RESPONSE", order_name, amount: 50, currency: "USD", evidence_due_by: due, submitted_at: null })
  assert.deepEqual(rows(buildIssueTodos({ disputes: [d(1, "#1042"), d(2, "#1050")] })), ["Answer 2 disputes"])
  assert.deepEqual(rows(buildIssueTodos({ disputes: [d(1, "#1042")] })), ["Answer dispute #1042 (3d left)"])
})

test("a Whop dispute that waits for our answer is one to-do per account; under review or not read is none", () => {
  const t = of(buildIssueTodos({ whopDisputes: [{ account: "Susan & Allen", needs_answer: ["d1"] }, { account: "Carter & Collins", needs_answer: [] }] }), "whop-dispute")
  assert.equal(t.length, 1)
  assert.deepEqual([t[0].title, t[0].store, t[0].priority, t[0].href], ["Answer 1 Whop dispute", "Susan & Allen", "high", "/disputes"])
  assert.equal(of(buildIssueTodos({ whopDisputes: null }), "whop-dispute").length, 0)
})

test("price-deduction flags not read: no 'ask a volume discount' for products that were asked already", () => {
  const supplier = { products: [{ title: "Test Coat", variant_title: "M", store: "Susan & Allen", cogs_pct: 20, cogs_alert: null, price_alert: null, total_qty: 25 }], invoices: [] }
  assert.equal(of(buildIssueTodos({ supplier, priceFlags: [] }), "price-deduction").length, 1)
  assert.equal(of(buildIssueTodos({ supplier, priceFlags: null }), "price-deduction").length, 0)
})
