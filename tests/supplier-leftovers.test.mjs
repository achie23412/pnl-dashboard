// The quotation alert, the credits step of the 2-hourly run and the Inbox complaints after a failed save or read. Real
// files; the database and Slack are fake, nothing is posted. (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"
import { stepError } from "../src/lib/cron-step-error.ts"

const none = async () => null
const slack = { posts: [], down: false }
fake("@/lib/coach-report", { postText: async (_c, text) => { if (slack.down) throw new Error("slack down"); slack.posts.push(text); return "1.1" }, slackPaused: async () => false })
fake("@/lib/slack-channels", { channelId: async () => "C1", channelName: () => "c" })
fake("@/lib/slack-cases", { openCase: none, patchCase: none, getCase: none, openCases: async () => [], syncToSlack: none, withProductId: (x) => x, tagSupplier: () => "", SUPPLIER_NAME: {}, CLOSED: [] })
fake("@/lib/usadrop-cogs", { usadropProductUnits: none, fetchUsadropQuotes: none, usadropQuoteForHandle: none })
fake("@/lib/product-quotes", { LIVE_STORES: {}, fetchLiveProducts: none, usdRates: none, loadQuotes: async () => [{ id: "1", store: "Walsh & Farley", status: "waiting", source_url: null }], saveQuoteChanges: none, quoteBase: (x) => x })
fake("@/lib/usadrop-quote-sheet", { QUOTE_SHEET_URL: "x", STORE_COUNTRY: {}, addToQuoteSheet: none, importSheetQuotes: none })
fake("@/lib/deleted-quotes", { dropDeletedQuotes: async () => ({ removed: [], hidden: 0, sheet: { removed: 0, moved: 0, answered: [] } }) })
fake("@/lib/live-quote-rows", { liveQuoteRows: async () => ({ rows: [] }), soldNeedingQuote: () => [] })
fake("@/lib/shipgoods-old-quotes", { oldQuoteFor: none, oldTotalUsd: none, oldQuoteText: none })
fake("@/lib/pnl-refresh", { kickPnl: none })
fake("@/lib/shipgoods", { fetchOrderCostItems: none, mapStoreName: (s) => s })
fake("@/lib/qc-trigger", { productInfo: none, NOT_A_PRODUCT: /x^/ })
const run = { cases: {} }
fake("@/lib/price-slack", { runPriceSlack: async () => ({ sync: {}, post: {} }) })
fake("@/lib/case-run", { runCasesFull: async () => run.cases })
fake("@/lib/cron-health", { cronLogged: (_n, f) => f })
fake("@/lib/commslayer", Object.fromEntries(["cl", "clAll", "pool", "commslayerTokens", "inboxNames", "conversationUrl", "storeFromName", "priorityOf", "detailsFromMessages", "withDetails", "sortInbox", "RateLimited", "SLA_HOURS"].map((n) => [n, none])))
const { quotationAlert } = await import("../src/lib/case-costs.ts")
const { GET: cron } = await import("../src/app/api/cron/price-deductions/route.ts")
const { GET: inbox } = await import("../src/app/api/inbox/route.ts")
const { NextRequest } = await import("next/server")
process.env.SLACK_BOT_TOKEN = "fake"
process.env.CRON_SECRET = "fake"

const sent = (db) => db.tables.sync_status.find((r) => r.key === "quote-alert")?.result
const world = (tables = {}) => { slack.posts = []; slack.down = false; return fakeDb({ sync_status: [], ...tables }) }

test("quotation alert: once a day, and not at all when 'sent today' can't be saved", async () => {
  let db = world()
  assert.equal((await quotationAlert("http://x", [])).posted, true)
  assert.equal((await quotationAlert("http://x", [])).posted, false)
  assert.equal(slack.posts.length, 1)
  db = world()
  // Only the "sent today" row can't be saved
  const from = db.from
  db.from = (t) => { const q = from(t), up = q.upsert; q.upsert = (v, o) => (v.key === "quote-alert" ? Promise.resolve({ error: { message: "timeout" } }) : up(v, o)); return q }
  for (let i = 0; i < 2; i++) assert.match((await quotationAlert("http://x", [])).why, /could not save/)
  assert.deepEqual(slack.posts, [])
})

test("quotation alert: Slack didn't take it = the next run posts it", async () => {
  const before = { date: "2026-12-01", keys: ["a"] }
  const db = world({ sync_status: [{ key: "quote-alert", result: before }] })
  slack.down = true
  await assert.rejects(quotationAlert("http://x", []), /slack down/)
  assert.deepEqual(sent(db), before)
  slack.down = false
  assert.equal((await quotationAlert("http://x", [])).posted, true)
  assert.deepEqual([slack.posts.length, sent(db).keys], [1, ["a"]])
})

test("2-hourly run: what the credits step couldn't read reaches Automations; a good run and sheet remarks don't", async () => {
  const seen = async (cases) => { run.cases = cases; return stepError(await (await cron(new NextRequest("http://x/api", { headers: { authorization: "Bearer fake" } }))).json()) }
  assert.equal(await seen({ credits: { items: 0, errors: [] }, costs: { errors: ["row 12: no price"] } }), null)
  assert.equal(await seen({ credits: { items: 0, errors: ["ShipGoods invoices: HTTP 500", "credit check: timeout"] } }), "credits_check: ShipGoods invoices: HTTP 500; credit check: timeout")
  assert.equal(await seen({ credits: { error: "boom" } }), "credits_check: boom")
  assert.equal(await seen({ address: { check: { error: "17TRACK" } }, credits: { items: 1, errors: [] } }), "address_check: 17TRACK")
})

test("Inbox complaints: all of them, newest first, and a failed read is an error", async () => {
  const rows = Array.from({ length: 2300 }, (_, i) => ({ id: i + 1, complaint: i !== 5, updated_at: new Date(1.7e12 + i * 60000).toISOString() }))
  const db = world({ cs_tickets: rows })
  const get = () => inbox(new NextRequest("http://x/api/inbox?only=complaints"))
  const got = (await (await get()).json()).rows
  assert.deepEqual([got.length, got[0].id, got.at(-1).id], [2299, 2300, 1])
  db.fail = () => "timeout"
  const bad = await get()
  assert.deepEqual([bad.status, (await bad.json()).error], [500, "cs_tickets: timeout"])
})
