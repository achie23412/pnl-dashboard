// Slack, after the bug search of 31 Dec 2026 (owner: "swarm the dashboard and search for bugs … go fix also what we can do
// better"): one weekly price list, new messages in the supplier's day, a broken promise asked once, and one answer about ten
// orders read per order. Real files; Slack, Shopify and the database are made up, nothing goes over the network.
import test, { mock, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake as fakeModule, fakeDb } from "./fake-app.mjs"
const fake = (name, own = {}) => {
  const src = readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8")
  const names = Array.from(src.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm), (m) => m[1])
  fakeModule(`@/lib/${name}`, { ...Object.fromEntries(names.map((n) => [n, async () => null])), ...own })
}
const S = "Susan & Allen", WF = "Walsh & Farley", L = "LUMEGLASSES"
const ANGEL = "U0CQCVDPWTW", CELINE = "U0BHKJW287N"
let db, sent, n, orders, units, history, threads, cancelled, unitsFail, paused, postFails, noNames, cogs
for (const m of ["refund-cancel", "refund-pnl", "case-more", "issue-size-chart", "case-costs", "usadrop-api", "slack-asks", "ai-read", "case-product-id", "stock-auto", "seventeen-track", "usadrop-agreed", "usadrop-invoice-prices",
  "usadrop-invoices", "usadrop-order-quotes", "usadrop-prices", "usadrop-quote-sheet", "shipgoods", "product-quotes", "shopify-sessions", "qc-trigger", "address-slack"]) fake(m)
fake("refund-cancel", { loadCogStates: async () => { if (!cogs) throw new Error("bills not read"); return cogs } })
fake("price-slack", { priceUnits: async (strict) => { if (unitsFail && strict) throw new Error("units not read"); return units }, syncPriceSlack: async () => ({}) })
fake("supplier-cancels", { markSupplierCancelled: async (x) => { cancelled.push(x.order) } })
fake("gmc-health", { shopify: async () => ({ orders: [] }) })
fake("tracking-slack", { openOrderIssues: async () => ({ orders, errors: [] }) })
fake("usadrop-cogs", { usadropOrderCosts: async () => ({ orders: [], errors: [] }), fetchUsadropQuotes: async () => null })
fake("usadrop-switch", { loadUsadropSwitch: async () => ({ [S]: { order: 51037 }, [WF]: { order: 1133 } }), isUsadropOrderNo: () => true, hasSwitched: (sw, s) => !!sw[s] })
fake("slack-channels", { channelId: async (c) => c, TOPICS: ["open-orders"], channelName: (t, s) => (s === "usadrop" ? `usadrop-${t}` : t), supplierForOrder: () => "usadrop" })
fake("commslayer", { commslayerTokens: () => [], conversationUrl: () => "https://x" })
fake("coach-report", { slackPaused: async () => paused, slackApi: async (m, b) => {
  if (m === "chat.postMessage" && postFails) throw new Error("slack is down")
  if (m === "users.info" && noNames) throw new Error("ratelimited")
  if (m === "chat.postMessage") { sent.push(b); return { ts: `${Math.floor(Date.now() / 1000)}.${String(++n).padStart(6, "0")}` } }
  if (m === "conversations.history") return { messages: history.filter((x) => x.channel === b.channel) }
  if (m === "conversations.replies") return { messages: [threads.root || { ts: b.ts, bot_id: "B" }, ...(threads[b.ts] || []).filter((r) => !b.oldest || Number(r.ts) > Number(b.oldest))] }
  if (m === "auth.test") return { team_id: "T1" }
  return m === "users.info" ? { user: { team_id: "T2", name: "Test-USAdrop" } } : {}
} })
const { perOrder, isAskList, askText, askLine } = await import("../src/lib/slack-words.ts")
const { mayPost, openPromise, chaseLine } = await import("../src/lib/slack-nudge.ts")
const { getCaseById, syncToSlack, patchCase, readThread, tickDeadlines } = await import("../src/lib/slack-cases.ts")
const { readSupplierChannels } = await import("../src/lib/slack-channel-read.ts")
const { syncCostWeek, weekLines, loadCostWeek } = await import("../src/lib/cost-week.ts")
const { runCasesQuick } = await import("../src/lib/case-run.ts")
const { syncOrderCases } = await import("../src/lib/case-sources.ts")

