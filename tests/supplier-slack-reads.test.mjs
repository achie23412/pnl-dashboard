// Slack and supplier-case code after a failed read, a changed dispute id or a question from our own team. Real files; the
// database, Slack and Shopify are fake, nothing is posted. (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake, fakeDb } from "./fake-app.mjs"
import { GUESS_TEXT, IMPORTED_BY, refundTag } from "../src/lib/refund-rows.ts"

const WF = "Walsh & Farley"
const NAME = { usadrop: "USAdrop", shipgoods: "ShipGoods" }
const slack = { posts: [], thread: [], opened: [], patched: [], said: [] }
const none = async () => null
fake("@/lib/coach-report", {
  postText: async (channel, text, _a, _b, thread) => { slack.posts.push({ text, thread: thread || null }); return `9.${slack.posts.length}` },
  slackApi: async () => ({ messages: slack.thread }), slackPaused: async () => false, setSlackPaused: none,
})
fake("@/lib/slack-channels", { channelId: async () => "C1", channelName: () => "c", supplierForOrder: () => "usadrop" })
fake("@/lib/slack-cases", {
  openCase: async (c) => { slack.opened.push(c); return { created: true, case: c } }, patchCase: async (c, p) => { slack.patched.push(p); return c }, getCase: none, openCases: async () => [], setCaseData: none,
  getCaseById: async (id) => ({ id, key: `${WF}|Wool Coat`, kind: "price", store: WF, data: { offer: { next: "15" } }, fields: [], closed_at: agreed.closed_at }),
  applyReplyTo: (_c, words, fromSupplier) => { slack.said.push({ words, fromSupplier }); return null }, isInternal: (u) => u === "TEAM",
  KIND: {}, SUPPLIER_NAME: NAME, CLOSED: ["resolved"], channelNameFor: () => "", tagSupplier: () => "", loadHolidays: async () => [], saveHolidays: none, scorecard: async () => [], isOrderKind: () => false, STATUS_LABEL: {},
})
for (const [name, names] of Object.entries({
  "gmc-health": ["shopify", "shopifyGql"], "address-slack": ["shopifyAddressErrors"], shipgoods: ["fetchOrderCostItems", "mapStoreName"], "dispute-comms": ["addressCaseComms"], "seventeen-track": ["carrierTracks", "has17track"],
  "usadrop-cogs": ["usadropOrderCosts", "usadropProductUnits", "fetchUsadropQuotes", "usadropQuoteForHandle"], "usadrop-order-quotes": ["loadOrderQuotes"], "usadrop-invoice-prices": ["billedWithQuotes"], "slack-buttons": ["loadButtons", "saveButtons"],
  "case-more": ["announce", "addHoliday"], "case-run": ["pushAll"], "qc-trigger": ["syncQcSlack"], "pnl-refresh": ["kickPnl"], "shipgoods-old-quotes": ["oldQuoteFor", "oldTotalUsd", "oldQuoteText"],
})) fake(`@/lib/${name}`, Object.fromEntries(names.map((n) => [n, none])))
fake("@/lib/auth-role", { getRole: async () => "owner" })
const agreed = { answer: {}, closed_at: null }
fake("@/lib/price-slack", { syncPriceSlack: async () => agreed.answer })
fake("@/lib/product-quotes", { LIVE_STORES: {}, fetchLiveProducts: none, usdRates: none, loadQuotes: async () => [{ id: "1", store: WF, status: "waiting", source_url: null }], saveQuoteChanges: none, quoteBase: (x) => x })
fake("@/lib/usadrop-quote-sheet", { QUOTE_SHEET_ID: "x", QUOTE_SHEET_URL: "x", STORE_COUNTRY: {}, addToQuoteSheet: none, importSheetQuotes: none })
fake("@/lib/deleted-quotes", { dropDeletedQuotes: async () => ({ removed: [], hidden: 0, sheet: { removed: 0, moved: 0, answered: [] } }) })
fake("@/lib/live-quote-rows", { liveQuoteRows: async () => ({ rows: [] }) })

const { runDisputeSlack } = await import("../src/lib/dispute-slack.ts")
const { loadThreads } = await import("../src/lib/tracking-slack.ts")
const { syncCsLogCases } = await import("../src/lib/case-sources.ts")
const { readListThread } = await import("../src/lib/slack-lists.ts")
const { quotationAlert } = await import("../src/lib/case-costs.ts")
const { complaintEvents } = await import("../src/lib/product-complaints.ts")
const { POST: casesPost } = await import("../src/app/api/cases/route.ts")

// The database, with the unique to-do key the claims rely on
function world(tables = {}) {
  for (const k of Object.keys(slack)) slack[k] = []
  const db = fakeDb({ todos: [], sync_status: [], ...tables })
  const from = db.from
  db.from = (t) => {
    const q = from(t)
    if (t !== "todos") return q
    const insert = q.insert
    q.insert = (v) => (db.tables.todos.some((r) => r.auto_key === v.auto_key) ? Promise.resolve({ data: null, error: { message: "duplicate key" } }) : insert(v))
    return q
  }
  return db
}

