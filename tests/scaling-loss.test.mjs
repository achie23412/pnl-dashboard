// "Losing money" on Google Ads Scaling (owner, 2 Jan 2027: "go fix all"): a store under its own break-even ROAS over 14 full
// days says so with both numbers; costs that weren't read are never "no loss" and never a claim. Made-up numbers. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load } from "./_fake-world.mjs"

const { lossOver, lossText } = await load("lib/scaling-loss.ts")
const { breakEvenRoas } = await load("lib/constants.ts")
const WF = "Walsh & Farley"
const date = (i) => `2026-12-${String(i + 10).padStart(2, "0")}`
// €100 spend, €150 sales and 3 orders a day; the supplier bills $46 a day; €1 = $1
const days = (over = {}) => Array.from({ length: 14 }, (_, i) => ({ date: date(i), spend: 100, revenue: 150, orders: 3, ...over }))
const rates = { dates: [date(0)], byDate: { [date(0)]: { USD: 1, GBP: 1 } }, fallback: false }
const row = (i, over = {}) => ({ store: WF, date: date(i), cogs_usd: 46, priced: 3, pending: 0, usadrop: 3, unpaid: 0, ...over })
const costs = (over = {}) => ({ rows: days().map((_, i) => row(i)), failed: [], saved: [], fees: {}, rates, ...over })

test("under its own break-even: both numbers, the formula of Home and the Daily Report", () => {
  const l = lossOver(WF, days(), costs())
  assert.deepEqual(l, { roas: 1.5, needs: 1.58, atLeast: false })
  assert.equal(l.needs, Math.round(breakEvenRoas(46 / 150, 0.06, 0) * 100) / 100)
  assert.equal(lossText(l), "Losing money: ROAS 1.50, needs 1.58")
})

test("the media buyer fee counts from its start date, as in the profit", () => {
  const fees = (from) => costs({ fees: { [WF]: { pct: 10, from } } })
  assert.equal(lossOver(WF, days(), fees(date(0))).needs, 1.74)
  assert.equal(lossOver(WF, days(), fees(date(7))).needs, 1.66) // half of the days
  assert.equal(lossOver(WF, days(), fees("2027-02-01")).needs, 1.58)
})

test("on or above break-even is no loss; equal as shown is no loss either", () => {
  assert.equal(lossOver(WF, days({ revenue: 200 }), costs()), null)
  assert.equal(lossOver(WF, days({ spend: 95 }), costs()), null) // 1.58 against 1.58
})

test("not enough days with ads: nothing is said", () => {
  assert.equal(lossOver(WF, days().slice(1), costs()), null)
  assert.equal(lossOver(WF, days().map((d, i) => (i === 4 ? { ...d, spend: 0 } : d)), costs()), null)
})

test("COGS, fees or exchange rates not read: unknown, never a claim", () => {
  for (const c of [null, costs({ failed: [WF] }), costs({ rates: { ...rates, fallback: true } }), costs({ rows: [] })]) assert.equal(lossOver(WF, days(), c), "unknown")
  assert.equal(lossOver(WF, days({ revenue: 0 }), costs()), "unknown") // sales not read looks the same as no sales
  assert.equal(lossOver(WF, days(), costs({ failed: ["Susan & Allen"] })).needs, 1.58) // another store's failure
})

test("an order without a cost counts €0, so the break-even is at least that; a saved day fills a day without a supplier row", () => {
  const open = lossOver(WF, days(), costs({ rows: days().map((_, i) => row(i, i ? {} : { unpaid: 1 })) }))
  assert.equal(lossText(open), "Losing money: ROAS 1.50, needs at least 1.58")
  const rows = days().map((_, i) => row(i)).slice(1)
  assert.equal(lossOver(WF, days(), costs({ rows, saved: [{ store: WF, date: date(0), cogs: 46 }] })).atLeast, false)
  assert.equal(lossOver(WF, days(), costs({ rows })).atLeast, true)
})

test("COGS and fees above the sales: no ROAS is enough, and that is said", () => {
  const l = lossOver(WF, days(), costs({ rows: days().map((_, i) => row(i, { cogs_usd: 145 })) }))
  assert.deepEqual([l.needs, lossText(l)], [null, "Losing money: ROAS 1.50, COGS and fees are more than the sales"])
})