const at = (t) => mock.timers.setTime(Date.parse(t))
const T0 = "2027-01-04T02:30:00.000Z" // Monday 10:30 in China, 03:30 here
mock.timers.enable({ apis: ["Date"], now: Date.parse(T0) })
beforeEach(() => {
  at(T0); sent = []; n = 0; orders = []; units = []; history = []; threads = {}; cancelled = []; unitsFail = paused = postFails = noNames = false; cogs = {}
  db = fakeDb({ slack_cases: [], sync_status: [], todos: [], cs_product_flags: [] })
  const from = db.from // the unique to-do key the claims rely on
  db.from = (t) => { const q = from(t); if (t !== "todos") return q; const insert = q.insert; q.insert = (v) => (db.tables.todos.some((r) => r.auto_key === v.auto_key) ? Promise.resolve({ data: null, error: { message: "duplicate key" } }) : insert(v)); return q }
})
let nr = 0
const kase = (x = {}) => {
  const c = { id: ++nr, kind: "not_shipped", key: `k${nr}`, supplier: "usadrop", store: S, order_number: null, product: null, title: `Case ${nr}`, fields: [], status: "waiting_supplier", channel: null, ts: null, opened_at: "2027-01-02T02:00:00.000Z", updated_at: `2027-01-02T02:00:00.${String(nr).padStart(3, "0")}Z`,
    reminders: 0, last_reminder_at: null, supplier_replied_at: null, overdue: false, needs_look: false, closed_at: null, history: [], ...x, data: { outbox: [], ...x.data } }
  db.tables.slack_cases.push(c)
  return c
}
const row = (c) => db.tables.slack_cases.find((x) => x.id === c.id)
const f = (o) => Object.entries(o).map(([k, v]) => ({ k, v }))
const real = globalThis.setTimeout
const fast = async (go) => { globalThis.setTimeout = (fn, _ms, ...a) => real(fn, 0, ...a); try { return await go() } finally { globalThis.setTimeout = real } }
const quick = (posts = true) => fast(async () => { const r = await runCasesQuick("http://x", posts); assert.deepEqual(r.errors, []); return sent.splice(0) })

