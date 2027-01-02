// The prepared answer to a chargeback only says what was really checked (31 Dec 2026). Made-up order. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fake } from "./fake-app.mjs"

const NONE = "No conversations with this customer found in CommsLayer (recent conversations checked)."
let x
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "test-token" })
fake("@/lib/dispute-comms", { customerComms: async () => x.comms })
let asked, claude
fake("@anthropic-ai/sdk", { default: class { messages = { create: async (p) => { asked = p; return { stop_reason: "end_turn", content: [{ type: "text", text: claude }] } } } } })
const { buildEvidencePack, saveEvidence } = await import("../src/lib/dispute-evidence.ts")
const { writeResponse } = await import("../src/lib/dispute-writer.ts")
process.env.ANTHROPIC_API_KEY = "test"

const address = { name: "Test Person", address1: "1 Test Street", city: "Test", zip: "T1", country: "Ireland" }
globalThis.fetch = async (_url, init) => {
  const { query: q } = JSON.parse(init.body)
  if (/refunds\(first/.test(q)) return Response.json(x.refunds ? { data: { order: { refunds: x.refunds } } } : { errors: [{ message: "timeout" }] })
  const order = /numberOfOrders/.test(q) ? { customer: { numberOfOrders: "3", createdAt: "2026-01-05T10:00:00Z" } }
    : /transactions/.test(q) ? { transactions: [{ kind: "SALE", status: "SUCCESS", createdAt: "2026-12-01T10:00:00Z", paymentDetails: { avsResultCode: x.avs, cvvResultCode: "M" } }] }
    : /fulfillments/.test(q) ? { fulfillments: x.delivered ? [{ createdAt: "2026-12-02T10:00:00Z", deliveredAt: "2026-12-09T10:00:00Z", trackingInfo: [{ company: "Post", number: "T123" }] }] : [] }
    : { id: "gid://shopify/Order/9", name: "#1042", createdAt: "2026-12-01T10:00:00Z", email: "test@example.test", billingAddress: address, shippingAddress: address, lineItems: { nodes: [] } }
  return Response.json({ data: /dispute\(id/.test(q) && !/disputeEvidence/.test(q)
    ? { dispute: { status: "NEEDS_RESPONSE", initiatedAt: "2026-12-20T10:00:00Z", amount: { amount: "50.00", currencyCode: "EUR" }, reasonDetails: { reason: x.reason }, order: { id: "gid://shopify/Order/9" } } }
    : { order, shop: { primaryDomain: { url: "https://example.test" } }, dispute: { disputeEvidence: { id: "e1", submitted: false } }, shopifyPaymentsAccount: null } })
}
const pack = async (o = {}) => { Object.assign(x, o); return buildEvidencePack("Walsh & Farley", "gid://shopify/ShopifyPaymentsDispute/1") }
const text = (p) => p.fields.uncategorizedText
beforeEach(() => { x = { reason: "FRAUDULENT", avs: "Y", delivered: true, refunds: [], comms: { found: false, threads: [], note: NONE } } })

test("a returning customer: only the number of orders, never that none was disputed", async () => {
  const p = await pack()
  assert.match(text(p), /Returning customer: 2 earlier order\(s\), customer since 2026-01-05/)
  assert.doesNotMatch(text(p) + p.filesNeeded.join(), /none disputed|not disputed/)
  assert.ok(p.filesNeeded.some((f) => f.startsWith("Customer history")))
})

test("'the billing address was verified' only when street and postal code both match", async () => {
  for (const avs of ["Y", "X", "D", "M", "F"]) assert.match(text(await pack({ avs })), /the billing address was verified/, avs)
  for (const avs of ["A", "B", "P", "W", "Z", "N", undefined]) assert.doesNotMatch(text(await pack({ avs })), /was verified/, avs)
  assert.equal((await pack({ avs: "A" })).checks.find((c) => c.label.startsWith("Address check")).ok, true) // the check list stays
})

test("'did not use the guarantee' only when the emails were read and there are none", async () => {
  const used = /customer did not use it/, ask = /guarantee from delivery\. \[CS: did the customer ask/
  assert.match(text(await pack()), used)
  const mail = { found: true, note: null, threads: [{ subject: "Refund", createdAt: "2026-12-11T10:00:00Z", url: "", messages: [{ at: "2026-12-11T10:00:00Z", from: "customer", text: "I want my money back" }] }] }
  const notRead = ["CommsLayer: 429", "COMMSLAYER_TOKEN isn't set, so customer emails couldn't be read.", "The order has no customer email."].map((note) => ({ found: false, threads: [], note }))
  for (const comms of [mail, ...notRead]) {
    const p = await pack({ comms })
    assert.match(text(p), ask, comms.note)
    assert.doesNotMatch(text(p) + p.fields.refundRefusalExplanation, /did not use it|did not contact us|did not request/, comms.note)
    assert.match((await saveEvidence("Walsh & Farley", "1", p.fields)).error, /\[CS:/) // never saved before a person looked
  }
})

test("refunds that can't be read are named, never 'none'; a refund that was made needs no line", async () => {
  const p = await pack({ refunds: null })
  assert.match(text(p), /\[CS: did the customer ask/)
  assert.ok(p.missing.includes("refunds (timeout)"))
  assert.deepEqual((({ ok, detail }) => [ok, detail])(p.checks.find((c) => c.label === "Refunds on the order")), [null, "could not be read"])
  const paid = text(await pack({ refunds: [{ createdAt: "2026-12-15T10:00:00Z", totalRefundedSet: { shopMoney: { amount: "10.00", currencyCode: "EUR" } } }] }))
  assert.match(paid, /guarantee from delivery\n/)
})

test("'received' only with a delivery scan", async () => {
  assert.match(text(await pack()), /authorised and received this order/)
  assert.match(text(await pack({ delivered: false })), /authorised this order/)
})

test("no guess of the chance to win: not in the pack, not asked from Claude, and never a file", async () => {
  const p = await pack()
  const text = "EXECUTIVE SUMMARY\nThe parcel was delivered.\n\nCONCLUSION\nPlease decide for the store."
  const files = "EVIDENCE FILES NEEDED\n- Delivery confirmation\n- Order page"
  for (const end of ["", "\nWIN PROBABILITY: High"]) { // an answer in the old form still gives the same text and files
    claude = `${text}\n\n---\n${files}${end}`
    assert.deepEqual(await writeResponse(p), { text, files: ["Delivery confirmation", "Order page"] })
  }
  assert.doesNotMatch(asked.system + asked.messages[0].content + JSON.stringify(p), /win ?(chance|prob)|strength/i)
  assert.match(asked.system, /EVIDENCE FILES NEEDED\n\[- one file per line[^\n]*\]\n\nPRIORITISE PER REASON/)
})
