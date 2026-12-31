// Google's lower-price suggestions on GMC Health are checked on USAdrop's quote, like Product Actions, not on the price
// billed before the quote (31 Dec 2026). Made-up data only, nothing goes over the network. Run: npm test
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const CC = "Carter & Collins", SA = "Susan & Allen"
let rule, sent, ecb
fake("@/lib/auth-role", { getRole: async () => "owner" })
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "x" })
fake("@/lib/rule-prices", { loadRulePrices: async () => rule })
fake("@/lib/merchant-api", { merchantConfigured: () => true, serviceAccountEmail: () => "x", registerGcp: async () => {}, listProducts: async () => [], listPriceInsights: async () => [], shopifyIds: () => ({}), productTitle: () => "" })
const { forget } = await import("../src/lib/memo.ts")
const { GET, POST } = await import("../src/app/api/gmc-health/route.ts")

const URL_ = "http://x/api/gmc-health"
const get = async () => (await GET(Object.assign(new Request(`${URL_}?part=price`), { nextUrl: new URL(`${URL_}?part=price`) }))).json()
const apply = async (store, offer_id) => { const r = await POST(Object.assign(new Request(URL_, { method: "POST", body: JSON.stringify({ action: "price", items: [{ store, offer_id }] }) }), { nextUrl: new URL(URL_) })); return { code: r.status, ...(await r.json()) } }
const insight = (store, product_id, currency) => ({ store, offer_id: `o${product_id}`, product_id, variant_id: "1", title: `Coat ${product_id}`, price: 99.95, suggested_price: 84.95, currency })
const setting = (store) => ({ store, merchant_id: "1", feed_products: 300, max_cog_pct: 32, feed_change_pct: 15, max_drafts_per_day: 50 })

beforeEach(() => {
  forget("gmc-")
  rule = { rows: [{ store: CC, product_id: "11", price_usd: 40 }], error: null, quotes: new Map() }
  ecb = () => Response.json({ rates: { USD: 1.1, GBP: 0.88, AUD: 1.7 } })
  // The catalog has the price billed before the quote: $20
  const catalog = { products: [{ store: CC, product_ids: ["11"], cogs_usd: 20, cogs_source: "usadrop" }, { store: SA, product_ids: ["22"], cogs_usd: 20, cogs_source: "usadrop" }] }
  sent = []
  globalThis.fetch = async (u, init) => {
    if (init?.method && init.method !== "GET") sent.push(String(u))
    return String(u).includes("frankfurter") ? ecb() : String(u).includes("product-catalog") ? Response.json(catalog) : new Response("", { status: 500 })
  }
  fakeDb({ gmc_settings: [setting(CC), setting(SA)], gmc_price_insights: [insight(CC, "11", "GBP"), insight(SA, "22", "USD")], feed_changes: [], feed_snapshot: [], sync_status: [], price_changes: [], price_ladders: [] })
})
const seen = (j) => Object.fromEntries(j.price_rows.map((r) => [r.product_id, [r.cogs_local, r.status]]))

test("the quote ($40 = £32) decides, not the billed $20 (£16): 37.7% COGS at £84.95 is blocked", async () => {
  const j = await get()
  assert.equal(j.price_error, null)
  assert.deepEqual(seen(j), { 11: [32, "blocked"], 22: [20, "ok"] })
  const r = await apply(CC, "o11")
  assert.deepEqual([r.results, r.skipped, sent], [[], 1, []])
})

test("USAdrop's prices not read: said on the page, nothing is OK to apply and nothing is sent", async () => {
  rule = { rows: [], error: "timeout", quotes: new Map() }
  const j = await get()
  assert.match(j.price_error, /USAdrop's prices couldn't be read.*timeout/)
  assert.deepEqual(seen(j), { 11: [null, "no_cogs"], 22: [null, "no_cogs"] })
  const r = await apply(SA, "o22")
  assert.equal(r.code, 502)
  assert.match(r.error, /^Nothing changed\. USAdrop's prices/)
  assert.deepEqual(sent, [])
})

test("no ECB rate: no made-up rate, only the US dollar store can be checked", async () => {
  rule.rows[0].price_usd = 10
  ecb = () => new Response("", { status: 503 })
  const j = await get()
  assert.match(j.price_error, /ECB rate not read \(HTTP 503\)/)
  assert.deepEqual(seen(j), { 11: [null, "no_cogs"], 22: [20, "ok"] })
})
