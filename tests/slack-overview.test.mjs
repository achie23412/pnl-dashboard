// Slack Overview: answered or not, really done or not, and the money back (owner, 29 Dec 2026). Made-up messages; no Slack,
// no Shopify. The wording is the suppliers' own.
import { test } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const slack = { calls: [], answer: () => ({ ok: true, messages: [] }) }
fake("@/lib/coach-report", { slackApi: async (method, body) => { slack.calls.push({ method, ...body }); return slack.answer(method, body) } })
fake("@/lib/slack-channels", { channelId: async (n) => `C_${n}`, channelName: (t, s) => (s === "usadrop" ? `usadrop-${t}` : t), TOPICS: ["open-orders"] })
fake("@/lib/slack-cases", { knowPeople: async () => ({}), sideOf: (u) => ({ UTEAM: "team", UANGEL: "team", USUP: "supplier" })[u] || "unknown" })
const { ordersOf, buildRows, moneyLines, moneyTotals, orderVerdict, asksUs, refused, promised, plain, isRequest } = await import("../src/lib/slack-overview-rules.ts")
const { emojiFrom, emojiOnly, askText, askLine } = await import("../src/lib/slack-words.ts")
const { weekText } = await import("../src/lib/cost-week-text.ts")

const NOW = Date.parse("2026-12-29T09:00:00Z")
const T = (d, h = 10) => new Date(Date.UTC(2026, 11, d, h)).toISOString()
let n = 0
const msg = (side, d, text, more = {}) => ({ ts: `${1000 + ++n}.1`, at: typeof d === "string" ? d : T(d), who: side === "supplier" ? "Cici" : side === "bot" ? "Bot" : "Angel", side, text, files: [], replies: [], ...more })
const order = (store, number, more = {}) => [`${store}|${number}`, { store, number, id: `id${number}`, ordered: T(2), shipped: null, delivered: null, refunded: null, billed: null, back: 0, ...more }]
const facts = (orders = [], more = {}) => ({ orders: new Map(orders), unread: new Set(), billsRead: true, invoicesRead: true, firstUsadrop: { "Walsh & Farley": 1133, "Carter & Collins": 1064, "Susan & Allen": 51037 }, team: new Set(["UTEAM", "UANGEL"]), ...more })
const chat = (name, ...messages) => ({ name, id: `C_${name}`, messages })
const kase = (m, more) => ({ id: ++n, kind: "not_shipped", key: "k", supplier: "shipgoods", store: null, order_number: null, product: null, title: "t", fields: [], status: "waiting_supplier", channel: m ? "C_open-orders" : null, ts: m?.ts || null, opened_at: m?.at || T(10), closed_at: null, data: {}, ...more })
const WF = "Walsh & Farley", SA = "Susan & Allen"

test("order numbers the way people write them", () => {
  const o = (t) => ordersOf(t).map((x) => `${x.store || "?"} ${x.number}`)
  assert.deepEqual(o("<@USUP> 1085 - walsh and farley, cancel order"), ["Walsh & Farley 1085"])
  assert.deepEqual(o("Hi team <!channel> 51096 can we please check this order"), ["Susan & Allen 51096"])
  assert.deepEqual(o("Hello Angel, these are incorrect.\n#20291 20741 21004(Lumé)").sort(), ["LUMEGLASSES 120291", "LUMEGLASSES 120741", "LUMEGLASSES 121004"])
  assert.deepEqual(o("<@USUP>Hello friend， 21300 21004--Updated").sort(), ["LUMEGLASSES 121004", "LUMEGLASSES 121300"])
  assert.deepEqual(o("Order: 120238\nStore: Lume\nIssue: Damaged item"), ["LUMEGLASSES 120238"])
  assert.deepEqual(o("1018 - any update?"), ["? 1018"], "no store named = not guessed")
  assert.deepEqual(o("Main Street 5, 52194 Falköping"), [], "a postcode is no order")
})

test("login details never reach the page", () => {
  assert.equal(plain("login: me@shop.com password: hunter2"), "(login details, not shown here)")
  assert.equal(plain("<@USUP> see <https://x.com/a|the &amp; link>\nok"), "@ see the & link / ok")
})

test("their words: a question to us, a no, a promise", () => {
  for (const t of ["Which order number is it?", "Please provide me with pictures so that we can issue a refund", "Cannot find this address\n21130", "Can you arrange payment today"]) assert.equal(asksUs(t), true, t)
  for (const t of ["Hello friend, please check", "docs.google.com/spreadsheets/d/1/edit?gid=0#gid=0", "Shipped, tracking UL803758454YP, please check?", "sorry, the factory doesn't provide actual product photos."]) assert.equal(asksUs(t), false, t)
  assert.equal(refused("package in transit，cannot refund"), true)
  assert.equal(refused("We will refund it"), false)
  assert.equal(promised("I will deduct it from the next bill."), true)
  assert.equal(promised("cannot refund, we will not"), false)
  assert.equal(isRequest("okay thank you"), false)
  assert.equal(isRequest("can you send the tracking"), true)
})

