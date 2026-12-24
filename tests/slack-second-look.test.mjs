// The second look at the supplier-chat fixes: what a failed read, an old ✅ or a partly refunded order did right after the
// deploy. Real files; Slack, Shopify and the database are fake, nothing is posted. (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const WF = "Walsh & Farley"
const none = async () => null
const slack = { root: null, history: {}, posts: [] }
fake("@/lib/coach-report", {
  slackApi: async (method, p) => {
    if (method === "conversations.replies") return { messages: slack.replies || (slack.root ? [slack.root] : []) }
    if (method === "conversations.history") { const h = slack.history[p.channel]; if (h instanceof Error) throw h; return { messages: h || [] } }
    if (method === "chat.postMessage") slack.posts.push(p.text)
    if (method === "users.info") return { user: { name: "Test-USAdrop" } }
    return {}
  },
  slackPaused: async () => true, setSlackPaused: none, postText: none,
})
fake("@/lib/slack-channels", { channelId: async (n) => { if (n !== "usadrop-open-orders") throw new Error("not there"); return "C1" }, channelName: (t, s) => (t === "open-orders" && s === "usadrop" ? "usadrop-open-orders" : `${s}-${t}`), TOPICS: ["open-orders"], TEAM_CHANNELS: [], supplierForOrder: () => "usadrop" })
const shop = { orders: [] }
fake("@/lib/gmc-health", { shopify: async () => ({ orders: shop.orders }), shopifyGql: none })
const address = { orders: [] }
fake("@/lib/address-slack", { shopifyAddressErrors: async () => ({ orders: address.orders, errors: [], stats: {} }) })
fake("@/lib/dispute-comms", { addressCaseComms: async () => ({ found: new Map(), error: null }) })
fake("@/lib/usadrop-switch", { loadUsadropSwitch: async () => ({}), isUsadropOrderNo: () => true, isUsadropOrder: () => true, hasSwitched: () => true, clearUsadropSwitchCache: none })
fake("@/lib/usadrop-agreed", { findAboveAgreed: async () => [], titleKey: (t) => t })
fake("@/lib/usadrop-invoice-prices", { billedWithQuotes: async () => [] })
fake("@/lib/usadrop-invoices", { readInvoiceCredits: async () => [], readInvoiceOrders: async () => ({ orders: [] }) })
fake("@/lib/usadrop-order-quotes", { loadOrderQuotes: async () => new Map() })
fake("@/lib/usadrop-prices", { loadUsadropPrices: async () => ({ rows: [], map: new Map() }) })
fake("@/lib/usadrop-quote-sheet", { QUOTE_SHEET_ID: "x" })
fake("@/lib/supplier-cancels", { markSupplierCancelled: none, cancelKey: (s, o) => `${s}|${String(o).replace(/\D/g, "")}`, loadSupplierCancels: async () => ({ rows: [], set: new Set() }) })
for (const [name, names] of Object.entries({ shipgoods: ["fetchOrderCostItems", "mapStoreName"], "seventeen-track": ["carrierTracks", "has17track"], "usadrop-cogs": ["usadropOrderCosts", "fetchUsadropQuotes", "usadropQuoteForHandle"], "tracking-slack": ["openOrderIssues"] })) fake(`@/lib/${name}`, Object.fromEntries(names.map((n) => [n, none])))
globalThis.fetch = async () => Response.json({ orders: [], invoices: [] })

const { readThread, getCaseById } = await import("../src/lib/slack-cases.ts")
const { syncAddressCases, syncCreditCases } = await import("../src/lib/case-sources.ts")
const { findAsks } = await import("../src/lib/slack-asks.ts")

const AT = "2026-12-18T10:00:00.000Z"
const kase = (x = {}) => ({ id: 1, kind: "credits", key: "usadrop|2026-W51", supplier: "usadrop", store: null, order_number: null, product: null, title: "Supplier credits, week 51", fields: [], status: "waiting_supplier", channel: "C1", ts: "100.1", overdue: false, needs_look: false, supplier_replied_at: null, reminders: 0, last_reminder_at: null, opened_at: AT, closed_at: null, updated_at: AT, data: {}, history: [], ...x })

test("a ✅ from before this version doesn't close the reopened message once more; a new ✅ does", async () => {
  const db = fakeDb({ slack_cases: [kase({ history: [{ at: AT, by: "Slack tick", text: "status → solved" }] })], sync_status: [] })
  const tick = (count) => { slack.root = { ts: "100.1", bot_id: "B", reactions: [{ name: "white_check_mark", count }] } }
  tick(1)
  await readThread(await getCaseById(1))
  assert.equal(db.tables.slack_cases[0].closed_at, null)
  await readThread(await getCaseById(1))
  assert.equal(db.tables.slack_cases[0].closed_at, null)
  tick(2)
  await readThread(await getCaseById(1))
  assert.equal(db.tables.slack_cases[0].status, "resolved")
  // Never ticked before: the first ✅ closes it, as always
  const other = fakeDb({ slack_cases: [kase({ history: [{ at: AT, by: "bot", text: "opened" }] })], sync_status: [] })
  tick(1)
  await readThread(await getCaseById(1))
  assert.equal(other.tables.slack_cases[0].status, "resolved")
})

