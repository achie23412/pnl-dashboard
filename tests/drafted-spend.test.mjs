// Google spend on products that are drafts in Shopify (draftedSpend in src/lib/drafted-spend.ts). Run: npm test
// Owner, 18 Dec 2026: "add a warning on Product Actions when Google keeps spending on a product that's already a draft".
import { test } from "node:test"
import assert from "node:assert/strict"
import { draftedSpend } from "../src/lib/drafted-spend.ts"

const row = (date, pid, spend, clicks = 1, conversions = 0, store = "Carter & Collins", tz = "Europe/London") => ({ date, store, pid, tz, title: null, spend, clicks, conversions })
// C&C's Women's Fair Isle Nordic Knit Sweater: draft in Shopify since 14 Dec 2026 15:37 UTC
const sweater = { store: "Carter & Collins", pid: "11506145591623", title: "Women's Fair Isle Nordic Knit Sweater", status: "draft", since: "2026-12-14T15:37:55Z" }

test("only spend after the draft day counts; most spend first", () => {
  const r = draftedSpend([sweater], [row("2026-12-13", sweater.pid, 9), row("2026-12-14", sweater.pid, 4), row("2026-12-16", sweater.pid, 1.2, 2), row("2026-12-18", sweater.pid, 7, 9)])
  assert.equal(r.length, 1)
  assert.deepEqual([r[0].spend, r[0].clicks, r[0].days, r[0].lastDay, r[0].sinceDay], [8.2, 11, 2, "2026-12-18", "2026-12-14"])
})

test("live products, other stores' ids and tiny spend are left out", () => {
  const r = draftedSpend([sweater], [row("2026-12-18", "999", 30), row("2026-12-18", sweater.pid, 30, 1, 0, "Walsh & Farley"), row("2026-12-17", sweater.pid, 0.5)])
  assert.deepEqual(r, [])
})

test("the draft day is the ad account's day: late evening in New York is still the day before", () => {
  const sa = { store: "Susan & Allen", pid: "7", title: "Pajama Set", status: "draft", since: "2026-12-15T03:00:00Z" } // 14 Dec, 22:00 in New York
  const r = draftedSpend([sa], [row("2026-12-15", "7", 5, 3, 0, "Susan & Allen", "America/New_York")])
  assert.equal(r[0].sinceDay, "2026-12-14")
  assert.equal(r[0].spend, 5)
})

test("off since before the first check: every day counts, the date isn't made up", () => {
  const r = draftedSpend([{ ...sweater, since: null }], [row("2026-12-12", sweater.pid, 3)])
  assert.equal(r[0].sinceDay, null)
  assert.equal(r[0].spend, 3)
})
