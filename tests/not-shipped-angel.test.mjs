// NOT SHIPPED tags Angel to email the customer (owner, 24 Dec 2026: "all these message tag angel in them that she needs to
// email the customer do this directly when sending the message"). Real files; Slack, Shopify and the database are made up,
// nothing goes over the network. Run: npm test
import test, { mock, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake as fakeModule, fakeDb } from "./fake-app.mjs"
const fake = (name, own = {}) => {
  const src = readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8")
  const names = Array.from(src.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm), (m) => m[1])
  fakeModule(`@/lib/${name}`, { ...Object.fromEntries(names.map((n) => [n, async () => null])), ...own })
}
const S = "Susan & Allen", L = "LUMEGLASSES"
const ANGEL = "U0CQCVDPWTW", CELINE = "U0BHKJW287N", TAGS = { usadrop: "<@U0BHKJW287N> <@U0B8786K4L8>", shipgoods: "<@U0CM5U2799P>" }
let db, out, n, orders, quotes, thread, root
for (const m of ["refund-cancel", "refund-pnl", "usadrop-agreed", "usadrop-invoice-prices", "usadrop-invoices", "usadrop-order-quotes", "usadrop-prices", "usadrop-quote-sheet", "shipgoods", "supplier-cancels", "address-slack", "dispute-comms", "seventeen-track"]) fake(m)
fake("gmc-health", { shopify: async () => ({ orders: [] }) })
fake("tracking-slack", { openOrderIssues: async () => ({ orders, errors: [] }) })
fake("usadrop-cogs", { usadropOrderCosts: async () => ({ orders: quotes, errors: [] }), fetchUsadropQuotes: async () => null })
fake("usadrop-switch", { loadUsadropSwitch: async () => ({ [S]: { order: 51037 } }), isUsadropOrderNo: (_sw, s) => s === S, hasSwitched: (sw, s) => !!sw[s] })
fake("slack-channels", { channelId: async (c) => c, TOPICS: [], channelName: (t) => t, supplierForOrder: () => "usadrop" })
fake("coach-report", { slackPaused: async () => false, slackApi: async (m, b) => {
  if (m === "chat.postMessage") { out.push(b); return { ts: `1700000000.${String(++n).padStart(6, "0")}` } }
  if (m === "chat.update") { out.push({ ...b, edit: true }); return {} }
  if (m === "conversations.replies") return { messages: [{ ts: b.ts, bot_id: "B", ...root }, ...thread.filter((r) => !b.oldest || Number(r.ts) > Number(b.oldest))] }
  if (m === "auth.test") return { team_id: "T1" }
  return m === "users.info" ? { user: b.user.startsWith("U0KEANO") ? { team_id: "T1", name: "Owner" } : { team_id: "T2", name: "Test-USAdrop" } } : {}
} })
const { syncOrderCases, syncOrderQuoteCases } = await import("../src/lib/case-sources.ts")
const { readThread, syncToSlack, getCaseById, patchCase, tickDeadlines } = await import("../src/lib/slack-cases.ts")
const { saysDone, saysMore } = await import("../src/lib/address-rules.ts")

const at = (t) => mock.timers.setTime(Date.parse(t))
const T0 = "2026-12-24T09:45:00.000Z" // 17:45 in China: a new message goes out in their day only (slack-nudge.ts mayPost)
mock.timers.enable({ apis: ["Date"], now: Date.parse(T0) })
const late = (x = {}) => ({ store: S, order: "51300", issue: "no_tracking", hours: 80, created_at: "2026-12-21T05:00:00.000Z", product: "Test Dress", price: "$29.95", id: 5, ...x })
beforeEach(() => {
  at(T0); out = []; n = 0; orders = [late()]; quotes = []; thread = []; root = {}
  db = fakeDb({ slack_cases: [], sync_status: [], todos: [] })
  let id = 0
  db.defaults = { slack_cases: () => ({ id: ++id, channel: null, ts: null, reminders: 0, last_reminder_at: null, supplier_replied_at: null, overdue: false, needs_look: false, closed_at: null, opened_at: new Date().toISOString(), updated_at: new Date().toISOString() }) }
})
const one = () => db.tables.slack_cases.find((c) => c.kind === "not_shipped")
const push = async () => { for (const c of [...db.tables.slack_cases]) await syncToSlack(await getCaseById(c.id)); return out.splice(0).map((m) => `${m.edit ? "edit " : m.thread_ts ? "thread " : "new "}${m.text}`) }
const run = async () => { const r = await syncOrderCases(); assert.deepEqual(r.errors, []); return push() }
const say = async (text, user = ANGEL) => {
  thread.push({ ts: `${Math.floor(Date.now() / 1000)}.${String(500000 + ++n)}`, user, text })
  await readThread(await getCaseById(one().id)); return push()
}
const contacted = () => one().fields.find((f) => f.k === "Customer contacted")?.v
const ASK = `<@${ANGEL}> please email the customer today that the order hasn't shipped yet. Reply "emailed" here when it's done.`

