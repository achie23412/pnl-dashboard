import test from "node:test"
import assert from "node:assert/strict"
import { shopTime } from "../src/lib/shop-time.ts"
import { STORE_TIMEZONE } from "../src/lib/constants.ts"

test("the clock time stays, the label becomes the shop's own (as Shopify gives it)", () => {
  for (const [store, wrote, shopify] of [
    ["LUMEGLASSES", "2026-12-28T00:48:42+08:00", "2026-12-28T00:48:42-05:00"],
    ["Walsh & Farley", "2026-12-13T15:35:04+08:00", "2026-12-13T15:35:04+00:00"],
    ["Carter & Collins", "2026-12-13T08:15:57+08:00", "2026-12-13T08:15:57+00:00"],
    ["Susan & Allen", "2026-12-13T14:06:48+08:00", "2026-12-13T14:06:48-07:00"],
  ]) assert.equal(shopTime(wrote, STORE_TIMEZONE[store]), shopify)
})
test("summer time, half hours and the night the clock changes", () => {
  assert.equal(shopTime("2026-07-01T10:00:00+08:00", "America/New_York"), "2026-07-01T10:00:00-04:00")
  assert.equal(shopTime("2026-07-01T10:00:00+08:00", "Asia/Kolkata"), "2026-07-01T10:00:00+05:30")
  assert.equal(shopTime("2026-03-08T04:00:00+08:00", "America/New_York"), "2026-03-08T04:00:00-04:00") // changed at 02:00
  assert.equal(shopTime("2026-03-08T01:30:00+08:00", "America/New_York"), "2026-03-08T01:30:00-05:00")
})
test("unknown shop or no time: as it was", () => {
  assert.equal(shopTime("2026-12-28T00:48:42+08:00", undefined), "2026-12-28T00:48:42+08:00")
  assert.equal(shopTime("", "America/New_York"), "")
})
