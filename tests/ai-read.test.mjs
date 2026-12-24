// Supplier answers change their case by themselves (owner, 24 Dec 2026, about "sorry,it shipped" and "Yes ，updated": "make
// this read automatic"). Real files; Claude, Slack and the database are made up, nothing goes over the network.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const none = async () => null
let posted = 0
fake("@/lib/coach-report", { slackApi: async () => { posted++; return { ts: "1.1" } }, slackPaused: async () => false })
fake("@/lib/slack-channels", { channelId: async (n) => n, channelName: (t) => t, supplierForOrder: () => "usadrop", TOPICS: [] })
const claude = { answers: [], asked: [], meanwhile: null }
fake("@anthropic-ai/sdk", { default: class { beta = { messages: { create: async (p) => {
  claude.asked.push(p.messages[0].content); await claude.meanwhile?.()
  const a = claude.answers.shift()
  if (!a) throw new Error("401 key expired")
  return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(a) }] }
} } } } })
const { aiReadUnclear } = await import("../src/lib/ai-read.ts")
const { decide, factsInMessage, otherOrder } = await import("../src/lib/ai-read-rules.ts")
const { parseWords, wrongAddress } = await import("../src/lib/slack-words.ts")
const { applyReplyTo } = await import("../src/lib/slack-cases.ts")
const { stillBilled } = await import("../src/lib/case-rules.ts")

let db, id
beforeEach(() => { posted = 0; Object.assign(claude, { answers: [], asked: [], meanwhile: null }); process.env.ANTHROPIC_API_KEY = "test-only"; id = 0; db = fakeDb({ slack_cases: [], sync_status: [] }) })
const T = (h) => `2026-12-24T${String(h).padStart(2, "0")}:00:00.000Z`
const NAME = { usadrop: "USAdrop", shipgoods: "ShipGoods" }
const kase = (text, x = {}) => {
  const supplier = x.supplier || "usadrop"
  const c = { id: ++id, kind: "change", key: `k${id}`, supplier, store: "Susan & Allen", order_number: "#51083", title: "Order #51083 (Susan & Allen) — Cancel", status: "waiting_supplier", channel: "C1", ts: null, opened_at: T(8), updated_at: T(11), reminders: 1, last_reminder_at: null,
    supplier_replied_at: T(11), overdue: true, needs_look: true, closed_at: null, fields: [{ k: "Request", v: "Cancel" }, { k: "Supplier confirmed", v: "-" }], data: { dashboard_only: true },
    history: [{ at: T(8), by: "team", text: "opened" }, { at: T(11), by: NAME[supplier], text: `${NAME[supplier]} in Slack (not in the thread): ${text}` }], ...x }
  db.tables.slack_cases.push(c)
  return c
}
const row = (c) => db.tables.slack_cases.find((r) => r.id === c.id)
const now = (c) => { const r = row(c); return [r.status, r.data.note ?? null, r.needs_look, r.data.ai?.decided ?? null] }

test("the two of 24 Dec: read without Claude, nothing goes to Slack", async () => {
  const a = kase("sorry,it shipped")
  const b = kase("<@U1> Yes ，updated", { title: "Order #121016 (Lumé) — Address", fields: [{ k: "Request", v: "Address" }, { k: "Supplier confirmed", v: "-" }], supplier: "shipgoods" })
  delete process.env.ANTHROPIC_API_KEY
  assert.deepEqual(await aiReadUnclear(), { read: 0, applied: 2, asked: 0, errors: [] })
  assert.deepEqual([now(a), now(b)], [["waiting_cs", "already shipped: follow the return policy", false, "auto"], ["waiting_cs", "confirmed: change the address in Shopify too", false, "auto"]])
  assert.deepEqual(row(a).fields[1], { k: "Supplier confirmed", v: "No: shipped" })
  assert.deepEqual([row(a).overdue, posted, row(a).data.outbox, claude.asked.length], [false, 0, undefined, 0])
  assert.match(row(a).history.at(-1).text, /^read by itself: sorry,it shipped/)
  assert.equal((await aiReadUnclear()).applied, 0) // once
})