// ---- One answer about several orders ----
const list = askText([askLine("Cancel", "#51195 (Susan & Allen)", false), askLine("Not shipped", "#51086 (Susan & Allen)", false), askLine("Address", "#51130 (Susan & Allen)", false)], "Celine and Becky")
const parts = (text, root = null) => Object.fromEntries(perOrder(text, root).map((p) => [p.num, p.sure ? p.text : `? ${p.text}`]))
test("a reply per line goes to the order of that line", () => {
  assert.match(list, /^Hi Celine and Becky, these 3 still need an answer from you today\. Please reply per line:\n1\. #51195/)
  assert.deepEqual(parts("1. cancelled\n2. it ships tomorrow", list), { 51195: "cancelled", 51086: "it ships tomorrow" })
  assert.deepEqual(parts("1) cancelled\n2 days more", list), { 51195: "cancelled\n2 days more" }, "2 days is no line 2") // stays with the line above it
  assert.deepEqual(parts("ok, all done", list), { 51195: "? ok, all done", 51086: "? ok, all done", 51130: "? ok, all done" })
})
test("orders named in one message each get their own words; one statement about several stays for all of them", () => {
  assert.deepEqual(parts("#51195 cancelled, #51086 ships tomorrow"), { 51195: "#51195 cancelled", 51086: "#51086 ships tomorrow" })
  assert.deepEqual(parts("#51195 and #51196 cancelled"), { 51195: "#51195 and #51196 cancelled", 51196: "#51195 and #51196 cancelled" })
  assert.deepEqual(parts("please cancel #51195"), { 51195: "please cancel #51195" })
  assert.deepEqual(parts("done", "please cancel #51195 and #51196"), { 51195: "done", 51196: "done" })
})
const inChat = async (messages) => {
  history = messages.map((m, i) => ({ channel: "usadrop-open-orders", ts: `${Math.floor(Date.now() / 1000) - 600 + i}.${String(++n).padStart(6, "0")}`, ...m }))
  await fast(readSupplierChannels)
}
test("\"1. cancelled\" under the list cancels the first order only, and the list itself opens no request", async () => {
  const [a, b] = ["51195", "51086"].map((o) => kase({ order_number: `#${o}`, channel: "x", ts: `1.${o}` }))
  await inChat([{ user: ANGEL, text: list, reply_count: 1, latest_reply: `${Math.floor(Date.now() / 1000) - 60}.000200` }])
  assert.equal(db.tables.slack_cases.length, 2, "no Cancel or Address request for the third order")
  assert.deepEqual([row(a).status, row(b).status, cancelled], ["waiting_supplier", "waiting_supplier", []])
  await inChat([{ user: CELINE, text: "#51195 cancelled, #51086 ships tomorrow" }])
  assert.deepEqual([row(a).status, row(b).status, cancelled], ["cancelled", "checking", ["51195"]])
  assert.ok(!row(b).history.some((h) => /cancelled/.test(h.text)), "the other order's words aren't on it")
})
test("which order is meant isn't clear: a person reads it, nothing is cancelled", async () => {
  const [a, b] = ["51195", "51086"].map((o) => kase({ order_number: `#${o}`, channel: "x", ts: `1.${o}` }))
  await inChat([{ user: CELINE, text: "cancelled #51195 the other #51086" }])
  assert.deepEqual([row(a).status, row(b).status, row(a).needs_look, row(b).needs_look, cancelled], ["waiting_supplier", "waiting_supplier", true, true, []])
})
test("a normal request of ours about two orders still counts", () => {
  assert.equal(isAskList("please cancel #51195 and #51196"), false)
  assert.equal(isAskList(list), true)
})

// ---- New messages in the supplier's day ----
test("new messages wait for their working day; a cancel, a change and an address never wait", () => {
  const t = (s) => Date.parse(s)
  const mon = t("2027-01-04T01:00:00Z"), early = t("2027-01-04T00:59:00Z"), end = t("2027-01-04T10:59:00Z"), after = t("2027-01-04T11:00:00Z"), sat = t("2027-01-02T03:00:00Z")
  assert.deepEqual([early, mon, end, after].map((x) => mayPost("qc", false, x)), [false, true, true, false])
  assert.deepEqual([mayPost("qc", false, sat), mayPost("not_shipped", true, sat), mayPost("not_shipped", true, after)], [false, true, false])
  for (const k of ["change", "address"]) assert.equal(mayPost(k, true, after), true, k)
})
test("in the evening a late order waits and takes no place; a cancel goes out", async () => {
  at("2027-01-04T18:00:00Z") // 02:00 in China
  const late = kase({ order_number: "#51190", title: "Order #51190 (Susan & Allen) — Not shipped", opened_at: "2027-01-04T17:00:00.000Z", data: { base_at: "2027-01-02T17:00:00.000Z" } })
  const stop = kase({ kind: "change", order_number: "#51191", title: "Order #51191 (Susan & Allen) — Cancel", opened_at: "2027-01-04T17:50:00.000Z", fields: f({ Request: "Cancel" }) })
  await quick(); assert.deepEqual([!!row(late).ts, !!row(stop).ts], [false, true])
  await syncToSlack(await getCaseById(late.id)); assert.equal(row(late).ts, null)
  at("2027-01-05T01:15:00Z"); await quick(); assert.ok(row(late).ts, "09:15 in China")
})

// ---- One price list a week ----
const cost = (product, store, mode, more = {}, x = {}) => kase({ kind: "cost", store, product, title: `${product} (${store}) — Cost too high`, fields: f({ Mode: mode, ...more }), ...x })
const shelf = () => {
  units = [{ store: WF, title: "Wool Coat", product_id: "1", qty: 21 }, { store: S, title: "Quilted Gilet", product_id: "2", qty: 40 }, { store: S, title: "Test Boots", product_id: "3", qty: 2 }, { store: L, title: "Semi", product_id: "", qty: 90 }]
  return {
    gilet: cost("Quilted Gilet", S, "high", { "We pay": "$38.00", Needs: "$34.10 or less" }),
    gilet60: kase({ kind: "price", store: S, product: "Quilted Gilet", title: "Quilted Gilet (Susan & Allen) — Price request", fields: f({ "We pay now": "$38.00 per unit (product + shipping)" }), data: { product_id: "2", outbox: ["Answer in this thread with your new price per item, for example: 16.90"] } }),
    coat: cost("Wool Coat", WF, "1688", { "We pay": "$41.00", "Same product on 1688": "¥85 https://detail.1688.com/offer/6581.html" }),
    boots: cost("Test Boots", S, "shipgoods", { "We pay": "$30.00", "ShipGoods quoted": "$25.00", Needs: "$25.00 or less" }),
    never: cost("Never Sold", S, "high", { "We pay": "$99.00", Needs: "$20.00 or less" }),
    semi: kase({ kind: "price", supplier: "shipgoods", store: L, product: "Semi", title: "Semi (Lumé) — Price request", fields: f({ "We pay now": "$6.10 per unit (product + shipping)" }) }),
  }
}
test("one list per supplier: the best sellers first, one line per product, nothing that didn't sell", async () => {
  const c = shelf()
  const posts = (await quick()).filter((p) => p.text.includes("LOWER PRICES"))
  assert.deepEqual(posts.map((p) => p.channel), ["usadrop-price-deductions", "price-deductions"])
  assert.equal(posts[0].text, ["*LOWER PRICES* · week 1", "We sell these 3 products the most and need a lower price for them.",
    'Please answer in this thread per line, for example "1. 34.10", or "1. can\'t" and why. Please put a new price in your dashboard (Ready for quotation) too.',
    "1. Quilted Gilet (Susan & Allen) · 40 sold in 30 days · you ask $38.00 · can you do $34.10?",
    "2. Wool Coat (Walsh & Farley) · 21 sold in 30 days · you ask $41.00 · <https://detail.1688.com/offer/6581.html|same product on 1688 for ¥85> · what is your best price?",
    "3. Test Boots (Susan & Allen) · 2 sold in 30 days · you ask $30.00 · our old supplier asked $25.00, can you match it?", "<@U0BHKJW287N> <@U0B8786K4L8>"].join("\n"))
  assert.match(posts[1].text, /^\*LOWER PRICES\* · week 1\nWe sell this product the most[\s\S]*1\. Semi \(Lumé\) · 90 sold in 30 days · you ask \$6\.10 · what is your best price\?\n<@U0CM5U2799P>$/)
  assert.deepEqual([row(c.gilet60).data.outbox, row(c.gilet60).data.week.n, row(c.coat).data.week.n, row(c.never).data.week], [[], 1, 2, undefined])
  assert.deepEqual(await quick(), [], "once a week, and no product is posted by itself")
  at("2027-01-06T02:30:00Z"); assert.deepEqual(await quick(), [])
  at("2027-01-11T02:30:00Z"); assert.equal((await quick()).filter((p) => p.text.includes("week 2")).length, 2, "what is still open comes back next Monday")
})
test("Monday to Wednesday in their day only; units that can't be read = no list, not half of one", async () => {
  shelf()
  for (const t of ["2026-12-31T03:00:00Z", "2027-01-04T00:30:00Z", "2027-01-04T12:00:00Z", "2027-01-07T03:00:00Z", "2027-01-09T03:00:00Z"]) { at(t); assert.deepEqual((await syncCostWeek()).posted, [], t) }
  at("2027-01-06T03:00:00Z"); unitsFail = true
  const bad = await syncCostWeek(); assert.deepEqual([bad.posted, bad.errors.length, sent.length], [[], 2, 0])
  unitsFail = false; assert.equal((await syncCostWeek()).posted.length, 2)
})
test("ten lines at most", () => {
  const cases = Array.from({ length: 14 }, (_, i) => cost(`Product ${i}`, S, "high", { "We pay": "$20.00", Needs: "$15.00 or less" }))
  const got = weekLines(cases, cases.map((c, i) => ({ store: S, title: c.product, product_id: "", qty: i + 1 })))
  assert.deepEqual([got.length, got[0].line.sold, got[9].line.sold], [10, 14, 5])
})
test("answers go to their product without a line back for each; loose words go on the to-do list; an agreed price goes in the list's thread", async () => {
  const c = shelf(); await quick()
  const ts = (await loadCostWeek("usadrop")).current.ts
  at("2027-01-05T03:00:00Z")
  const say = (text, i) => ({ ts: `${Math.floor(Date.now() / 1000) + i}.000300`, user: CELINE, text })
  threads[ts] = [say("Hi, we check it", 0), say("1. 34.50\n2. can't, the factory raised the price", 1)]
  assert.deepEqual((await quick()).map((p) => p.text), [], "no thank-you per line")
  assert.ok(row(c.gilet).history.some((h) => /weekly list, line 1\): 34\.50/.test(h.text)) && row(c.gilet60).history.some((h) => /line 1\): 34\.50/.test(h.text)), "both cases of that product")
  assert.equal(row(c.gilet60).data.offer?.next, "34.50")
  assert.ok(row(c.coat).history.some((h) => /line 2\)/.test(h.text)) && !row(c.boots).history.some((h) => /weekly list/.test(h.text)))
  assert.deepEqual((await loadCostWeek("usadrop")).current.loose.map((l) => l.text), ["Hi, we check it"])
  await patchCase(await getCaseById(c.gilet60.id), { status: "resolved", note: "agreed $34.50", line: "Agreed: $34.50 from today." })
  const p = await quick(false)
  assert.deepEqual(p.map((x) => [x.thread_ts, x.text.replace(/^(<@\w+> ?)+/, "")]), [[ts, "1. Quilted Gilet: Agreed: $34.50 from today."]])
})

