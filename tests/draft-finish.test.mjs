// New drafts are finished by themselves, and every live product outside 28-32% COGS shows on Product Actions (owner, 24 Dec
// 2026). A fake database, a fake Shopify: nothing leaves this computer. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("next/cache", ["revalidateTag", "unstable_cache"])
stub("@/lib/gmc-health", ["shopify", "shopifyGql", "isGoogleStore"])
stub("@/lib/product-apply", ["setPrice"])
stub("@/lib/listing-workflow", ["shopifyPrices"])
stub("@/lib/product-quotes", ["loadQuotes", "priceFromQuote", "quoteKey", "usdRates"])
stub("@/lib/rule-prices", ["loadRulePrices"])
stub("@/lib/cron-health", ["cronLogged"])
stub("@/lib/shopify-sessions", ["getShopifyToken"])
const WF = "Walsh & Farley", SA = "Susan & Allen"
const gid = (n) => `gid://shopify/Product/${n}`
let db, prices, set, sent
app.cronLogged = (_n, f) => f
process.env.ROLE_SECRET = "test-only"
const f = await load("src/lib/draft-finish.ts")
const { ladderAlerts, waitingLadders, backLiveAlerts, batchTier, batchNeeded } = await load("src/lib/product-alerts.ts")
const { buildShopifyPayload } = await load("src/lib/shopify-import.ts")

const job = (id, o = {}) => ({ id, store: WF, source_url: `u${id}`, status: "in_shopify", shopify_product_id: gid(id), published_at: null, notes: null, price: 39.95, ...o })
const quote = (id, o = {}) => ({ id: `${WF}|u${id}`, store: WF, status: "quoted", in_stock: true, unit_usd: 15, ...o })
beforeEach(() => {
  prices = {}; set = []; sent = []; db = fakeDb({ listing_jobs: [] })
  Object.assign(app, {
    getServiceClient: () => db, isGoogleStore: () => true, setPrice: async (_s, pid, _o, to, cmp) => { set.push([pid, to, cmp]); return "" },
    shopifyPrices: async (_s, ids) => Object.fromEntries(ids.map((i) => { const g = String(i).startsWith("gid") ? i : gid(i); const p = prices[g.split("/").pop()]; return [g, p ? { min: p, max: p } : null] })),
    loadQuotes: async () => [], quoteKey: (s, u) => `${s}|${u}`, usdRates: async () => ({ date: "x", EUR: 1, USD: 1 }),
    priceFromQuote: (q) => (q.unit_usd ? { sale: 49.95, compare_at: 99, cogs: q.unit_usd, currency: "EUR", cogs_pct: 30 } : null),
    loadRulePrices: async () => ({ rows: [], error: null, quotes: new Map() }),
  })
})

test("only new drafts with an answered quote and another price are repriced", async () => {
  db = fakeDb({ listing_jobs: [job(1), job(2), job(3), job(4, { published_at: "2026-12-10T00:00:00Z" }), job(5, { notes: "Back to draft in Shopify." }), job(6), job(7), job(8, { status: "published" }), job(9)] })
  app.loadQuotes = async () => [quote(1), quote(2), quote(3, { status: "waiting" }), quote(4), quote(5), quote(6, { in_stock: false }), quote(7), quote(8), quote(9, { deleted_at: "x" })]
  prices = { 1: 39.95, 2: 49.95, 3: 39.95, 4: 39.95, 5: 39.95, 6: 39.95, 8: 39.95, 9: 39.95 } // 7 isn't in Shopify any more
  assert.deepEqual(await f.draftsToPrice(), [1])
  app.loadQuotes = async () => { throw new Error("busy") }
  await assert.rejects(f.draftsToPrice(), /busy/) // never "nothing to do"
})

