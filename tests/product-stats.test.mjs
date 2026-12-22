// Google Ads Scaling and GMC Health: a store whose Shopify sales could not be read is unknown, never "0 sales" (audit, 22 Dec 2026)
import { test } from "node:test"
import assert from "node:assert/strict"
import { joinStats, unitsIn30Days, unreadText } from "../src/lib/product-stats.ts"

const WF = "Walsh & Farley", CC = "Carter & Collins", HD = "Helen Downey"
const spend = [{ store: WF, productId: "1", spend: 80 }, { store: CC, productId: "2", spend: 60 }, { store: CC, productId: "3", spend: 40 }, { store: "Blinky", productId: "9", spend: 5 }]

test("one store not read: its products are unknown (also with ad spend), the other store's 0 is a real 0", () => {
  const read = joinStats({ [WF]: null, [CC]: { 2: { units: 3, revenue_eur: 180 } }, [HD]: {} }, spend)
  assert.equal(unitsIn30Days(read, WF, "1"), null) // before: 0, so "Exclude: 0 Shopify sales"
  assert.equal(unitsIn30Days(read, CC, "2"), 3)
  assert.equal(unitsIn30Days(read, CC, "3"), 0)
  assert.equal(unitsIn30Days(read, HD, "7"), 0) // a new store that was read and sold nothing yet
  assert.deepEqual(read.unread, [WF])
  assert.equal(read.stats[`${WF}|1`], undefined)
  assert.deepEqual(read.stats[`${CC}|2`], { spend: 60, units: 3, revenue_eur: 180 })
  assert.equal(read.stats["Blinky|9"], undefined)
  assert.match(unreadText(read), /Walsh & Farley/)
})

test("no store read: every product is unknown", () => {
  const read = joinStats({ [WF]: null, [CC]: null }, spend)
  assert.equal(unitsIn30Days(read, WF, "1"), null)
  assert.equal(unitsIn30Days(read, CC, "3"), null)
})

test("Google's spend not read: said so, the sales still count", () => {
  const read = joinStats({ [CC]: { 2: { units: 3, revenue_eur: 180 } } }, null, "Windsor HTTP 500")
  assert.equal(unitsIn30Days(read, CC, "2"), 3)
  assert.equal(unreadText(read), "Google ad spend per product: Windsor HTTP 500")
  assert.equal(unreadText(joinStats({ [CC]: {} }, [])), null) // everything read
})