// ---- A promise that isn't done ----
const said = (text, when, by = "USAdrop") => ({ at: when, by, text: `${by}: ${text}` })
const promise = (text, x = {}) => kase({ kind: "bad_item", order_number: "#51120", title: "Order #51120 (Susan & Allen) — Wrong item", channel: "c", ts: `9.${nr}`, opened_at: "2026-12-20T02:00:00.000Z", reminders: 9, history: [said(text, "2026-12-29T02:00:00.000Z")], ...x, data: { rendered: null, posted_at: "2026-12-20T02:00:00.000Z", base_at: "2026-12-20T02:00:00.000Z", ...x.data } })
const lines = async () => (await quick(false)).filter((p) => p.thread_ts).map((p) => p.text.replace(/^(<@\w+> ?)+/, ""))
test("\"will resend it\" and nothing after 3 working days: asked once, in their own words", async () => {
  promise("ok will resend it")
  assert.deepEqual(await lines(), ['On 29 Dec you wrote: "ok will resend it" Is it done? Please send the tracking number, or the day it will be done.'])
  assert.deepEqual(await lines(), []); at("2027-01-08T02:30:00Z"); assert.deepEqual(await lines(), [], "once")
})
test("not chased: too fresh, answered by us since, a question to us, a no, an order on hold, night in China", async () => {
  promise("will resend it", { history: [said("will resend it", "2027-01-02T02:00:00.000Z")] })
  promise("will resend it", { history: [said("will resend it", "2026-12-29T02:00:00.000Z"), { at: "2026-12-30T02:00:00.000Z", by: "team", text: "team: no, refund the customer instead" }] })
  promise("will resend it, can you send a photo?")
  promise("we can't resend it")
  assert.deepEqual(await lines(), [])
  promise("will resend it"); at("2027-01-04T18:30:00Z"); assert.deepEqual(await lines(), [])
})
test("at most 3 a day per supplier, and what they promised to check is asked as an answer", async () => {
  for (let i = 0; i < 5; i++) promise("let me check first", { order_number: `#5112${i}` })
  const first = await lines()
  assert.deepEqual([first.length, first[0]], [3, 'On 29 Dec you wrote: "let me check first" What is the answer?'])
  assert.equal((await lines()).length, 0); at("2027-01-05T03:00:00Z"); assert.equal((await lines()).length, 2)
})
test("\"ok thank you\", \"update me when done\" or only a photo doesn't end a promise; the 3 days count from the last word", async () => {
  const after = (text, at, by = "team") => promise("will credit it", { kind: "credits", order_number: null, title: "Supplier credits, week 52", history: [said("will credit it", "2026-12-20T02:00:00.000Z"), { at, by, text }] })
  const old = [after("team: update me when done pls", "2026-12-28T02:00:00.000Z"), after("USAdrop: okay thankyou", "2026-12-28T02:00:00.000Z", "USAdrop"), after("team:", "2026-12-28T02:00:00.000Z")]
  const fresh = after("team: thanks!", "2027-01-03T02:00:00.000Z")
  assert.deepEqual(await lines(), old.map(() => 'On 20 Dec you wrote: "will credit it" Is it done? Please tell us on which invoice it is.'))
  assert.equal(row(fresh).data.chased, undefined)
  const p = (text) => openPromise([said("will ship", "2027-01-01T00:00:00Z"), { at: "2027-01-02T00:00:00Z", by: "USAdrop", text: `USAdrop: ${text}` }], "USAdrop", (t) => /will/.test(t), () => null)
  assert.ok(p("ok 👍")); assert.equal(p("done"), null, "done is an answer"); assert.equal(p("it is sent"), null)
})
test("what counts as their last word", () => {
  const p = (h) => openPromise(h, "USAdrop", (t) => /will/.test(t), () => null)
  assert.equal(p([said("will ship", "2027-01-01T00:00:00Z"), { at: "2027-01-02T00:00:00Z", by: "bot", text: "3 days later Shopify still shows no tracking" }])?.said, "will ship", "the bot's own note is no answer")
  assert.equal(p([said("will ship", "2027-01-01T00:00:00Z"), said("shipped", "2027-01-02T00:00:00Z")]), null)
  assert.match(chaseLine({ at: "2027-01-01T00:00:00Z", said: `will credit it ${"x ".repeat(80)}` }, "credits"), /^On 1 Jan you wrote: "will credit it .{40,90}…" Is it done\? Please tell us on which invoice it is\.$/)
})

