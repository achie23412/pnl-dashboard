// Address problems (address-rules.ts, case-sources.ts). Owner, 24 Dec 2026: "these should tag angel and make angel contact
// customer and let supplier know before we ship it" (#51204 shipped 13 minutes after the message; nobody had asked the
// customer). The real files run on a made-up shop, chat and mailbox. Nothing goes over the network. Run: npm test
import { test, mock, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake as fakeModule, fakeDb } from "./fake-app.mjs"
const fake = (name, own) => {
  const src = readFileSync(new URL(`../src/lib/${name.slice(6)}.ts`, import.meta.url), "utf8")
  const names = Array.from(src.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm), (m) => m[1])
  fakeModule(name, { ...Object.fromEntries(names.map((n) => [n, async () => { throw new Error(`${name} ${n} is not part of this flow`) }])), ...own })
}
const S = "Susan & Allen", L = "LUMEGLASSES", HOUR = 3_600_000
const ANGEL = "<@U0CQCVDPWTW>", USA = "<@U0BHKJW287N> <@U0B8786K4L8>", CICI = "<@U0CM5U2799P>"
let shop, slack, mail, feed, tracks, late, db
fake("@/lib/gmc-health", { shopify: async (store, path) => ({ orders: [shop[`${store}|${decodeURIComponent(path).match(/name=#(\d+)/)?.[1]}`]].filter(Boolean) }) })
fake("@/lib/address-slack", { shopifyAddressErrors: async (sw, days = 14) => ({ orders: feed.shopify.filter((o) => Date.now() - Date.parse(o.created_at) < days * 24 * HOUR), errors: feed.error ? [feed.error] : [], stats: {} }) })
fake("@/lib/dispute-comms", { addressCaseComms: async (cs) => ({ found: new Map(cs.filter((c) => mail[c.order]).map((c) => [c.id, mail[c.order]])), error: mail.error || null }) })
fake("@/lib/usadrop-switch", { loadUsadropSwitch: async () => ({ [S]: { order: 51037 } }), isUsadropOrderNo: (sw, store) => store === S, hasSwitched: (sw, s) => s === S, clearUsadropSwitchCache: () => {} })
fake("@/lib/tracking-slack", { openOrderIssues: async () => ({ orders: late, errors: [] }) })
fake("@/lib/seventeen-track", { carrierTracks: async () => ({ tracks, errors: [], registered: 0 }), has17track: () => true })
fake("@/lib/slack-channels", { channelId: async (n) => n, TOPICS: ["address-errors", "open-orders"], channelName: (t, s) => (s === "usadrop" ? `usadrop-${t}` : t) })
for (const n of ["usadrop-agreed", "usadrop-invoice-prices", "usadrop-invoices", "usadrop-order-quotes", "usadrop-prices", "usadrop-quote-sheet", "usadrop-cogs", "shipgoods", "supplier-cancels"]) fake(`@/lib/${n}`, {})
fake("@/lib/coach-report", { slackPaused: async () => false, slackApi: async (m, b) => {
  if (m === "chat.postMessage") { const ts = `${Math.floor(Date.now() / 1000)}.${String(++slack.n).padStart(6, "0")}`; slack.out.push({ ...b, ts }); return { ts } }
  if (m === "chat.update") { slack.out.push({ ...b, edit: true }); return {} }
  if (m === "conversations.replies") return { messages: [{ ts: b.ts, bot_id: "B" }, ...slack.replies.filter((r) => r.thread === b.ts && (!b.oldest || Number(r.ts) > Number(b.oldest)))] }
  if (m === "auth.test") return { team_id: "T1" }
  if (m === "users.info") return { user: { team_id: "T1", name: "Test-USAdrop" } }
  throw new Error(`unexpected Slack call ${m}`)
} })
globalThis.fetch = async (u) => { if (String(u).endsWith("/api/supply-chain")) return Response.json({ orders: feed.shipgoods }); throw new Error(`no network: ${u}`) }

const { addressAnswer, holdAnswer } = await import("../src/lib/slack-words.ts")
const { ordersOnHold, addressLines } = await import("../src/lib/address-rules.ts")
const { quickAddressCheck, syncAddressCases, syncOrderCases } = await import("../src/lib/case-sources.ts")
const { readThread, tickDeadlines, openCases, getCaseById, syncToSlack } = await import("../src/lib/slack-cases.ts")