// ---- Disputes: the same dispute got another id (…/OrderDisputeSummary/5 → …/ShopifyPaymentsDispute/5) ----
process.env.SLACK_BOT_TOKEN = "fake"
const OLD = "gid://shopify/OrderDisputeSummary/5", NEW = "gid://shopify/ShopifyPaymentsDispute/5"
const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString()
const dispute = (x = {}) => ({ key: `${WF}:${NEW}`, store: WF, id: NEW, type: "CHARGEBACK", status: "NEEDS_RESPONSE", amount: 40, currency: "EUR", order_name: "#1042", evidence_due_by: inHours(200), ...x })
const claimed = (id, ...steps) => steps.map((s) => ({ auto_key: `slack:dispute:${WF}:${id}:${s}` }))
const threads = (id) => [{ key: "dispute-threads", result: { threads: { [`${WF}:${id}`]: { ts: "1.1", channel: "C1", opened_at: "2026-12-20T10:00:00Z" } } } }]
const runDisputes = async (list) => {
  globalThis.fetch = async () => Response.json({ disputes: list, stores: [] })
  return runDisputeSlack("http://x", {})
}

test("a dispute posted under its old id is never posted again", async () => {
  world({ todos: claimed(OLD, "new"), sync_status: threads(OLD) })
  assert.deepEqual([await runDisputes([dispute()]), slack.posts], [{ posted: 0, replies: 0, errors: [] }, []])
  // Also when only the mark is left, or only the thread
  world({ todos: claimed(OLD, "new") })
  assert.equal((await runDisputes([dispute()])).posted + slack.posts.length, 0)
  world({ sync_status: threads(OLD) })
  assert.equal((await runDisputes([dispute()])).posted + slack.posts.length, 0)
})

test("its reminders go in the old thread, and one already sent under the old id isn't sent again", async () => {
  const db = world({ todos: claimed(OLD, "new", "due_3d"), sync_status: threads(OLD) })
  assert.equal((await runDisputes([dispute({ evidence_due_by: inHours(60) })])).replies, 0)
  assert.equal((await runDisputes([dispute({ evidence_due_by: inHours(20) })])).replies, 1)
  assert.deepEqual(slack.posts.map((p) => p.thread), ["1.1"])
  assert.equal((await runDisputes([dispute({ evidence_due_by: inHours(20) })])).replies, 0)
  assert.equal(db.tables.todos.length, 3)
  world({ todos: claimed(OLD, "new", "final"), sync_status: threads(OLD) })
  await runDisputes([dispute({ status: "LOST" })])
  assert.deepEqual(slack.posts, [])
})

test("the reminder goes by what the Disputes page counts as sent, not by an old click (31 Dec 2026)", async () => {
  const late = (x) => dispute({ evidence_due_by: inHours(60), submitted_at: inHours(-30), ...x })
  world({ todos: claimed(NEW, "new"), sync_status: threads(NEW) })
  assert.equal((await runDisputes([late({ evidence_sent: true })])).replies, 0)
  assert.equal((await runDisputes([late({ evidence_sent: false })])).replies, 1)
})