test("the message itself tags Angel, in the first post, and it's one message", async () => {
  orders = [late(), late({ store: L, order: "121130", id: 6, product: "Semi" })]
  const p = await run()
  assert.equal(p.length, 2)
  assert.equal(p[0], ["new *NOT SHIPPED* · Order 51300 (Susan & Allen)", "Order date: 21 Dec", "Days waiting: 3", "Product: Test Dress", "Action required: USAdrop, send the ship date or the tracking",
    ASK, "Status: waiting for USAdrop", `${TAGS.usadrop} _Answer in this thread._`].join("\n"))
  assert.ok(p[1].includes(ASK) && p[1].endsWith(`${TAGS.shipgoods} _Answer in this thread._`))
  assert.deepEqual(await run(), []) // nothing more on the next run
})

test("\"emailed\" takes the line away and the supplier is still asked", async () => {
  for (const [text, yes] of [["emailed", true], ["Emailed the customer", true], ["done", true], ["Done :white_check_mark:", true], ["email sent", true],
    ["I'll email them later", false], ["not emailed yet", false], ["have you emailed the customer?", false], ["done with the other order, this one tomorrow", false]]) {
    db.tables.slack_cases = []; thread = []
    await run()
    const p = await say(text)
    assert.deepEqual([text, contacted(), one().status, one().needs_look], [text, yes ? "Yes" : undefined, "waiting_supplier", !yes])
    if (yes) { assert.equal(p.length, 1); assert.ok(p[0].startsWith("edit ") && !p[0].includes(ANGEL) && p[0].includes("Customer contacted: Yes") && p[0].includes("Action required: USAdrop")) }
    else assert.deepEqual(p, [])
  }
})

test("the supplier's \"done\" or \"emailed\" is not Angel's", async () => {
  await run()
  for (const t of ["done", "emailed"]) { await say(t, CELINE); assert.equal(contacted(), undefined) }
})

test("an unclear supplier answer stays on the list when Angel says emailed; more than \"emailed\" is read by a person", async () => {
  await run()
  await say("hmm this one", CELINE); assert.equal(one().needs_look, true)
  await say("emailed"); assert.deepEqual([contacted(), one().needs_look], ["Yes", true])
  db.tables.slack_cases = []; thread = []; await run()
  await say("emailed the customer, they want to cancel"); assert.deepEqual([contacted(), one().needs_look], ["Yes", true])
})

test("Angel's tick means emailed, not shipped; our later tick is \"done\", the supplier's tick waits for Shopify", async () => {
  const tick = async (...users) => { root = { reactions: [{ name: "white_check_mark", count: users.length, users }] }; await readThread(await getCaseById(one().id)); return push() }
  await run(); await tick(ANGEL)
  assert.deepEqual([contacted(), one().status, one().closed_at], ["Yes", "waiting_supplier", null])
  await tick(ANGEL); assert.equal(one().status, "waiting_supplier") // the same tick counts once
  await tick(ANGEL, "U0KEANO0001"); assert.equal(one().status, "resolved")
  db.tables.slack_cases = []; root = {}; await run(); await tick(CELINE)
  // They saw it, or say it left: only tracking in Shopify closes it (31 Dec 2026)
  assert.deepEqual([one().status, one().closed_at], ["checking", null])
  const before = one().history.length
  await tick(CELINE); assert.equal(one().history.length, before, "the same tick counts once")
  await tick(CELINE, "U0KEANO0001"); assert.equal(one().status, "resolved", "ours closes it")
})

test("the line goes with the tracking, a refund or no stock, and stays with a ship date and on day 7", async () => {
  for (const [patch, there] of [[{ set: { "Ship date": "27 Dec" }, status: "checking", note: "ships 27 Dec" }, true], [{ status: "waiting_cs", note: "day 7: refund the customer (7-day rule)" }, true],
    [{ set: { Tracking: "YT1" }, status: "checking" }, false], [{ status: "refunded" }, false], [{ status: "resolved", note: "shipped" }, false], [{ status: "waiting_cs", note: "out of stock: customer is choosing" }, false]]) {
    db.tables.slack_cases = []; await run()
    await patchCase(await getCaseById(one().id), patch)
    const p = await push()
    assert.deepEqual([JSON.stringify(patch), p.length, p[0].includes(ASK)], [JSON.stringify(patch), 1, there])
  }
})

