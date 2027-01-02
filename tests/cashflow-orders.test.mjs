// Cashflow's money in: what the customer paid, and never a store that quietly counts €0. Real files, fake Shopify,
// Windsor, Whop, PayPal and database. (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const money = (n) => ({ shopMoney: { amount: String(n) } })
const today = new Date().toISOString().slice(0, 10)
const order = (id, total, received, more = {}) => ({ legacyResourceId: String(id), createdAt: `${today}T00:00:30Z`, test: false, displayFinancialStatus: "PAID", paymentGatewayNames: ["shopify_payments"], totalPriceSet: money(total), totalReceivedSet: money(received), ...more })
const shop = { orders: {}, down: new Set(), tz: "UTC" }
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "test" })
fake("@/lib/shopify-direct", {
  gql: async (domain, _t, query) => {
    if (shop.down.has(domain)) throw new Error("HTTP 429")
    if (domain === shop.hangs) return new Promise(() => {})
    if (/ianaTimezone/.test(query)) return { shop: { ianaTimezone: shop.tz } }
    return { orders: { nodes: shop.orders[domain] || [], pageInfo: { hasNextPage: false, endCursor: null } } }
  },
})
const windsor = { rows: [], down: false }
fake("@/lib/windsor", { fetchWindsor: async (source) => { if (windsor.down) throw new Error("Windsor HTTP 500"); return source === "shopify" ? windsor.rows : [] } })
fake("@/lib/whop", { whopAccounts: () => [], fetchWhopBalance: async () => null })
fake("@/lib/paypal", { paypalConfigured: () => false, fetchPaypalBalances: async () => [] })
fake("@/lib/paypal-orders", { paypalMoves: async () => ({ moves: [], errors: [] }) })
const ecb = { down: false }
// The old code read orders over REST: same order there, with only the order total
let rest = () => Response.json({})
globalThis.fetch = async (u) => {
  if (String(u).includes("frankfurter") && ecb.down) return new Response("busy", { status: 503 })
  if (String(u).includes("frankfurter")) return Response.json({ rates: { [today]: { USD: 1.1, GBP: 0.85, AUD: 1.7 } } })
  return rest(String(u))
}
const { SHOPIFY_STORES, SHOPIFY_ACCOUNT_MAP, STOPPED_STORES } = await import("../src/lib/constants.ts")
const { shopifyCashflowRows } = await import("../src/lib/shopify-cashflow.ts")
const cash = await import("../src/lib/cashflow.ts")
const domainOf = (store) => Object.keys(SHOPIFY_ACCOUNT_MAP).find((d) => SHOPIFY_ACCOUNT_MAP[d] === store && Object.values(SHOPIFY_STORES).some((s) => s.domain === d))
const WF = domainOf("Walsh & Farley")

test("an order counts what the customer paid, not Shopify's order total (W&F #1274)", async () => {
  shop.orders = { [WF]: [order(1274, 128.06, 64.35), order(1275, 50, 0, { displayFinancialStatus: "PENDING" })] }
  rest = (u) => Response.json({ orders: u.includes(WF) ? [{ id: 1274, created_at: `${today}T00:00:30Z`, total_price: "128.06", financial_status: "paid", payment_gateway_names: ["shopify_payments"] }] : [] })
  const { rows, failed } = await shopifyCashflowRows("orders", today, today)
  assert.deepEqual(failed, [])
  assert.deepEqual(rows[0], { date: today, account_name: WF, order_id: "1274", order_total_price: 64.35, order_payment_gateways: "shopify_payments", order_refund_id: null, order_financial_status: "paid", order_test: "" })
  assert.equal(rows[1].order_total_price, 50) // nothing received yet: the order total, left out later because it's unpaid
  assert.equal(rows[1].order_financial_status, "pending")
})

