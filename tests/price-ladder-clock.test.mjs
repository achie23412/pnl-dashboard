// Price Ladder 7-day clock (src/lib/price-ladder-check.ts). Run: npm test
// Audit, 20 Dec 2026: a price change made outside the ladder (GMC Health, Shopify admin, a variant fix) restarts the
// 7 days; the 07:45 run could step 1-2 days after another change.
import { test } from "node:test"
import assert from "node:assert/strict"
import { clockStart, daysOnStep } from "../src/lib/price-ladder-check.ts"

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
