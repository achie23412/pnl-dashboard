// Supplier cases: the small decisions behind closing, reopening and chasing (src/lib/case-rules.ts). Every test is a bug
// from the audit of 22 Dec 2026. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fullyRefunded, movingAgain, trackingNumbers, allDelivered, noAnswerDay5, lateReply, creditState, latest, tickStep, priceIsResendFee, joinSameClick, hasNews, keepChat } from "../src/lib/case-rules.ts"

const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")

test("a stuck parcel is only 'moving again' when the carrier was read this run", () => {
  const o = { issue: null, tracking: "YunExpress YT1" }
  assert.equal(movingAgain(o, "waiting_supplier"), false) // 17TRACK error, quota used up, or a number without data
  assert.equal(movingAgain({ ...o, judged: true }, "waiting_supplier"), true)
  assert.equal(movingAgain({ ...o, judged: true, issue: "stuck" }, "waiting_supplier"), false)
  assert.equal(movingAgain({ ...o, judged: true, tracking: null }, "waiting_supplier"), false)
  assert.equal(movingAgain({ ...o, judged: true }, "waiting_cs"), false)
  assert.equal(movingAgain(undefined, "waiting_supplier"), false)
})

test("a partly refunded order is a live order", () => {
  assert.equal(fullyRefunded("partially_refunded"), false)
  assert.equal(fullyRefunded("refunded"), true)
  assert.equal(fullyRefunded("voided"), true)
  assert.equal(fullyRefunded("REFUNDED"), true)
  assert.equal(fullyRefunded("paid"), false)
  assert.equal(fullyRefunded(null), false)
})

test("older stuck orders: closed only when the carrier says delivered for every number", () => {
  assert.deepEqual(trackingNumbers("YunExpress YT123, 4PX LP456"), ["YT123", "LP456"])
  assert.deepEqual(trackingNumbers("YT123"), ["YT123"])
  for (const none of ["-", "", null, undefined]) assert.deepEqual(trackingNumbers(none), [])
  const t = new Map([["YT123", { status: "Delivered" }], ["LP456", { status: "InTransit" }]])
  assert.equal(allDelivered(["YT123"], t), true)
  assert.equal(allDelivered(["YT123", "LP456"], t), false)
  assert.equal(allDelivered(["YT123", "NOPE"], t), false) // no carrier data: not known
  assert.equal(allDelivered(["YT123"], new Map()), false) // failed read
  assert.equal(allDelivered([], t), false)
})

test("day 5 'no answer, refund and cancel' never when the customer did answer", () => {
  const c = { days: 6, status: "waiting_customer", gotAddress: false, repliedAt: undefined }
  assert.equal(noAnswerDay5(c), true)
  assert.equal(noAnswerDay5({ ...c, repliedAt: "2026-12-20T10:00:00Z" }), false)
  assert.equal(noAnswerDay5({ ...c, gotAddress: true }), false)
  assert.equal(noAnswerDay5({ ...c, days: 4 }), false)
  assert.equal(noAnswerDay5({ ...c, status: "waiting_cs" }), false)
  // an answer after day 5 takes the "no answer" text away; other notes stay
  assert.deepEqual(lateReply("day 5: no answer from the customer, refund and cancel"), { status: "waiting_customer", note: null })
  assert.deepEqual(lateReply("supplier needs a photo: add it in the thread"), {})
  assert.deepEqual(lateReply(undefined), {})
})

test("credits: paying back the overpaid part doesn't finish the refunds to credit", () => {
  const over = { key: "usd-over:Walsh & Farley:1150", amount: 6.4 }
  const refund = { key: "refund:812", amount: null }
  assert.deepEqual(creditState([over], 6.4, 6.4), { covered: true, done: true })
  assert.deepEqual(creditState([over, refund], 6.4, 6.4), { covered: true, done: false })
  assert.deepEqual(creditState([over, refund], 0, 6.4), { covered: false, done: false })
  assert.deepEqual(creditState([over, { ...refund, amount: 12 }], 6.4, 6.4), { covered: true, done: true })
})

test("overdue counts from the supplier's newest reply", () => {
  const base = "2026-12-10T08:00:00+00:00"
  assert.equal(latest(base, null, undefined), base)
  assert.equal(latest(base, "2026-12-15T08:00:00.000Z", "2026-12-18T09:30:00.000Z"), "2026-12-18T09:30:00.000Z")
  assert.equal(latest(base, "2026-12-09T08:00:00.000Z"), base)
  assert.equal(latest(base, "not a date"), base)
})

