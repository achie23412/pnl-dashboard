// The data refresh and the live sync save first and remove only what is left over, for stores that were really read
// (audit, 22 Dec 2026: 30 days were deleted before the new rows were in). Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { NextRequest } from "next/server.js"
import { load, fakeWorld, testEnv, fakeShopify, order, json } from "./_fake-world.mjs"
import { revenueSavePlan, refundsSavePlan, refundRow } from "../src/lib/refresh-save.ts"
import { withTimeLimit } from "../src/lib/time-limit.ts"

const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const rev = (store, n, revenue, orders = 1) => ({ date: day(n), store, revenue, orders })
const CC = "Carter & Collins", SA = "Susan & Allen", HD = "Helen Downey"

test("only left-over days of a store that was read may go", () => {
  const saved = [rev(CC, 1, 50), rev(CC, 5, 20), rev(SA, 1, 70), rev(HD, 2, 9)]
  const plan = revenueSavePlan({ fresh: [rev(CC, 1, 60, 2)], read: [CC], backup: [], saved })
  assert.deepEqual(plan.save, [rev(CC, 1, 60, 2)])
  assert.deepEqual(plan.remove, [{ store: CC, dates: [day(5)] }])
})

test("the saved days couldn't be read: nothing goes and Windsor fills nothing", () => {
  const plan = revenueSavePlan({ fresh: [rev(CC, 1, 60)], read: [CC], backup: [rev(SA, 1, 70)], saved: null })
  assert.deepEqual(plan, { save: [rev(CC, 1, 60)], remove: [] })
})

test("a store that failed: Windsor fills missing and short days only, never a complete one", () => {
  const saved = [rev(SA, 1, 70, 3), rev(SA, 2, 10, 1)]
  const plan = revenueSavePlan({ fresh: [], read: [CC], backup: [rev(SA, 1, 99, 3), rev(SA, 2, 40, 4), rev(SA, 3, 25, 1), rev(CC, 1, 5)], saved })
  assert.deepEqual(plan.save, [rev(SA, 2, 40, 4), rev(SA, 3, 25, 1)])
  assert.deepEqual(plan.remove, [])
})

test("refunds: the same ones stay, changed and doubled ones are replaced", () => {
  const r = (id, amount, pending) => ({ date: day(1), store: CC, order_id: "7", refund_id: String(id), amount, ...(pending ? { pending } : {}) })
  const saved = [{ id: 1, ...refundRow(r(11, 5)) }, { id: 2, ...refundRow(r(11, 5)) }, { id: 3, ...refundRow(r(12, 8, true)) }, { id: 4, ...refundRow(r(13, 2)), amount: "2.00" }]
  const plan = refundsSavePlan([r(11, 5), r(12, 8), r(13, 2)], saved)
  assert.deepEqual(plan.insert, [refundRow(r(12, 8))])
  assert.deepEqual(plan.remove, [2, 3])
})

test("a source that hangs counts as failed", async () => {
  await assert.rejects(withTimeLimit(new Promise(() => {}), 20), /no answer within/)
  assert.equal(await withTimeLimit(Promise.resolve(4), 1000), 4)
})

// ---- The real code, with a fake Shopify and a fake database ----
const noAds = { "windsor.ai": () => json({ data: [] }) }
const refresh = async () => {
  const { GET } = await load("app/api/cron/refresh/route.ts")
  // Not through the scheduler's record: the same code, called directly
  const res = await GET(new NextRequest("https://dash.test/api/cron/refresh", { headers: { authorization: "Bearer test-cron" } }))
  return res.json()
}
const KEYS = { daily_revenue: ["date", "store"], daily_spend: ["date", "channel", "account"], sync_status: ["key"] }
const days = (t, store) => t.daily_revenue.filter((r) => r.store === store).map((r) => r.date).sort()

test("Shopify: an order that comes back on a later page counts once, its refund too", async () => {
  testEnv()
  const at = `${day(1)}T10:00:00Z`
  fakeWorld({ hosts: { "myshopify.com": fakeShopify({ [CC]: [[order(1, at, 40), order(2, at, 30)], [order(1, at, 40, [{ id: 9, at, amount: 40 }])]] }) } })
  const { fetchShopifyDirect } = await load("lib/shopify-direct.ts")
  const d = await fetchShopifyDirect(day(2), day(0))
  assert.deepEqual(d.revenue, [{ date: day(1), store: CC, revenue: 70, orders: 2 }])
  assert.equal(d.refunds.length, 1)
  assert.deepEqual(d.readStores, [CC])
})

test("Shopify: a half read and a hanging store are failures; stopped Blinky isn't asked", async () => {
  testEnv()
  const seen = []
  const at = `${day(1)}T10:00:00Z`
  fakeWorld({ hosts: { "myshopify.com": fakeShopify({ [CC]: (p) => [order(p, at, 1)], [SA]: "hangs", Blinky: "down" }, seen) } })
  const { fetchShopifyDirect } = await load("lib/shopify-direct.ts")
  const d = await fetchShopifyDirect("2026-12-10", day(0), 1500)
  assert.deepEqual(d.failed.map((f) => f.store).sort(), [CC, SA].sort())
  assert.ok(!seen.includes("Blinky"))
  assert.ok(!d.revenue.length)
  seen.length = 0
  await fetchShopifyDirect("2026-11-01", day(0), 1500)
  assert.ok(seen.includes("Blinky"), "a period with Blinky's own days still reads it")
})

