// The weekly HIGH COST message (owner, 20 Dec 2026): the exact text, and the supplier's numbered answers. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { weekText, numberedAnswers, isoWeek } from "../src/lib/cost-week-text.ts"

test("weekly text is exactly as shown to the owner", () => {
  const t = weekText("USAdrop", 52, [
    { product: "Men's Quilted Gilet", store: "Carter & Collins", quotation: "$38.00", canDo: "$34.10 or less" },
    { product: "Wool Coat", store: "Walsh & Farley", quotation: "$41.00", canDo: "$36.90 or less" },
  ])
  assert.equal(t, [
    "HIGH COST · USAdrop · week 52",
    "These products cost more than 32% of our price. Can you do better?",
    "Reply in this thread with the new price per line, or \"can't\" and why.",
    "1. Men's Quilted Gilet (Carter & Collins) · Quotation: $38.00 · Can you do: $34.10 or less",
    "2. Wool Coat (Walsh & Farley) · Quotation: $41.00 · Can you do: $36.90 or less",
  ].join("\n"))
  assert.ok(weekText(null, 52, []).startsWith("HIGH COST · week 52\n"), "old supplier: no name")
})

test("numbered answers go to their line", () => {
  assert.deepEqual(numberedAnswers("1. 34.10\n2 can't, fabric price went up\n#3 29", 3).answers, [
    { n: 1, text: "34.10" }, { n: 2, text: "can't, fabric price went up" }, { n: 3, text: "29" },
  ])
  assert.deepEqual(numberedAnswers("3) 29.5\nbecause new factory", 5).answers, [{ n: 3, text: "29.5 because new factory" }])
  assert.deepEqual(numberedAnswers("4 - 31.5", 5).answers, [{ n: 4, text: "31.5" }])
  const r = numberedAnswers("Hello friend, we will check these", 5)
  assert.equal(r.answers.length, 0)
  assert.equal(r.loose, "Hello friend, we will check these")
  assert.equal(numberedAnswers("9. 20", 5).answers.length, 0, "no line 9 in a list of 5")
})

test("week number in Amsterdam", () => {
  assert.equal(isoWeek(new Date("2026-12-21T10:00:00Z")).key, "2026-W52")
  assert.equal(isoWeek(new Date("2026-12-28T10:00:00Z")).key, "2026-W53")
  assert.equal(isoWeek(new Date("2027-01-04T10:00:00Z")).key, "2027-W01")
})

test("the one reminder under the weekly list", async () => {
  const { weekReminder } = await import("../src/lib/cost-week-text.ts")
  assert.equal(weekReminder(1), 'Still waiting for your prices on this line. One line number and a price (or "can\'t") per line.')
  assert.equal(weekReminder(12), 'Still waiting for your prices on these 12 lines. One line number and a price (or "can\'t") per line.')
})
