// Slack Overview, the overall view (owner, 31 Dec 2026): the numbers per supplier and per subject, the tips and the message to
// copy, all from the same lines as the tabs. Made-up messages; no Slack, no Shopify.
import { test } from "node:test"
import assert from "node:assert/strict"
import "./fake-app.mjs"
const { buildRows } = await import("../src/lib/slack-overview-rules.ts")
const { score, verdict, subjects, wroteAt, awake, tips, askFirst, took, pct, hourOf, asked } = await import("../src/lib/slack-overall.ts")
const { askLine, askText } = await import("../src/lib/slack-words.ts")

const NOW = Date.parse("2026-12-29T09:00:00Z"), HOUR = 3600_000
const T = (d, h = 10) => new Date(Date.UTC(2026, 11, d, h)).toISOString()
let n = 0
const msg = (side, at, text, more = {}) => ({ ts: `${1000 + ++n}.1`, at, who: side, side, text, files: [], replies: [], ...more })
const chat = (name, ...messages) => ({ name, id: `C_${name}`, messages })
const row = (o = {}) => ({ id: String(++n), tab: "none", topic: "Orders", supplier: "shipgoods", channel: "x", url: "u", what: `${o.kind || "Not shipped"} · #${n}`, full: "", by: "", at: T(24), times: 1, said: null, label: "No answer, 5 d", tone: "red", fact: "Not shipped, ordered 1 Dec", hours: null, kind: "Not shipped", ...o, first: { at: o.at || T(24), person: true, tag: true, ...(o.first || {}) } })
const many = (k, o) => Array.from({ length: k }, () => row(o))
const answered = (hours, o = {}) => row({ tab: "open", label: "Answered, not done", said: { who: "Cici", at: T(25), text: "ok" }, hours, ...o })

test("real messages: answered, done without a word, no answer, too soon and not read; the tabs' numbers", () => {
  const order = (store, number, more = {}) => [`${store}|${number}`, { store, number, id: number, ordered: T(2), shipped: null, delivered: null, refunded: null, billed: null, back: 0, ...more }]
  const W = "Walsh & Farley", S = "Susan & Allen"
  const facts = { orders: new Map([order(W, "1040"), order(W, "1041"), order(W, "1042", { shipped: T(20) }), order(W, "1043"), order(W, "1044"), order(S, "51066")]), unread: new Set(), billsRead: true, invoicesRead: true, firstUsadrop: { [W]: 1133, [S]: 51037 }, team: new Set() }
  const ask = (no, at, more = {}) => msg("team", at, `<@USUP> ${no} - walsh and farley, any update?`, more)
  const channels = [
    chat("open-orders", ask("1040", T(24, 8), { replies: [msg("supplier", T(24, 10), "Got it friend"), msg("supplier", T(28, 10), "still busy")] }), ask("1041", T(24, 8)), ask("1042", T(10, 8)), ask("1043", T(29, 1)), ask("1044", T(24, 8), { unread: true })),
    chat("price-deductions", msg("bot", T(15, 8), "*LOWER PRICE* can you lower the price of the hoodie please?", { replies: [msg("supplier", T(15, 14), "ok, 10% off")] })),
    chat("supplier-payments", msg("supplier", T(28, 22), "Can you arrange payment today?")),
    chat("usadrop-open-orders", msg("team", T(24, 8), "51066 susan and allen, can you ship this please?")),
  ]
  const hoodie = channels[1].messages[0], never = { id: 1, kind: "price", key: "k", supplier: "shipgoods", store: null, order_number: null, product: "Coat", title: "Coat", fields: [], status: "waiting_supplier", channel: null, ts: null, opened_at: T(20), closed_at: null, reminders: 0, data: {}, history: [] }
  const rows = buildRows(channels, [never, { ...never, id: 2, product: "Hoodie", title: "Hoodie", channel: "C_price-deductions", ts: hoodie.ts, opened_at: hoodie.at }], facts, NOW), sg = rows.filter((r) => r.supplier === "shipgoods"), s = score(sg, NOW)
  assert.equal(s.asked, sg.length - 1, "their own question to us is not something we asked"); assert.equal(asked(sg).length, s.asked)
  for (const t of ["none", "us", "open"]) assert.equal(s[t], sg.filter((r) => r.tab === t).length, t)
  assert.deepEqual(s.month, { yes: 3, of: 4 }, "1043 (8 hours ago), 1044 (not read) and the never posted one don't count against them")
  assert.equal(s.quiet, 1); assert.equal(s.hours, 4, "2 and 6 hours: the first answer, not the last one")
  const u = rows.find((r) => r.supplier === "usadrop"), p = rows.find((r) => r.what.includes("1040"))
  assert.deepEqual([p.kind, p.first], ["Not shipped", { at: T(24, 8), person: true, tag: true }]); assert.equal(u.first.tag, false); assert.equal(rows.find((r) => r.what.includes("Hoodie")).first.person, false, "the dashboard asked")
  const w = wroteAt(channels)
  assert.equal(w.shipgoods.hours.reduce((a, b) => a + b, 0), 4); assert.equal(w.shipgoods.last, T(28, 22)); assert.equal(w.shipgoods.hours[23], 1, "22:00 UTC is 23:00 here"); assert.equal(w.usadrop.last, null)
})