test("a tick counts once: the old one doesn't close a reopened case, a new one does", () => {
  assert.deepEqual(tickStep(1, 0, false), { close: true, used: 1 }) // first tick
  assert.deepEqual(tickStep(1, 1, false), { close: false, used: 1 }) // reopened for new lines, same tick
  assert.deepEqual(tickStep(2, 1, false), { close: true, used: 2 }) // somebody else ticks too
  assert.deepEqual(tickStep(0, 1, false), { close: false, used: 0 }) // tick taken off …
  assert.deepEqual(tickStep(1, 0, false), { close: true, used: 1 }) // … and put back
  assert.deepEqual(tickStep(1, 0, true), { close: false, used: 1 }) // ticked when already closed
  assert.deepEqual(tickStep(null, 1, false), { close: false, used: 1 }) // the message wasn't in Slack's answer
})

test("a price on an order without a quote is the quote, not a resend fee", () => {
  assert.equal(priceIsResendFee("order_quote", []), false)
  assert.equal(priceIsResendFee("not_shipped", [{ k: "Order date", v: "1 Dec" }]), false)
  assert.equal(priceIsResendFee("not_shipped", [{ k: "Fix", v: "Resend" }]), true)
  assert.equal(priceIsResendFee("stuck", []), true)
  assert.equal(priceIsResendFee("bad_item", []), true)
})

test("rejecting an option with a reason: all lines of the click in one thread line", () => {
  const at = "2026-12-22T10:00:00.000Z"
  const page = [
    { by: "USAdrop", text: "how about this one", at: "2026-12-22T09:00:00.000Z" },
    { by: "Keano", text: "Rejected: please find another option", at },
    { by: "Keano", text: "Rejected option: https://detail.1688.com/offer/1.html", at },
    { by: "Keano", text: "the collar is different", at },
  ]
  const before = JSON.stringify(page)
  const lines = joinSameClick(page)
  assert.equal(lines.length, 2)
  assert.equal(lines[1].text, "Rejected: please find another option\nRejected option: https://detail.1688.com/offer/1.html\nthe collar is different")
  assert.equal(JSON.stringify(page), before) // the page's own messages are not changed
  assert.equal(joinSameClick([{ by: "USAdrop", text: "a", at }, { by: "Keano", text: "b", at }]).length, 2)
  assert.deepEqual(joinSameClick([]), [])
})

test("a question asked today in a two-week-old thread is found; a chat that can't be read keeps its questions", () => {
  const now = 1_766_400_000, week = now - 7 * 86400
  assert.equal(hasNews({ ts: String(now - 14 * 86400), latest_reply: String(now - 3600) }, week), true)
  assert.equal(hasNews({ ts: String(now - 14 * 86400) }, week), false)
  assert.equal(hasNews({ ts: String(now - 3600) }, week), true)
  const prev = { threads: { "C1:1": "a", "C2:1": "b" }, asks: [{ key: "x", channel: "C1" }, { key: "y", channel: "C2" }] }
  const cur = { threads: {}, asks: [] }
  keepChat("C1", prev, cur)
  assert.deepEqual(cur, { threads: { "C1:1": "a" }, asks: [{ key: "x", channel: "C1" }] })
  keepChat("C1", prev, cur) // never twice
  assert.equal(cur.asks.length, 1)
})

// The database and Slack code can't run in a test, so this only checks that it uses the rules above
test("the case code uses these rules", () => {
  const sources = src("lib/case-sources.ts"), cases = src("lib/slack-cases.ts")
  assert.match(src("lib/tracking-slack.ts"), /not judged\s+o\.judged = true/)
  assert.match(sources, /if \(movingAgain\(o, c\.status\)\)/)
  assert.match(sources, /allErr \? \[\] : \["usadrop", "shipgoods"\]/) // earlier credits not readable: nothing added
  assert.doesNotMatch(sources, /cs_(refunds|store_credits)"\)[^\n]*\.limit\(500\)/)
  assert.match(sources, /\.not\("closed_at", "is", null\)\.gte\("updated_at"/)
  assert.match(cases, /replyWords\(m\.text \|\| "", fromSupplier\)[\s\S]*replyWords\(m\.text \|\| "", fromSupplier\)/)
  assert.match(cases, /quiet >= meta\.overdueAfterHours/)
  assert.match(cases, /tickStep\(/)
  assert.match(src("lib/oos-email.ts"), /if \(old\?\.closed_at\) \{\s+c = await patchCase\(old/)
  assert.match(src("lib/case-more.ts"), /joinSameClick\(it\.messages \|\| \[\]\)/)
})
