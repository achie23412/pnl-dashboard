// Price Ladder 7-day clock (src/lib/price-ladder-check.ts). Run: npm test
// Audit, 20 Dec 2026: a price change made outside the ladder (GMC Health, Shopify admin, a variant fix) restarts the
// 7 days; the 07:45 run could step 1-2 days after another change.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { checkLadder, clockStart, daysOnStep, ladderQuote, stepAsked, waitsForQuote } from "../src/lib/price-ladder-check.ts"

const ladder = { id: 1, store: "Test Store", product_name: "Test Dress", current_step: 1, created_at: "2026-12-01T09:00:00Z" }
const logs = [{ ladder_id: 1, changed_at: "2026-12-05T06:45:00Z" }, { ladder_id: 1, changed_at: "2026-12-02T06:45:00Z" }, { ladder_id: 2, changed_at: "2026-12-10T06:45:00Z" }]

test("no outside change: the ladder's own last step and the one before", () => {
  assert.deepEqual(clockStart(ladder, logs), { stepStart: "2026-12-05T06:45:00Z", prevStart: "2026-12-02T06:45:00Z" })
})

test("a later outside price change restarts the 7 days, compared with the days just before it", () => {
  const c = clockStart(ladder, logs, "2026-12-11T14:00:00Z")
  assert.deepEqual(c, { stepStart: "2026-12-11T14:00:00Z", prevStart: null })
  assert.equal(daysOnStep(c.stepStart, Date.parse("2026-12-13T07:00:00Z")) < 7, true)
})

test("an outside change on the step's own day or before it changes nothing", () => {
  assert.deepEqual(clockStart(ladder, logs, "2026-12-05T20:00:00Z").stepStart, "2026-12-05T06:45:00Z")
  assert.deepEqual(clockStart(ladder, logs, "2026-12-03T10:00:00Z").stepStart, "2026-12-05T06:45:00Z")
})

// Owner, 21 Dec 2026 ("Add these 4"): a ladder waiting for a USAdrop price leaves its product to the 4.95/9.95 fix
test("a ladder waits for a quote only without a USAdrop price and without a competitor price", () => {
  const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
  const l = { store: "Test Store", product_name: "Test Dress" }
  const row = { store: "Test Store", product_id: "11", title: "Other name", price_usd: 12 }
  assert.equal(waitsForQuote(l, "11", [], [], norm), true)
  assert.equal(waitsForQuote(l, "11", [row], [], norm), false) // quoted, by id
  assert.equal(waitsForQuote(l, "12", [{ ...row, title: "Test dress!" }], [], norm), false) // quoted, by title
  assert.equal(waitsForQuote(l, "11", [{ ...row, price_usd: 0 }], [], norm), true) // $0 is no price
  assert.equal(waitsForQuote(l, "11", [{ ...row, store: "Another Store" }], [], norm), true)
  assert.equal(waitsForQuote(l, "11", [], [{ store: "Test Store", title: "Test Dress" }], norm), false) // competitor ladder steps
  assert.equal(waitsForQuote(l, "", [], [], norm), false) // product not known for sure: left to the ladder
  assert.equal(ladderQuote([row], "Test Store", "11", "Test Dress", norm), row)
})

// Audit, 22 Dec 2026 (ACTIONS-12): an approval from before the 07:45 run made a second step on the same day
test("only the step the page showed is made", () => {
  const steps = [49.95, 54.95, 59.95, 64.95]
  assert.equal(stepAsked(steps, 0, 54.95), "go")
  assert.equal(stepAsked(steps, 1, 54.95), "done") // the 07:45 run did it
  assert.equal(stepAsked(steps, 2, 54.95), "changed") // two steps further by now
  assert.equal(stepAsked([49.95, 55.95, 60.95], 0, 54.95), "changed") // re-aimed at a new cost
  assert.equal(stepAsked(steps, 1, undefined), "changed") // no price sent: not known what was approved
  assert.equal(stepAsked(steps, 3, 69.95), "go") // at its target: applyLadderStep says so
})

// Audit, 22 Dec 2026 (PLATFORM-4): without its log a ladder counts from the day it started and looks ready a day after a step
test("an empty log is never the same as no log: both ladder routes stop when it can't be read", async () => {
  const old = { ...ladder, current_step: 2, steps: [49.95, 54.95, 59.95, 64.95], status: "active" }
  const now = Date.parse("2026-12-22T06:45:00Z")
  const units = async () => 1
  assert.equal(await checkLadder(old, [{ ladder_id: 1, changed_at: "2026-12-21T06:45:00Z" }], units, now), null) // stepped yesterday
  assert.notEqual(await checkLadder(old, [], units, now), null) // what a failed read looked like
  const cron = readFileSync(new URL("../src/app/api/cron/price-advance/route.ts", import.meta.url), "utf8")
  assert.match(cron, /logs = await selectAll\(sb, "price_ladder_log"/)
  assert.doesNotMatch(cron, /logs \|\| \[\]/)
  assert.match(cron, /No steps today` \}, \{ status: 500 \}/)
  const page = readFileSync(new URL("../src/app/api/price-ladder/route.ts", import.meta.url), "utf8")
  assert.match(page, /logs = await selectAll<[^(]*\(sb, "price_ladder_log"/)
})

test("a renamed product with no orders under its old name never steps by itself", async () => {
  const l = { ...ladder, current_step: 1 }
  const now = Date.parse("2026-12-22T06:45:00Z")
  assert.equal((await checkLadder(l, logs, async () => 0, now)).status, "ready") // really no orders: as before
  assert.equal((await checkLadder({ ...l, renamed: true }, logs, async () => 0, now)).status, "wait")
  assert.equal((await checkLadder({ ...l, renamed: true }, logs, async (_s, _p, from, to) => (Date.parse(to) - Date.parse(from)) / 86400000 + 1, now)).status, "ready") // 1 a day before and after, found by product id
})
