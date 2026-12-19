// Home: today against the same time yesterday, and the menu's product search (owner, 19 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { sameTime, pctChange } from "../src/lib/same-time.ts"
import { productQuery, rankProducts } from "../src/lib/search-rank.ts"

const m = (iso) => Math.floor(Date.parse(iso) / 60000)
const eur = (_s, amount) => amount

test("yesterday only counts up to the clock time the orders were read", () => {
  const r = sameTime({ A: { tz: "Europe/Amsterdam", at: "2026-12-19T19:20:00Z", orders: [
    [m("2026-12-19T08:00:00Z"), 50], [m("2026-12-19T19:10:00Z"), 30],
    [m("2026-12-18T09:00:00Z"), 100], [m("2026-12-18T19:20:00Z"), 10], [m("2026-12-18T21:00:00Z"), 200],
    [m("2026-12-17T10:00:00Z"), 999],
  ] } }, eur)
  assert.deepEqual(r.today, { revenue: 80, orders: 2 })
  assert.deepEqual(r.sameTime, { revenue: 110, orders: 2 })
  assert.deepEqual(r.yesterday, { revenue: 310, orders: 3 })
})

test("every store uses its own day: 03:00 UTC is still yesterday in New York and already today in Sydney", () => {
  const order = [[m("2026-12-19T03:00:00Z"), 40]]
  const at = "2026-12-19T15:00:00Z"
  assert.equal(sameTime({ US: { tz: "America/New_York", at, orders: order } }, eur).today.orders, 0)
  assert.equal(sameTime({ US: { tz: "America/New_York", at, orders: order } }, eur).yesterday.orders, 1)
  // Sydney is already on 20 Dec at that moment, so its 19 Dec 14:00 order is yesterday's, after the same time (02:00)
  const au = sameTime({ AU: { tz: "Australia/Sydney", at, orders: order } }, eur)
  assert.deepEqual([au.today.orders, au.yesterday.orders, au.sameTime.orders], [0, 1, 0])
})

test("the hours cover the last 24 hours and the same hours a day earlier, without double counting", () => {
  const r = sameTime({ A: { tz: "UTC", at: "2026-12-19T19:20:00Z", orders: [
    [m("2026-12-19T19:05:00Z"), 1], [m("2026-12-18T20:00:00Z"), 1], // last 24 hours: newest and oldest hour
    [m("2026-12-18T19:05:00Z"), 1], // same hour the day before
    [m("2026-12-18T19:40:00Z"), 1], // later than now, a day earlier: not comparable yet
    [m("2026-12-17T20:30:00Z"), 1],
  ] } }, eur)
  assert.equal(r.hours.length, 24)
  assert.deepEqual([r.hours[23].now, r.hours[0].now], [1, 1])
  assert.deepEqual([r.hours[23].before, r.hours[0].before], [1, 1])
  assert.equal(r.hours.reduce((a, h) => a + h.now + h.before, 0), 4)
})

test("no change percentage without something to compare with", () => {
  assert.equal(pctChange(50, 0), null)
  assert.equal(pctChange(50, 100), -50)
})

test("product search: every word must start a word in the title, live products first", () => {
  assert.equal(productQuery("puff jack"), "title:puff* AND title:jack*")
  assert.equal(productQuery('a "x": OR ('), "title:or*")
  const p = (title, live) => ({ title, live, store: "S", url: "" })
  assert.deepEqual(rankProducts([p("Wool Blazer", true), p("Blazer Dress", false), p("Blazer Set", true)], "blazer").map((x) => x.title), ["Blazer Set", "Wool Blazer", "Blazer Dress"])
})
