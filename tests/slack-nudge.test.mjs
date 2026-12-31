// The bot as an assistant (owner, 24 Dec 2026: "why did this message get sent in here … don't spam your messages, keep it
// clean and lean"). Real files; Slack, Shopify and the database are made up, nothing goes over the network.
import test, { mock, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake as fakeModule, fakeDb } from "./fake-app.mjs"
const fake = (name, own = {}) => {
  const src = readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8")
  const names = Array.from(src.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm), (m) => m[1])
  fakeModule(`@/lib/${name}`, { ...Object.fromEntries(names.map((n) => [n, async () => null])), ...own })
}
const S = "Susan & Allen"
let db, sent, n, orders, quotes
for (const m of ["refund-cancel", "refund-pnl", "case-more", "issue-size-chart", "case-costs", "usadrop-api", "price-slack", "slack-asks", "case-product-id", "stock-auto", "seventeen-track", "usadrop-agreed", "usadrop-invoice-prices", "address-slack", "dispute-comms",
  "usadrop-invoices", "usadrop-order-quotes", "usadrop-prices", "usadrop-quote-sheet", "shipgoods", "supplier-cancels", "slack-channel-read", "product-quotes", "shopify-sessions"]) fake(m)
const reader = { until: null, does: null }
fake("ai-read", { aiReadUnclear: async (until) => { reader.until = until; reader.does?.() } })
fake("cost-week", { isWeeklyCost: () => false })
fake("gmc-health", { shopify: async () => ({ orders: [] }) })
fake("tracking-slack", { openOrderIssues: async () => ({ orders, errors: [] }) })
fake("usadrop-cogs", { usadropOrderCosts: async () => ({ orders: quotes, errors: [] }), fetchUsadropQuotes: async () => null })
fake("usadrop-switch", { loadUsadropSwitch: async () => ({ [S]: { order: 51037 } }), isUsadropOrderNo: () => true, hasSwitched: (sw, s) => !!sw[s] })
fake("slack-channels", { channelId: async (c) => c, TOPICS: [], channelName: (t) => t, supplierForOrder: () => "usadrop" })
fake("coach-report", { slackPaused: async () => false, slackApi: async (m, b) => {
  if (m === "chat.postMessage") { sent.push(b); return { ts: `1700000000.${String(++n).padStart(6, "0")}` } }
  return m === "conversations.replies" ? { messages: [{ ts: b.ts, bot_id: "B" }] } : {}
} })
const { requestKind, parseWords } = await import("../src/lib/slack-words.ts")
const { chinaDayHours, inChinaDay } = await import("../src/lib/slack-nudge.ts")
const { render } = await import("../src/lib/slack-cases.ts")
const { runCasesQuick, runCasesFull } = await import("../src/lib/case-run.ts")
const { postOpenToSlack, sendOneToSlack } = await import("../src/lib/qc-trigger.ts")
const { syncOrderCases } = await import("../src/lib/case-sources.ts")

const at = (t) => mock.timers.setTime(Date.parse(t))
const T0 = "2026-12-23T03:00:00.000Z" // Wednesday 11:00 in China
mock.timers.enable({ apis: ["Date"], now: Date.parse(T0) })
beforeEach(() => {
  at(T0); sent = []; n = 0; orders = []; quotes = []
  db = fakeDb({ slack_cases: [], sync_status: [], todos: [], cs_product_flags: [] })
  let id = 0
  db.defaults = { slack_cases: () => ({ id: ++id, channel: null, ts: null, reminders: 0, last_reminder_at: null, supplier_replied_at: null, overdue: false, needs_look: false, closed_at: null, opened_at: new Date().toISOString(), updated_at: new Date().toISOString() }) }
})
let nr = 100
const kase = (x = {}) => {
  const c = { ...db.defaults.slack_cases(), id: ++nr, kind: "change", key: `k${nr}`, supplier: "usadrop", store: S, order_number: "#51083", product: null, title: "Order #51083 (Susan & Allen) — Cancel", fields: [], status: "waiting_supplier", data: {}, history: [], ...x }
  db.tables.slack_cases.push(c)
  return c
}
// A teammate's own message in Slack that names an order
const theirs = (request, text, x = {}) => kase({ fields: [{ k: "Request", v: request }, { k: "Asked in Slack", v: text }, { k: "Supplier confirmed", v: "-" }], data: { dashboard_only: true, thread: { channel: "C1", ts: "1.1" }, base_at: new Date().toISOString(), outbox: [] }, ...x })
const posted = (x) => kase({ channel: "C2", ts: `5.${nr}`, ...x, data: { posted_at: T0, outbox: [], ...x.data } })
const row = (id) => db.tables.slack_cases.find((c) => c.id === id)
const quick = async () => { await runQuick(); return sent.splice(0).map((m) => m.text) }
// the run waits 0.7–1.1 s between Slack calls: not in a test
const real = globalThis.setTimeout
const runQuick = async () => { globalThis.setTimeout = (f, _ms, ...a) => real(f, 0, ...a); try { return await runCasesQuick("http://x", true) } finally { globalThis.setTimeout = real } }