test("a new dispute is posted once; a failed read posts and saves nothing", async () => {
  let db = world()
  assert.equal((await runDisputes([dispute()])).posted, 1)
  assert.equal((await runDisputes([dispute()])).posted, 0)
  assert.equal(slack.posts.length, 1)
  db = world({ sync_status: threads(OLD) })
  db.fail = (t, a) => (t === "sync_status" && a === "select" ? "timeout" : null)
  await assert.rejects(runDisputes([dispute(), dispute({ key: `${WF}:x`, id: "x" })]), /couldn't be read: timeout/)
  assert.deepEqual([slack.posts, db.log], [[], []])
  db = world()
  db.fail = (t, a) => (t === "todos" && a === "select" ? "timeout" : null) // the old mark can't be looked up
  const r = await runDisputes([dispute()])
  assert.deepEqual([r.posted, r.errors, slack.posts, db.log], [0, [`${WF} #1042: timeout`], [], []])
})

test("order threads: a failed read is an error, not an empty list (PLATFORM-2)", async () => {
  const db = world()
  assert.deepEqual(await loadThreads(), {})
  db.fail = () => "timeout"
  await assert.rejects(loadThreads(), /couldn't be read: timeout/)
})

test("quotation alert: not posted when it can't be read if it already went out today (PLATFORM-5)", async () => {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" })
  const db = world({ sync_status: [{ key: "quote-alert", result: { date: today, keys: [] } }] })
  assert.equal((await quotationAlert("http://x", [])).why, "already today")
  db.fail = (t, a) => (t === "sync_status" && a === "select" ? "timeout" : null)
  const r = await quotationAlert("http://x", [])
  assert.deepEqual([r.posted, slack.posts], [false, []])
  assert.match(r.why, /could not check/)
})

test("accepting a price says so when the agreed price isn't saved (COGS-3)", async () => {
  world({ cs_product_flags: [] })
  const click = async () => { const r = await casesPost(new Request("http://x", { method: "POST", body: JSON.stringify({ action: "accept_price", id: 7 }) })); return [r.status, (await r.json()).error] }
  agreed.answer = { checked: 1, offers: 0, agreed: 0, error: "Wool Coat: the agreed price $15.00 isn't saved" }
  assert.deepEqual(await click(), [400, "Wool Coat: the agreed price $15.00 isn't saved"])
  agreed.answer = { checked: 1, offers: 0, agreed: 1 }
  assert.deepEqual(await click(), [200, undefined])
  // This one is saved and closed; another product's price isn't: no error on this click
  agreed.closed_at = "2026-12-22T10:00:00Z"
  agreed.answer = { checked: 2, offers: 0, agreed: 1, error: "Silk Scarf: the agreed price $4.00 isn't saved" }
  assert.deepEqual(await click(), [200, undefined])
  agreed.closed_at = null
})

test("our own question in an old list thread is not the supplier's answer (SUPPLIER-9)", async () => {
  world({ slack_cases: [{ id: 3, "data->>batch": "L1", kind: "change", order_number: "1145", store: WF, status: "waiting_supplier", fields: [] }] })
  const list = { id: 1, key: "L1", kind: "list", supplier: "usadrop", ts: "1.0", channel: "C1", data: { topic: "order-changes" } }
  slack.thread = [{ ts: "2.0", user: "TEAM", text: "1145 · Walsh & Farley – is this out of stock?" }, { ts: "3.0", user: "SUPPLIER", text: "1145 · Walsh & Farley – out of stock" }]
  await readListThread(list)
  assert.deepEqual(slack.said.map((s) => [s.fromSupplier, s.words.problem]), [[false, undefined], [true, "out of stock"]])
})

test("CS log cases: past 1,000 rows, no guessed reason, and no import marks in the text", async () => {
  const row = (id, x) => ({ id, created_at: "2026-12-20T10:00:00Z", store: WF, order_number: `#${2000 + id}`, reason: "damaged", reason_note: "The zip was broken", logged_by: "Tester", items: [{ title: "Wool Coat" }], ...x })
  const rows = Array.from({ length: 1200 }, (_, i) => row(i + 1, { reason: "changed_mind" }))
  rows.push(row(1201, { reason_note: `The zip was broken ${refundTag("901")} [extra]` }), row(1202, { logged_by: IMPORTED_BY, reason_note: `${GUESS_TEXT} ${refundTag("902")}` }), row(1203, { logged_by: IMPORTED_BY, reason_note: refundTag("903") }))
  world({ cs_refunds: rows, cs_store_credits: [], slack_cases: [], store_settings: [] })
  const r = await syncCsLogCases()
  assert.deepEqual(r.errors, [])
  assert.deepEqual(slack.opened.map((c) => [c.order_number, c.fields.find((f) => f.k === "Customer said").v]), [["3201", "The zip was broken"], ["3203", "-"]])
})

test("complaints show the note without the import's marks (CUSTOMER-1)", () => {
  const refund = (order, note) => ({ store: WF, refund_date: "2026-12-20", order_number: order, reason: "damaged", reason_note: note, conversation_url: null, items: [{ title: "Wool Coat", qty: 1 }] })
  assert.deepEqual(complaintEvents([refund("#1", `The zip was broken ${refundTag("901")} [extra]`), refund("#2", refundTag("902"))], []).map((e) => e.note), ["The zip was broken", null])
})

// The pages can't run in a test, so this only checks that they use the rules
test("the menu, the to-do list and the reports never count a failed read", () => {
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")
  assert.match(src("components/NavBar.tsx"), /if \(!v\) return[^\n]*\n\s*todosRead = started/)
  assert.doesNotMatch(src("components/NavBar.tsx"), /cogs_out_of_range/)
  // The saved list of the database is a finished one (lib/saved-todos.ts): it counts, but is never kept as today's own read
  assert.match(src("components/TodoPanel.tsx"), /if \(!today \|\| refreshing \|\| halfList \|\| savedAt\) return\n\s*writeCache\(CACHE_KEY/)
  assert.match(src("components/TodoPanel.tsx"), /if \(!today \|\| \(refreshing && !savedAt\) \|\| halfList\) return[^\n]*\n\s*const v: TodoPages/)
  assert.match(src("app/workflows/page.tsx"), /fetch\("\/api\/disputes"\)[^\n]*\n\s*if \(d\.error\) throw/)
  assert.match(src("app/api/todos/issues/route.ts"), /since: latest\([^\n]*c\.supplier_replied_at, c\.data\?\.last_reply_at\)/)
  assert.match(src("app/cs-reports/page.tsx"), /withoutReason\(shopify, log\)\) \{\s+if \(row\) continue/)
})
