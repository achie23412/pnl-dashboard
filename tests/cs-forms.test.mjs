// The customer service forms, clicked through without a browser: Refunds, Store Credit and Disputes (31 Dec 2026).
// Made-up orders, nothing leaves this computer. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

stub("@/lib/live", ["useLiveReload"])
Object.assign(globalThis.__app, { useLiveReload: () => null })
const W = "Walsh & Farley"
const kept = {}
let asked, answer
globalThis.window = { location: { search: "" }, confirm: () => true, addEventListener() {}, removeEventListener() {} }
globalThis.confirm = () => true
globalThis.document = { visibilityState: "visible", getElementById: () => null, addEventListener() {}, removeEventListener() {} }
globalThis.localStorage = { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v } }
globalThis.setInterval = () => 0 // the page's own timers would keep the test open
const ORDERS = {
  1042: { order_number: "#1042", shopify_order_id: "91", total: 50, customer_email: "one@example.test" },
  1055: { order_number: "#1055", shopify_order_id: "92", total: 100, customer_email: "two@example.test" },
}
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url), "http://x"), method = init.method || "GET"
  if (method !== "GET") asked.push({ path: u.pathname + u.search, method, body: init.body ? JSON.parse(init.body) : null })
  const own = answer(u, method)
  if (own) return own
  if (u.pathname === "/api/shopify-order") {
    const o = ORDERS[u.searchParams.get("order").replace("#", "")]
    return Response.json({ store: W, currency: "EUR", created_at: "2026-12-01T10:00:00Z", refunded: 0, open_disputes: [], fulfillment_status: null, financial_status: "paid", items: [{ title: `Coat of ${o.order_number}`, variant: "M", qty: 1, price: o.total, product_id: "1" }], ...o })
  }
  return Response.json({ rows: [], byId: {}, last: { ran_at: new Date().toISOString() } })
}
beforeEach(() => { asked = []; answer = () => null })

const input = (page, placeholder) => page.find((p, t) => t === "input" && p.placeholder === placeholder)
const button = (page, text) => page.find((p) => p.onClick && textOf(p.children) === text)
const field = (page, label) => page.find((p) => String(p.label || "").startsWith(label) && p.children)
const inside = (props) => [].concat(props.children).flat().find((c) => c?.props && "value" in c.props).props
const type = (props, value) => props.onChange({ target: { value } })
const pickStore = (page) => page.find((p) => p.placeholder === "Pick store").onChange(W)
const find = async (page, no) => { type(input(page, "#1042"), no); button(page, "Find").onClick(); await page.settle() }

test("Refunds: another order number after Find lets go of the found order, so the refund is logged on the typed one", async () => {
  const page = open((await load("src/app/refunds/page.tsx")).default)
  await page.settle()
  pickStore(page)
  await find(page, "1042")
  const amount = () => inside(field(page, "Refund amount"))
  assert.equal(amount().value, "50")
  type(amount(), "12")
  assert.equal(amount().value, "12")
  type(input(page, "#1042"), "1055")
  assert.equal(page.all((p) => textOf(p.children) === "Coat of #1042").length, 0)
  assert.equal(amount().value, "") // the amount typed for the first order is gone too
  type(amount(), "30")
  button(page, "Log refund").onClick()
  await page.settle()
  const sent = asked.find((a) => a.method === "POST" && a.path.startsWith("/api/cs-log"))
  assert.deepEqual([sent.body.order_number, sent.body.shopify_order_id, sent.body.items, sent.body.amount], ["1055", undefined, [], "30"])
})

test("Refunds: the amount follows the second order after Find", async () => {
  const page = open((await load("src/app/refunds/page.tsx")).default)
  await page.settle()
  pickStore(page)
  await find(page, "1042")
  type(inside(field(page, "Refund amount")), "12")
  type(page.find((p, t) => t === "input" && p.inputMode === "decimal" && p.value === "24"), "100") // 12 of 50 = 24%
  await find(page, "1055")
  assert.equal(inside(field(page, "Refund amount")).value, "100")
})

test("Refunds: Delete that the server refuses says why, next to the button; the refund stays", async () => {
  const row = { id: 7, store: W, order_number: "#1042", shopify_order_id: "91", amount: 10, currency: "EUR", amount_eur: 10, refund_date: new Date().toISOString().slice(0, 10), created_at: new Date().toISOString(), refund_type: "partial", reason: "size_too_small", reason_note: "Too small", approval_status: "not_needed", shopify_status: "not_refunded", threat: false, items: [], attachments: [] }
  const refuse = "Only the Owner can delete a logged refund or store credit."
  let status = 403
  answer = (u, m) => (u.pathname !== "/api/cs-log" ? null : m === "DELETE" ? Response.json(status === 200 ? { ok: true } : { error: refuse }, { status }) : Response.json({ rows: [row], history: [] }))
  const { RefundDetail } = await load("src/components/RefundDetail.tsx")
  const page = open((await load("src/app/refunds/page.tsx")).default)
  await page.settle()
  for (const p of page.all((p) => p.onClick && /^(▸|▾|Open|Details|More|Edit)/.test(textOf(p.children)))) p.onClick({ stopPropagation() {} })
  const list = () => page.all((_p, t) => t === RefundDetail)
  if (!list().length) for (const p of page.all((p, t) => t === "tr" && p.onClick)) p.onClick({ stopPropagation() {}, target: {} })
  assert.equal(list().length, 1)
  const detail = open(RefundDetail, list()[0])
  await detail.settle()
  button(detail, "Delete").onClick()
  await detail.settle()
  assert.equal(detail.all((p, t) => t === "span" && p.children === refuse).length, 1)
  assert.equal(list().length, 1)
  status = 200
  button(detail, "Delete").onClick()
  await detail.settle()
  assert.equal(list().length, 0)
})