test("the hourly job sets those prices, says what it couldn't set, and ?only=prices makes no drafts", async () => {
  process.env.CRON_SECRET = "c"
  const { GET } = await load("src/app/api/cron/listing-drafts/route.ts")
  const old = new Date(Date.now() - 3600_000).toISOString()
  db = fakeDb({ listing_jobs: [job(1), job(2, { status: "approved", shopify_product_id: null, updated_at: old, error: null })] })
  app.loadQuotes = async () => [quote(1)]
  prices = { 1: 39.95 }
  let answer = { rows: [{ id: 1, store: WF, status: "changed", now_price: 39.95, new_price: 49.95 }] }
  globalThis.fetch = async (_u, i) => { const b = JSON.parse(i.body); sent.push(b.action); if (b.action === "quote_resync") assert.deepEqual([b.only, b.apply], [[1], [1]]); return Response.json(b.action === "draft" ? { status: "in_shopify" } : answer) }
  const run = async (q = "") => { const r = new Request(`https://dash.test/api/cron/listing-drafts${q}`, { headers: { authorization: "Bearer c" } }); r.nextUrl = new URL(r.url); return (await GET(r)).json() }
  let r = await run("?only=prices")
  assert.deepEqual([sent, r.ok, r.priced], [["quote_resync"], true, [{ id: 1, store: WF, from: 39.95, to: 49.95 }]])
  sent = []
  r = await run()
  assert.deepEqual([sent, r.made], [["draft", "quote_resync"], 1])
  answer = { rows: [{ id: 1, store: WF, status: "change", now_price: 39.95, new_price: 49.95, error: "Shopify 503" }] }
  r = await run("?only=prices")
  assert.deepEqual([r.ok, r.error], [false, `1 draft price not set: ${WF}: Shopify 503`])
  app.loadQuotes = async () => { throw new Error("busy") }
  r = await run("?only=prices")
  assert.deepEqual([r.ok, r.error], [false, "Draft prices not checked: busy"])
})

