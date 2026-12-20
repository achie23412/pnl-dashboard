// Unusual yesterday: yesterday against the same weekday of the 4 weeks before (owner, 20 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { findUnusual, sameWeekdays, todoRow, unusualTodos, MIN_AVG_SESSIONS, DROP_PCT } from "../src/lib/unusual.ts"

const DAY = "2026-12-19" // a Saturday
const BEFORE = ["2026-12-12", "2026-12-05", "2026-11-28", "2026-11-21"]
// { DAY: y, 12 Dec: a, … } from [y, a, b, c, d]
const days = (vals) => Object.fromEntries([DAY, ...BEFORE].map((d, i) => [d, vals[i]]).filter(([, v]) => v !== undefined))
const store = (x = {}) => ({ store: "Walsh & Farley", name: "Walsh & Farley", sessions: {}, orders: {}, spend: {}, ...x })

test("the 4 days to compare with are the same weekday, newest first", () => {
  assert.deepEqual(sameWeekdays(DAY), BEFORE)
})

test("a drop: fewer visitors than the last 4 Saturdays, one line with the numbers", () => {
  const f = findUnusual(DAY, [store({ sessions: days([212, 340, 372, 355, 373]) })])
  assert.equal(f.length, 1)
  assert.equal(f[0].key, "unusual:2026-12-19:Walsh & Farley:visitors")
  assert.equal(f[0].title, "Walsh & Farley: 41% fewer visitors on Saturday (212, usually 360)")
  assert.equal(f[0].high, true)
  assert.match(f[0].why, /Saturday 19 Dec: 212\. The 4 Saturdays before: 12 Dec 340, 5 Dec 372, 28 Nov 355, 21 Nov 373\./)
})

test("a jump: more orders and more Google ad spend, each its own line", () => {
  const f = findUnusual(DAY, [store({
    orders: days([20, 10, 9, 11, 10]),
    spend: { Google: days([300, 150, 160, 140, 150]) },
  })])
  assert.deepEqual(f.map((x) => x.title), [
    "Walsh & Farley: 100% more orders on Saturday (20, usually 10)",
    "Walsh & Farley: 100% more Google ad spend on Saturday (€300, usually €150)",
  ])
  assert.deepEqual(f.map((x) => x.key.split(":").pop()), ["orders", "spend-google"])
  assert.equal(f.every((x) => !x.high), true)
})

test("small changes and small stores are left out", () => {
  // 30% down is under the threshold
  assert.equal(findUnusual(DAY, [store({ sessions: days([252, 340, 372, 355, 373]) })]).length, 0)
  // half the visitors, but only 60 a day on average
  assert.ok(60 < MIN_AVG_SESSIONS)
  assert.equal(findUnusual(DAY, [store({ sessions: days([30, 60, 60, 60, 60]) })]).length, 0)
  // 2 orders a day and €10 spend are too small, even at zero
  assert.equal(findUnusual(DAY, [store({ orders: days([0, 2, 2, 2, 2]), spend: { Meta: days([0, 10, 10, 10, 10]) } })]).length, 0)
})

test("a missing day skips that number: nothing filled in", () => {
  // one of the 4 Saturdays has no sessions row
  assert.equal(findUnusual(DAY, [store({ sessions: days([100, 400, undefined, 400, 400]) })]).length, 0)
  // yesterday itself missing
  assert.equal(findUnusual(DAY, [store({ sessions: days([undefined, 400, 400, 400, 400]) })]).length, 0)
  // the other numbers of the same store still count
  const f = findUnusual(DAY, [store({ sessions: days([100, 400, undefined, 400, 400]), orders: days([2, 10, 10, 10, 10]) })])
  assert.deepEqual(f.map((x) => x.key.split(":").pop()), ["orders"])
})

test("conversion only when visitors and orders are both big enough", () => {
  // visitors the same, orders halved: orders and conversion both off
  const f = findUnusual(DAY, [store({ sessions: days([500, 500, 500, 500, 500]), orders: days([5, 10, 10, 10, 10]) })])
  assert.deepEqual(f.map((x) => x.key.split(":").pop()), ["orders", "conversion"])
  assert.equal(f[1].title, "Walsh & Farley: 50% lower conversion on Saturday (1.00%, usually 2.00%)")
  // the same conversion drop with too few visitors: no conversion line
  const g = findUnusual(DAY, [store({ sessions: days([50, 50, 50, 50, 50]), orders: days([5, 10, 10, 10, 10]) })])
  assert.deepEqual(g.map((x) => x.key.split(":").pop()), ["orders"])
})

test(`exactly ${DROP_PCT}% off counts`, () => {
  assert.equal(findUnusual(DAY, [store({ sessions: days([240, 400, 400, 400, 400]) })]).length, 1)
})

test("saved row comes back as a To-do with the Daily Report link, for 2 days", () => {
  const [f] = findUnusual(DAY, [store({ sessions: days([212, 340, 372, 355, 373]) })])
  const row = todoRow(f, "2026-12-20")
  assert.equal(row.source, "auto")
  assert.equal(row.done, false)
  const [t] = unusualTodos([row, { auto_key: "below-be:x", label: "other" }], "2026-12-20")
  assert.equal(t.key, f.key)
  assert.equal(t.title, f.title)
  assert.equal(t.why, f.why)
  assert.equal(t.fix, f.fix)
  assert.equal(t.priority, "high")
  assert.equal(t.store, "Walsh & Farley")
  assert.equal(t.href, "/daily-report?date=2026-12-19")
  assert.equal(unusualTodos([row], "2026-12-21").length, 1)
  assert.equal(unusualTodos([row], "2026-12-22").length, 0) // older than 2 days: gone
})
