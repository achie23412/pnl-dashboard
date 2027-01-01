// Every wrong price on Ready for Quotation goes to Product Actions by itself (owner, 23 Dec 2026): the price rules use
// USAdrop's quote, also when they billed another price first, and drafts get their own item. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json, DOMAIN } from "./_fake-world.mjs"

testEnv()
const WF = "Walsh & Farley", CC = "Carter & Collins", SA = "Susan & Allen"
const { quoteCosts } = await load("lib/rule-prices.ts")
const { fixPlace } = await load("lib/price-now.ts")
const { draftPriceAlerts, planToday, alertState, onePerProduct, actionOf, batchNeeded, priceAlerts } = await load("lib/product-alerts.ts")
const { draftPriceFixes } = await load("lib/draft-prices.ts")
const { applyOne } = await load("lib/apply-items.ts")
const { clearUsadropPrices } = await load("lib/usadrop-prices.ts")
const route = await load("app/api/price-suggestions/route.ts")

const url = (n) => `https://shop.example.com/products/${n}`
const quote = (store, n, usd, o = {}) => ({ id: `${store}|${url(n)}`, store, source_url: url(n), title: n, image: null, variants: [], added_at: "2026-12-20T10:00:00Z", status: "quoted", in_stock: true, unit_usd: usd, supplier_note: "", quoted_at: "2026-12-22T10:00:00Z", ...o })
const job = (id, store, n, o = {}) => ({ id, store, source_url: url(n), status: "published", shopify_product_id: `gid://shopify/Product/${id}`, published_at: null, title: `Test ${n}`, first_title: null, ...o })
const saved = (store, id, usd, by, title = `Test ${id}`) => ({ store, product_id: String(id), title, price_usd: usd, updated_at: "2026-12-19T10:00:00Z", updated_by: by })
const RATES = { USD: 1.0, GBP: 0.8, AUD: 1.6, EUR: 1.0 }
const world = ({ quotes = [], jobs = [], prices = [], live = {}, products = [], more = {}, fail, patch } = {}) => {
  globalThis.__cache?.clear()
  clearUsadropPrices()
  return fakeWorld({
    tables: { sync_status: [{ key: "product-quotations", ran_at: "x", result: { items: quotes } }], listing_jobs: jobs, usadrop_prices: prices, ...more },
    fail,
    hosts: {
      "frankfurter.dev": () => json({ date: "2026-12-23", rates: RATES }),
      "myshopify.com": (u, body) => {
        const store = Object.keys(DOMAIN).find((s) => u.hostname.startsWith(DOMAIN[s]))
        const mine = live[store] || []
        if (body?.variables?.ids) return json({ data: { nodes: body.variables.ids.map((i) => { const p = mine.find((x) => String(x.id) === i.split("/").pop()); return p ? { status: p.status || "ACTIVE", variants: { nodes: [{ price: String(p.price), compareAtPrice: null }] }, priceRangeV2: { minVariantPrice: { amount: String(p.price) }, maxVariantPrice: { amount: String(p.max || p.price) } } } : null }) } })
        return json({ products: mine.map((p) => ({ id: p.id, title: p.title, status: "active", variants: [{ price: String(p.price), compare_at_price: null }] })) })
      },
      "dash.test": (u, body, init) => (u.pathname === "/api/product-catalog" ? json({ products, stores: [], period: {}, incomplete_sales: [], errors: [] }) : patch ? json(patch(body, init)) : json({}, 404)),
    },
  })
}
const advice = async () => (await route.GET({ nextUrl: new URL("http://dash.test/api/price-suggestions"), cookies: { get: () => undefined } })).json()
const sold = (store, id, title, cogs, units, price) => ({ product_name: title, store, cogs_usd: cogs, cogs_source: "usadrop", retail_price: "", cog_pct: "", category: "", units_sold: units, sales_revenue: units * price, ad_spend: 5, roas: 4, be_roas: 1.6, product_ids: [String(id)] })

