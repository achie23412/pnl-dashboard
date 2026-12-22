// Never advise on half the sales (owner, 19 Dec 2026). Shopify answered "too many requests" for the "since live" window, the
// dashboard used old ShipGoods sales instead, and a product with 16 sales in 30 days was put on "Draft the product".
import { test } from "node:test"
import assert from "node:assert/strict"
import { shopifyOrdersPage } from "../src/lib/shopify-orders.ts"
import { buildAlerts, productStatuses, incompleteStores, actionOf } from "../src/lib/product-alerts.ts"

const answer = (status, headers = {}) => new Response(status === 200 ? "{}" : "busy", { status, headers })
const setup = (answers) => {
  const waits = []
  let calls = 0, clock = 0
  return {
    waits, calls: () => calls,
    opt: { fetcher: async () => { const a = answers[Math.min(calls++, answers.length - 1)]; if (a instanceof Error) throw a; return a }, sleep: async (ms) => { waits.push(ms); clock += ms }, now: () => clock },
  }
}

test("Shopify busy (429): waits as long as Shopify asks, then reads the orders", async () => {
  const s = setup([answer(429, { "retry-after": "2.0" }), answer(429, { "retry-after": "2.0" }), answer(200)])
  assert.equal((await shopifyOrdersPage("u", "t", 40_000, s.opt)).status, 200)
  assert.equal(s.calls(), 3)
  assert.ok(s.waits.every((w) => w >= 2000 && w < 2500))
})

test("a timeout or a Shopify error is tried again too; no access (403) is not", async () => {
  const s = setup([new Error("timeout"), answer(502), answer(200)])
  assert.equal((await shopifyOrdersPage("u", "t", 40_000, s.opt)).status, 200)
  const no = setup([answer(403)])
  await assert.rejects(shopifyOrdersPage("u", "t", 40_000, no.opt), /Shopify orders HTTP 403/)
  assert.equal(no.calls(), 1)
})

test("still busy at the deadline: an error, never half an answer", async () => {
  const s = setup([answer(429, { "retry-after": "2.0" })])
  await assert.rejects(shopifyOrdersPage("u", "t", 5_000, s.opt), /Shopify orders HTTP 429/)
  assert.ok(s.calls() <= 3)
})

const STORE = "Walsh & Farley"
const stores = [{ store: STORE, revenue: 0, ad_spend: 0, roas: null, be_roas: null, product_level_spend: true, spend_threshold: 30, currency: "EUR" }]
const wp = (units, rev, spend) => ({ product_name: "Men's Suede Look Buckle Clogs", store: STORE, units_sold: units, sales_revenue: rev, ad_spend: spend, ad_clicks: 100, roas: rev / spend, be_roas: 1.6, cogs_usd: 10, product_ids: ["1"] })
const input = { d30: [wp(16, 651, 186)], d14: [wp(8, 320, 90)], d7: [], prev7: [], stores, life: [wp(2, 76.91, 187)], d60: [wp(2, 76.91, 187)], d90: [wp(0, 0, 187)], live: [{ store: STORE, id: 1, title: "Men's Suede Look Buckle Clogs", publishedAt: "2026-08-01T00:00:00Z" }], now: "2026-12-19T10:00:00Z" }

test("the mistake itself: a seller is never drafted on an incomplete since-live window", () => {
  assert.ok(buildAlerts(input).some((a) => actionOf(a) === "draft")) // what the dashboard said on half the sales
  const incomplete = incompleteStores([{ incomplete_sales: [] }, { incomplete_sales: [STORE] }], [STORE])
  assert.deepEqual(buildAlerts({ ...input, incomplete }), [])
  assert.equal(Array.from(productStatuses({ ...input, incomplete }, []).values())[0].rule, "Waiting for all sales and ad spend")
})

test("a window that didn't load counts for every store; other stores keep their advice", () => {
  assert.deepEqual(Array.from(incompleteStores([{}, null], [STORE, "Helen Downey"])), [STORE, "Helen Downey"])
  assert.equal(incompleteStores([{ incomplete_sales: [] }, {}], [STORE]).size, 0)
  assert.ok(buildAlerts({ ...input, incomplete: new Set(["Helen Downey"]) }).length > 0)
})