test("a chat line is no request; a real one still is", () => {
  for (const t of ["*DO YOU HAVE 30EURO MARGINS ON ME?? I WILL SWITCH AND DO BUSINESS WITH SOMEONE ELSE*", "we switch to another supplier if this order stays so expensive", "any update on this order?", "#1095 - RTS, customer is requesting a refund instead", "I will change my mind haha", "nice, let's switch topic"]) assert.equal(requestKind(t), null, t)
  for (const t of ["#1215 can you change the size to M", "#1194 swap the colour to black instead", "please change it to XL", "switch it for the black one", "#1200 send the blue one instead", "can you update the order", "wrong item, please exchange this product"]) assert.equal(requestKind(t), "Change", t)
  assert.equal(requestKind("#51083 cancel order if we can still cancel it"), "Cancel")
  assert.equal(requestKind("#121016 can we still change the address?"), "Address")
})

test("the #1265 chat: the case that was opened from it closes by itself, nothing goes to Slack", async () => {
  const c = theirs("Change", "*DO YOU HAVE 30EURO MARGINS ON ME?? I WILL SWITCH AND DO BUSINESS WITH SOMEONE ELSE*", { order_number: "#1265", data: { dashboard_only: true, thread: { channel: "C1", ts: "1.1" }, base_at: "2026-12-22T03:00:00.000Z", outbox: ["old line"] } })
  assert.deepEqual(await quick(), [])
  assert.deepEqual([row(c.id).status, row(c.id).data.note, !!row(c.id).closed_at], ["resolved", "a chat message, not a request", true])
})

test("a real cancel without an answer: one short question with the order in it, once", async () => {
  const c = theirs("Cancel", "#51083 cancel order if we can still cancel it")
  at("2026-12-23T04:45:00Z"); assert.deepEqual(await quick(), [])
  at("2026-12-23T05:15:00Z"); assert.deepEqual(await quick(), ["<@U0BHKJW287N> <@U0B8786K4L8> Can you still cancel order 51083?"])
  at("2026-12-23T09:00:00Z"); assert.deepEqual(await quick(), [])
  at("2026-12-24T09:00:00Z"); assert.deepEqual(await quick(), [])
  assert.equal(row(c.id).overdue, true) // on Keano's list instead
})

test("answers are read before the reminders, also in a run that took too long for the optional steps", async () => {
  const c = theirs("Cancel", "#51083 cancel order if we can still cancel it")
  at("2026-12-23T05:15:00Z")
  Object.assign(reader, { until: null, does: () => { row(c.id).status = "waiting_cs" } })
  const started = Date.now() - 250_000
  globalThis.setTimeout = (f, _ms, ...a) => real(f, 0, ...a)
  try { await runCasesQuick("http://x", true, started) } finally { globalThis.setTimeout = real; reader.does = null }
  assert.deepEqual([sent.length, reader.until], [0, started + 150_000])
})

test("they answered already, or the parcel already left: the bot says nothing, also not later", async () => {
  const a = theirs("Address", "#121016 can we still change the address?", { data: { dashboard_only: true, thread: { channel: "C1", ts: "1.1" }, base_at: T0, last_reply_at: "2026-12-23T03:20:00.000Z", outbox: [] } })
  const b = theirs("Change", "120694 - we have requested to change to two Test items but the customer received the original order, please reship asap")
  for (const t of ["2026-12-23T05:15:00Z", "2026-12-23T09:00:00Z", "2026-12-24T05:00:00Z"]) { at(t); assert.deepEqual(await quick(), [], t) }
  assert.ok(row(a.id).history.some((h) => /they answered/.test(h.text)))
  assert.ok(row(b.id).history.some((h) => /already left/.test(h.text)))
  assert.deepEqual([row(a.id).status, row(b.id).status], ["waiting_supplier", "waiting_supplier"]) // still open on the dashboard
})