test("the week before, the middle time, the label and its limits", () => {
  const l = [...many(3, { tab: "done" }), row(), row({ at: T(20), tab: "done" }), row({ at: T(20) }), row({ at: T(14), tab: "done" }), answered(1), answered(9), answered(3)], s = score(l, NOW)
  assert.deepEqual([s.week, s.before, s.month], [{ yes: 6, of: 7 }, { yes: 1, of: 2 }, { yes: 8, of: 10 }]); assert.deepEqual([s.hours, s.timed], [3, 3]); assert.equal(score([answered(2), answered(4)], NOW).hours, 3)
  assert.equal(score([...many(2, { tab: "open", working: true }), row()], NOW).working, 2)
  const v = (yes, of, wy, wo, more = {}) => verdict({ asked: of, month: { yes, of }, week: { yes: wy, of: wo }, ...more })
  assert.deepEqual([v(90, 100, 1, 5).label, v(90, 100, 1, 5).tone, v(90, 100, 1, 4).label, v(90, 100, 1, 4).over], ["Mostly silent", "red", "Replying", "90 of 100 in the last 30 days"])
  assert.deepEqual([v(9, 9, 8, 10).label, v(9, 9, 79, 100).label, v(9, 9, 4, 10).label, v(9, 9, 39, 100).label], ["Replying", "Replies to some", "Replies to some", "Mostly silent"])
  assert.deepEqual([v(0, 0, 0, 0, { asked: 2 }).label, v(0, 0, 0, 0).label], ["Too new to say", "Nothing asked"]); assert.equal(pct({ yes: 0, of: 0 }), null)
  assert.deepEqual([took(0.001), took(0.5), took(6.4), took(47), took(50)], ["1 min", "30 min", "6 h", "47 h", "2 days"])
})

test("per subject: both suppliers, most asked first, and exactly the lines without an answer", () => {
  const silent = many(3, { kind: "Lower price", supplier: "usadrop" }), l = [...silent, answered(4, { kind: "Lower price", supplier: "usadrop" }), answered(2, { kind: "Address" }), row({ kind: "Address", at: T(29, 8) }), row({ id: "them|1", kind: "They ask us", tab: "us" })]
  const s = subjects(l, NOW)
  assert.deepEqual(s.map((x) => [x.kind, x.of]), [["Lower price", 4], ["Address", 1]])
  assert.deepEqual(s[0].cells.usadrop, { share: { yes: 1, of: 4 }, hours: 4, timed: 1, none: silent.map((r) => r.id) }); assert.deepEqual(s[0].cells.shipgoods.share, { yes: 0, of: 0 })
})