const at = (t) => mock.timers.setTime(Date.parse(t))
const T0 = "2026-12-22T03:05:00.000Z"
mock.timers.enable({ apis: ["Date"], now: Date.parse(T0) })
const order = (n, more = {}) => ({ id: 9, name: `#${n}`, created_at: T0, financial_status: "paid", email: "test@example.com", fulfillments: [], refunds: [], line_items: [{ id: 1, title: "Test Coat", quantity: 1 }], shipping_address: { name: "Test Person", address1: "1 Test Road", city: "Testville", zip: "00000", country: "United States" }, ...more })
const parcel = (created_at) => ({ status: "success", created_at, tracking_company: "Other", tracking_numbers: ["SF1234567890123"] })
beforeEach(() => {
  at(T0)
  shop = { [`${S}|51204`]: order(51204), [`${L}|121000`]: order(121000) }
  feed = { shopify: [{ order_number: "51204", store: S, status: "address_error", problem: "Shopify's address check: the address might be wrong (warning)", created_at: T0 }], shipgoods: [], error: null }
  slack = { out: [], replies: [], n: 0 }; mail = {}; tracks = new Map(); late = []
  db = fakeDb({ slack_cases: [], sync_status: [], todos: [] })
  let id = 0
  db.defaults = { slack_cases: () => ({ id: ++id, channel: null, ts: null, reminders: 0, last_reminder_at: null, supplier_replied_at: null, overdue: false, needs_look: false, closed_at: null, opened_at: new Date().toISOString(), updated_at: new Date().toISOString() }) }
})
const push = async () => { for (const c of [...db.tables.slack_cases]) await syncToSlack(await getCaseById(c.id)) }
// The 15-minute run (threads, deadlines, address check, Slack) and the 2-hourly one
async function quick() {
  for (const c of await openCases()) if (c.ts) await readThread(c)
  const open = await openCases()
  for (const c of open) await tickDeadlines(c, [], ordersOnHold(open))
  const r = await quickAddressCheck()
  await push()
  return r
}
async function full() { const r = await syncAddressCases("http://x", {}); await push(); return r }
const one = () => db.tables.slack_cases.find((c) => c.kind === "address")
const posts = () => slack.out.splice(0).map((m) => `${m.edit ? "edit " : m.thread_ts ? "thread " : "new "}${m.text}`)
const threads = () => posts().filter((p) => p.startsWith("thread")).map((p) => p.slice(7))
const say = (text, user = "U0CQCVDPWTW") => slack.replies.push({ thread: one().ts, ts: `${Math.floor(Date.now() / 1000)}.${String(500000 + ++slack.n)}`, user, text })

test("the first message: within one 15-minute run, the supplier holds it and Angel is tagged to email the customer", async () => {
  at("2026-12-22T03:15:00Z")
  assert.deepEqual(await quick(), { opened: 1 })
  assert.deepEqual(posts(), ["new " + ["*ADDRESS PROBLEM* · Order 51204 (Susan & Allen)", "Customer: Test Person", "Current address: 1 Test Road, 00000, Testville, United States",
    "Problem: Shopify's address check: the address might be wrong (warning)", "Customer contacted: No", "Days waiting: 0",
    `${USA} don't ship this order yet. Keep it on hold until we say here that you can ship.`,
    `${ANGEL} please email the customer today and ask for the right address. Then reply here with the new address, or with "address is right".`,
    "Status: waiting for customer service"].join("\n")])
  assert.equal(slack.out.length, 0)
  at("2026-12-22T03:30:00Z")
  assert.deepEqual(await quick(), { opened: 0 })
  assert.deepEqual([posts(), db.tables.slack_cases.length], [[], 1]) // never twice
  assert.ok(!JSON.stringify(slack.out).includes("example.com")) // the customer's email stays on the dashboard
})

test("Shopify can't be read: the run says so and opens nothing", async () => {
  feed.shopify = []; feed.error = `${S}: HTTP 429`
  assert.deepEqual(await quick(), { opened: 0, error: `${S}: HTTP 429` })
})