test("the old supplier's cancels: done, with what they said about the money, never a refund to do twice", async () => {
  const cog = { fields: [{ k: "Request", v: "Cancel this order and refund the COG" }, { k: "Reason", v: "the customer is already refunded" }, { k: "Supplier confirmed", v: "-" }], data: { refunded: true, cog: true, on_the_way: true }, supplier: "shipgoods" }
  const a = kase("<@U1> The order was cancelled on December 21st and we did not charge for it", cog)
  const b = kase("<@U1> It was cancelled and refunded on December 21nd", cog)
  const c = kase("<@U1> It was cancelled and refunded on December 22nd", { fields: [{ k: "Request", v: "Cancel" }, { k: "Reason", v: "refunded, not shipped in time" }, { k: "Supplier confirmed", v: "-" }], supplier: "shipgoods" })
  const d = kase("cancelled, we will refund the COG on the next bill", cog)
  assert.equal((await aiReadUnclear()).applied, 4)
  assert.deepEqual([a, b, c, d].map((x) => now(x).slice(0, 2)), [["resolved", "cancelled, never charged, says the supplier"], ["resolved", "cancelled, COG refunded, says the supplier"], ["resolved", "cancelled, the customer is already refunded"], ["resolved", "cancelled, COG to be taken off the next invoice"]])
  assert.equal(row(a).data.credit, true) // still checked against their bills
})

test("what they really billed decides about a credit line", () => {
  const S = "Susan & Allen", C = "Carter & Collins"
  const rows = [{ store: C, order: "1021", amount: -20.86 }, { store: C, order: "1021", amount: 20.86 }, { store: S, order: "1014", amount: -19.6 }, { store: "LUMEGLASSES", order: "1169", amount: -9 }]
  assert.deepEqual([stillBilled(rows, C, "1021"), stillBilled(rows, S, "51010"), stillBilled(rows, S, "#51014"), stillBilled(rows, C, "1014"), stillBilled(rows, "LUMEGLASSES", "121169")], [0, 0, 19.6, 0, 0])
})