test("when they write: 90% of the messages, also over midnight, and nothing from too few", () => {
  const h = (o) => Array.from({ length: 24 }, (_, i) => o[i] || 0)
  assert.deepEqual(awake(h({ 6: 10, 7: 10, 8: 10, 20: 2 })), { from: 6, to: 9 }); assert.deepEqual(awake(h({ 23: 20, 0: 10, 1: 10 })), { from: 23, to: 2 }); assert.equal(awake(h({ 6: 19 })), null)
  assert.equal(hourOf("2026-12-29T09:30:00Z"), 10); assert.equal(hourOf("2026-07-01T22:30:00Z"), 0)
})

test("tips: only what the numbers show, the worst first, and Show opens exactly those lines", () => {
  const ids = (l, id) => { const t = tips(l, [], NOW).find((x) => x.id === id); return t && (t.show?.ids || true) }
  assert.deepEqual(tips([], [], NOW), []); assert.deepEqual(tips(many(3, { tab: "done" }), [], NOW), [])
  const us = [row({ tab: "us", at: T(20) }), row({ tab: "us", id: "them|2" })]; assert.deepEqual(ids(us, "us"), us.map((r) => r.id)); assert.equal(tips(us, [], NOW)[0].fact, "2 things wait for us, the oldest 8 days")
  assert.match(tips([row({ tab: "us", at: T(29, 5) })], [], NOW)[0].fact, /^1 thing waits for us$/)
  // Ignored: 10 or more asked, 60% or more without an answer
  const price = (none, yes) => [...many(none, { kind: "Lower price" }), ...many(yes, { kind: "Lower price", tab: "done" })]
  assert.equal(ids(price(6, 4), "silent|Lower price").length, 6); assert.equal(ids(price(5, 5), "silent|Lower price"), undefined); assert.equal(ids(price(9, 0), "silent|Lower price"), undefined)
  assert.equal(tips(price(6, 4), [], NOW)[0].fact, "6 of 10 lower price requests got no answer")
  // A person against the dashboard: 8 answers each side, 1.5 times and 2 hours
  const who = (a, b, na = 8, nb = 8, o = {}) => [...Array.from({ length: na }, () => answered(a, o)), ...Array.from({ length: nb }, () => answered(b, { ...o, first: { person: false } }))]
  assert.equal(tips(who(4, 40), [], NOW).find((t) => t.id === "person").fact, "A person gets an answer faster: ShipGoods 4 h for a person, 40 h for the dashboard")
  for (const [x, why] of [[who(4, 40, 7), "too few"], [who(4, 40, 8, 7), "too few"], [who(10, 14), "under 1.5 times"], [who(1, 2.5), "under 2 hours"], [who(40, 4), "slower"], [who(4, 40, 8, 8, { topic: "Prices" }), "not about orders"]]) assert.equal(ids(x, "person"), undefined, why)
  // Morning and a tag: only people's own messages
  const part = (o, slow, person = true) => [...Array.from({ length: 8 }, () => answered(3, { first: { person: true, at: T(24, 7) } })), ...Array.from({ length: 8 }, () => answered(slow, { first: { person, at: T(24, 7), ...o } }))]
  assert.ok(ids(part({ at: T(24, 16) }, 20), "early")); assert.equal(ids(part({ at: T(24, 16) }, 20, false), "early"), undefined)
  assert.ok(ids(part({ tag: false }, 20), "tag")); assert.equal(ids(part({ tag: false }, 20, false), "tag"), undefined); assert.equal(ids(part({ tag: false }, 20), "early"), undefined)
  // Promises of 3 days, money, better or worse than last week
  const said = (d) => row({ tab: "open", label: "Promised, not done", said: { who: "Cici", at: T(d), text: "tomorrow" } }), old = said(26 - 1); assert.deepEqual(ids([old, said(27), answered(2, { at: T(20), said: { who: "Cici", at: T(20), text: "ok" } })], "late"), [old.id])
  const m = (supplier, state, a, back = 0) => ({ supplier, state, asked: a, back })
  assert.equal(tips([], [m("usadrop", "refused", 20), m("shipgoods", "none", 30, 10), m("shipgoods", "back", 9, 4)], NOW)[0].fact, "They said no to $20.00 of the $40.00 we asked back"); assert.deepEqual(tips([], [m("usadrop", "none", 20)], NOW), [])
  const week = (a, b) => [...many(a, { tab: "done" }), ...many(10 - a), ...many(b, { tab: "done", at: T(18) }), ...many(10 - b, { at: T(18) })]
  assert.match(tips(week(9, 6), [], NOW).find((t) => t.id === "week|shipgoods").fact, /handles more: 90% of what we asked this week, 60% the week before/); assert.match(tips(week(5, 6), [], NOW).find((t) => t.id === "week|shipgoods").fact, /less: 50%/); for (const l of [week(6, 6), week(9, 6).slice(0, 19)]) assert.equal(tips(l, [], NOW).find((t) => t.id === "week|shipgoods"), undefined)
  assert.deepEqual(tips([...week(9, 6).map((r) => ({ ...r, supplier: "usadrop" })), ...week(5, 7)], [], NOW).map((t) => t.tone), ["amber", "green"], "better news comes last")
  const all = tips([...us, ...week(9, 6), said(20)], [], NOW).map((t) => t.tone); assert.deepEqual(all, all.slice().sort((a, b) => ["red", "amber", "green"].indexOf(a) - ["red", "amber", "green"].indexOf(b)))
})