test("the quote wins over a billed or agreed price, never over a price that came from a quote", () => {
  const jobs = [job(1, WF, "a"), job(2, WF, "b"), job(3, WF, "c"), job(4, WF, "d"), job(5, WF, "e"), job(6, WF, "f"), job(7, WF, "g", { status: "rejected" }), job(8, WF, "h")]
  const quotes = [quote(WF, "a", 39.2), quote(WF, "b", 10), quote(WF, "c", 10), quote(WF, "d", 10, { in_stock: false }), quote(WF, "e", 10, { deleted_at: "2026-12-22" }), quote(WF, "f", null, { status: "waiting" }), quote(WF, "g", 10), quote(WF, "h", 12)]
  const rows = [saved(WF, 1, 31.55, "invoice"), saved(WF, 2, 10, "invoice"), saved(WF, 3, 9, "quote-list"), saved(WF, 4, 9, "invoice"), saved(WF, 5, 9, "invoice"), saved(WF, 6, 9, "invoice"), saved(WF, 7, 9, "invoice")]
  const m = quoteCosts(quotes, jobs, rows)
  assert.deepEqual(Array.from(m.keys()), [`${WF}|1`, `${WF}|8`]) // 8 has no saved price at all yet
  assert.deepEqual([m.get(`${WF}|1`).usd, m.get(`${WF}|1`).before, m.get(`${WF}|1`).by], [39.2, 31.55, "invoice"])
})