test("an order belongs to the shop's own day", async () => {
  shop.tz = "Australia/Sydney"
  shop.orders = { [WF]: [order(1, 10, 10, { createdAt: "2026-12-20T14:30:00Z" }), order(2, 10, 10, { createdAt: "2026-12-20T12:30:00Z" })] }
  const { rows } = await shopifyCashflowRows("orders", "2026-12-21", "2026-12-21")
  assert.deepEqual(rows.map((r) => [r.order_id, r.date]), [["1", "2026-12-21"]])
  shop.tz = "UTC"
})

test("too many requests is tried again, not counted as a failed store", async () => {
  const asked = {}
  rest = (u) => ((asked[u] = (asked[u] || 0) + 1) === 1 ? new Response("", { status: 429, headers: { "retry-after": "0.01" } }) : Response.json({ payouts: [] }))
  assert.deepEqual((await shopifyCashflowRows("payouts", today, today)).failed, [])
})

test("a store that never answers counts as failed, the other stores are still shown", async (t) => {
  shop.orders = { [domainOf("Carter & Collins")]: [order(7, 20, 20)] }
  shop.hangs = WF
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const read = shopifyCashflowRows("orders", today, today)
  await new Promise((r) => setImmediate(r))
  t.mock.timers.tick(30_000)
  const got = await Promise.race([read, new Promise((r) => setImmediate(() => setImmediate(() => r("still waiting"))))])
  shop.hangs = null
  assert.deepEqual([got.failed, got.rows?.map((r) => r.order_id)], [[WF], ["7"]])
})

test("a store neither Shopify nor Windsor could read is named, and that answer is not for the cache", async () => {
  fakeDb({})
  rest = () => Response.json({})
  shop.orders = { [WF]: [order(1, 100, 100)] }
  const whole = await cash.buildCashflow()
  assert.deepEqual(whole.unread_stores, [])
  assert.equal(whole.notes.some((n) => /No sales read/.test(n)), false)
  assert.deepEqual((await cash.buildCashflowComplete()).unread_stores, [])

  shop.down = new Set([WF, ...Object.keys(SHOPIFY_ACCOUNT_MAP).filter((d) => SHOPIFY_ACCOUNT_MAP[d] in STOPPED_STORES)])
  windsor.down = true
  const part = await cash.buildCashflow()
  assert.deepEqual(part.unread_stores, ["Walsh & Farley"]) // the stopped store isn't on the list
  assert.match(part.notes[0], /No sales read for: Walsh & Farley/)
  await assert.rejects(cash.buildCashflowComplete(), (e) => e instanceof cash.CashflowPartial && e.data.unread_stores.length === 1)

  windsor.down = false // Windsor has the store: nothing is missing
  windsor.rows = [{ date: today, account_name: WF, order_id: "9", order_total_price: 80, order_payment_gateways: "shopify_payments" }]
  assert.deepEqual((await cash.buildCashflow()).unread_stores, [])
})

test("the Cashflow page gets a half answer with its note once; only a complete one is kept, under the cashflow tag", async () => {
  let kept = null, tags = null
  fake("next/cache", { unstable_cache: (fn, _k, o) => { tags = o.tags; return async () => (kept ||= await fn()) }, revalidateTag: () => {} })
  const { GET } = await import("../src/app/api/cashflow/route.ts")
  const get = () => GET(new Request("https://dash.test/api/cashflow")).then(async (r) => [r.status, (await r.json()).unread_stores])
  windsor.down = true
  assert.deepEqual(await get(), [200, ["Walsh & Farley"]])
  assert.equal(kept, null)
  // On the backup exchange rates: shown with its mark, not kept (owner, 2 Jan 2027: "go fix all")
  windsor.down = false
  ecb.down = true
  const res = await (await GET(new Request("https://dash.test/api/cashflow"))).json()
  assert.deepEqual([res.backup_rates, res.unread_stores], [true, []])
  assert.equal(kept, null)
  await assert.rejects(cash.buildCashflowComplete(), /No ECB rates read/)
  ecb.down = false
  assert.deepEqual(await get(), [200, []])
  assert.equal(kept.backup_rates, false)
  assert.deepEqual(tags, ["cashflow"])
})