test("no answer, answered in the thread, answered in a new message, asked again", () => {
  const f = facts([order(WF, "1040"), order(WF, "1041"), order(WF, "1042"), order(WF, "1043")])
  const ask = (no, replies = []) => msg("team", 15, `<@USUP> ${no} - walsh and farley, any update?`, { replies })
  const rows = buildRows([chat("open-orders",
    ask("1040"), ask("1041", [msg("supplier", 16, "Got it friend")]), ask("1042"), ask("1043", [msg("supplier", 16, "Got it friend"), msg("team", 20, "<@USUP> any news please?")]),
    msg("supplier", 17, "#1042 (Walsh & Farley) will ship tomorrow"))], [], f, NOW)
  const by = (no) => rows.find((r) => r.what.includes(no))
  assert.equal(by("1040").tab, "none"); assert.equal(by("1040").said, null); assert.match(by("1040").label, /^No answer, 13 d$/)
  assert.equal(by("1041").tab, "open"); assert.equal(by("1041").label, "Answered, not done")
  assert.equal(by("1042").tab, "open"); assert.equal(by("1042").label, "Promised, not done")
  assert.equal(by("1043").tab, "none"); assert.equal(by("1043").label, "No new answer"); assert.equal(by("1043").times, 2)
})

test("any emoji from them = working on it: no 'no answer' any more, and never done", () => {
  const f = facts([order(WF, "1040"), order(WF, "1041"), order(WF, "1042"), order(WF, "1043"), order(WF, "1044", { shipped: T(20) }), order(WF, "1045"), order(WF, "1046"), order(WF, "1047"), order(WF, "1048"), order(WF, "1049")])
  const ask = (no, more = {}) => msg("team", 15, `<@USUP> ${no} - walsh and farley, any update?`, more)
  const chase = (more = {}) => msg("team", 20, "<@USUP> any news please?", more)
  const rows = buildRows([chat("open-orders",
    ask("1040", { emoji: "🙏" }), ask("1041", { emoji: "👀", replies: [chase()] }), ask("1042", { replies: [chase({ emoji: "👀" })] }), ask("1043", { emoji: "👀", replies: [msg("supplier", 16, "We will ship it tomorrow")] }),
    ask("1044", { emoji: "👀" }), ask("1045", { emoji: "👀", replies: [msg("supplier", 16, "Which size?")] }), ask("1046", { replies: [msg("supplier", 16, "We will ship it tomorrow"), chase({ emoji: "👀" })] }),
    msg("bot", 14, "*NOT SHIPPED* · Order 1047 (Walsh &amp; Farley)", { replies: [msg("bot", 19, "Still waiting for an answer", { emoji: "👀" })] }),
    ask("1048", { replies: [msg("supplier", 16, "Sorry, we cannot refund it"), chase({ emoji: "👀" })] }), ask("1049", { emoji: "👀", replies: [msg("supplier", 16, "Sorry, we cannot refund it")] }),
    msg("team", 28, "<@USUP> can you send me the price list?", { emoji: "👀" }))], [], f, NOW)
  const by = (no) => { const r = rows.find((x) => x.what.includes(no)); return [r.tab, r.label, r.tone] }
  assert.deepEqual(by("1047"), ["open", "Working on it, 14 d", "amber"]) // on the dashboard's own reminder
  assert.deepEqual(by("1048"), ["open", "Working on it, 8 d", "amber"]) // a no, asked again, now looked at
  assert.deepEqual(by("1049"), ["open", "They said no", "red"]) // looked at, then a no
  assert.deepEqual(by("1040"), ["open", "Working on it, 13 d", "amber"])
  assert.equal(rows.find((r) => r.what.includes("1040")).said.text, "put 🙏 on it")
  assert.deepEqual(by("1041"), ["none", "No new answer", "red"]) // asked again after it
  assert.deepEqual(by("1042"), ["open", "Working on it, 8 d", "amber"]) // on the question in the thread
  assert.deepEqual(by("1043"), ["open", "Promised, not done", "amber"])
  assert.deepEqual(by("1044"), ["done", "Done", "green"])
  assert.deepEqual(by("1045"), ["us", "They ask us", "amber"])
  assert.deepEqual(by("1046"), ["open", "Working on it, 8 d", "amber"])
  assert.deepEqual(by("price list"), ["open", "Working on it", "amber"]) // no answer yet, so not "Answered"
  assert.deepEqual(["1040", "1042", "1043", "1044", "1041"].map((no) => { const r = rows.find((x) => x.what.includes(no)); return [r.working, r.hours == null] }), [[true, true], [true, true], [undefined, false], [undefined, true], [undefined, true]], "an emoji has no time, and a real answer isn't 'only an emoji'")
})