const fleece = { quotes: [quote(WF, "fleece", 39.2)], jobs: [job(1, WF, "fleece")], prices: [saved(WF, 1, 31.55, "invoice", "Men's Fleece Jacket")], live: { [WF]: [{ id: 1, title: "Men's Fleece Jacket", price: 99.95 }] } }
test("billed under the quote: the product shows in Product Actions with the quote price, and says where the cost is from", async () => {
  // $31.55 of 99.95 = 31.6% (nothing wrong), $39.20 = 39.2% (too low)
  world({ ...fleece, products: [sold(WF, 1, "Men's Fleece Jacket", 31.55, 3, 99.95)] })
  const s = (await advice()).suggestions
  assert.equal(s.length, 1)
  assert.deepEqual([s[0].rule_id, s[0].current_price, s[0].target_price, s[0].metrics.cogs_usd], ["cogs_target", 99.95, 129.95, 39.2])
  assert.match(s[0].reason, /Cost = USAdrop's quote of 22 Dec: \$39\.20 \(billed before: \$31\.55\)/)
  // No sales: one change, also after it got a new title
  world({ ...fleece, live: { [WF]: [{ id: 1, title: "Another Title", price: 99.95 }] } })
  const n = (await advice()).suggestions
  assert.deepEqual(n.map((x) => [x.rule_id, x.product_name, x.suggested_price, x.target_price]), [["no_sales", "Another Title", 129.95, null]])
})

test("the quotes can't be read: no advice, never one on the billed price", async () => {
  world({ ...fleece, products: [sold(WF, 1, "Men's Fleece Jacket", 31.55, 3, 79.95)], fail: (t) => (t === "listing_jobs" ? "timeout" : null) })
  const r = await advice()
  assert.deepEqual(r.suggestions, [])
  assert.ok(r.not_ready.includes(WF))
})

test("a running Price Ladder goes to the quote price", async () => {
  const { syncGoogleLadders } = await load("lib/google-ladder.ts")
  const row = { id: 1, store: SA, product_name: "Test Blouse", steps: [29.95, 34.95, 39.95], current_step: 1, status: "active", target_price: 39.95 }
  const at = async (prices, quotes) => {
    world({ quotes, jobs: [job(1, SA, "blouse")], prices, more: { price_ladders: [structuredClone(row)], competitor_price_targets: [], feed_changes: [], feed_snapshot: [{ store: SA, product_id: "1", title: "Test Blouse" }] } })
    const l = structuredClone(row)
    const notes = await syncGoogleLadders([l], new Map([[SA, new Map([["test blouse", { price: 34.95, compareAt: null, id: "1", title: "Test Blouse" }]])]]))
    return [l.target_price, l.steps, notes.get(1)?.hold]
  }
  const billed = [saved(SA, 1, 11.8, "invoice", "Test Blouse")]
  assert.deepEqual(await at(billed, []), [39.95, [29.95, 34.95, 39.95], undefined])
  assert.deepEqual(await at(billed, [quote(SA, "blouse", 13.4)]), [44.95, [29.95, 34.95, 39.95, 44.95], undefined])
})

const drafts = {
  quotes: [quote(CC, "zip", 13.6), quote(CC, "ok", 20), quote(CC, "live", 13.6), quote(SA, "rain", 33.3), quote(CC, "sizes", 20)],
  jobs: [job(1, CC, "zip", { status: "in_shopify" }), job(2, CC, "ok", { status: "in_shopify" }), job(3, CC, "live"), job(4, SA, "rain", { status: "in_shopify", published_at: "2026-12-19T12:00:00Z" }), job(5, CC, "sizes", { status: "in_shopify" })],
  live: { [CC]: [{ id: 1, price: 64.95, status: "DRAFT" }, { id: 2, price: 54.95, status: "DRAFT" }, { id: 3, price: 64.95 }, { id: 5, price: 54.95, max: 59.95, status: "DRAFT" }], [SA]: [{ id: 4, price: 74.95, status: "DRAFT" }] },
}
test("drafts with a wrong price are listed with the quote price; right ones and live ones are not", async () => {
  world(drafts)
  const { items, errors } = await draftPriceFixes()
  assert.deepEqual(errors, [])
  assert.deepEqual(items.map((i) => [i.product_id, i.now, i.price, i.label, i.was_live]), [["1", 64.95, 34.95, "too high", false], ["5", 54.95, 54.95, "sizes differ", false]])
})

test("a draft's price is an item to approve that takes nothing of the 15% and stays open until its price is right", async () => {
  world(drafts)
  const list = draftPriceAlerts((await draftPriceFixes()).items, (s) => (s === CC ? "£" : "$"))
  assert.deepEqual(list.map((a) => a.issue), ["Draft price £64.95 → £34.95", "Draft price £54.95 – £59.95 → £54.95"])
  assert.ok(list.every((a) => a.label === a.issue)) // old and new price on the row itself
  assert.match(list[0].fix, /by itself within the hour/)
  assert.ok(list.every((a) => actionOf(a) === "draft_price" && batchNeeded(a)))
  // A full room: the price of a live product waits, the draft doesn't, and it takes no place
  const raise = priceAlerts([{ product_name: "Live one", store: CC, product_ids: ["9"], current_price: 50, suggested_price: 54.95, change_pct: 9.9, rule: "r", rule_id: "no_sales", reason: "", priority: "high", cooldown_until: null, metrics: { roas: 0, be_roas: null, units_sold: 0, ad_spend: 0, margin_pct: 50 } }], () => "£")
  const plan = (left) => planToday([list[0], ...raise], { [CC]: { left, draftsLeft: 0, limit: 15, used: 15 - left, pct: 15 } })
  assert.deepEqual([plan(0).get(list[0].id), plan(0).get(raise[0].id), plan(1).get(raise[0].id)], ["today", "tomorrow", "today"])
  // Being a draft doesn't close it; the owner's own Done does
  const facts = { [`${CC}|1`]: { status: "draft", since: "2026-12-23" } }
  assert.equal(alertState(list[0], new Set(), facts).state, "open")
  // A copy goes live when its price is right
  const back = { ...list[0], id: `dup-live|${CC}|1`, apply: { kind: "republish", dup_live: true } }
  assert.deepEqual(onePerProduct([back, list[0]]).keep.map((a) => a.id), [list[0].id])
  // Being a draft doesn't close it either: it's done once the copy is live
  const copy = (status) => alertState(back, new Set(), { [`${CC}|1`]: { status, since: null } }).state
  assert.deepEqual([actionOf(back), copy("draft"), copy("active")], ["republish", "open", "done"])
})

test("Approve and apply on a draft: looked at first, then changed through Check all quotes", async () => {
  const item = { id: "draft-price|x|1", store: CC, product: "Test zip", product_ids: ["1"], kind: "draft_price", job_id: 1, old_price: 64.95, new_price: 34.95 }
  const go = async (...answers) => {
    const asked = []
    world({ patch: (body, init) => { asked.push([init.method, body.action, body.only, body.apply]); return { ok: true, rows: [answers.shift()].filter(Boolean) } } })
    return { r: await applyOne({ origin: "http://dash.test", auth: {} }, item), asked }
  }
  const look = { id: 1, live: false, new_price: 34.95, status: "change" }
  const done = await go(look, { ...look, status: "changed", done: "set to 34.95, no compare-at (read back from Shopify)" })
  assert.deepEqual(done.asked, [["PATCH", "quote_resync", [1], undefined], ["PATCH", "quote_resync", [1], [1]]])
  assert.deepEqual([done.r.ok, done.r.msg], [true, "Draft price set to 34.95, no compare-at (read back from Shopify)"])
  // Not what was approved, live by now, gone: nothing is changed
  for (const [answer, why] of [[{ ...look, new_price: 39.95 }, /the quote gives 39\.95 now, not 34\.95/], [{ ...look, live: true }, /isn't a draft/], [undefined, /isn't a draft/], [{ ...look, status: "active: not changed here (only drafts)" }, /only drafts/], [{ ...look, error: "Shopify 429" }, /Shopify 429/]]) {
    const x = await go(answer)
    assert.equal(x.asked.length, 1)
    assert.equal(x.r.ok, false)
    assert.match(x.r.msg, why)
  }
  assert.equal((await go({ ...look, status: "matches the quote" })).r.ok, true) // done already
  const broke = await go(look, { ...look, error: "Read-back: 64.95" })
  assert.deepEqual([broke.r.ok, broke.r.msg], [false, "Read-back: 64.95"])
})

test("Ready for Quotation says where a wrong price is fixed", () => {
  const p = { store: WF, product_id: "1", title: "Men's Fleece Jacket", status: "live", draft: false }
  const now = Date.parse("2026-12-23T22:00:00Z")
  const s = (o = {}) => ({ store: WF, product_name: "Old name", product_ids: ["1"], change_pct: 5, cooldown_until: null, metrics: { units_sold: 3, margin_pct: 50, be_roas: 1.6, roas: 4 }, ...o })
  const at = (advice, x = {}) => fixPlace({ ...p, ...x }, advice, now)?.label
  assert.equal(at({ suggestions: [s()], on_ladder: [] }), "In Product Actions")
  assert.equal(at({ suggestions: [s({ cooldown_until: "2026-12-29T11:39:00Z" })], on_ladder: [] }), "Product Actions from 29 Dec")
  assert.equal(at({ suggestions: [], on_ladder: [{ store: WF, name: "x", ids: ["1"] }] }), "On its Price Ladder")
  assert.equal(at({ suggestions: [], on_ladder: [] }), "Not in Product Actions")
  assert.equal(at({ suggestions: [], on_ladder: [], not_ready: [WF] }), undefined)
  assert.equal(at(null), undefined) // not read yet: nothing said
  assert.equal(at(null, { status: "draft", draft: true }), "Set by itself")
  assert.equal(at(null, { status: "draft", draft: true, was_live: true }), "Set when it goes live")
  assert.equal(at(null, { status: "draft" }), undefined)
})
