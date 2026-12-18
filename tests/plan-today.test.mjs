// Today's batch per store on Product Actions (planToday in src/lib/product-alerts.ts). Run: npm test
// Owner, 18 Dec 2026 ("fix this so it always between how many we have left for feed % change"): W&F showed 9 feed
// changes, 33 room left and +158 size chart fixes; the batch may never hold more than the room left.
import { test } from "node:test"
import assert from "node:assert/strict"
import { planToday } from "../src/lib/product-alerts.ts"

const feed = (n, store = "Walsh & Farley") => Array.from({ length: n }, (_, i) => ({ id: `price-up|${store}|p${i}`, store }))
const charts = (n, store = "Walsh & Farley") => Array.from({ length: n }, (_, i) => ({ id: `chart|${store}|c${i}`, store }))
const room = (left, used = 0) => ({ "Walsh & Farley": { left, used, limit: left + used, draftsLeft: 50, pct: 15 } })
const count = (plan, prefix) => [...plan.entries()].filter(([id, d]) => id.startsWith(prefix) && d === "today").length

test("size chart fixes fill the room the feed changes leave: 9 feed + 24 charts = 33", () => {
  const plan = planToday([...charts(158), ...feed(9)], room(33, 10))
  assert.equal(count(plan, "price-up|"), 9)
  assert.equal(count(plan, "chart|"), 24)
  assert.equal([...plan.values()].filter((d) => d === "tomorrow").length, 134)
})

test("chart fixes applied today use places too: the batch shrinks, never refills past the room", () => {
  const plan = planToday([...feed(9), ...charts(158)], room(33, 10), () => 0, () => 20)
  assert.equal(count(plan, "chart|"), 4)
})

test("more feed changes than room: no chart today, feed changes fill the room", () => {
  const plan = planToday([...feed(40), ...charts(5)], room(33))
  assert.equal(count(plan, "price-up|"), 33)
  assert.equal(count(plan, "chart|"), 0)
})

test("a store with only chart fixes gets as many as its room; unknown room = none today", () => {
  assert.equal(count(planToday(charts(50), room(37)), "chart|"), 37)
  assert.equal(count(planToday(charts(5), {}), "chart|"), 0)
})