test("nothing while it is night in China: 2 hours count in their day only", async () => {
  assert.deepEqual([inChinaDay(Date.parse("2026-12-23T18:31:00Z")), inChinaDay(Date.parse("2026-12-24T01:00:00Z")), inChinaDay(Date.parse("2026-12-24T12:00:00Z"))], [false, true, false])
  assert.equal(chinaDayHours(Date.parse("2026-12-23T16:21:00Z"), Date.parse("2026-12-24T02:00:00Z")), 1)
  at("2026-12-23T16:21:00Z"); theirs("Cancel", "#51083 cancel please")
  at("2026-12-23T18:31:00Z"); assert.deepEqual(await quick(), []) // 02:31 in China, when 8 of these went out
  at("2026-12-24T01:30:00Z"); assert.deepEqual(await quick(), [])
  at("2026-12-24T03:15:00Z"); assert.equal((await quick()).length, 1)
  // An order reminder that falls due at night waits for the morning
  kase({ kind: "not_shipped", order_number: "51190", channel: "C2", ts: "7.1", title: "Order #51190 (Susan & Allen) — Not shipped", data: { base_at: "2026-12-19T18:00:00.000Z", outbox: [] } })
  at("2026-12-24T18:30:00Z"); assert.deepEqual(await quick(), [])
  at("2026-12-25T01:15:00Z"); assert.deepEqual(await quick(), ["<@U0BHKJW287N> <@U0B8786K4L8> Day 5. Please ship today."])
  at("2026-12-26T19:00:00Z"); await quick()
  at("2026-12-27T03:00:00Z"); assert.deepEqual(await quick(), []) // no Day 7 line: Keano's list
})

test("best-seller checks: one reminder a day per supplier, not one per product; price requests: none", async () => {
  for (const t of ["Coat A", "Coat B", "Coat C"]) posted({ kind: "qc", order_number: null, product: t, title: `${t} (${S}) — Best seller`, opened_at: "2026-12-21T02:00:00.000Z", data: { posted_at: "2026-12-21T02:00:00.000Z" } })
  posted({ kind: "price", order_number: null, title: `Coat D (${S}) — Price request`, opened_at: "2026-12-21T02:00:00.000Z" })
  assert.deepEqual(await quick(), ["<@U0BHKJW287N> <@U0B8786K4L8> Still waiting for the photos, the video and the 5 answers."])
  at("2026-12-23T06:00:00Z"); assert.deepEqual(await quick(), [])
  at("2026-12-24T01:15:00Z"); assert.equal((await quick()).length, 1)
})

test("an order that waits for its quote is never told to ship", async () => {
  posted({ kind: "order_quote", order_number: "51181", title: "Order #51181 (Susan & Allen) — No quote", data: { base_at: "2026-12-22T00:00:00.000Z" } })
  posted({ kind: "not_shipped", order_number: "51181", title: "Order #51181 (Susan & Allen) — Not shipped", data: { base_at: "2026-12-17T00:00:00.000Z" } })
  assert.deepEqual(await quick(), [])
})

test("No quote and Not shipped: one message; Not shipped only when it still hasn't shipped a day after the quote", async () => {
  orders = [{ store: S, order: "51181", issue: "no_tracking", hours: 80, created_at: "2026-12-19T19:00:00.000Z", product: "Test Dress", price: "$29.95", id: 5 }]
  quotes = [{ store: S, order: "#51181", date: "2026-12-19", needs_quote: true, items: [{ qty: 1, title: "Test Dress", quoted: false }] }]
  const full = async () => { await runCasesFull("http://x", {}); return (await quick()).map((t) => t.split("\n")[0]) }
  assert.deepEqual(await full(), ["*NO QUOTE* · Order 51181 (Susan & Allen)"])
  const c = db.tables.slack_cases.find((x) => x.kind === "not_shipped")
  assert.deepEqual([c.ts, c.data.dashboard_only, c.status], [null, true, "waiting_supplier"]) // on the dashboard
  quotes = []; at("2026-12-23T08:00:00Z"); assert.deepEqual(await full(), []) // quoted: a day to ship
  orders[0].hours = 130; at("2026-12-24T09:00:00Z")
  assert.deepEqual(await full(), ["*NOT SHIPPED* · Order 51181 (Susan & Allen)"])
  at("2026-12-25T03:00:00Z"); assert.deepEqual(await full(), []) // no Day 5 line right behind it
})