test("Back live: USAdrop's price first; no price known = as it is; not readable = stays a draft", async () => {
  prices = { 1: 29.95, 2: 49.95 }
  assert.equal(await f.priceBeforeLive(WF, "1"), null)
  app.loadRulePrices = async () => ({ rows: [{ store: WF, product_id: "1", price_usd: 15 }, { store: WF, product_id: "2", price_usd: 15 }, { store: WF, product_id: "3", price_usd: 15 }, { store: SA, product_id: "4", price_usd: 15 }], error: null })
  assert.deepEqual(await f.priceBeforeLive(WF, "1"), { from: 29.95, to: 49.95, pct: 30, usd: 15 })
  assert.deepEqual(set, [["1", 49.95, undefined]]) // compare-at moves with the price
  assert.equal(await f.priceBeforeLive(WF, "2"), null)
  assert.equal(await f.priceBeforeLive(WF, "4"), null) // another store's product
  await assert.rejects(f.priceBeforeLive(WF, "3"), /couldn't be read from Shopify/)
  app.loadRulePrices = async () => ({ rows: [], error: "busy" })
  await assert.rejects(f.priceBeforeLive(WF, "1"), /couldn't be read \(busy\)/)
  assert.equal(set.length, 1)
})

test("an imported product gets our own product type at once", () => {
  const src = (title, product_type) => ({ title, handle: "x", product_type, variants: [{ title: "S", price: "50", option1: "S" }], options: [{ name: "Size", values: ["S"] }], images: [] })
  const type = (t, p) => { const x = buildShopifyPayload(src(t, p), WF, { mode: "keep" }, []); return (x.product || x).product_type }
  assert.equal(type("Women's Wool Blend Belted Trench Coat", "Home"), "Coat")
  assert.equal(type("Autumn Essentials", "Clothing"), "Clothing") // unclear title: never guessed
})

const ladder = (o = {}) => ({ id: 1, store: WF, product_name: "Coat", product_id: "1", current_price: 89.95, next_price: 94.95, is_last: false, can_advance: false, advance_reason: "x", status: "active", orders_dropped: false, ready_at: null, cogs_pct_current: 38.1, cogs_pct_next: 36.1, ...o })
const eur = () => "€"
test("a step held because orders dropped is a fix to decide on; other holds aren't; it is never planned by itself", () => {
  const reason = "Orders dropped 100% (15% or more): 0/day on this step (11 days) vs 0.09/day on the step before (11 days). Hold this price.. Stays on this price; checked again each morning"
  const [a] = ladderAlerts([ladder({ orders_dropped: true, advance_reason: reason })], eur)
  assert.match(a.issue, /€89\.95 → €94\.95: orders dropped/)
  assert.equal(a.label, "Ladder step, orders dropped")
  assert.match(a.why[0], /0\/day on this step \(11 days\) vs 0\.09\/day on the step before \(11 days\)\. It doesn't go by itself/)
  assert.equal(a.why[1], "COGS is 38.1% now, 36.1% after this step (target 28-32%).")
  assert.match(a.fix, /^Tick it/)
  assert.ok(batchNeeded(a))
  const [b] = ladderAlerts([ladder({ id: 2, can_advance: true, advance_reason: "Orders held" })], eur)
  assert.match(b.fix, /by itself at 07:45/)
  assert.deepEqual(ladderAlerts([ladder(), ladder({ orders_dropped: true, is_last: true }), ladder({ orders_dropped: true, status: "paused" })], eur), [])
  assert.deepEqual([batchTier(b), batchTier(a)], [4, 6]) // the planned step first, a held one with the other price fixes
})

test("ladders in their 7 days are under Waiting with the next price and the morning it goes", () => {
  const w = waitingLadders([ladder({ ready_at: "2026-12-29T06:45:00.000Z" }), ladder({ id: 2, product_name: "Dress", next_price: 84.95, ready_at: "2026-12-27T06:45:00.000Z" }), ladder({ id: 3, ready_at: "2026-12-20T06:45:00.000Z" }), ladder({ id: 4, can_advance: true, ready_at: "2026-12-29T06:45:00.000Z" }), ladder({ id: 5 })], eur, "2026-12-24T12:00:00Z")
  assert.deepEqual(w.map((x) => [x.product, x.up, x.change, x.ladder]), [["Dress", false, "€89.95 → €84.95", true], ["Coat", true, "€89.95 → €94.95", true]])
})

test("Back live names the whole 28-32% price, not the first ladder step", () => {
  const at = "2026-12-20T10:00:00Z"
  const change = { store: WF, product_id: "1", product: "Coat", kind: "draft", at, by: "Product Actions", reason: "Product Actions: ROAS under 1.9" }
  const sold = { product_name: "Coat", store: WF, product_ids: ["1"], units_sold: 3, roas: 1.2, ad_spend: 50, sales_revenue: 60 }
  const s = { product_name: "Coat", store: WF, product_ids: ["1"], current_price: 89.95, suggested_price: 94.95, target_price: 119.95, change_pct: 5.6, rule: "r", rule_id: "cogs_target", reason: "", priority: "high", cooldown_until: null, metrics: {} }
  const [a] = backLiveAlerts([change], [sold], [s], eur)
  assert.match(a.issue, /Back live at €119\.95/)
  assert.equal(a.apply.new_price, 119.95)
})

test("the listing's own quote first, else this store's own USAdrop price; no rate or price = nothing to set", () => {
  const rates = { date: "x", EUR: 1, USD: 1 }
  const rows = [{ store: SA, product_id: "1", price_usd: 30 }, { store: WF, product_id: "1", price_usd: 15 }]
  assert.equal(f.rightPrice(WF, "1", null, rows, rates).usd, 15) // the same number in another store is another product
  assert.equal(f.rightPrice(WF, "1", quote(1, { unit_usd: 16 }), rows, rates).usd, 16)
  assert.equal(f.rightPrice(WF, "1", quote(1, { status: "waiting" }), rows, rates).usd, 15)
  assert.equal(f.rightPrice(WF, "1", quote(1, { deleted_at: "x" }), [], rates), null)
  assert.equal(f.rightPrice(WF, "1", null, rows, { date: "x" }), null)
})

test("the product type is only put right on a draft", async () => {
  const typed = []
  app.shopify = async (_s, _p, o) => { typed.push(o.body.product.product_type); return { product: { product_type: o.body.product.product_type } } }
  const go = (status) => { app.shopifyGql = async () => ({ product: { status, title: "Women's Wool Blend Belted Trench Coat", productType: "Home", collections: { nodes: [] } } }); return f.fixDraftType(WF, "1") }
  assert.equal(await go("ACTIVE"), null)
  assert.deepEqual(typed, [])
  assert.equal(await go("DRAFT"), "product type Coat")
  assert.deepEqual(typed, ["Coat"])
})
