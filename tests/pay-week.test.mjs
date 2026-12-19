// The team's pay week (src/lib/pay-week.ts). Run: npm test
// Owner, 19 Dec 2026: "count hours saterday till saterday and i will pay her on saturday"
import { test } from "node:test"
import assert from "node:assert/strict"
import { payWeekOf, payWeeks, addDays, weekName } from "../src/lib/pay-week.ts"

test("on Saturday the finished week is the one to pay, and today starts the next one", () => {
  const { current, last } = payWeeks("2026-12-19")
  assert.deepEqual(last, { start: "2026-12-12", end: "2026-12-18", payDay: "2026-12-19" })
  assert.deepEqual(current, { start: "2026-12-19", end: "2026-12-25", payDay: "2026-12-26" })
  assert.equal(weekName(last), "Sat 12 Dec to Fri 18 Dec")
})

test("the week to pay stays the same until the next Saturday", () => {
  for (const d of ["2026-12-19", "2026-12-20", "2026-12-23", "2026-12-25"]) assert.equal(payWeeks(d).last.payDay, "2026-12-19")
  assert.equal(payWeeks("2026-12-26").last.payDay, "2026-12-26")
})

test("every day is in exactly one pay week, also over a new month and year", () => {
  let d = "2026-11-28"
  for (let i = 0; i < 70; i++, d = addDays(d, 1)) {
    const w = payWeekOf(d)
    assert.ok(w.start <= d && d <= w.end)
    assert.equal(addDays(w.end, 1), w.payDay)
    assert.equal(payWeekOf(w.payDay).start, w.payDay)
  }
  assert.deepEqual(payWeekOf("2027-01-01"), { start: "2026-12-26", end: "2027-01-01", payDay: "2027-01-02" })
})