test("refresh: a failed revenue save leaves every saved day and is an error", async () => {
  testEnv()
  const at = `${day(1)}T10:00:00Z`
  const w = fakeWorld({
    keys: KEYS, tables: { daily_revenue: [{ id: 1, ...rev(CC, 1, 50) }, { id: 2, ...rev(CC, 9, 20) }] },
    hosts: { ...noAds, "myshopify.com": fakeShopify({ [CC]: [[order(1, at, 40)]] }) },
    fail: (table, method) => (table === "daily_revenue" && method === "POST" ? "database is busy" : null),
  })
  const j = await refresh()
  assert.deepEqual(days(w.tables, CC), [day(9), day(1)])
  assert.match(j.errors.join("; "), /Revenue save: database is busy/)
  assert.equal(j.revenue, 0)
  assert.equal(w.tables.refresh_log[0].status, "partial")
})

test("refresh: good days are saved, left-over ones go, a store that failed keeps its days and refunds", async () => {
  testEnv()
  const at = `${day(1)}T10:00:00Z`
  const old = refundRow({ date: day(3), store: SA, order_id: "5", refund_id: "55", amount: 12 })
  const w = fakeWorld({
    keys: KEYS,
    tables: { daily_revenue: [{ id: 1, ...rev(CC, 1, 5) }, { id: 2, ...rev(CC, 9, 20) }, { id: 3, ...rev(SA, 3, 70) }, { id: 4, ...rev(HD, 4, 33) }], refunds: [{ id: 5, ...old }] },
    // Windsor knows only a refund for Susan & Allen: no reason to clear her revenue
    hosts: { "windsor.ai": (url) => json({ data: url.searchParams.get("connector") === "shopify" ? [{ date: day(3), account_name: "k8zygw-y0.myshopify.com", order_id: "5", order_refund_id: "1", order_refunds_net: -12 }] : [] }), "myshopify.com": fakeShopify({ [CC]: [[order(1, at, 40)]], [SA]: "down" }) },
  })
  const j = await refresh()
  assert.deepEqual(days(w.tables, CC), [day(1)])
  assert.equal(w.tables.daily_revenue.find((r) => r.store === CC).revenue, 40)
  assert.deepEqual(days(w.tables, SA), [day(3)], "a store that couldn't be read keeps its days")
  assert.deepEqual(days(w.tables, HD), [day(4)], "an answer without any order clears nothing")
  assert.equal(w.tables.refunds.length, 1)
  assert.match(j.errors.join("; "), /Shopify Susan & Allen/)
  assert.match(j.errors.join("; "), /Helen Downey: no orders in the answer/)
  const order1 = w.log.filter((l) => l.table === "daily_revenue").map((l) => l.method)
  assert.deepEqual(order1, ["POST", "DELETE"], "save first, then remove")
})

test("refresh: a failed ad spend save is an error, not a good refresh", async () => {
  testEnv()
  const w = fakeWorld({
    keys: KEYS,
    hosts: { "windsor.ai": (url) => json({ data: url.searchParams.get("connector") === "google_ads" ? [{ date: day(1), hour: 10, account_name: "Carter & Collins", account_time_zone: "Europe/Amsterdam", spend: 25 }] : [] }), "myshopify.com": fakeShopify({}) },
    fail: (table, method) => (table === "daily_spend" && method === "POST" ? "no space" : null),
  })
  const j = await refresh()
  assert.match(j.errors.join("; "), /Ad spend save: no space/)
  assert.equal(j.spend, 0)
  assert.equal(w.tables.refresh_log[0].spend_rows, 0)
})

test("live sync: a refund that can't be saved leaves the old ones and the run is not OK", async () => {
  testEnv()
  const at = `${day(1)}T10:00:00Z`
  const old = { id: 5, ...refundRow({ date: day(1), store: CC, order_id: "1", refund_id: "8", amount: 6 }) }
  const w = fakeWorld({
    keys: KEYS, tables: { refunds: [old] },
    hosts: { "myshopify.com": fakeShopify({ [CC]: [[order(1, at, 40, [{ id: 9, at, amount: 10 }])]] }) },
    fail: (table, method) => (table === "refunds" && method === "POST" ? "database is busy" : null),
  })
  const { POST } = await load("app/api/live-sync/route.ts")
  const j = await (await POST(new NextRequest("https://dash.test/api/live-sync?what=shopify", { method: "POST", headers: { authorization: "Bearer test-cron" } }))).json()
  assert.equal(j.ok, false)
  assert.match(j.notes.join("; "), /Refunds save: database is busy/)
  assert.deepEqual(w.tables.refunds, [old])
  assert.equal(w.tables.sync_status.find((r) => r.key === "live-shopify").ok, false)
})

test("the hourly warm-up has the time its steps need", () => {
  const src = readFileSync(new URL("../src/app/api/cron/warm/route.ts", import.meta.url), "utf8")
  assert.match(src, /export const maxDuration = 300/)
})