test("a proof file that can't be removed says why", async () => {
  answer = (u, m) => (m === "DELETE" ? Response.json({ error: "Could not read the files" }, { status: 500 }) : Response.json({ history: [] }))
  const { RefundDetail } = await load("src/components/RefundDetail.tsx")
  const detail = open(RefundDetail, { row: { id: 7, store: W, order_number: null, amount: 10, currency: "EUR", reason: "size_too_small", refund_type: "partial", attachments: [{ path: "refunds/7/1-a.png", name: "a.png", size: 1 }] }, by: "Test", onChange: () => assert.fail("nothing changed"), onDelete: async () => null })
  await detail.settle()
  button(detail, "×").onClick()
  await detail.settle()
  assert.equal(detail.all((p, t) => t === "span" && p.children === "Could not read the files").length, 1)
})

test("Store Credit: a percentage works the amount out again after one was typed", async () => {
  const page = open((await load("src/app/store-credit/page.tsx")).default)
  await page.settle()
  pickStore(page)
  await find(page, "1042")
  const amount = () => inside(field(page, "Credit amount"))
  button(page, "60%").onClick()
  assert.equal(amount().value, "30")
  type(amount(), "20")
  assert.equal(amount().value, "20") // typed = stays
  button(page, "80%").onClick()
  assert.equal(amount().value, "40")
  type(amount(), "20")
  type(input(page, "%"), "50")
  assert.equal(amount().value, "25")
})

test("Store Credit: an amount typed for one order isn't kept for the next order or store", async () => {
  const page = open((await load("src/app/store-credit/page.tsx")).default)
  await page.settle()
  pickStore(page)
  const amount = () => inside(field(page, "Credit amount"))
  await find(page, "1042")
  button(page, "60%").onClick()
  type(amount(), "20")
  await find(page, "1055")
  assert.equal(amount().value, "60")
  type(amount(), "20")
  pickStore(page)
  button(page, "Find").onClick()
  await page.settle()
  assert.equal(amount().value, "60")
})

test("Disputes: Evidence sent, Undo, and an error when it isn't saved", async () => {
  const d = { key: "k1", store: W, id: "gid://shopify/ShopifyPaymentsDispute/1", type: "CHARGEBACK", status: "NEEDS_RESPONSE", order_name: "#1042", amount: 50, currency: "EUR", evidence_due_by: new Date(Date.now() + 5 * 86400000).toISOString(), decision: "fight", evidence: {}, note: "", submitted_at: null, evidence_sent: false }
  let fail = null
  answer = (u, m) => {
    if (u.pathname !== "/api/disputes") return null
    if (m === "GET") return Response.json({ disputes: [structuredClone(d)], stores: [] })
    if (fail) return Response.json({ error: fail }, { status: 500 })
    const on = asked.at(-1).body.submitted
    if (on !== undefined) Object.assign(d, { submitted_at: on ? new Date().toISOString() : null, evidence_sent: on })
    return Response.json({})
  }
  const page = open((await load("src/app/disputes/page.tsx")).default)
  await page.settle()
  page.find((p, t) => t === "tr" && p.onClick).onClick()
  const has = (text) => page.all((p) => p.onClick && textOf(p.children) === text).length
  assert.deepEqual([has("Evidence sent"), has("Undo")], [1, 0])
  fail = "database is down"
  button(page, "Evidence sent").onClick()
  await page.settle()
  assert.equal(page.all((p) => p.tone === "error" && /Couldn.t save this dispute: database is down/.test(textOf(p.children))).length, 1)
  fail = null
  button(page, "Evidence sent").onClick()
  await page.settle()
  assert.deepEqual([has("Evidence sent"), has("Undo"), page.all((p) => p.tone === "error").length], [0, 1, 0])
  d.evidence_sent = false // hours later, Shopify still asks for an answer
  button(page, "Save").onClick()
  await page.settle()
  assert.deepEqual([has("Evidence sent"), has("Undo")], [1, 1])
  button(page, "Undo").onClick()
  await page.settle()
  assert.equal(asked.at(-1).body.submitted, false)
  assert.deepEqual([has("Evidence sent"), has("Undo")], [1, 0])
})

test("Workflows counts a dispute like the Disputes page: an old click on Evidence sent doesn't hide it", async () => {
  const d = (id, evidence_sent) => ({ id, status: "NEEDS_RESPONSE", evidence_due_by: null, submitted_at: "2026-12-01T10:00:00Z", evidence_sent })
  answer = (u) => u.pathname === "/api/disputes" ? Response.json({ disputes: [d(1, false), d(2, true)] })
    : u.pathname === "/api/workflows" ? Response.json({ refreshRuns: [], refreshError: null, risky: { now: 0, notTold: 0 }, qualityOpen: 0, priceAsked: 0, commslayer: 0, scans24h: { total: 0, failed: 0, last: null } }) : Response.json({}, { status: 500 })
  const page = open((await load("src/app/workflows/page.tsx")).default)
  await page.settle()
  assert.equal(page.all((p) => p.children === "1 to act").length, 1)
})
