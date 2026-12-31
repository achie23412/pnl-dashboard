// The weekly price list (owner, 31 Dec 2026: "one list a week may work better than a message per product … go fix also"):
// the exact text, which products are on it, when it goes out, and the supplier's numbered answers. Made-up data. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import "./fake-app.mjs"
const { weekText, numberedAnswers, isoWeek } = await import("../src/lib/cost-week-text.ts")

test("weekly text is exactly as shown to the owner", () => {
  const lines = [
    { product: "Men's Quilted Gilet", store: "Carter & Collins", sold: 23, price: "$38.00", target: "$34.10" },
    { product: "Wool Coat", store: "Walsh & Farley", sold: 21, price: "$41.00" },
    { product: "Sherpa Coat", store: "Walsh & Farley", sold: 4, price: "$55.00", target: "$48.00", old: "$48.00", link: "¥85 https://detail.1688.com/offer/658134303388.html" },
  ]
  assert.equal(weekText(2, lines, true), [
    "*LOWER PRICES* · week 2",
    "We sell these 3 products the most and need a lower price for them.",
    'Please answer in this thread per line, for example "1. 34.10", or "1. can\'t" and why. Please put a new price in your dashboard (Ready for quotation) too.',
    "1. Men's Quilted Gilet (Carter & Collins) · 23 sold in 30 days · you ask $38.00 · can you do $34.10?",
    "2. Wool Coat (Walsh & Farley) · 21 sold in 30 days · you ask $41.00 · what is your best price?",
    "3. Sherpa Coat (Walsh & Farley) · 4 sold in 30 days · you ask $55.00 · <https://detail.1688.com/offer/658134303388.html|same product on 1688 for ¥85> · our old supplier asked $48.00, can you match it?",
  ].join("\n"))
  const one = weekText(2, lines.slice(1, 2), false)
  assert.ok(one.includes("We sell this product the most and need a lower price for it.") && !one.includes("dashboard"), "ShipGoods has no such dashboard page")
  assert.ok(!/shipgoods|usadrop/i.test(weekText(2, lines, true) + one), "no supplier is named")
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
  // A price or an amount of days at the start of a line is no line number (ShipGoods' glasses cost $6 to $8)
  assert.deepEqual(numberedAnswers("8.90", 10), { answers: [], loose: "8.90" })
  assert.deepEqual(numberedAnswers("2 days more please", 10), { answers: [], loose: "2 days more please" })
  assert.deepEqual(numberedAnswers("1.34.10\n2.8.90\n3. 8.90", 10).answers, [{ n: 1, text: "34.10" }, { n: 2, text: "8.90" }, { n: 3, text: "8.90" }])
  assert.deepEqual(numberedAnswers("5.80 is our best price", 1), { answers: [{ n: 1, text: "5.80 is our best price" }], loose: "" }, "one product on the list")
})

test("week number in Amsterdam", () => {
  assert.equal(isoWeek(new Date("2026-12-21T10:00:00Z")).key, "2026-W52")
  assert.equal(isoWeek(new Date("2026-12-28T10:00:00Z")).key, "2026-W53")
  assert.equal(isoWeek(new Date("2027-01-04T10:00:00Z")).key, "2027-W01")
})
