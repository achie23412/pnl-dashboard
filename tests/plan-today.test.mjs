// Today's batch per store on Product Actions (planToday in src/lib/product-alerts.ts). Run: npm test
// Owner, 19 Dec 2026: a size chart label is no feed change, so it never takes a place in the store's 15% and never waits.
import { test } from "node:test"
import assert from "node:assert/strict"
import { planToday } from "../src/lib/product-alerts.ts"

const feed = (n, store = "Walsh & Farley") => Array.from({ length: n }, (_, i) => ({ id: `price-up|${store}|p${i}`, store }))
const charts = (n, store = "Walsh & Farley") => Array.from({ length: n }, (_, i) => ({ id: `chart|${store}|c${i}`, store }))
const room = (left, used = 0) => ({ "Walsh & Farley": { left, used, limit: left + used, draftsLeft: 50, pct: 15 } })
const count = (plan, prefix) => [...plan.entries()].filter(([id, d]) => id.startsWith(prefix) && d === "today").length

test("size chart labels all go today and take no place: 9 feed + 158 charts with 33 room", () => {
  const plan = planToday([...charts(158), ...feed(9)], room(33, 10))
  assert.equal(count(plan, "price-up|"), 9)
  assert.equal(count(plan, "chart|"), 158)
})

test("more feed changes than room: the feed changes stop at the room, the charts still go", () => {
  const plan = planToday([...charts(5), ...feed(40)], room(33))
  assert.equal(count(plan, "price-up|"), 33)
  assert.equal(count(plan, "chart|"), 5)
})

test("no room left, or room unknown: charts go, feed changes don't", () => {
  const full = planToday([...feed(3), ...charts(5)], room(0, 49))
  assert.equal(count(full, "price-up|"), 0)
  assert.equal(count(full, "chart|"), 5)
  assert.equal(count(planToday(charts(5), {}), "chart|"), 5)
})