test("the quote requests can't be read: no order message on a guess", async () => {
  orders = [{ store: S, order: "51181", issue: "no_tracking", hours: 80, created_at: "2026-12-19T19:00:00.000Z", id: 5 }]
  let reads = 0
  db.fail = (t, a) => (t === "slack_cases" && a === "select" && ++reads === 2 ? "timeout" : null)
  await assert.rejects(syncOrderCases(), /quote requests couldn't be read/)
  assert.equal(db.tables.slack_cases.length, 0)
})

test("never more than 3 best-seller checks waiting at one supplier", async () => {
  const flag = (t) => ({ kind: "qc", store: S, product_title: t, status: "open", note: null, data: { orders: 9, product_id: null }, updated_at: T0 })
  for (const t of ["Old A", "Old B"]) posted({ kind: "qc", order_number: null, product: t, title: `${t} — Best seller`, opened_at: "2026-12-21T02:00:00.000Z" })
  db.tables.cs_product_flags = ["New C", "New D", "New E"].map(flag)
  assert.equal((await postOpenToSlack()).posted, 1)
  assert.equal((await postOpenToSlack()).posted, 0)
  db.fail = (t, a) => (t === "slack_cases" && a === "select" ? "timeout" : null)
  await assert.rejects(postOpenToSlack())
})

test("a quality check found at night waits for their morning; the owner's own Send goes out at once", async () => {
  at("2026-12-23T18:00:00Z") // 02:00 in China
  db.tables.cs_product_flags = [{ kind: "qc", store: S, product_title: "New C", status: "open", note: null, data: { orders: 9, product_id: null }, updated_at: T0 }]
  await postOpenToSlack(); assert.equal(sent.length, 0)
  assert.ok((await sendOneToSlack({ store: S, product_title: "New D", orders: 9 })).ts)
  assert.deepEqual(sent.filter((m) => !m.thread_ts).map((m) => /New D/.test(m.text)), [true])
  at("2026-12-24T01:15:00Z"); await quick(); assert.ok(db.tables.slack_cases.every((c) => c.ts), "the first one goes at 09:15 in China")
})

test("a quality check with a promise stays open until the bot asked about it once; one that closed on a promise opens again", async () => {
  const said = (text, at) => ({ at, by: "ShipGoods", text: `ShipGoods: ${text}` })
  const qc = (t, text, x = {}) => {
    const c = posted({ kind: "qc", supplier: "shipgoods", store: "LUMEGLASSES", order_number: null, product: t, title: `${t} (Lumé) — Best seller`, opened_at: "2026-12-16T02:00:00.000Z", reminders: 9, history: [said(text, "2026-12-17T02:00:00.000Z")], supplier_replied_at: "2026-12-17T02:00:00.000Z", ...x, data: { posted_at: "2026-12-16T02:00:00.000Z" } })
    db.tables.cs_product_flags.push({ kind: "qc", store: "LUMEGLASSES", product_title: t, status: x.status ? "problem" : "requested", note: null, data: { case_id: c.id, ...(x.status ? { note: "No answer in 72 h: do not scale" } : {}) }, updated_at: T0 })
    return c
  }
  const open = qc("Verona", "We will provide it in the next two days"), shut = qc("Lustre", "We will provide it as soon as possible", { status: "unverified", closed_at: "2026-12-21T02:00:00.000Z" })
  const none = qc("Bergen", "ok"), old = qc("Menton", "We will provide it", { status: "unverified", closed_at: "2026-12-01T02:00:00.000Z" })
  const all = [await quick(), await quick()].flat()
  assert.deepEqual([row(open.id).status, row(shut.id).status, row(shut.id).closed_at, row(none.id).status, row(old.id).status], ["waiting_supplier", "waiting_supplier", null, "unverified", "unverified"])
  assert.equal(all.filter((t) => /On 17 Dec you wrote: "We will provide it (in the next two days|as soon as possible)" Is it done\? Please send the photos and the answers here\./.test(t)).length, 2)
  assert.equal(db.tables.cs_product_flags.find((r) => r.product_title === "Lustre").data.note, undefined)
  at("2026-12-29T03:00:00.000Z"); await quick(); await quick()
  assert.deepEqual([row(open.id).status, row(shut.id).status], ["unverified", "unverified"], "asked, still nothing: closed for good")
  assert.deepEqual(await quick(), [])
  const again = qc("Napoli", "We will provide it", { status: "unverified", closed_at: "2026-12-29T01:00:00.000Z" })
  row(again.id).data.chased = "2026-12-28T03:00:00.000Z"
  await quick(); assert.equal(row(again.id).status, "unverified", "asked once already: it stays closed")
})

test("the suppliers' own words of 24 Dec, and no empty lines in a message", () => {
  assert.equal(parseWords("<@U0CMAAPAFGV> Yes ，updated").supplier_confirmed, "Yes")
  assert.match(parseWords("sorry,it shipped").supplier_confirmed, /^No, shipped/)
  for (const t of ["it will be shipped tomorrow", "once it shipped we send the tracking", "Yes", "I have asked the logistics provider to update the address."]) assert.equal(parseWords(t).supplier_confirmed, undefined, t)
  const base = { supplier: "usadrop", status: "waiting_supplier", data: {} }
  const qc = render({ ...base, kind: "qc", title: "Coat (Susan & Allen) — Best seller", fields: [{ k: "Sold", v: "5 times" }, { k: "Photos", v: "0" }, { k: "Video", v: "1" }] })
  assert.match(qc, /Sold: 5 times\nVideo: 1\n/)
  const ns = render({ ...base, kind: "not_shipped", title: "Order #1 (X) — Not shipped", fields: [{ k: "Product", v: "Coat" }, { k: "Price", v: "$1" }] })
  assert.doesNotMatch(ns, /Price/)
})