test("Angel posts the new address: the supplier may ship, once; shipped after that = done", async () => {
  await quick(); posts()
  at("2026-12-22T05:00:00Z"); say("okay，will hold it", "SUP"); await quick()
  assert.equal(one().needs_look, false)
  assert.match(posts().join(), /On hold: yes/)
  at("2026-12-22T09:00:00Z"); say(`${CICI} New address:\nFull Name: Test Person\nStreet Address: 12 Example Street\nCity: Testville\nZIP Code: 00001`); await quick()
  const p = posts()
  assert.deepEqual(p.filter((x) => x.startsWith("thread")), ["thread new address, ship now:\nFull Name: Test Person\nStreet Address: 12 Example Street\nCity: Testville\nZIP Code: 00001"])
  assert.match(p[0], new RegExp(`${USA} ship this order now, to the correct address above\\.\nStatus: waiting for USAdrop`))
  assert.ok(!p[0].includes("don't ship") && !p[0].includes(ANGEL))
  say("please ship it"); say("ok, will ship today", "SUP"); at("2026-12-22T09:15:00Z"); await quick()
  assert.deepEqual([posts(), one().needs_look], [[], false])
  shop[`${S}|51204`].fulfillments = [parcel("2026-12-23T02:00:00Z")]
  at("2026-12-23T09:00:00Z"); await full()
  assert.equal(one().status, "resolved")
  assert.match(posts().join(), /Status: done \(shipped, Other SF1234567890123\)/)
})

test("\"address is right\" also ends the hold", async () => {
  await quick(); posts()
  say("Customer confirmed the address is right, you can ship"); at("2026-12-22T09:00:00Z"); await quick()
  const p = posts()
  assert.equal(p[1], "thread the address is right, you can ship this order now.")
  assert.match(p[0], /the address is right\. Ship this order now\.\nStatus: waiting for USAdrop/)
})

test("only our team can end the hold, and an unclear answer never does", async () => {
  await quick(); posts()
  for (const [text, user] of [["The address is right, we can ship", "SUP"], ["New address: 12 Example Street, Testville 00001", "SUP"], ["ok will ship tomorrow", "SUP"], ["is the address right?", "U0CQCVDPWTW"], ["don't ship until the address is right", "U0CQCVDPWTW"]]) {
    say(text, user); at(new Date(Date.now() + 60_000).toISOString()); await quick()
    assert.deepEqual([one().status, one().needs_look, threads()], ["waiting_cs", true, []], text)
  }
})

test("emailed (seen in CommsLayer), answered: Angel is told once; no answer in 5 days counts from the email", async () => {
  await quick(); posts()
  mail["51204"] = { emailed_at: "2026-12-23T08:00:00Z", replied_at: null, url: null }
  at("2026-12-23T09:00:00Z"); await full()
  let p = posts()
  assert.deepEqual([p.length, one().status], [1, "waiting_customer"])
  assert.match(p[0], /Customer contacted: Yes[\s\S]*<@U0CQCVDPWTW> when the customer answers, reply here/)
  at("2026-12-27T09:00:00Z"); await full() // 5 days after the message, 4 after the email
  assert.equal(one().status, "waiting_customer")
  at("2026-12-28T09:00:00Z"); await full()
  assert.equal(one().data.note, "day 5: no answer from the customer, refund and cancel")
  posts()
  mail["51204"].replied_at = "2026-12-28T10:00:00Z"
  at("2026-12-28T11:00:00Z"); await full(); await full()
  assert.deepEqual(threads(), [`${ANGEL} the customer answered by email. Please reply here with the new address, or with "address is right".`])
})

test("not emailed after a day: one reminder, never two, and none when CommsLayer can't be read", async () => {
  await quick(); posts()
  at("2026-12-23T02:00:00Z"); await full()
  assert.deepEqual(threads(), [])
  mail.error = "HTTP 429"; at("2026-12-23T05:00:00Z"); await full()
  assert.deepEqual(threads(), [])
  mail.error = null; await full(); at("2026-12-24T05:00:00Z"); await full()
  assert.deepEqual(threads(), [`${ANGEL} this order is still on hold and the customer isn't emailed yet. Please email them today.`])
  // Never "no answer from the customer" when nobody asked them
  at("2026-12-29T05:00:00Z"); await full()
  assert.equal(one().status, "waiting_cs")
  assert.ok(!one().data.note)
})

