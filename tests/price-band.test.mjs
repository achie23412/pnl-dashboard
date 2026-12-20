// Google 28-32% COGS band (src/lib/sale-cap.ts). Run: npm test
// Owner, 18 Dec 2026: products that sold go to the 28-32% price in steps (max 10%, every 7 days by itself if orders
// held), no sales = straight there; the price is the 4.95/9.95 one nearest 30% COGS that stays inside 28-32%.
import { test } from "node:test"
import assert from "node:assert/strict"
import { evenSteps, cogsPrice, inCogsBand, bandTop, cogsPctOf } from "../src/lib/sale-cap.ts"

const maxStep = (from, steps) => Math.max(...steps.map((p, i) => Math.abs(p / (i ? steps[i - 1] : from) - 1)))

test("steps up end on the band price exactly, each at most 10%, evenly spread", () => {
  const s = evenSteps(38.45, 59.95)
  assert.equal(s.at(-1), 59.95)
  assert.equal(s.length, 5)
  assert.ok(maxStep(38.45, s) <= 0.1001)
  assert.ok(Math.min(...s.map((p, i) => p / (i ? s[i - 1] : 38.45) - 1)) > 0.08) // no tiny last step
})

test("steps down (COGS under 28%) work the same way", () => {
  const s = evenSteps(88.95, 64.95)
  assert.deepEqual(s.at(-1), 64.95)
  assert.equal(s.length, 3)
  assert.ok(s.every((p, i) => p < (i ? s[i - 1] : 88.95)))
  assert.ok(maxStep(88.95, s) <= 0.1001)
})

test("within 10% is one step; same price is none; no-sales (no cap) is one change", () => {
  assert.deepEqual(evenSteps(50, 55), [55])
  assert.deepEqual(evenSteps(59.95, 59.95), [])
  assert.deepEqual(evenSteps(32.95, 69.95, 1000), [69.95])
})

test("band price: nearest 4.95/9.95 to 30% COGS, always inside 28-32%", () => {
  for (const cogs of [12.4, 19.1, 20.58, 30.21, 47.8, 62.02]) {
    const p = cogsPrice(cogs, 0.30)
    assert.ok(inCogsBand(cogs, p), `${cogs} -> ${p} = ${cogsPctOf(cogs, p)}%`)
    assert.ok([4.95, 9.95].includes(Math.round((p % 10) * 100) / 100), `${p} ends in 4.95/9.95`)
  }
  assert.equal(cogsPrice(30.21, 0.30), 99.95)
})

test("band check uses one decimal like Supplier Costs", () => {
  assert.equal(inCogsBand(19.22, 59.95), false) // 32.1%
  assert.equal(inCogsBand(19.19, 59.95), true) // 32.0%
  assert.equal(inCogsBand(19.1, 88.95), false) // 21.5%
})

test("bandTop: the highest 4.95/9.95 price that keeps COGS at 28%+", () => {
  const t = bandTop(19.1)
  assert.equal(t, 64.95)
  assert.ok(19.1 / t >= 0.28 && 19.1 / (t + 5) < 0.28)
})

test("only first USAdrop prices from 18 Dec 2026 (Amsterdam) count as new quotes; agreed rows never do", async () => {
  const { isNewQuote } = await import("../src/lib/sale-cap.ts")
  assert.equal(isNewQuote({ updated_at: "2026-12-18T09:00:00+00:00", updated_by: "quote-list" }), true)
  assert.equal(isNewQuote({ updated_at: "2026-12-17T23:30:00+00:00", updated_by: "listing-quote" }), true) // 00:30 Amsterdam
  assert.equal(isNewQuote({ updated_at: "2026-12-17T22:00:00+00:00", updated_by: "invoice" }), false)
  assert.equal(isNewQuote({ updated_at: "2026-12-19T10:00:00+00:00", updated_by: "agreed" }), false)
  assert.equal(isNewQuote(null), false)
})

test("Kevin (owner, 18 Dec 2026): COGS above 32% goes up whatever the quote date; a cut only for new quotes", async () => {
  const { bandFixAllowed } = await import("../src/lib/sale-cap.ts")
  assert.equal(bandFixAllowed(false, 14, 39.95), true)  // 35.0% COGS, old quote: raise
  assert.equal(bandFixAllowed(false, 11.49, 54.95), true) // 20.9% COGS, old quote: cut too (owner, 18 Dec 2026 late)
  assert.equal(bandFixAllowed(true, 11.49, 54.95), true)  // new quote: cut allowed
  assert.equal(bandFixAllowed(false, 12.8, 40), false)  // exactly 32.0%: in the band, nothing
})

// GMC Health "Apply selected" (audit, 20 Dec 2026): Google's raw suggestion (e.g. 37.42) goes to the nearest 4.95/9.95,
// rounded up only when COGS would go over 32%; not lower than now, or still over 32% = not applied
test("Google's lower-price suggestion lands on the nearest 4.95/9.95, never over 32% COGS", async () => {
  const { gmcSuggestedPrice } = await import("../src/lib/sale-cap.ts")
  assert.deepEqual(gmcSuggestedPrice(37.42, 44.95, 9), { price: 34.95 }) // 25.8% COGS
  // Nearest (34.95) would be 33.2% COGS: rounded up to 39.95 (29.0%)
  assert.deepEqual(gmcSuggestedPrice(37.42, 44.95, 11.6), { price: 39.95 })
  // The store's lower max (30%) holds the same way
  assert.deepEqual(gmcSuggestedPrice(37.42, 44.95, 10.8, 30), { price: 39.95 })
  // Rounds back to the price it has now: nothing to apply
  assert.ok("error" in gmcSuggestedPrice(38.2, 39.95, 9))
  // Over 32% even rounded up
  assert.ok("error" in gmcSuggestedPrice(30, 49.95, 13.5))
  // No COGS: only the rounding
  assert.deepEqual(gmcSuggestedPrice(52.1, 64.95, null), { price: 49.95 })
})