test("a promised refund: back on their bill = closed without a question, else asked for the invoice, never a tracking number", async () => {
  const ask = "Is it done? Please tell us on which invoice it is."
  const x = (nr, more) => promise("Okay friend, will refunded", { kind: "change", order_number: `#${nr}`, title: `Order #${nr} (Walsh & Farley) — Change`, store: WF, ...more })
  const back = x(1095), other = x(1096), already = x(1097, { data: { chased: "2026-12-31T09:17:00.000Z" } })
  const parcel = promise("will resend it", { store: WF, order_number: "#1098" })
  cogs = { [`${WF}|1`]: { s: "back", order: "#1095" }, [`${WF}|2`]: { s: "claim", order: "#1096" }, [`${WF}|3`]: { s: "back", order: "1097" }, [`${WF}|4`]: { s: "back", order: "#1098" }, [`${S}|5`]: { s: "back", order: "#1096" } }
  assert.deepEqual((await lines()).sort(), [`On 29 Dec you wrote: "Okay friend, will refunded" ${ask}`, 'On 29 Dec you wrote: "will resend it" Is it done? Please send the tracking number, or the day it will be done.'])
  assert.deepEqual([back, other, already, parcel].map((c) => row(c).status), ["resolved", "waiting_supplier", "resolved", "waiting_supplier"])
  assert.equal(row(back).data.chased, undefined); assert.ok(row(back).closed_at)
  assert.ok(row(back).history.some((h) => /paid back on their bill/.test(h.text)))
})
test("what is paid back can't be read: no question about money, a promised parcel is still asked", async () => {
  const money = promise("we will refund it", { order_number: "#51121" }), credits = promise("will credit it", { kind: "credits", order_number: null, title: "Supplier credits, week 52" })
  promise("will resend it", { order_number: "#51122" })
  cogs = null
  assert.equal((await lines()).length, 2)
  assert.deepEqual([row(money).data.chased, row(money).status, !!row(credits).data.chased], [undefined, "waiting_supplier", true])
})
test("a promise about money or about a parcel", () => {
  const end = (text, kind) => chaseLine({ at: "2027-01-01T00:00:00Z", said: text }, kind).split("? ")[1]
  assert.match(end("we will deduct it from the next bill", "change"), /which invoice/)
  assert.match(end("will provide it tomorrow", "bad_item"), /tracking number/)
  assert.match(end("will resend it and refund the difference", "bad_item"), /tracking number/)
  assert.match(end("will send the refund list with photos", "qc"), /photos and the answers/); assert.match(end("we will refund it", "qc"), /photos and the answers/)
})