test("shipped while it was on hold: not done, Angel asks the customer; then right, wrong or delivered", async () => {
  const shipped = async () => {
    await quick(); posts()
    shop[`${S}|51204`].fulfillments = [parcel("2026-12-22T09:00:00Z")]
    at("2026-12-22T10:00:00Z"); await full(); await full()
  }
  await shipped()
  const p = posts()
  assert.equal(one().closed_at, null)
  assert.match(p[0], /Tracking: Other SF1234567890123[\s\S]*Status: waiting for customer service \(shipped before the address was checked\)/)
  assert.ok(!p[0].includes("don't ship"))
  assert.deepEqual(p.slice(1), [`thread ${ANGEL} this order shipped while it was on hold, before the address was checked (Other SF1234567890123). Please email the customer today and ask if the address is right. Then reply here with the new address, or with "address is right".`])
  say("the address is correct"); at("2026-12-22T11:00:00Z"); await quick()
  assert.deepEqual([one().status, one().data.note, threads()], ["resolved", "shipped, the address is right", []])

  db.tables.slack_cases = []; at(T0); shop[`${S}|51204`].fulfillments = []
  await shipped(); posts()
  say("new address: 12 Example Street, Testville 00001"); at("2026-12-22T11:00:00Z"); await quick()
  assert.deepEqual(threads(), ["this order already shipped to the old address. The right address is:\n12 Example Street, Testville 00001\nCan the delivery company still change it?"])
  assert.equal(one().status, "waiting_supplier")
  at("2026-12-24T10:00:00Z"); await full()
  assert.equal(one().closed_at, null)
  tracks = new Map([["SF1234567890123", { status: "Delivered" }]]); await full()
  assert.deepEqual([one().status, one().data.note], ["resolved", "delivered"])
})

test("it left just before the new address was there: the supplier is asked to change it, not \"done\"", async () => {
  await quick(); posts()
  at("2026-12-22T09:30:00Z"); say("new address: 12 Example Street, Testville 00001"); await quick(); posts()
  shop[`${S}|51204`].fulfillments = [parcel("2026-12-22T09:00:00Z")]
  at("2026-12-22T10:00:00Z"); await full(); await full()
  assert.deepEqual(threads(), ["this order already shipped to the old address. The right address is:\n12 Example Street, Testville 00001\nCan the delivery company still change it?"])
})

test("Lumé: the same message with Cici; shipped = the address was fixed in ShipGoods' own system, so done", async () => {
  feed.shopify = []; feed.shipgoods = [{ order_number: "121000", store: L, status: "address_error", problem: "house number missing" }]
  await full()
  assert.match(posts()[0], new RegExp(`${CICI} don't ship this order yet[\\s\\S]*\n${ANGEL} please email the customer today`))
  shop[`${L}|121000`].fulfillments = [parcel("2026-12-23T02:00:00Z")]
  at("2026-12-23T09:00:00Z"); await full()
  assert.equal(one().status, "resolved")
})

test("a message from before this change: no tag for Angel, no line, no reminder; an answer ends its hold", async () => {
  const text = "*ADDRESS PROBLEM* · Order 121000 (Lumé)\nCustomer: Test Person\nCustomer contacted: No\nAction required: Customer service emails the customer. ShipGoods: don't ship yet\nStatus: waiting for the customer"
  db.tables.slack_cases.push({ ...db.defaults.slack_cases(), kind: "address", key: `${L}|121000`, supplier: "shipgoods", store: L, order_number: "121000", title: "Order #121000 (Lumé) — Address Error", channel: "address-errors", ts: "1.1", status: "waiting_customer", history: [],
    fields: [{ k: "Customer", v: "Test Person" }, { k: "Customer contacted", v: "No" }, { k: "Correct address", v: "-" }, { k: "Action required", v: "Customer service emails the customer. ShipGoods: don't ship yet" }], data: { rendered: text, email: "test@example.com" } })
  feed.shopify = []
  at("2026-12-24T03:05:00Z"); await quick(); await full()
  assert.deepEqual(posts(), [])
  mail["121000"] = { emailed_at: "2026-12-24T04:00:00Z", replied_at: "2026-12-24T05:00:00Z", url: null }
  at("2026-12-24T06:00:00Z"); await full()
  assert.deepEqual([threads(), one().needs_look], [[], true])
  say(`${CICI} 121000 • _Street number and street name via test 4_ • _Apartment or unit number 15 ground floor_ • _City TESTANO_ • _Postal code 00019_`); at("2026-12-24T07:00:00Z"); await quick()
  const p = posts()
  assert.match(p[0], /Action required: ShipGoods, ship it to the correct address\n/)
  assert.match(p[1], /^thread new address, ship now:\nStreet number and street name via test 4/)
})