test("a partly refunded order is live, but not when every product on it was refunded (only shipping kept)", async () => {
  const order = (refunds) => ({ id: 9, name: "#1150", created_at: AT, financial_status: "partially_refunded", fulfillments: [], shipping_address: { address1: "1 Test Road", city: "Dublin", country: "Ireland" }, line_items: [{ id: 1, title: "Wool Coat", quantity: 2 }, { id: 2, title: "Shipping Protection", quantity: 1 }], refunds })
  address.orders = [{ order_number: "1150", store: WF, status: "address_error", problem: "house number missing" }]
  const opened = async (refunds) => {
    const db = fakeDb({ slack_cases: [], sync_status: [], todos: [] })
    shop.orders = [order(refunds)]
    await syncAddressCases("http://x", {})
    return db.tables.slack_cases.filter((c) => c.kind === "address" && !c.closed_at).length
  }
  const line = (quantity) => [{ refund_line_items: [{ line_item_id: 1, quantity }] }]
  assert.equal(await opened([{ refund_line_items: [] }]), 1) // 10% goodwill: still to be shipped
  assert.equal(await opened(line(1)), 1)
  assert.equal(await opened(line(2)), 0) // was a new "address error" message in the supplier's chat
  assert.equal(await opened([...line(1), ...line(1)]), 0)
})

test("the credit check says it when the credits messages can't be read", async () => {
  const db = fakeDb({ slack_cases: [], sync_status: [], cs_product_flags: [] })
  const all = async () => (await syncCreditCases("http://x", {})).errors
  assert.deepEqual(await all(), [])
  // Only the back-check's own read fails: it is the last one of the run
  let n = 0
  db.fail = (t, a) => { if (t === "slack_cases" && a === "select") n++; return null }
  await all()
  const last = n
  n = 0
  db.fail = (t, a) => (t === "slack_cases" && a === "select" && ++n === last ? "timeout" : null)
  assert.deepEqual(await all(), ["credit check: timeout"])
})

test("questions in Slack: nothing is saved over the last list when that list can't be read", async () => {
  const saved = { threads: { "C1:1": { latest: "1", last: null } }, asks: [{ key: "slack-ask:C1:5", channel: "C1", at: AT }] }
  const db = fakeDb({ slack_cases: [], sync_status: [{ key: "slack-asks", result: saved }] })
  const list = () => db.tables.sync_status.find((r) => r.key === "slack-asks").result
  for (const table of ["sync_status", "slack_cases"]) {
    db.fail = (t, a) => (t === table && a === "select" ? "timeout" : null)
    assert.match((await findAsks()).errors.join(), /timeout/)
    assert.deepEqual(list(), saved)
  }
  db.fail = () => null
  slack.history.C1 = new Error("ratelimited")
  await findAsks()
  assert.deepEqual(list().asks, saved.asks) // this chat couldn't be read: its question stays
  slack.history.C1 = []
  await findAsks()
  assert.deepEqual(list().asks, [])
})

test("a question under an out-of-stock message: only on the To-do when nothing handled it yet (24 Dec 2026)", async () => {
  const day = 86400, now = Math.floor(Date.now() / 1000), rootTs = `${now - 2 * day}.000100`, lastTs = `${now - day}.000100`
  const root = { ts: rootTs, bot_id: "B", text: "*OUT OF STOCK*" }, reply = { ts: lastTs, thread_ts: rootTs, user: "USUPPLIER", text: "Dear, it is back in stock, can you check if we can ship it?" }
  const asks = async (more) => {
    const db = fakeDb({ slack_cases: more ? [{ id: 1, kind: "stock", status: "checking", channel: "C1", ts: rootTs, needs_look: false, closed_at: null, data: {}, ...more }] : [], sync_status: [] })
    slack.history.C1 = [{ ...root, reply_count: 1, latest_reply: lastTs }]
    slack.replies = [root, reply]
    try { await findAsks() } finally { slack.replies = null; slack.history.C1 = [] }
    return db.tables.sync_status.find((r) => r.key === "slack-asks").result.asks.length
  }
  assert.equal(await asks(null), 1)
  assert.equal(await asks({}), 1)
  assert.equal(await asks({ needs_look: true }), 0) // it is on Supplier chats, with its own to-do
  assert.equal(await asks({ status: "resolved", closed_at: new Date((now - day + 600) * 1000).toISOString() }), 0) // done after that message
  assert.equal(await asks({ status: "resolved", closed_at: new Date((now - 2 * day) * 1000).toISOString() }), 1) // asked after it was closed
})