// ---- "Ships tomorrow" and then nothing ----
test("checking doesn't last forever: 3 days later it's their turn again, from day 7 a refund, and a fresh answer gets its 3 days", async () => {
  const run = async (hours, status_at, more = {}) => {
    db.tables.slack_cases = []; orders = [{ store: S, order: "51300", issue: "no_tracking", hours, created_at: "2026-12-28T02:00:00.000Z", product: "Test Dress", price: "$29.95", id: 5 }]
    const c = kase({ key: `${S}|51300`, order_number: "51300", channel: "c", ts: "5.1", status: "checking", fields: f({ "Ship date": "tomorrow" }), data: { status_at, angel: true }, ...more })
    const r = await syncOrderCases(); assert.deepEqual(r.errors, [])
    return [row(c).status, row(c).overdue]
  }
  assert.deepEqual(await run(130, "2027-01-01T02:00:00.000Z"), ["waiting_supplier", true])
  assert.deepEqual(await run(130, "2027-01-03T02:00:00.000Z"), ["checking", false])
  assert.deepEqual(await run(190, "2027-01-01T02:00:00.000Z"), ["waiting_cs", false])
  assert.deepEqual(await run(190, "2027-01-03T02:00:00.000Z"), ["checking", false], "tracking sent on day 8 is no refund yet")
  assert.deepEqual(await run(190, "2027-01-01T02:00:00.000Z", { fields: f({ "Cancel asked": "1 Jan" }) }), ["checking", false], "a cancel waits for their yes")
})
test("an answer that Slack's own event handled already isn't handled again by the run", async () => {
  const c = kase({ order_number: "#51131", channel: "c", ts: "8.1", data: { posted_at: T0 } })
  const old = await getCaseById(c.id)
  threads["8.1"] = [{ ts: `${Math.floor(Date.now() / 1000)}.000900`, user: CELINE, text: "ships tomorrow" }]
  await readThread(await getCaseById(c.id)); const once = row(c).history.length
  await readThread(old); assert.equal(row(c).history.length, once)
})