test("an order on hold gets no NOT SHIPPED message and no \"Please ship today\"; 3 days after the answer it does", async () => {
  late = [{ store: S, order: "51204", id: 9, issue: "no_tracking", hours: 80, created_at: T0, tracking: null }]
  await quick()
  at("2026-12-25T12:00:00Z"); await syncOrderCases(); await push()
  assert.equal(db.tables.slack_cases.length, 1)
  // One that was already open: its Day 5 line waits too
  db.tables.slack_cases.push({ ...db.defaults.slack_cases(), kind: "not_shipped", key: `${S}|51204`, supplier: "usadrop", store: S, order_number: "51204", title: "Order #51204 (Susan & Allen) — Not shipped", fields: [], status: "waiting_supplier", data: { base_at: T0 }, history: [] })
  posts(); at("2026-12-27T12:00:00Z"); await quick()
  assert.ok(!threads().join().includes("Please ship today"))
  say("address is right"); await quick()
  at("2026-12-27T13:00:00Z"); await quick()
  assert.ok(!threads().join().includes("ship today"))
  at("2026-12-30T13:00:00Z"); await quick()
  assert.equal(threads().join(), "") // 21:00 in China: tomorrow
  at("2026-12-31T02:00:00Z"); await quick()
  assert.match(threads().join(), /Day 8\. Please ship today\./) // one reminder, with the real day
  at("2027-01-01T02:00:00Z"); await quick()
  assert.equal(threads().join(), "")
})

test("Angel's answers: what counts as an address, as right, as emailed, and what never does", () => {
  const a = (t) => { const r = addressAnswer(t, "51204"); return r ? r.address ? "address" : r.ok ? "ok" : "emailed" : null }
  for (const t of ["<@U0CM5U2799P> Name: Test Person Adress: Examplevej 21 House: Testby Town Postal: 0000 Denmark 00000000", "<@U1> Test Person Strada exemplului nr 25 Testesti cod postal 000000",
    "please ship to 12 Example Street, Testville MA 00001", "the right address is 12 Example Street 00001", "Correct address: Rose Cottage, Testtown, Co. Test", "51204 new address: 4 Test Road, AB1 2CD Testham",
    "Customer confirmed the new address: 12 Example Street, Apt 4, Testville 00001"]) assert.equal(a(t), "address", t)
  for (const t of ["address is right", "Address is correct, please ship", "adress is ok", "address confirmed", "ship it", "you can ship this order", "please ship 51204 today"]) assert.equal(a(t), "ok", t)
  for (const t of ["I emailed the customer", "contacted the customer, waiting for the new address", "sent an email to the customer on 22 Dec"]) assert.equal(a(t), "emailed", t)
  for (const t of ["is the address right?", "address is not right", "don't ship, the address is wrong", "new address: ?", "new address: not known yet", "we need the street, city and zip code 12345", "please ship before 27 Dec if the address is right",
    "the old address was 12 Example Street 00001", "new address is fine", "please email the customer", "not emailed yet", "thanks", "", "please hold 51204"]) assert.equal(a(t), null, t)
  // Order number, tags and the customer's email are not part of the address
  assert.equal(addressAnswer("<@U1> 51204 new address:\n12 Example Street\nTestville 00001\nEmail: <mailto:test@example.com|test@example.com>", "51204").address, "12 Example Street\nTestville 00001")
  const h = { "okay，will hold it": "hold", "on hold now": "hold", "ok we won't ship it": "hold", "Got it friend": "ok", "noted, thanks": "ok", "ok will ship tomorrow": null, "it already shipped": null, "can't hold it": null, "should we hold it?": null, "Missing house number": null }
  for (const [t, v] of Object.entries(h)) assert.equal(holdAnswer(t), v, t)
})

test("the words in the message never contradict each other", () => {
  const c = (data, fields = [], status = "waiting_cs") => addressLines({ supplier: "usadrop", status, fields, data: { angel: true, ...data } }).map((x) => x.join(": ")).join("\n")
  const NEW = [{ k: "Correct address", v: "12 Example Street" }]
  assert.match(c({}), /don't ship[\s\S]*email the customer today/)
  assert.ok(!/don't ship/.test(c({ released_at: T0 }, NEW)) && !/don't ship/.test(c({ shipped_unchecked: T0 })))
  assert.equal(c({ note: "day 5: no answer from the customer, refund and cancel" }).split("\n").length, 1)
  assert.deepEqual(addressLines({ supplier: "usadrop", status: "waiting_customer", fields: [], data: {} }), [])
})
