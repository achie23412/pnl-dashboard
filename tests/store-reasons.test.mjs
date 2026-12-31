// "Why each store did this" on the Daily Report (src/lib/store-reasons.ts). Run: npm test
// Cases use the Daily Report of 17 Dec 2026 (owner's screenshot, 18 Dec 2026).
import { test } from "node:test"
import assert from "node:assert/strict"
import { storeReasons, COGS_TARGET } from "../src/lib/store-reasons.ts"

const day = { days: 1, sessions: null, adSpend: null, clicks: null, impressions: null }
const base = {
  now: { ...day, revenue: 180.35, orders: 3, spend: 322 },
  base: null,
  baseLabel: "the 7 days before",
  cogs: 65,
  refunds: 47,
  refundCount: 1,
  txnFee: 10.82,
  txnRate: 0.06,
  mbFee: 32.2,
  mbRate: 0.1,
  profit: -296,
  be: 1.79,
  cogsTarget: COGS_TARGET,
  notQuoted: 0,
  notBilled: 0,
  dayOpen: null,
  products: null,
}
const texts = (r) => r.reasons.map((x) => x.text).join("\n")

test("W&F 17 Dec: a loss below break-even names the shortfall, the refund and the fees", () => {
  const r = storeReasons(base)
  assert.equal(r.headline, "Lost €296")
  assert.equal(r.tone, "bad")
  const t = texts(r)
  assert.match(t, /ROAS 0\.56x, break-even 1\.79x/)
  assert.match(t, /break-even needed €576 \(€396 short\)/)
  assert.match(t, /Refunds €47 \(1 refund, 26% of revenue\)/)
  assert.match(t, /media buyer fee €32 \(10% of ad spend\)/)
  assert.match(t, /moves ROAS by 0\.19x/) // 3 orders: one order = AOV €60 ÷ €322
})

test("C&C 17 Dec: an order not quoted is named, and COGS isn't judged while costs are missing", () => {
  const r = storeReasons({ ...base, now: { ...day, revenue: 41.68, orders: 1, spend: 122.9 }, cogs: 0, refunds: 0, refundCount: 0, mbFee: 0, mbRate: 0, profit: -84, be: 1.06, notQuoted: 1 })
  const t = texts(r)
  assert.match(t, /1 order with an item USAdrop hasn't quoted yet/)
  assert.doesNotMatch(t, /inside the 28-32%/)
  assert.doesNotMatch(t, /media buyer/)
})

test("against the days before: the biggest bad change comes first, small changes stay out", () => {
  const r = storeReasons({
    ...base,
    now: { ...day, revenue: 180, orders: 3, spend: 322, sessions: 400, adSpend: 322, clicks: 500, impressions: 40000 },
    base: { days: 7, revenue: 7 * 450, orders: 7 * 7, spend: 7 * 250, sessions: 7 * 380, adSpend: 7 * 250, clicks: 7 * 480, impressions: 7 * 39000 },
  })
  const t = r.reasons.map((x) => x.text)
  const i = t.findIndex((x) => x.startsWith("ROAS 0.56x vs 1.80x in the 7 days before"))
  assert.ok(i >= 0, t.join("\n"))
  assert.match(t[i + 1], /^Fewer visitors bought: CVR 0\.75% vs 1\.84%/) // −59%, the biggest drop
  assert.ok(!t.some((x) => x.startsWith("Fewer people clicked")), "CTR moved under 15%")
  assert.ok(t.some((x) => x.startsWith("Spent more than usual: €322 vs €250 a day")))
})

test("a day that isn't over: no per-day totals, a note first", () => {
  const r = storeReasons({
    ...base,
    dayOpen: "14:20",
    now: { ...day, revenue: 100, orders: 1, spend: 50, sessions: 100, adSpend: 50, clicks: 100, impressions: 5000 },
    base: { days: 7, revenue: 7 * 450, orders: 7 * 7, spend: 7 * 250, sessions: 7 * 380, adSpend: 7 * 250, clicks: 7 * 480, impressions: 7 * 39000 },
  })
  assert.match(r.reasons[0].text, /^Day not over here yet \(14:20\)/)
  assert.ok(!texts(r).includes("a day ("), texts(r))
})

test("Google spend on products without a conversion", () => {
  const r = storeReasons({ ...base, products: { spend: 300, count: 10, zeroSpend: 210, zeroCount: 8, top: [{ title: "Wool Coat", spend: 60, clicks: 40, conversions: 0 }, { title: "Loafers", spend: 30, clicks: 20, conversions: 1 }] } })
  const p = r.reasons.find((x) => x.text.startsWith("€210 of €300 Google Shopping spend"))
  assert.ok(p, texts(r))
  assert.equal(p.tone, "bad")
  assert.match(p.text, /8 of 10 products .* Most spend: Wool Coat €60 \(0 conv\.\) · Loafers €30 \(1 conv\.\)/)
})

test("no sales: no €0 transaction fee in the fees line; one day says little", () => {
  const r = storeReasons({ ...base, now: { ...day, revenue: 0, orders: 0, spend: 77 }, txnFee: 0, mbFee: 7.7, profit: -85, refunds: 0, refundCount: 0 })
  const t = texts(r)
  assert.match(t, /€77 on ads and no sales/)
  assert.match(t, /Fees €8: media buyer fee €8 \(10% of ad spend\)\./)
  assert.doesNotMatch(t, /transaction fee €0/)
  assert.match(texts(storeReasons(base)), /one day says little on its own/)
})

test("Google's own days are named once, at the end of the product line", () => {
  const r = storeReasons({ ...base, products: { adTz: "Europe/Amsterdam", spend: 100, count: 75, zeroSpend: 100, zeroCount: 75, top: [{ title: "Women's Reversible Long Puffer Coat", spend: 30, clicks: 20, conversions: 0 }] } })
  const p = r.reasons.find((x) => x.text.startsWith("€100 of €100 Google Shopping spend (100%) went to 75 of 75 products"))
  assert.ok(p, texts(r))
  assert.match(p.text, /Puffer Coat €30 \(0 conv\.\)\. Days as Google Ads counts them \(Amsterdam time\)\.$/)
})