test("an answer that is only an emoji = working on it; with words, a number or a tick it's a normal answer", () => {
  const f = facts([order(WF, "1040"), order(WF, "1041"), order(WF, "1042"), order(WF, "1043")])
  const ask = (no, said, more = {}) => msg("team", 15, `<@USUP> ${no} - walsh and farley, any update?`, { replies: [msg("supplier", 16, said)], ...more })
  const rows = buildRows([chat("open-orders", ask("1040", "👍🏼"), ask("1041", "<@UTEAM> :ok_hand::skin-tone-2:"), ask("1042", "👍 we will ship it tomorrow"), ask("1043", "🙏", { tick: true }))], [], f, NOW)
  const by = (no) => { const r = rows.find((x) => x.what.includes(no)); return [r.tab, r.label, r.said.text, !!r.working] }
  assert.deepEqual(by("1040"), ["open", "Working on it, 13 d", "👍", true])
  assert.deepEqual(by("1041"), ["open", "Working on it, 13 d", "👌", true])
  assert.deepEqual(by("1042").slice(0, 2), ["open", "Promised, not done"])
  assert.deepEqual([by("1043")[0], by("1043")[3]], ["open", false], "a tick wins")
})

test("the emojis themselves: their name, their own only, never a tick", () => {
  const sup = (u) => u === "USUP"
  assert.equal(emojiFrom([{ name: "eyes", users: ["UTEAM"] }, { name: "+1::skin-tone-2", users: ["USUP"] }, { name: "white_check_mark", users: ["USUP"] }], sup), "👍")
  assert.equal(emojiFrom([{ name: "party_parrot", users: ["USUP"] }], sup), ":party_parrot:")
  assert.equal(emojiFrom([{ name: "+1", users: ["USUP"] }, { name: "+1::skin-tone-3", users: ["USUP"] }], sup), "👍")
  assert.equal(emojiFrom([{ name: "heavy_check_mark", users: ["USUP"] }], sup), undefined); assert.equal(emojiFrom(undefined, sup), undefined); assert.equal(emojiFrom([{ name: "eyes" }], sup), undefined)
  for (const [x, y] of [["👀", "👀"], [":eyes:", "👀"], ["  :+1::skin-tone-2: ", "👍"], ["❤️", "❤"], ["👍🏽 🙏", "👍🙏"], [":eyes: :eyes:", "👀"]]) assert.equal(emojiOnly(x)?.replace(/\uFE0F/g, ""), y, x)
  for (const x of ["", "ok", "👍 ok", "1", "✅", ":white_check_mark:", "?", "10:30:45", "👍 2"]) assert.equal(emojiOnly(x), undefined, x)
})

test("a thread Slack didn't give is 'not read yet', never 'no answer'", () => {
  const [r] = buildRows([chat("open-orders", msg("team", 15, "<@USUP> 1040 - walsh and farley, any update?", { unread: true }))], [], facts([order(WF, "1040")]), NOW)
  assert.equal(r.label, "Not read yet"); assert.equal(r.tone, "grey")
})

