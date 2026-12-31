// "Evidence sent" is our word, Shopify's status is the proof: the warnings come back when Shopify still asks for an answer
// (31 Dec 2026). Made-up disputes, nothing is posted. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const H = 3600000
const ago = (h) => new Date(Date.now() - h * H).toISOString()
const ahead = (h) => ago(-h)
const STORE = "Walsh & Farley"
const ID = "gid://shopify/ShopifyPaymentsDispute/1"
let shopify, db
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "test-token" })
fake("@/lib/whop-risk", { whopOpenDisputes: async () => [] })
const { SHOPIFY_STORES } = await import("../src/lib/constants.ts")
const { evidenceSent } = await import("../src/lib/dispute-rules.ts")
const { buildIssueTodos } = await import("../src/lib/issue-todos.ts")
const route = await import("../src/app/api/disputes/route.ts")

beforeEach(() => {
  shopify = { id: ID, status: "NEEDS_RESPONSE", type: "CHARGEBACK", evidenceDueBy: ahead(100), order: { id: "gid://shopify/Order/9", name: "#1042" } }
  db = fakeDb({ dispute_cases: [] })
  globalThis.fetch = async (url) => Response.json({ data: { ordersCount: { count: 10 }, shopifyPaymentsAccount: String(url).includes(SHOPIFY_STORES[STORE].domain) ? { disputes: { nodes: [shopify], pageInfo: { hasNextPage: false } } } : null } })
})
const read = async () => (await (await route.GET()).json()).disputes[0]
const click = (o) => route.PATCH({ json: async () => ({ store: STORE, dispute_id: ID, ...o }) })
const todos = (d) => buildIssueTodos({ disputes: [d] }).filter((t) => t.key.startsWith("issue:dispute:")).length

test("the click counts for 2 hours, and not at all in the last 24 hours before the deadline", () => {
  const sent = (o) => evidenceSent({ status: "NEEDS_RESPONSE", evidence_due_by: ahead(100), ...o })
  assert.equal(sent({}), false)
  assert.equal(sent({ submitted_at: ago(1.9) }), true)
  assert.equal(sent({ submitted_at: ago(2.1) }), false)
  assert.equal(sent({ submitted_at: ago(0.1), evidence_due_by: ahead(23.9) }), false)
  assert.equal(sent({ submitted_at: ago(0.1), evidence_due_by: ahead(24.1) }), true)
  assert.equal(sent({ submitted_at: ago(0.1), evidence_due_by: ago(1) }), false)
  assert.equal(sent({ submitted_at: ago(0.1), evidence_due_by: null }), true)
  assert.equal(sent({ submitted_at: ago(3), evidence_due_by: null }), false)
})

test("Shopify's own proof always counts; decision Accept keeps the click", () => {
  assert.equal(evidenceSent({ status: "NEEDS_RESPONSE", evidence_sent_on: ago(50), evidence_due_by: ahead(5) }), true)
  assert.equal(evidenceSent({ status: "UNDER_REVIEW", submitted_at: ago(50), evidence_due_by: ahead(5) }), true)
  assert.equal(evidenceSent({ status: "NEEDS_RESPONSE", decision: "accept", submitted_at: ago(50), evidence_due_by: ahead(5) }), true)
  assert.equal(evidenceSent({ status: "NEEDS_RESPONSE", decision: "accept", evidence_due_by: ahead(5) }), false)
  assert.equal(evidenceSent({ status: "NEEDS_RESPONSE", decision: "fight", submitted_at: ago(50), evidence_due_by: ahead(50) }), false)
})

test("the to-do goes with the click and comes back when Shopify still asks for an answer", async () => {
  assert.deepEqual([(await read()).evidence_sent, todos(await read())], [false, 1])
  await click({ decision: "fight", submitted: true })
  assert.deepEqual([(await read()).evidence_sent, todos(await read())], [true, 0])
  db.tables.dispute_cases[0].submitted_at = ago(3)
  assert.deepEqual([(await read()).evidence_sent, todos(await read())], [false, 1])
  shopify.evidenceSentOn = ago(1)
  assert.deepEqual([(await read()).evidence_sent, todos(await read())], [true, 0])
})

test("Undo takes the click back at once", async () => {
  await click({ submitted: true })
  await click({ submitted: false })
  const d = await read()
  assert.deepEqual([d.submitted_at, d.evidence_sent, todos(d)], [null, false, 1])
})