// ---- Found with the deliberate mistakes of 31 Dec 2026: each of these could break without a test noticing ----
test("several orders in one text: words in front, other numbers, words under a number and one heading for all", () => {
  const unclear = parts("cancelled #51195 today, #51086 ships tomorrow") // is 51195 cancelled, or does "today" belong to it?
  assert.ok(Object.values(unclear).every((t) => t.startsWith("? ")))
  assert.deepEqual(Object.keys(parts("#51195 costs 350 more, #51086 ships tomorrow")).sort(), ["51086", "51195"])
  assert.deepEqual(parts("#51195\ncancelled\n#51086\nships tomorrow"), { 51195: "#51195\ncancelled", 51086: "#51086\nships tomorrow" })
  assert.deepEqual(parts("These are cancelled:\n#51195\n#51086"), { 51195: "These are cancelled:\n#51195", 51086: "These are cancelled:\n#51086" })
  assert.match(parts("cancelled #51195 the other #51086\n#51195 ok")[51195], /^\? /, "unclear once = unclear")
})
test("a price request never goes out by itself, only when the owner sends that one", async () => {
  const c = cost("Wool Coat", WF, "high", { "We pay": "$41.00", Needs: "$34.00 or less" })
  await syncToSlack(await getCaseById(c.id)); await syncToSlack(await getCaseById(c.id), true)
  assert.deepEqual([sent.length, row(c).ts], [0, null])
  const one = cost("Test Boots", S, "high", { "We pay": "$30.00" }, { data: { single: true } })
  at("2027-01-04T18:00:00Z"); await syncToSlack(await getCaseById(one.id)); assert.equal(sent.length, 0, "by itself it waits for their morning")
  await syncToSlack(await getCaseById(one.id), true); assert.equal(sent.length, 1, "the owner's own click goes at once")
})
test("the list waits while Slack is paused, comes the next run when Slack was down, and leaves out what they answered", async () => {
  const c = shelf(); row(c.coat).status = "waiting_keano"
  paused = true; assert.deepEqual((await syncCostWeek()).posted, [])
  paused = false; postFails = true; assert.equal((await syncCostWeek()).errors.length, 2)
  postFails = false; assert.equal((await syncCostWeek()).posted.length, 2)
  assert.ok(!sent.some((p) => p.text.includes("Wool Coat")), "they answered that one: it waits for us")
})
test("only the list itself is posted: older lines of a product don't follow in its thread", async () => {
  shelf(); assert.deepEqual((await quick()).filter((p) => p.thread_ts), [])
})
test("sales are found by the product's number when its name has changed since", () => {
  const c = kase({ kind: "price", store: S, product: "Old Name", title: "Old Name (Susan & Allen) — Price request", fields: f({ "We pay now": "$20.00" }), data: { product_id: "77" } })
  assert.equal(weekLines([c], [{ store: S, title: "New Name", product_id: "77", qty: 12 }])[0]?.line.sold, 12)
})
test("in the list's thread only the supplier's own words count, and an accepted price gets no line back", async () => {
  const c = shelf(); await quick()
  const ts = (await loadCostWeek("usadrop")).current.ts
  at("2027-01-05T03:00:00Z")
  const say = (user, text, i) => ({ ts: `${Math.floor(Date.now() / 1000) + i}.000300`, user, text })
  threads[ts] = [say(ANGEL, "1. 20.00", 0)]
  await quick(); assert.ok(!row(c.gilet).history.some((h) => /weekly list/.test(h.text)), "our own note is no answer")
  noNames = true; threads[ts].push(say("U0NEWPERSON", "2. 33.00", 1))
  await quick(); assert.ok(!row(c.coat).history.some((h) => /weekly list/.test(h.text)), "Slack didn't say who this is")
  noNames = false; await quick(); assert.ok(row(c.coat).history.some((h) => /weekly list, line 2\): 33\.00/.test(h.text)), "read the next time")
  threads[ts].push(say(CELINE, "Hello friend\n1. ok, 34.10 from today\n3. 24.00", 2))
  assert.deepEqual([(await quick()).length, (await quick()).length], [0, 0])
  assert.ok(row(c.gilet).history.some((h) => /line 1\): ok, 34\.10/.test(h.text)) && row(c.boots).history.some((h) => /line 3\): 24\.00/.test(h.text)))
  assert.deepEqual((await loadCostWeek("usadrop")).current.loose || [], [], "a hello above the answers is no to-do")
})
test("a promise: ours is none, their emoji keeps it, and \"check and resend\" is something to do", () => {
  const p = (h) => openPromise(h, "USAdrop", (t) => /will/.test(t), () => null)
  assert.equal(p([said("we will ask the customer", "2027-01-01T00:00:00Z", "team")]), null)
  assert.ok(p([said("will ship", "2027-01-01T00:00:00Z"), { at: "2027-01-02T00:00:00Z", by: "USAdrop", text: "USAdrop put 👀 on it: working on it" }]))
  assert.match(chaseLine({ at: "2027-01-01T00:00:00Z", said: "will check and resend it" }, "bad_item"), /Is it done\?/)
})
test("the 3 days count from the last word, and an order that waits for its quote isn't chased", async () => {
  promise("will credit it", { history: [said("will credit it", "2026-12-20T02:00:00.000Z"), { at: "2027-01-03T02:00:00.000Z", by: "team", text: "team: thanks!" }] })
  promise("will ship it tomorrow", { kind: "not_shipped", data: { wait_quote: true } })
  assert.deepEqual(await lines(), [])
})
test("a question that wasn't asked yet has no deadline", async () => {
  const c = kase({ kind: "sizing", title: "Test Coat — Sizing question", opened_at: "2026-12-20T02:00:00.000Z" })
  await tickDeadlines(await getCaseById(c.id), []); assert.deepEqual([row(c).overdue, row(c).reminders, row(c).status], [false, 0, "waiting_supplier"])
})
