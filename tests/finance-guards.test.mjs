// Money pages: a failed USAdrop read keeps the saved COGS, COGS Invoices tiles count 30 days, refunds on the shop's day
// (audit, 20 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { cogsSavePlan, billedSummary, paidForOrder, roasOf, shopDay } from "../src/lib/finance-guards.ts"
import { STORE_TIMEZONE } from "../src/lib/constants.ts"

const SG = ["LUMEGLASSES", "Blinky", "Walsh & Farley", "Carter & Collins", "Susan & Allen"]
const SWITCHED = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]

test("a store whose USAdrop orders couldn't be read is neither saved nor cleaned up", () => {
  const cogs = [
    { date: "2026-12-18", store: "Carter & Collins", cogs: 12 }, // only the old ShipGoods part: USAdrop read failed
    { date: "2026-12-18", store: "Susan & Allen", cogs: 40 },
    { date: "2026-12-18", store: "LUMEGLASSES", cogs: 30 },
  ]
  const plan = cogsSavePlan(cogs, new Set(["Carter & Collins"]), SG, SWITCHED)
  assert.deepEqual(plan.save.map((c) => c.store), ["Susan & Allen", "LUMEGLASSES"])
  assert.ok(!plan.cleanup.includes("Carter & Collins"))
})

test("the cleanup covers every switched store, Helen Downey too, each store once", () => {
  const plan = cogsSavePlan([], new Set(), SG, SWITCHED)
  assert.ok(plan.cleanup.includes("Helen Downey"))
  assert.ok(plan.cleanup.includes("LUMEGLASSES"))
  assert.equal(plan.cleanup.length, new Set(plan.cleanup).size)
  assert.equal(plan.cleanup.length, 6)
})

test("nothing read at all: every switched store keeps its saved days, ShipGoods-only stores still saved", () => {
  const cogs = [{ date: "2026-12-18", store: "LUMEGLASSES", cogs: 30 }, { date: "2026-12-18", store: "Walsh & Farley", cogs: 5 }]
  const plan = cogsSavePlan(cogs, new Set(SWITCHED), SG, SWITCHED)
  assert.deepEqual(plan.save.map((c) => c.store), ["LUMEGLASSES"])
  assert.deepEqual(plan.cleanup.sort(), ["Blinky", "LUMEGLASSES"])
})

test("COGS Invoices tiles: last 30 days by paid date (else order date), above quote in the same window", () => {
  const orders = [
    { paid_date: "2026-12-19", order_date: "2026-12-10", billed_usd: 10.105, status: "over" },
    { paid_date: null, order_date: "2026-12-01", billed_usd: 20, status: "ok" },
    { paid_date: "2026-10-01", order_date: "2026-09-28", billed_usd: 99, status: "over" }, // older than 30 days
    { paid_date: null, order_date: null, billed_usd: 5, status: "over" }, // no date: not in the window
  ]
  assert.deepEqual(billedSummary(orders, "2026-11-20"), { orders: 2, billed_usd: 30.11, above_quote: 1 })
})

test("COGS Invoices tiles count more than the 400 orders the list shows", () => {
  const orders = Array.from({ length: 450 }, (_, i) => ({ paid_date: "2026-12-15", order_date: null, billed_usd: 1, status: i < 420 ? "ok" : "over" }))
  assert.deepEqual(billedSummary(orders, "2026-11-20"), { orders: 450, billed_usd: 450, above_quote: 30 })
})

test("a refund is dated on the shop's own day, not the UTC day", () => {
  // 23:40 on 11 Dec in Denver (Susan & Allen's shop time) is 06:40 UTC on 12 Dec
  assert.equal(shopDay("2026-12-12T06:40:00Z", "America/Denver"), "2026-12-11")
  assert.equal(shopDay("2026-12-12T06:40:00Z", "Europe/London"), "2026-12-12")
  // Sydney is ahead of UTC
  assert.equal(shopDay("2026-12-11T20:00:00Z", "Australia/Sydney"), "2026-12-12")
  assert.equal(shopDay("2026-12-11T20:00:00Z", ""), "2026-12-11")
})

// Owner, 22 Dec 2026: "never deduct it from the roas roas is roas and refunds is refunds"
test("ROAS is sales ÷ ad spend; no ad spend = no ROAS", () => {
  assert.equal(roasOf(300, 100), 3)
  assert.equal(roasOf(0, 100), 0)
  assert.equal(roasOf(300, 0), null)
})

test("the pages and reports that show refunds next to ROAS take them from sales only", () => {
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")
  assert.match(src("lib/coach-report.ts"), /roas: roasOf\(a\.gross, a\.ad\)/) // P&L picture for Kevin and OAK
  assert.match(src("app/profit-loss/page.tsx"), /roas: roasOf\(r\.gross, r\.ad\)/)
  assert.match(src("app/insights/page.tsx"), /roas: roasOf\(p\.sales_revenue, spend\)/)
  for (const f of ["lib/coach-report.ts", "lib/coach-report-image.tsx", "lib/coach-hub.ts", "app/profit-loss/page.tsx", "app/insights/page.tsx", "app/daily-report/page.tsx", "app/page.tsx", "lib/page-guides.ts"])
    assert.doesNotMatch(src(f), /net \/ [ar]\.ad|[rR]efunds?\) ?[\/÷] ?(tot\.)?(ad )?spend|ROAS = net/, f)
})

test("revenue is what the customer paid: an item added after checkout, never paid and removed, doesn't count", () => {
  assert.equal(paidForOrder(128.06, 64.35), 64.35) // W&F #1274, 21 Dec 2026
  assert.equal(paidForOrder(101.66, 101.66), 101.66) // paid in full; a later refund is its own line, not taken off here
  assert.equal(paidForOrder(49.95, 0), 49.95) // payment still pending: the order total, as before
  assert.equal(paidForOrder(49.95, null), 49.95)
  assert.equal(paidForOrder(0, 0), 0)
  const src = readFileSync(new URL("../src/lib/shopify-direct.ts", import.meta.url), "utf8")
  assert.match(src, /totalReceivedSet \{ shopMoney \{ amount \} \}/)
  assert.doesNotMatch(src, /revenue \+= Number\(o\.totalPriceSet/)
})

test("Susan & Allen's ad spend is on the shop's own day (Mountain time), like its sales", () => {
  const tz = STORE_TIMEZONE["Susan & Allen"]
  assert.equal(tz, "America/Denver")
  // 07:30 in Amsterdam on 22 Dec is still 23:30 on 21 Dec in the shop; 08:30 is the new day
  assert.equal(shopDay("2026-12-22T06:30:00Z", tz), "2026-12-21")
  assert.equal(shopDay("2026-12-22T07:30:00Z", tz), "2026-12-22")
})