test("posted late because of its quote: Angel is tagged then, also after day 7", async () => {
  quotes = [{ store: S, order: "#51300", date: "2026-12-19", needs_quote: true, items: [{ qty: 1, title: "Test Dress", quoted: false }] }]
  await syncOrderQuoteCases(); await run()
  assert.equal(one().ts, null)
  delete one().data.angel // opened before this change
  quotes = []; await syncOrderQuoteCases(); at("2026-12-26T09:45:00.000Z"); orders[0].hours = 128
  const p = (await run()).filter((t) => t.includes("NOT SHIPPED") || t.includes(ANGEL)) // no extra line for Angel behind it
  assert.equal(p.length, 1); assert.ok(p[0].startsWith("new ") && p[0].includes(ASK))
  db.tables.slack_cases = []; orders[0].hours = 200
  const q = await run(); assert.equal(q.length, 1); assert.ok(q[0].includes(ASK) && q[0].includes("day 7: refund"))
})

test("messages from before this change: one line for Angel, once; not when we already asked, not on hold, not after day 7", async () => {
  const old = async (x = {}, o = {}) => {
    db.tables.slack_cases = []; orders = [late()]; await run()
    const c = one(); delete c.data.angel; c.data.rendered = "old"; Object.assign(c, x); Object.assign(orders[0], o)
    const p = await run()
    if (o.hours) assert.ok(!p.some((t) => t.includes(ANGEL)), "an old message on day 7 stays as it is")
    return p.filter((t) => t.startsWith("thread "))
  }
  assert.deepEqual(await old(), [`thread ${ASK}`])
  assert.deepEqual(await run(), [])
  assert.deepEqual(await old({ history: [{ at: T0, by: "team", text: `team: <@${ANGEL}> please contact the customer` }] }), [])
  assert.deepEqual(await old({}, { hours: 170 }), [])
  assert.deepEqual(await old({ status: "waiting_cs", data: { note: "out of stock: customer is choosing" } }), [])
  db.tables.slack_cases = []; orders = [late()]; await run(); delete one().data.angel
  db.tables.slack_cases.push({ ...db.defaults.slack_cases(), kind: "address", key: `${S}|51300`, supplier: "usadrop", store: S, order_number: "51300", title: "Order #51300 — Address", fields: [], status: "waiting_cs", data: { dashboard_only: true }, history: [] })
  assert.deepEqual((await run()).filter((t) => t.includes(ANGEL)), [])
})

test("the words", () => {
  for (const t of ["done", "Done!", "ok, done", "sent it", "email sent", "Email is sent already", `<@${CELINE}> done`]) assert.equal(saysDone(t), true, t)
  for (const t of ["", "ok", "not done", "sent to the supplier", "done?", "when done"]) assert.equal(saysDone(t), false, t)
  assert.equal(saysMore("emailed the customer"), false)
  for (const t of ["emailed, they want a refund", "emailed. They replied: size L instead"]) assert.equal(saysMore(t), true, t)
})

// Any emoji of the supplier on the message counts as an answer (owner, 31 Dec 2026: "any emoji also counts as response that
// they're working on it"): no reminder, not on the overdue list, and never done
test("an emoji from the supplier on the message = working on it: no reminder, not overdue, not done", async () => {
  const days = async (reactions) => {
    orders = [late({ hours: 80 })]; db.tables.slack_cases.length = 0; at(T0); root = {}; await run()
    at("2026-12-25T02:00:00.000Z"); root = { reactions }
    const c = one(); await readThread(await getCaseById(c.id)); await readThread(await getCaseById(c.id))
    const quiet = one().history.filter((h) => /working on it/.test(h.text)).length
    const hist = one().overdue
    at("2026-12-29T03:00:00.000Z"); await tickDeadlines(await getCaseById(c.id), []); return { c: one(), quiet, hist, posts: await push() }
  }
  const eyes = await days([{ name: "eyes", count: 1, users: [CELINE] }])
  assert.equal(eyes.quiet, 1, "once, not on every run"); assert.equal(eyes.c.data.emoji, "👀"); assert.equal(eyes.c.status, "waiting_supplier"); assert.equal(eyes.c.closed_at, null)
  assert.equal(eyes.c.supplier_replied_at, null, "no time from Slack = no reply time on the scorecard")
  assert.equal(eyes.c.last_reminder_at, null); assert.deepEqual(eyes.posts.filter((p) => p.startsWith("thread")), [])
  const ours = await days([{ name: "eyes", count: 1, users: [ANGEL] }])
  assert.equal(ours.quiet, 0, "ours doesn't count"); assert.ok(ours.c.last_reminder_at, "so the reminder goes out as always")
})