test("done = Shopify or the bill shows it, not their word", () => {
  const said = msg("supplier", 16, "Okay, cancelled and refunded")
  const v = (intent, o, s = "shipgoods", x = said, more) => orderVerdict(intent, o[1].store, o[1].number, facts([o], more), s, NOW, x)
  assert.equal(v("cancel", order(WF, "1040", { shipped: T(3), billed: 20, back: 20, refunded: "full" })).done, "yes")
  assert.equal(v("cancel", order(WF, "1040", { shipped: T(3), billed: 20, back: 0 })).done, "no")
  assert.match(v("cancel", order(WF, "1040", { shipped: T(3), billed: 51.2, back: 24.6 })).fact, /\$24\.60 of \$51\.20/)
  assert.equal(v("cancel", order(WF, "1040", { shipped: T(3), refunded: "full" })).done, "yes", "never billed in two weeks")
  assert.equal(v("cancel", order(WF, "1040", { ordered: T(25), shipped: T(26), refunded: "full" })).done, "no", "could still be billed")
  assert.equal(v("cancel", order(WF, "1040", { shipped: T(3) }), "shipgoods", said, { billsRead: false }).done, "unknown")
  assert.equal(v("cancel", order(SA, "51090", { shipped: T(20), billed: 25 }), "usadrop").done, "unknown", "its wallet can't be read")
  assert.equal(v("cancel", order(SA, "51090", { refunded: "part" }), "usadrop").done, "yes")
  assert.equal(v("cancel", order(SA, "51090"), "usadrop", msg("supplier", 16, "ok")).done, "no")
  assert.equal(v("ship", order(WF, "1040", { shipped: T(3) })).done, "yes")
  assert.match(v("ship", order(WF, "1040")).fact, /They cancelled it, the customer isn't refunded in Shopify/)
  assert.equal(v("track", order(WF, "1040", { shipped: T(3) })).done, "no")
  assert.equal(v("track", order(WF, "1040", { shipped: T(3), delivered: T(12) })).done, "yes")
  assert.equal(v("track", order(WF, "1040", { shipped: T(3), refunded: "full" })).done, "yes")
  assert.equal(v("item", order(WF, "1040", { shipped: T(3) })).done, "unknown")
})

test("an address counts as changed only when the parcel left after they changed it", () => {
  const upd = msg("supplier", 17, "Updated")
  const v = (o, x) => orderVerdict("address", "LUMEGLASSES", "120900", facts([o]), "shipgoods", NOW, x)
  assert.equal(v(order("LUMEGLASSES", "120900", { shipped: T(19) }), upd).done, "yes")
  assert.equal(v(order("LUMEGLASSES", "120900", { shipped: T(16) }), upd).done, "unknown")
  assert.match(v(order("LUMEGLASSES", "120900", { shipped: T(16) }), null).fact, /never said the address was changed/)
  assert.equal(v(order("LUMEGLASSES", "120900"), upd).done, "no")
})

test("no store in the message: only looked up when one store has that order at that supplier", () => {
  const v = (list) => orderVerdict("ship", null, "1018", facts(list), "shipgoods", NOW)
  assert.equal(v([order(WF, "1018", { shipped: T(3) })]).done, "yes")
  assert.match(v([order(WF, "1018", { shipped: T(3) }), order("Carter & Collins", "1018")]).fact, /2 stores/)
  assert.equal(v([]).done, "unknown")
  assert.match(orderVerdict("ship", WF, "1018", facts([], { unread: new Set([WF]) }), "shipgoods", NOW).fact, /not checked/)
})

test("they wait for us: in the thread or in a new message, until one of us answers that order", () => {
  const f = facts([order("LUMEGLASSES", "120741"), order("LUMEGLASSES", "121147")])
  const bot = (no) => msg("bot", 13, `*ADDRESS PROBLEM* · Order ${no} (Lumé)\nCustomer: x`)
  const them = msg("supplier", 25, "Hello Angel, these order addresses are incorrect. Can you help provide them? #20741 21147(Lumé)", { replies: [msg("team", 28, "<@USUP> 21147\n\nMain Street 1")] })
  const rows = buildRows([chat("address-errors", bot("120741"), bot("121147"), them)], [], f, NOW)
  assert.equal(rows.length, 2, "their message is not a third line")
  assert.equal(rows.find((r) => r.what.includes("120741")).tab, "us")
  assert.equal(rows.find((r) => r.what.includes("121147")).tab, "open")
})

test("a payment request nobody answered waits for us; one for our own team is no question to them", () => {
  const rows = buildRows([chat("supplier-payments", msg("supplier", 28, "Hope you had a great weekend，The Current Balance is € 100. Can you arrange payment today?")),
    chat("open-orders", msg("team", 28, "<@UANGEL> can you email the customer?"))], [], facts(), NOW)
  assert.deepEqual(rows.map((r) => [r.tab, r.topic]), [["us", "Money"]])
})

test("one line per order; a later cancel replaces 'not shipped'; the pinned posts are left out", () => {
  const f = facts([order(SA, "51066"), order(SA, "51070")])
  const a = msg("bot", 14, "*NOT SHIPPED* · Order 51066 (Susan &amp; Allen)\nDays waiting: 5"), b = msg("bot", 15, "*NO QUOTE* · Order 51070 (Susan &amp; Allen)")
  const rows = buildRows([chat("usadrop-open-orders", msg("bot", 13, "*OPEN ORDERS · USAdrop*\nHow it works"), a, b, msg("bot", 18, "*NOT SHIPPED* · Order 51070 (Susan &amp; Allen)"), msg("team", 19, "51066 cancel please"))], [], f, NOW)
  assert.deepEqual(rows.map((r) => [r.what, r.times]).sort(), [["Cancel · #51066 (Susan & Allen)", 1], ["Not shipped · #51070 (Susan & Allen)", 2]])
})

test("quality check: photos or real answers = done, 'we will provide it' is not", () => {
  const qc = (p, r) => msg("bot", 17, `*BEST SELLER CHECK* · ${p} (Lumé)`, { replies: [r] })
  const rows = buildRows([chat("quality-check", qc("Nova", msg("supplier", 20, "", { files: ["a.png"] })), qc("Luna", msg("supplier", 20, "We will provide it as soon as possible.")), qc("Mira", msg("supplier", 20, "Material: cotton. True to size: yes")))], [], facts(), NOW)
  assert.deepEqual(rows.map((r) => [r.what, r.tab]).sort(), [["Quality check · Luna (Lumé)", "open"], ["Quality check · Mira (Lumé)", "done"], ["Quality check · Nova (Lumé)", "done"]])
})

const credits = (m, items, more = {}) => kase(m, { kind: "credits", key: "shipgoods:2026-W51", channel: "C_supplier-payments", data: { items: items.map((i, k) => ({ key: `i${k}`, paid: true, ...i })) }, ...more })
const line = (o, amount) => ({ text: `#${o} (Walsh & Farley, 2026-12-01): billed`, amount })
const back = (o, amount, id) => ({ text: `#${o} (Walsh & Farley), Hoodie: the customer is already refunded, we need the COG refunded: $${amount}`, amount, order: `${WF}|${o}`, shopify_id: id })
const none = () => ({ id: null, usd: null })

test("money: a no, a promise and a question count per order; 'let me check' is no yes", () => {
  const say = (d, t) => msg("supplier", d, t)
  const run = (items, replies) => { const m = msg("bot", 14, "*SUPPLIER CREDITS, WEEK 51*", { replies }); return Object.fromEntries(moneyLines([credits(m, items)], [chat("supplier-payments", m)], new Map(), none).map((l) => [l.order, l.label])) }
  assert.deepEqual(run([line("1011", 5), line("1012", 3)], [say(17, "I will deduct it from the next bill.")]), { 1011: "Said yes, not seen", 1012: "Said yes, not seen" })
  assert.deepEqual(run([line("1011", 5), line("1012", 3)], [say(17, "#1011 (Walsh & Farley)--package in transit，cannot refund")]), { 1011: "They said no", 1012: "No answer" })
  assert.deepEqual(run([line("1011", 5)], [say(17, "let me check first")]), { 1011: "No yes yet" })
  const seen = msg("bot", 14, "*SUPPLIER CREDITS, WEEK 51*", { emoji: "👌" })
  assert.deepEqual(moneyLines([credits(seen, [line("1011", 5)])], [chat("supplier-payments", seen)], new Map(), none).map((l) => [l.label, l.state, l.asked]), [["Working on it", "none", 5]])
  assert.deepEqual(run([line("1011", 5)], [say(17, "Please provide me with pictures so that we can issue a refund")]), { 1011: "They ask us first" })
  assert.deepEqual(run([line("1011", 5), line("1012", 3)], [say(15, "We didn’t overcharge you."), msg("team", 15, "Differences like #1011 aren't OK"), say(16, "We will apply for the price difference refund for you. This is only for these two orders.")]), { 1011: "Said yes, not seen", 1012: "They said no" })
  assert.deepEqual(run([line("1011", 5)], [say(17, "we will refund it"), msg("supplier", 18, "", { files: ["w.png"] })]), { 1011: "They sent a picture as proof" })
  // Four orders named, "only these two" = the first two of them; the others keep the earlier no
  const four = [say(15, "We didn’t overcharge you."), msg("team", 15, "Differences like #1014 and #1010 aren't OK. Please refund those, and #1011 and #1012"), say(16, "We will apply for the price difference refund for you.This is only for these two orders with significant discrepancies.")]
  assert.deepEqual(run([line("1010", 13), line("1011", 1), line("1012", 1), line("1014", 13)], four), { 1010: "Said yes, not seen", 1011: "They said no", 1012: "They said no", 1014: "Said yes, not seen" })
})

test("money: only what their bill shows came back, each order once, and the totals add up", () => {
  const m = msg("bot", 14, "*SUPPLIER CREDITS, WEEK 51*", { replies: [msg("supplier", 17, "Refund was processed")] })
  const bills = new Map([["a1", { store: WF, number: "1021", billed: 20, back: 20 }], ["a2", { store: WF, number: "1022", billed: 30, back: 0 }], ["a3", { store: "Carter & Collins", number: "1016", billed: 70, back: 70 }], ["a4", { store: WF, number: "1030", billed: 9, back: 0 }]])
  const change = kase(null, { kind: "change", store: WF, order_number: "#1022", data: { cog: true, order_id: "a2" } })
  const own = kase(null, { kind: "change", store: WF, order_number: "#1030", data: { cog: true, order_id: "a4" } })
  const never = kase(null, { kind: "change", store: WF, order_number: "#1031", closed_at: T(20), data: { cog: true, order_id: "zz" } })
  const l = moneyLines([credits(m, [back("1021", 20, "a1"), back("1022", 30, "a2"), line("1023", 4)], { data: { items: [], credit_check: { seen: 21 } } }), change, own, never].map((c) => (c.kind === "credits" ? { ...c, data: { ...c.data, items: [back("1021", 20, "a1"), back("1022", 30, "a2"), line("1023", 4)].map((i, k) => ({ key: `i${k}`, paid: true, ...i })) } } : c)), [chat("supplier-payments", m)], bills, none)
  const by = Object.fromEntries(l.map((x) => [x.order, [x.asked, x.back, x.state]]))
  assert.deepEqual(by["1021"], [20, 20, "back"])
  assert.equal(by["1022"][2] === "back", false); assert.equal(l.filter((x) => x.order === "1022").length, 1, "the same COG is counted once")
  assert.equal(by["1016"][2], "back"); assert.equal(by["1031"], undefined)
  const t = moneyTotals(l).shipgoods
  // seen 21 = 20 on the order's own bill + $1 off a later invoice, which goes to the oldest open line
  assert.equal(t.back, 91); assert.equal(t.left, 29 + 4 + 9)
  assert.deepEqual(moneyTotals(l).usadrop, { asked: 0, back: 0, left: 0 })
})

test("reading Slack: waits when it's too fast, keeps unchanged threads, says what wasn't read, hides logins, ticks count", async () => {
  const { readSlackChats } = await import("../src/lib/slack-history.ts")
  fakeDb({ sync_status: [{ key: "slack-people", result: { people: [{ id: "USUP", name: "Cici" }] } }] })
  const root = (ts, more) => ({ ts, user: "UTEAM", text: `ask ${ts}`, ...more })
  const roots = [root("10.1", { reply_count: 1, latest_reply: "11.1" }), root("20.1", { reply_count: 1, latest_reply: "21.1", reactions: [{ name: "eyes", users: ["UTEAM", "USUP"] }] }), root("30.1", { reactions: [{ name: "white_check_mark", users: ["USUP"] }] }), root("40.1", { reactions: [{ name: "white_check_mark", users: ["UTEAM"] }, { name: "eyes", users: ["UTEAM"] }], text: "login: a password: b" })]
  let limited = 2
  slack.calls = []
  slack.answer = (method, b) => {
    if (method === "conversations.history") return { ok: true, messages: roots }
    if (limited-- > 0) throw new Error("Slack conversations.replies: ratelimited")
    return { ok: true, messages: [root(b.ts), { ts: "21.1", user: "USUP", text: "yes" }] }
  }
  const saved = { "C_open-orders|10.1": { n: 1, last: "11.1", replies: [{ ts: "11.1", at: T(1), who: "Cici", side: "supplier", text: "kept", files: [] }] } }
  const r = await readSlackChats({ names: ["open-orders"], days: 30, saved, budgetMs: 5000, wait: 5 })
  const [a, b, c, d] = r.channels[0].messages
  assert.equal(a.replies[0].text, "kept"); assert.equal(b.replies[0].text, "yes"); assert.equal(b.replies[0].who, "Cici"); assert.equal(r.unread, 0)
  assert.deepEqual([a.emoji, b.emoji, c.emoji, d.emoji], [undefined, "👀", undefined, undefined], "an emoji counts from them, not from us; a tick is no emoji")
  assert.equal(c.tick, true); assert.equal(d.tick, undefined, "our own tick is no answer"); assert.equal(d.text, "(login details, not shown here)")
  assert.equal(slack.calls.filter((x) => x.method === "conversations.replies" && x.ts === "10.1").length, 0)
  assert.ok(slack.calls.every((x) => /^conversations\.(history|replies)$/.test(x.method)), "nothing is posted")

  const newer = await readSlackChats({ names: ["open-orders"], days: 30, saved: { "C_open-orders|10.1": { ...saved["C_open-orders|10.1"], last: "10.5" } }, budgetMs: 5000, wait: 5 })
  assert.equal(newer.channels[0].messages[0].replies[0].text, "yes", "a thread with a new reply is read again")

  // Our question is the last word in a thread that didn't change: looked at again for a 👀, and a refused look keeps the copy
  const ours = { "C_open-orders|10.1": { n: 1, last: "11.1", replies: [{ ts: "11.1", at: T(1), who: "Angel", side: "team", text: "any news?", files: [] }] } }
  const plainAnswer = slack.answer
  slack.answer = (method, b) => (method === "conversations.replies" && b.ts === "10.1" ? { ok: true, messages: [root("10.1"), { ts: "11.1", user: "UTEAM", text: "any news?", reactions: [{ name: "eyes", users: ["USUP"] }] }] } : plainAnswer(method, b))
  const look = await readSlackChats({ names: ["open-orders"], days: 30, saved: ours, budgetMs: 5000, wait: 5 })
  assert.equal(look.channels[0].messages[0].replies[0].emoji, "👀")
  slack.answer = plainAnswer
  limited = 1e9
  slack.calls = []
  const kept = await readSlackChats({ names: ["open-orders"], days: 30, saved: { ...ours, "C_open-orders|20.1": { ...saved["C_open-orders|10.1"], last: "21.1" } }, budgetMs: 5000, wait: 1000 })
  assert.equal(slack.calls.filter((x) => x.method === "conversations.replies").length, 1, "one look, no waiting")
  assert.equal(kept.channels[0].messages[0].unread, undefined); assert.equal(kept.channels[0].messages[0].replies[0].text, "any news?")
  const late = await readSlackChats({ names: ["open-orders"], days: 30, saved, budgetMs: 40, wait: 10 })
  assert.equal(late.unread, 1); assert.equal(late.channels[0].messages[1].unread, true); assert.equal(late.threads["C_open-orders|20.1"], undefined)
})

test("the whole read: Slack, the cases, Shopify and both suppliers' bills together; nothing is posted or changed", async () => {
  const gql = []
  const shop = (name, sent, back = 0) => ({ legacyResourceId: `7${name}`, name: `#${name}`, createdAt: T(2), displayFulfillmentStatus: sent ? "FULFILLED" : "UNFULFILLED", totalPriceSet: { shopMoney: { amount: "50" } }, totalRefundedSet: { shopMoney: { amount: String(back) } }, fulfillments: sent ? [{ status: "SUCCESS", createdAt: T(3), displayStatus: "IN_TRANSIT", deliveredAt: null }] : [] })
  fake("@/lib/gmc-health", { shopifyGql: async (store, _q, v) => { gql.push([store, v.q]); if (store === SA) throw new Error("down"); return { orders: { nodes: store === WF ? [shop("1085", true, 50), shop("1086", false)] : store === "LUMEGLASSES" ? [shop("120298", true)] : [] } } } })
  fake("@/lib/refund-cancel", { shipgoodsBills: async () => new Map([["71085", [{ shop_admin_id: 18253, order_id_in_shop: "1085", amount: -29.72, items: [] }, { shop_admin_id: 18253, order_id_in_shop: "1085", amount: 29.72, items: [] }]], ["9", [{ shop_admin_id: 16918, order_id_in_shop: "20496", amount: -12.27, items: [] }, { shop_admin_id: 16918, order_id_in_shop: "20496", amount: 12.27, items: [] }]]]) })
  fake("@/lib/usadrop-invoices", { readInvoiceOrders: async () => { throw new Error("no invoices") } })
  fake("@/lib/usadrop-switch", { loadUsadropSwitch: async () => ({ [WF]: { order: 1133 }, [SA]: { order: 51037 } }) })
  const { buildOverview, savedOverview } = await import("../src/lib/slack-overview.ts")
  const db = fakeDb({ sync_status: [{ key: "slack-people", result: { people: [{ id: "USUP", name: "Cici" }] } }], slack_cases: [] })
  slack.calls = []
  slack.answer = (method, b) => method !== "conversations.history" ? { ok: true, messages: [] } : { ok: true, messages: b.channel !== "C_open-orders" ? [] : [
    { ts: "1797320000.1", user: "UTEAM", text: "<@USUP> 1085 - walsh and farley, cancel order" }, { ts: "1797320001.1", user: "UTEAM", text: "<@USUP> 1086 - walsh and farley, any update?" }, { ts: "1797320002.1", user: "UTEAM", text: "<@USUP> 51020 susan and allen, any update?" }] }
  const o = await buildOverview(1000)
  const by = (x) => o.rows.find((r) => r.what.includes(x))
  assert.equal(by("1085").tab, "done"); assert.match(by("1085").fact, /\$29\.72 paid back/)
  assert.equal(by("1086").tab, "none"); assert.match(by("51020").fact, /Shopify didn't answer/)
  assert.ok(o.warnings.some((w) => /USAdrop's invoices/.test(w)) && o.warnings.some((w) => /Susan & Allen/.test(w)))
  assert.deepEqual(o.money.map((m) => [m.order, m.back]).sort(), [["1085", 29.72], ["120496", 12.27]])
  assert.equal((await savedOverview()).at, o.at); assert.deepEqual([o.wrote.usadrop.hours.length, o.wrote.shipgoods.last], [24, null])
  assert.ok(slack.calls.every((x) => /^conversations\.(history|replies)$/.test(x.method)))
  assert.ok(gql.every(([, q]) => /^name:/.test(q)))
  assert.ok(db)
})

test("cancelled at the supplier but the customer has no refund = waiting for us, not done", () => {
  const f = facts([order(WF, "1040", { shipped: T(3), billed: 20, back: 20 }), order(WF, "1041", { shipped: T(3), billed: 20, back: 20, refunded: "full" }), order(WF, "1042", { shipped: T(3), billed: 40, back: 20 }), order(WF, "1043", { shipped: T(3) })])
  const rows = buildRows([chat("open-orders", ...["1040", "1041", "1042", "1043"].map((no) => msg("team", 15, `<@USUP> ${no} - cancel order, walsh and farley`, { replies: [msg("supplier", 15, "Hello friend，will cancel and refund")] })))], [], f, NOW)
  const by = (no) => rows.find((r) => r.what.includes(no))
  for (const no of ["1040", "1042", "1043"]) { assert.equal(by(no).tab, "us", no); assert.equal(by(no).label, "Customer not refunded"); assert.match(by(no).fact, /The customer isn't refunded in Shopify/) }
  assert.equal(by("1041").tab, "done")
})

test("an address case that closed because the parcel left is not done", () => {
  const f = facts(["120901", "120902", "120903", "120904"].map((no) => order("LUMEGLASSES", no, { shipped: T(14) })))
  const m = (no, replies = []) => msg("bot", 13, `*ADDRESS PROBLEM* · Order ${no} (Lumé)`, { replies })
  const a = m("120901"), b = m("120902", [msg("supplier", 17, "Updated")]), c = m("120903"), d = m("120904")
  const cs = (x, no, note) => kase(x, { kind: "address", store: "LUMEGLASSES", order_number: `#${no}`, status: "resolved", closed_at: T(18), channel: "C_address-errors", data: { note } })
  const rows = buildRows([chat("address-errors", a, b, c, d)], [cs(a, "120901", "shipped, Other AB1"), cs(b, "120902", "shipped, Other AB2"), cs(c, "120903", "shipped, the address is right"), cs(d, "120904", "customer confirmed the address")], f, NOW)
  assert.deepEqual(rows.map((r) => [r.what.match(/\d+/)[0], r.tab]).sort(), [["120901", "none"], ["120902", "open"], ["120903", "done"], ["120904", "done"]])
  assert.equal(plain("<tel:+31612345678|+31 6 12345678> <mailto:a@b.test>"), "+31 6 12345678 a@b.test")
})

test("the weekly price list is one line: how many of its products have an answer", () => {
  const list = weekText(1, ["Gilet", "Coat", "Boots"].map((product, i) => ({ product, store: SA, sold: 30 - i, price: "$20.00", target: "$17.00" })), true)
  const row = (...replies) => buildRows([chat("usadrop-price-deductions", msg("bot", 15, list, { replies: replies.map((t) => msg("supplier", 16, t)) }))], [
    // Lower prices that were never posted by themselves aren't asked yet; the lines on the list are counted once, on the list
    kase(null, { kind: "cost", supplier: "usadrop", store: SA, product: "Gilet", title: "Gilet (Susan & Allen) — Cost too high", data: { week: { n: 1 } } }),
    kase(null, { kind: "price", supplier: "usadrop", store: SA, product: "Hat", title: "Hat (Susan & Allen) — Price request" }),
  ], facts())
  const none = row(); assert.deepEqual([none.length, none[0].kind, none[0].tab], [1, "Lower price", "none"]); assert.match(none[0].what, /list of week 1/)
  const some = row("1. 18\n2. can't"); assert.deepEqual([some.length, some[0].tab], [1, "open"]); assert.match(some[0].fact, /2 of 3/)
  assert.equal(row("1. 18\n2. can't", "3. 17")[0].tab, "done")
})

test("our own list pasted in Slack: a line per order with its own question and its own answer", () => {
  const list = askText([askLine("Cancel", "#51195 (Susan & Allen)", false), askLine("Not shipped", "#51086 (Susan & Allen)", false)], "Celine and Becky")
  const f = facts([order(SA, "51195"), order(SA, "51086")])
  const rows = buildRows([chat("usadrop-open-orders", msg("team", 15, list, { replies: [msg("supplier", 16, "1. cancelled")] }))], [], f)
  const by = (no) => rows.find((r) => r.what.includes(no))
  assert.deepEqual(rows.map((r) => r.kind).sort(), ["Cancel", "Not shipped"])
  assert.equal(by("51086").tab, "none", "nothing was said about this one"); assert.notEqual(by("51195").tab, "none")
})