test("the word list goes first, Claude only gets the rest, with the messages before it", async () => {
  const x = { kind: "not_shipped", title: "Order #51083 (Susan & Allen) — Not shipped", fields: [{ k: "Action required", v: "x" }] }
  const a = kase("parcel go out from warehouse, number YT2612345678901234", x)
  kase("ok dear", { ...x, history: [{ at: T(9), by: "USAdrop", text: "USAdrop: which order?" }, { at: T(10), by: "team", text: "team: 51083" }, { at: T(11), by: "USAdrop", text: "USAdrop: ok dear" }] })
  claude.answers = [{ said: "thanks", meaning: "Seen." }]
  assert.deepEqual(await aiReadUnclear(), { read: 1, applied: 1, asked: 0, errors: [] })
  assert.deepEqual([row(a).status, claude.asked.length], ["checking", 1])
  assert.match(claude.asked[0], /Messages before it:\nSupplier: which order\?\nUs: 51083\n\nThe supplier's last message:\nok dear$/)
  const adr = kase("ok dear", { ...x, history: [{ at: T(10), by: "team", text: "team: <@U1> Full name: Test Person\n\nStreet name: 12 Test Street\n\nPostal code: 12345" }, { at: T(11), by: "USAdrop", text: "USAdrop: ok dear" }] })
  claude.answers = [{ said: "thanks", meaning: "Seen." }]
  await aiReadUnclear()
  assert.match(claude.asked[1], /Us: \(gives the customer's address\)\n/)
  assert.ok(!/Test Street|Test Person/.test(claude.asked[1]) && row(adr).data.ai.decided === "auto")
  // Claude can't be reached: said in the run, the case stays for a person
  const b = kase("hmm dear", x)
  assert.deepEqual((await aiReadUnclear()).errors, [`case ${b.id}: 401 key expired`])
  assert.deepEqual(now(b), ["waiting_supplier", null, true, null])
})

test("each kind of message, one by one", async () => {
  const x = { kind: "not_shipped", title: "Order #51083 (Susan & Allen) — Not shipped", fields: [{ k: "Action required", v: "x" }] }
  const one = async (text, answer, more = {}) => { claude.answers = [answer]; const c = kase(text, { ...x, ...more }); await aiReadUnclear(); const r = now(c); row(c).needs_look = false; return r }
  assert.deepEqual(await one("ok dear", { said: "thanks", meaning: "Seen." }), ["waiting_supplier", null, false, "auto"])
  assert.deepEqual(await one("two days please", { said: "promise", meaning: "Later.", next_step: "ship" }), ["waiting_supplier", null, false, "auto"])
  assert.deepEqual(await one("customer want what?", { said: "question", meaning: "What?" }), ["waiting_supplier", null, true, null])
  assert.deepEqual(await one("this one no have more", { said: "answer", meaning: "Gone.", out_of_stock: true }), ["waiting_cs", "out of stock: customer is choosing", false, "auto"])
  assert.deepEqual(await one("this one no have more", { said: "unclear", meaning: "?", out_of_stock: true }), ["waiting_supplier", null, true, null])
  // Never a tracking number that isn't in the message, never over what our team wrote since, never over a case that moved
  assert.deepEqual(await one("it left, see number", { said: "answer", meaning: "Left.", tracking: "YT9999999999" }), ["waiting_supplier", null, true, null])
  const team = [{ at: T(11), by: "USAdrop", text: "USAdrop: this one no have more" }, { at: T(12), by: "team", text: "team: ok we ask the customer" }]
  assert.deepEqual(await one("", { said: "answer", meaning: "Gone.", out_of_stock: true }, { history: team }), ["waiting_supplier", null, true, null])
  assert.deepEqual((await one("this one no have more", { said: "answer", meaning: "Gone.", out_of_stock: true }, { status: "waiting_customer" })).slice(0, 1), ["waiting_customer"])
  assert.equal(posted, 0)
})

test("a question and another order's number are never applied by the word list", async () => {
  const x = { order_number: "1305", title: "Order #1305 (Walsh & Farley) — Cancel" }
  const a = kase("1306 is cancelled, 1305 I check", x)
  const b = kase("Hi, the COG for this product is $52.90, and the selling price is $59. Should we cancel the order?", { kind: "order_quote", title: "Order #51083 — No quote", fields: [{ k: "Quote", v: "-" }] })
  claude.answers = [{ said: "answer", meaning: "Cancelled.", supplier_confirmed: "Yes" }, { said: "question", meaning: "Cancel?", new_price: "52.90" }]
  assert.equal((await aiReadUnclear()).asked, 2)
  assert.deepEqual([now(a), now(b)], [["waiting_supplier", null, true, null], ["waiting_supplier", null, true, null]])
  for (const [t, o] of [["1306 is cancelled", "1305"], ["#51084 and 51083 shipped", "#51083"], ["order 121016 done", "121017"]]) assert.ok(otherOrder(t, o), t)
  for (const [t, o] of [["#51083 shipped", "51083"], ["1021 cancelled on December 21nd", "#51021"], ["shipped 24-12-2026, WNBAA0557578371YQ", "51083"], ["it is $1200 or 52.90", "51083"], ["sent 1306", null]]) assert.ok(!otherOrder(t, o), t)
})

test("a newer answer while Claude reads: the old reading changes nothing", async () => {
  const c = kase("hmm this one", { kind: "not_shipped", title: "Order #51083 — Not shipped", fields: [] })
  claude.answers = [{ said: "answer", meaning: "Gone.", out_of_stock: true }]
  claude.meanwhile = () => { row(c).history.push({ at: T(13), by: "USAdrop", text: "USAdrop: found one, ships today" }) }
  await aiReadUnclear()
  assert.deepEqual(now(c), ["waiting_supplier", null, true, null])
})

test("no time left: the word list still reads, Claude waits for the next run", async () => {
  const a = kase("sorry,it shipped"), b = kase("hmm dear")
  claude.answers = [{ said: "thanks", meaning: "Seen." }]
  assert.deepEqual(await aiReadUnclear(Date.now() - 1), { read: 0, applied: 1, asked: 0, errors: [] })
  assert.deepEqual([row(a).status, claude.asked.length], ["waiting_cs", 0])
  await aiReadUnclear()
  assert.equal(row(b).data.ai.decided, "auto")
})

test("an open reading of before is read once more; one that was clicked is not", async () => {
  const x = { kind: "not_shipped", title: "Order #51083 — Not shipped", fields: [] }
  const old = kase("this one no have more", { ...x, data: { ai: { for_at: T(11), msg: "", meaning: "", words: {}, preview: null, patch: null } } })
  kase("this one no have more", { ...x, data: { ai: { for_at: T(11), msg: "", meaning: "", words: {}, preview: null, patch: null, decided: "wrong" } } })
  claude.answers = [{ said: "unclear", meaning: "?" }]
  await aiReadUnclear(); await aiReadUnclear()
  assert.deepEqual([claude.asked.length, row(old).data.ai.v], [1, 2])
})

const NS = { kind: "not_shipped", title: "Order #51083 (Susan & Allen) — Not shipped", fields: [{ k: "Action required", v: "x" }], needs_look: true }
const address = (x = {}) => kase("noted", { kind: "address", title: "Order #51083 (Susan & Allen) — Address Error", status: "waiting_customer", fields: [{ k: "Correct address", v: "-" }], needs_look: false, ...x })
test("the supplier says the address is wrong: customer service, unless the address case already has it", async () => {
  for (const t of ["Incorrect address", "Hello friend，This order address is incorrect. Can you help provide it", "Orders with incorrect addresses", "Missing house number", "the adress is not correct"]) assert.ok(wrongAddress(t), t)
  for (const t of ["if the address is wrong tell us", "is the address wrong?", "wrong address?", "address updated", "new address received", "not a wrong address", "we have asked the logistics provider to update the address"]) assert.ok(!wrongAddress(t), t)
  const a = kase("Incorrect address", NS)
  await aiReadUnclear()
  assert.deepEqual(now(a), ["waiting_cs", "the address is wrong: get the right one from the customer", false, "auto"])
  // Our team gives it in the thread: the supplier's turn again; their own words never do that
  const full = "Full name: Test Person\nStreet: 12 Test Street\nCity: Testville\nPostcode: 12345\nCountry: Ireland"
  assert.deepEqual([applyReplyTo(row(a), { raw: full, full }, false, undefined)?.status, applyReplyTo(row(a), { raw: "ok thanks" }, false, undefined)?.status, applyReplyTo(row(a), { raw: full, full }, true, undefined)?.status], ["waiting_supplier", undefined, undefined])
  db.tables.slack_cases.length = 0
  address()
  const b = kase("Incorrect address", NS)
  assert.deepEqual(await aiReadUnclear(), { read: 1, applied: 0, asked: 0, errors: [] })
  assert.deepEqual([now(b), claude.asked.length], [["waiting_supplier", null, false, "auto"], 0])
})

test("an answer the case already has changes nothing, and Angel's 2-day flag stays", async () => {
  const x = { status: "waiting_cs", fields: [{ k: "Request", v: "Cancel" }, { k: "Supplier confirmed", v: "Yes" }] }
  const a = kase("DONE", { ...x, data: { dashboard_only: true, note: "confirmed: refund the order in Shopify" } })
  const b = kase("DONE", { ...x, data: { dashboard_only: true, note: "confirmed: refund the order in Shopify", customer_late: T(12) } })
  assert.equal((await aiReadUnclear()).read, 2)
  assert.deepEqual([now(a), now(b)], [["waiting_cs", "confirmed: refund the order in Shopify", false, "auto"], ["waiting_cs", "confirmed: refund the order in Shopify", true, "auto"]])
  assert.equal(row(b).data.customer_late, T(12))
  assert.equal((await aiReadUnclear()).read, 0) // once, also with the flag still on
})

test("a message that is in Slack: only its status line can change, nothing new is posted or waiting", async () => {
  const a = kase("sorry,it shipped", { ts: "1.5", data: { posted_at: T(8), rendered: "old" } }), b = kase("Got it", { ...NS, ts: "1.6", data: { posted_at: T(8) } })
  claude.answers = [{ said: "thanks", meaning: "Seen." }]
  await aiReadUnclear()
  assert.deepEqual([posted, row(a).data.outbox, row(b).data.outbox, row(a).status, row(b).status], [0, undefined, undefined, "waiting_cs", "waiting_supplier"])
})

test("a no with another reason isn't 'already shipped'; a resent parcel closes the request", () => {
  const c = { kind: "change", supplier: "shipgoods", title: "Order #1 (X) — Change", fields: [{ k: "Request", v: "Change" }], data: {}, history: [] }
  assert.deepEqual([applyReplyTo(c, { supplier_confirmed: "No, only blue is left in the factory stock" }, true, undefined).note, applyReplyTo(c, { supplier_confirmed: "No" }, true, undefined).set], ["the supplier can't do it: tell the customer", { "Supplier confirmed": "No" }])
  const p = applyReplyTo(c, parseWords("<@U1> Resend tracking：WNBAA0557578371YQ"), true, undefined)
  assert.deepEqual([p.status, p.note], ["resolved", "resent, WNBAA0557578371YQ"])
})

test("the rules alone", () => {
  const c = { status: "waiting_supplier", closed_at: null, history: [] }, last = { at: T(11) }, patch = { status: "resolved" }
  const d = (x) => decide({ said: "answer", words: {}, patch, msg: "", c, last, ...x })
  assert.deepEqual([d({}), d({ patch: null }), d({ patch: { ...patch, line: "hi" } }), d({ said: "promise" }), d({ said: "promise", words: { problem: "out of stock" } }), d({ said: "question" }), d({ said: "question", words: { need_photo: "1" } }), d({ c: { ...c, closed_at: T(12) } })],
    ["apply", "ask", "ask", "read", "ask", "ask", "apply", "ask"])
  assert.deepEqual([d({ known: true, patch: null }), d({ c: { ...c, status: "resolved" } }), d({ c: { ...c, status: "waiting_cs" } }), d({ c: { ...c, history: [{ at: T(12), by: "team" }] } }), d({ c: { ...c, history: [{ at: T(10), by: "team" }] } })], ["read", "read", "ask", "ask", "apply"])
  assert.ok(factsInMessage({ new_price: "15.90", tracking: "UL 123456" }, "can do 15,9 for UL123456"))
  for (const w of [{ new_price: "15.90" }, { fee: "5" }, { tracking: "UL1234567" }, { ship_date: "tomorrow" }]) assert.ok(!factsInMessage(w, "can do 16 for this"), JSON.stringify(w))
})