test("ask first: customers and money only, the most urgent first, and one message to copy", () => {
  const l = [row({ kind: "Credits", what: "Credits · Supplier credits, week 53" }), row({ kind: "Address", what: "Address · #51130 (Susan & Allen)", fact: "Shipped 17 Dec, check where it goes" }), row({ kind: "Address", what: "Address · #51282 (Susan & Allen)" }), row({ kind: "Cancel", what: "Cancel · #1195 (Walsh & Farley)" }), row({ kind: "Not shipped", what: "Not shipped · #1086 (Carter & Collins)", first: { at: T(18) } }),
    row({ kind: "Lower price" }), row({ kind: "Quality check" }), row({ kind: "Out of stock" }), row({ kind: "Cancel", at: T(29, 6) }), row({ kind: "Cancel", tab: "open" }), row({ kind: "Cancel", tab: "us" })]
  const f = askFirst(l, NOW).map((x) => x.ask)
  assert.deepEqual(f, ["#1195 (Walsh & Farley): needs to be cancelled and we need the COG refunded. Is it done?", "#1086 (Carter & Collins): not shipped yet. On which day does it ship?", "#51282 (Susan & Allen): is the address changed? Please don't ship it before that.", "Supplier credits, week 53: please confirm the credits.", "#51130 (Susan & Allen): to which address did you send it?"])
  assert.equal(askText(f.slice(0, 2)), `Hi, these 2 still need an answer from you today. Please reply per line:\n1. ${f[0]}\n2. ${f[1]}`)
  assert.match(askText(f.slice(0, 1)), /^Hi, this one still needs an answer/); assert.equal(askText([]), ""); assert.equal(askText(Array(14).fill("x")).split("\n").length, 11)
  assert.equal(askLine("Change", "#1", true), "#1: did it ship with the change we asked for?"); assert.equal(askLine("Change", "#1", false), "#1: is the change done?")
  for (const k of ["Cancel", "Not shipped", "Address", "Change", "Wrong item", "Tracking", "Credits"]) for (const s of [true, false]) assert.doesNotMatch(askLine(k, "#1", s), /shipgoods|[\uD800-\uDFFF]/i)
})
