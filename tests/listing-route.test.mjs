// The listing-workflow route and the put-live reminder with a fake database and a fake Shopify (audit, 22 Dec 2026).
// Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("next/cache", ["revalidateTag", "unstable_cache"])
stub("@/lib/shopify-sessions", ["getShopifyToken"])
stub("@/lib/gmc-health", ["shopify", "shopifyGql", "feedRoom", "logFeedChange", "feedRoomToday", "isGoogleStore"])
stub("@/lib/product-quotes", ["loadQuotes", "saveQuoteChanges", "quoteBase", "quoteKey", "linkKey", "fetchQuoteSource", "usdRates", "priceFromQuote", "competitorLaunch", "quoteCogsForListings"])
stub("@/lib/usadrop-quote-sheet", ["importSheetQuotes"])
stub("@/lib/deleted-quotes", ["dropDeletedQuotes"])
stub("@/lib/pnl-refresh", ["kickPnl"])
stub("@/lib/product-apply", ["setPrice"])
stub("@/lib/product-settings", ["allPublications", "publishEverywhere"])
stub("@/lib/apply-items", ["fixDraftSizes"])
stub("@/lib/size-chart", ["addSizeChart"])
stub("@/lib/source-sizes", ["sourceSizePlan"])
stub("@/lib/variant-images", ["fetchSourceJson", "linkVariantImages"])
stub("@/lib/upload-schedule", ["loadSchedule"])
stub("@/lib/rule-prices", ["loadRulePrices"])
delete process.env.ANTHROPIC_API_KEY
const route = await load("src/app/api/listing-workflow/route.ts")
const { launchStatus } = await load("src/lib/launch-reminder.ts")

const WF = "Walsh & Farley"
const gid = (n) => `gid://shopify/Product/${n}`
let db, shop, calls, loseAnswer
const job = (id, o = {}) => ({ id, store: WF, source_url: `https://a.com/products/p${id}`, status: "in_shopify", before: { title: `P${id}`, url: "", description: "", productType: "", tags: [], images: [], options: [], variants: [], price: 40 }, after: { title: `P${id}`, description: "d", features: [], fileNames: [] }, price: 49.95, shopify_product_id: String(id), published_at: null, notes: null, error: null, created_at: "2026-12-01T10:00:00.000Z", updated_at: "2026-12-01T10:00:00.000Z", ...o })
const product = (o = {}) => ({ status: "DRAFT", price: 49.95, compare: null, title: "x", createdAt: "2026-12-01T10:00:00Z", ...o })
const first = (p) => (p ? { status: p.status, title: p.title, productType: p.type ?? "Dress", collections: { nodes: p.cols ?? [] }, variants: { nodes: [{ price: String(p.price), compareAtPrice: p.compare }] } } : null)

beforeEach(() => {
  shop = new Map(); calls = { gql: 0, kick: 0, priced: [], typed: [], while: [] }; loseAnswer = false
  Object.assign(app, {
    getServiceClient: () => db, revalidateTag() {}, getShopifyToken: async () => "fake", isGoogleStore: () => true, loadSchedule: async () => [],
    feedRoomToday: async () => ({ [WF]: { hardLeft: 50 } }), feedRoom: async () => ({ ok: true }), logFeedChange: async () => {},
    loadQuotes: async () => [], saveQuoteChanges: async () => {}, quoteBase: () => ({}), quoteKey: (s, u) => `${s}|${u}`, linkKey: (u) => u.replace("https://", ""), quoteCogsForListings: async () => 0,
    fetchQuoteSource: async () => ({ src_price: 40, src_compare_at: null, src_currency: "EUR" }), usdRates: async () => ({ date: "2026-12-22", EUR: 1 }),
    priceFromQuote: (q) => ({ sale: q.sale, compare_at: null, cogs: 15, currency: "EUR", cogs_pct: 30 }), competitorLaunch: () => null, importSheetQuotes: async () => ({ quoted: [], no_stock: [], problems: [], cogs: 0, live: [] }),
    loadRulePrices: async () => ({ rows: [], error: null, quotes: new Map() }), shopify: async (_s, path, o) => { const p = shop.get(gid(o.body.product.id)); calls.typed.push([p.status, o.body.product.product_type]); p.type = o.body.product.product_type; return { product: { product_type: p.type } } },
    kickPnl: async () => { calls.kick++; return "started" }, setPrice: async (_s, pid, _o, price) => { calls.priced.push(pid); calls.while.push(shop.get(gid(pid)).status); shop.get(gid(pid)).price = price },
    allPublications: async () => ({ pubs: [] }), publishEverywhere: async (_s, id) => { shop.get(id).status = "ACTIVE"; return { on: ["Online Store"], missing: [] } },
    fixDraftSizes: async () => ({ ok: true }), addSizeChart: async () => "chart", sourceSizePlan: async () => null, fetchSourceJson: async () => ({}), linkVariantImages: async () => ({}),
    shopifyGql: async (_s, q, v) => { calls.gql++; return v.ids ? { nodes: v.ids.map((i) => first(shop.get(i))) } : { product: first(shop.get(v.id)) } },
  })
  // Shopify as lib/listing-workflow.ts asks it
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/api/season?")) return Response.json({ kinds: [{ terms: ["parasol"], size: 3, status: "evergreen", growth: 0, next: 1 }], categories: [] })
    assert.match(String(url), /myshopify\.com|a\.com/, `unexpected call to ${url}`)
    if (!init?.body) return new Response("gone", { status: 404 })
    const { query, variables: v } = JSON.parse(init.body)
    let data = {}
    if (query.includes("productSet")) {
      const id = gid(1000 + shop.size)
      shop.set(id, product({ title: v.input.title, createdAt: new Date().toISOString() }))
      if (loseAnswer) throw new Error("fetch failed")
      data = { productSet: { product: { id, handle: "h" }, userErrors: [] } }
    } else if (query.includes("nodes(ids")) data = { nodes: v.ids.map((i) => { const p = shop.get(i); return p ? { id: i, status: p.status, tags: [], collections: { nodes: [] }, priceRangeV2: { minVariantPrice: { amount: p.price }, maxVariantPrice: { amount: p.price } } } : null }) }
    else if (query.includes("sortKey: CREATED_AT")) data = { products: { nodes: Array.from(shop, ([id, p]) => ({ id, title: p.title, status: p.status, createdAt: p.createdAt })).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), pageInfo: { hasNextPage: false, endCursor: null } } }
    else if (query.includes("collections(")) data = { collections: { nodes: [] }, product: { collections: { nodes: [] } } }
    else if (query.includes("media(")) data = { product: { media: { nodes: [] } } }
    return Response.json({ data })
  }
})
const req = (body, q = "") => { const r = new Request(`https://dash.test/api/listing-workflow${q}`, body ? { method: "POST", body: JSON.stringify(body) } : {}); r.nextUrl = new URL(r.url); return r }
const patch = (body) => route.PATCH(req(body)).then((r) => r.json())
const row = (id) => db.tables.listing_jobs.find((j) => j.id === id)

test("LAUNCH-1: drafted after it was live keeps its date, and goes live again only with a tick by hand", async () => {
  db = fakeDb({ listing_jobs: [job(1, { status: "published", published_at: "2026-12-10T09:00:00.000Z" }), job(2, { status: "published" }), job(3)] })
  for (const n of [1, 2, 3]) shop.set(gid(n), product())
  await route.GET(req(null, "?sync=1"))
  assert.deepEqual([row(1).status, row(1).published_at], ["in_shopify", "2026-12-10T09:00:00.000Z"])
  assert.equal(row(2).published_at, "2026-12-01T10:00:00.000Z") // not today: it would use one of the day's 10 places
  const r = await patch({ action: "publish_batch", ids: [1, 2, 3], again: [2] })
  assert.deepEqual(r.results.map((x) => x.ok), [false, true, true])
  assert.equal(shop.get(gid(1)).status, "DRAFT")
  assert.match((await patch({ id: 1, action: "publish" })).error, /live before/)
  assert.equal(shop.get(gid(1)).status, "DRAFT")
})

test("LAUNCH-1 + 8: the reminder leaves those out and counts past 1,000 rows; a failed read is an error, not 0", async () => {
  const list = [job(1, { published_at: "2026-12-10T09:00:00.000Z" }), job(2), ...Array.from({ length: 1200 }, (_, i) => job(10 + i, { status: "approved" }))]
  db = fakeDb({ listing_jobs: list })
  const s = (await launchStatus()).find((x) => x.store === WF)
  assert.deepEqual([s.drafts, s.approved], [1, 1200])
  // Places Product Actions keeps for them: at most what can still go live today (owner, 23 Dec 2026)
  assert.equal(s.toGo, 10)
  db = fakeDb({ listing_jobs: [...list.slice(0, 5), ...Array.from({ length: 8 }, (_, i) => job(5000 + i, { status: "published", published_at: new Date().toISOString() }))] })
  assert.equal((await launchStatus()).find((x) => x.store === WF).toGo, 2)
  let n = 0
  db.fail = () => (n++ ? "busy" : null) // the first read works, the others don't
  await assert.rejects(launchStatus())
})

test("LAUNCH-8: a product listed more than 1,000 listings ago isn't listed twice; a failed check adds nothing", async () => {
  db = fakeDb({ listing_jobs: Array.from({ length: 1500 }, (_, i) => job(i + 1)) })
  const r = await route.POST(req({ url: "https://www.a.com/products/p1?variant=2", store: WF })).then((x) => x.json())
  assert.deepEqual([r.id, r.existing, r.after?.title], [1, true, "P1"]) // the whole listing, not only its link
  assert.equal(db.tables.listing_jobs.length, 1500)
  db.fail = (q) => (q.op === "select" ? "busy" : null)
  const bad = await route.POST(req({ url: "https://a.com/products/new", store: WF }))
  assert.equal(bad.status, 500)
  assert.equal(db.tables.listing_jobs.length, 1500)
})

test("LAUNCH-10: Shopify made the draft but its answer got lost: the next try uses it", async () => {
  db = fakeDb({ listing_jobs: [job(1, { status: "approved", shopify_product_id: null, notes: "Use UK words" })], usadrop_prices: [] })
  loseAnswer = true
  assert.ok((await patch({ id: 1, action: "draft" })).error)
  assert.equal(shop.size, 1)
  assert.match(row(1).notes, /^Use UK words \[making/)
  loseAnswer = false
  const r = await patch({ id: 1, action: "draft" })
  assert.equal(shop.size, 1)
  assert.deepEqual([r.status, r.shopify_product_id], ["in_shopify", gid(1000)])
  assert.match(r.notes, /not made twice/)
})

test("LAUNCH-10: another listing's draft with the same title is never taken over", async () => {
  const mark = (min) => { const t = new Date(Date.now() - min * 60_000).toISOString(); return `[making the Shopify draft since ${t}, last try ${t}]` }
  db = fakeDb({ listing_jobs: [job(1, { status: "approved", shopify_product_id: null, notes: mark(60) }), job(2, { shopify_product_id: gid(7) })], usadrop_prices: [] })
  shop.set(gid(7), product({ title: "P1", createdAt: new Date().toISOString() }))
  const r = await patch({ id: 1, action: "draft" })
  assert.equal(r.status, "in_shopify")
  assert.notEqual(r.shopify_product_id, gid(7))
  // no draft found, but the last try was a minute ago: wait
  db.tables.listing_jobs.push(job(3, { status: "approved", shopify_product_id: null, notes: mark(1) }))
  const n = shop.size
  assert.match((await patch({ id: 3, action: "draft" })).error, /try again in 3 minutes/)
  assert.equal(shop.size, n)
})

test("EXTRA LAUNCH-3 + PLATFORM-12: Check all quotes reads in groups of 100 and works out P&L once", async () => {
  const list = Array.from({ length: 1150 }, (_, i) => job(i + 1))
  db = fakeDb({ listing_jobs: list, usadrop_prices: [] })
  for (const j of list) if (j.id !== 5) shop.set(gid(j.id), product())
  app.loadQuotes = async () => list.map((j) => ({ id: `${WF}|${j.source_url}`, status: "quoted", in_stock: true, unit_usd: 15, sale: j.id === 2 ? 54.95 : 49.95 }))
  app.quoteCogsForListings = async () => 3
  app.importSheetQuotes = async () => ({ quoted: [1], no_stock: [], problems: [], cogs: 1, live: [] })
  const r = await patch({ action: "quote_resync", sheet: true })
  assert.equal(r.rows.length, 1150)
  assert.equal(calls.gql, 12)
  assert.equal(calls.kick, 1)
  const st = (id) => r.rows.find((x) => x.id === id)
  assert.deepEqual([st(1).status, st(1).now_price, st(1).title], ["matches the quote", 49.95, "P1"])
  assert.deepEqual([st(2).status, st(2).new_price], ["change", 54.95])
  assert.equal(st(5).status, "not in Shopify any more")
  // one product changed: read by itself, before and after, and P&L isn't started again per product
  calls.gql = 0
  const one = await patch({ action: "quote_resync", apply: [2], only: [2] })
  assert.deepEqual([one.rows.length, one.rows[0].status, one.rows[0].after_price], [1, "changed", 54.95])
  assert.deepEqual([calls.gql, calls.kick, calls.priced], [2, 1, ["2"]])
})

test("EXTRA LAUNCH-3: a group Shopify couldn't read says so on its rows, never a price", async () => {
  db = fakeDb({ listing_jobs: [job(1)] })
  app.loadQuotes = async () => [{ id: `${WF}|${job(1).source_url}`, status: "quoted", in_stock: true, unit_usd: 15, sale: 54.95 }]
  app.shopifyGql = async () => { throw new Error("Shopify 503") }
  const r = await patch({ action: "quote_resync" })
  assert.deepEqual([r.rows[0].error, r.rows[0].now_price, r.rows[0].status], ["Shopify 503", null, ""])
})

test("LAUNCH-3: the quotes not read = the reason on the page, and nothing goes live or changes price", async () => {
  db = fakeDb({ listing_jobs: [job(1)], usadrop_prices: [] })
  shop.set(gid(1), product())
  app.loadQuotes = async () => { throw new Error("USAdrop quotes couldn't be read: busy") }
  for (const body of [{ action: "publish_batch", ids: [1] }, { action: "quote_resync" }, { action: "set_price", id: 1, price: 59 }, { action: "ask_quotes", ids: [1] }]) {
    const r = await route.PATCH(req(body))
    assert.equal(r.status, 500, body.action)
    assert.match((await r.json()).error, /quotes couldn't be read/)
  }
  assert.deepEqual([shop.get(gid(1)).status, row(1).status, calls.priced.length], ["DRAFT", "in_shopify", 0])
  await assert.rejects(launchStatus(), /quotes couldn't be read/) // not in stock isn't known: no count
})

test("COGS-14: quotes in but their cost not saved is said, once", async () => {
  db = fakeDb({ listing_jobs: [job(1)], usadrop_prices: [] })
  shop.set(gid(1), product())
  assert.equal("cogs_error" in (await patch({ action: "quote_resync", sheet: true })), false)
  app.importSheetQuotes = async () => ({ quoted: [], no_stock: [], problems: [], cogs: 0, live: [], cogs_error: "usadrop_prices: busy" })
  app.quoteCogsForListings = async () => { throw new Error("usadrop_prices: busy") }
  const r = await patch({ action: "quote_resync", sheet: true })
  assert.deepEqual([r.ok, r.cogs, r.cogs_error], [true, 0, "usadrop_prices: busy"])
  app.usdRates = async () => { throw new Error("HTTP 503") }
  assert.match((await patch({ action: "quote_resync" })).error, /exchange rates couldn't be read: HTTP 503/)
})

test("10 a day: today's products not counted = nothing goes live, with the reason; counted = the day's room is used", async () => {
  const today = (n) => Array.from({ length: n }, (_, i) => job(100 + i, { status: "published", published_at: new Date().toISOString() }))
  const busy = (q) => (q.op === "select" && q.table === "listing_jobs" && q.cols === "id" && !q.one ? "busy" : null)
  db = fakeDb({ listing_jobs: [job(1), job(2), ...today(10)] }, busy)
  for (const n of [1, 2]) shop.set(gid(n), product())
  assert.match((await patch({ action: "publish_batch", ids: [1, 2] })).error, /couldn't be counted \(busy\), so nothing went live/)
  assert.match((await patch({ id: 1, action: "publish" })).error, /couldn't be counted \(busy\), so nothing went live/)
  assert.deepEqual([1, 2].map((n) => [shop.get(gid(n)).status, row(n).status]), [["DRAFT", "in_shopify"], ["DRAFT", "in_shopify"]])
  db.fail = null
  db.tables.listing_jobs = [job(1), job(2), ...today(9)]
  assert.deepEqual((await patch({ action: "publish_batch", ids: [1, 2] })).results.map((x) => [x.id, x.ok]).sort(), [[1, true], [2, false]])
  assert.match((await patch({ id: 2, action: "publish" })).error, /Already 10 published today/)
})

test("Check all quotes: new products that couldn't be put on Ready for Quotation are said", async () => {
  db = fakeDb({ listing_jobs: [job(1)], usadrop_prices: [] })
  shop.set(gid(1), product())
  const good = await patch({ action: "quote_resync", sheet: true })
  assert.deepEqual([good.asked, "asked_error" in good], [1, false])
  app.saveQuoteChanges = async () => { throw new Error("quotes not saved: busy") }
  const r = await patch({ action: "quote_resync", sheet: true })
  assert.deepEqual([r.ok, r.asked, r.asked_error, r.rows.length], [true, 0, "quotes not saved: busy", 1])
})

test("LAUNCH-10: Shopify too busy or saying no = not made, so the next try goes straight away; a Shopify fault still waits", async () => {
  const good = globalThis.fetch
  const answer = (res) => { globalThis.fetch = async (url, init) => (init?.body?.includes("productSet") ? res() : good(url, init)) }
  const refusals = [() => Response.json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] }), () => Response.json({ errors: "Exceeded 2 calls per second" }, { status: 429 })]
  for (const refused of refusals) {
    db = fakeDb({ listing_jobs: [job(1, { status: "approved", shopify_product_id: null, notes: "Use UK words" })], usadrop_prices: [] })
    shop.clear()
    answer(refused)
    assert.match((await patch({ id: 1, action: "draft" })).error, /Shopify (200|429)/)
    assert.equal(row(1).notes, "Use UK words")
    globalThis.fetch = good
    assert.equal((await patch({ id: 1, action: "draft" })).status, "in_shopify")
    assert.equal(shop.size, 1)
  }
  db = fakeDb({ listing_jobs: [job(1, { status: "approved", shopify_product_id: null })], usadrop_prices: [] })
  shop.clear()
  answer(() => new Response("{}", { status: 502 }))
  assert.match((await patch({ id: 1, action: "draft" })).error, /Shopify 502/)
  globalThis.fetch = good
  assert.match((await patch({ id: 1, action: "draft" })).error, /try again in 3 minutes/)
})

test("Delete on Product Launch: a deleted draft is not answered as an error; a live or half-done one is (22 Dec 2026)", async () => {
  // The owner saw "Not deleted: Deleted on Product Launch: archived in Shopify…" for a product that was deleted
  db = fakeDb({ listing_jobs: [job(1), job(2), job(3), job(4, { error: "Put live failed yesterday" })] })
  for (const n of [1, 2, 3, 4]) shop.set(gid(n), product({ status: n === 2 ? "ACTIVE" : "DRAFT" }))
  let stuck = null
  app.shopifyGql = async (_s, q, v) => {
    if (!q.includes("productUpdate")) return { product: { ...shop.get(v.id), descriptionHtml: "" } }
    const { id, ...change } = v.product
    if (id !== stuck) Object.assign(shop.get(id), change)
    return { productUpdate: { userErrors: [] } }
  }
  const gone = await patch({ action: "remove_draft", id: 1 })
  assert.deepEqual([gone.error, gone.status, shop.get(gid(1)).status, row(1).status], [null, "rejected", "ARCHIVED", "rejected"])
  assert.match(row(1).error, /Deleted on Product Launch: archived in Shopify/) // the reason stays on the Rejected tab
  assert.match((await patch({ action: "remove_draft", id: 1 })).error, /Not a Shopify draft/)
  assert.match((await patch({ action: "remove_draft", id: 2 })).error, /active in Shopify, not a draft/)
  assert.deepEqual([shop.get(gid(2)).status, row(2).status], ["ACTIVE", "in_shopify"])
  stuck = gid(3)
  assert.match((await patch({ action: "remove_draft", id: 3 })).error, /still draft/)
  assert.equal(row(3).status, "in_shopify")
  // The pencil: saved is saved, also when an older problem is still noted on the product
  const saved = await patch({ action: "edit_draft", id: 4, after: { title: "Wool Coat for Women", description: "A warm coat.", features: ["Warm"] } })
  assert.deepEqual([saved.error, saved.after?.title], [null, "Wool Coat for Women"])
})

// ---- Deleted products and Ready for Quotation (owner, 22 Dec 2026); the clean-up itself: tests/deleted-quotes.test.mjs
test("drop_quotes: one call after a delete, with what was taken off; a failed read is an error", async () => {
  db = fakeDb({ listing_jobs: [] })
  app.dropDeletedQuotes = async () => ({ removed: ["x"], hidden: 1, sheet: { removed: 1, moved: 0, answered: [] } })
  const r = await patch({ action: "drop_quotes" })
  assert.deepEqual([r.ok, r.removed.length, r.hidden, r.sheet.removed], [true, 1, 1, 1])
  app.dropDeletedQuotes = async () => { throw new Error("busy") }
  assert.equal((await patch({ action: "drop_quotes" })).error, "busy")
})

test("a reopened listing gets its quote asked again; one USAdrop answered before counts again", async () => {
  db = fakeDb({ listing_jobs: [job(1, { status: "rejected" }), job(2, { status: "rejected" })] })
  const saved = []
  app.loadQuotes = async () => [{ id: `${WF}|https://a.com/products/p2`, store: WF, status: "quoted", unit_usd: 12, deleted_at: "2026-12-22T10:00:00Z" }]
  app.saveQuoteChanges = async (_b, items) => { saved.push(structuredClone(items)) }
  assert.equal((await patch({ id: 1, action: "reopen" })).status, "review")
  assert.deepEqual(saved[0].map((q) => q.status), ["quoted", "waiting"])
  await patch({ id: 2, action: "reopen" })
  assert.deepEqual(saved[1], [{ id: `${WF}|https://a.com/products/p2`, store: WF, status: "quoted", unit_usd: 12 }])
})

// Owner, 24 Dec 2026: "if we have usadrop quote we always need to reprice the product before putting it live"
const q = (n, o = {}) => ({ id: `${WF}|${job(n).source_url}`, store: WF, status: "quoted", in_stock: true, unit_usd: 15, sale: 54.95, ...o })
test("Put live sets USAdrop's price first, while it is still a draft; a right price and no quote are left alone", async () => {
  db = fakeDb({ listing_jobs: [job(1), job(2), job(3), job(4, { published_at: "2026-12-10T09:00:00.000Z" }), job(5, { published_at: "2026-12-10T09:00:00.000Z" })] })
  app.priceFromQuote = (x) => ({ sale: x.sale, compare_at: null, cogs: 16.5, currency: "EUR", cogs_pct: 30 })
  app.loadQuotes = async () => [q(1), q(2), q(4), q(3, { status: "waiting", unit_usd: null })]
  app.loadRulePrices = async () => ({ rows: [{ store: WF, product_id: "5", price_usd: 15 }], error: null, quotes: new Map() }) // 5: only a billed price
  for (const [n, price] of [[1, 39.95], [2, 54.95], [3, 39.95], [4, 39.95], [5, 29.95]]) shop.set(gid(n), product({ price }))
  const r = (await patch({ action: "publish_batch", ids: [1, 2, 3, 4, 5], again: [4, 5] })).results.sort((a, b) => a.id - b.id)
  assert.deepEqual(r.map((x) => x.ok), [true, true, true, true, true])
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => [shop.get(gid(n)).status, shop.get(gid(n)).price]), [["ACTIVE", 54.95], ["ACTIVE", 54.95], ["ACTIVE", 39.95], ["ACTIVE", 54.95], ["ACTIVE", 49.95]])
  assert.deepEqual([calls.priced.sort(), calls.while], [["1", "4", "5"], ["DRAFT", "DRAFT", "DRAFT"]])
  assert.match(r[0].fixed, /price 39\.95 → 54\.95 \(30% COGS, USAdrop \$15\.00\)/)
  assert.deepEqual([r[0].expected, row(1).price, r[1].fixed, r[2].before_quote, r[4].before_quote], [54.95, 54.95, undefined, true, false])
})

test("Put live, one product: the same", async () => {
  db = fakeDb({ listing_jobs: [job(1, { shopify_product_id: gid(1) })] })
  app.priceFromQuote = (x) => ({ sale: x.sale, compare_at: null, cogs: 16.5, currency: "EUR", cogs_pct: 30 })
  app.loadQuotes = async () => [q(1)]
  shop.set(gid(1), product({ price: 39.95 }))
  const r = await patch({ id: 1, action: "publish" })
  assert.deepEqual([calls.priced, calls.while, r.price, r.status, shop.get(gid(1)).status], [["1"], ["DRAFT"], 54.95, "published", "ACTIVE"], r.error)
})

test("Price, cost or rates not readable = it stays a draft, never at a guess", async () => {
  const go = async (change) => {
    db = fakeDb({ listing_jobs: [job(1, { published_at: "2026-12-10T09:00:00.000Z" })] })
    shop.set(gid(1), product({ price: 39.95 }))
    app.loadQuotes = async () => [q(1)]
    change()
    const r = (await patch({ action: "publish_batch", ids: [1], again: [1] })).results[0]
    assert.deepEqual([r.ok, shop.get(gid(1)).status, calls.priced.length], [false, "DRAFT", 0])
    return r.error
  }
  assert.match(await go(() => { app.usdRates = async () => { throw new Error("503") } }), /Exchange rates/)
  app.usdRates = async () => ({ date: "2026-12-22", EUR: 1 })
  assert.match(await go(() => { app.loadQuotes = async () => []; app.loadRulePrices = async () => ({ rows: [], error: "busy", quotes: new Map() }) }), /USAdrop's price couldn't be read \(busy\)/)
  assert.match(await go(() => { shop.get(gid(1)).price = "x" }), /price couldn't be read from Shopify/)
  assert.match(await go(() => { app.setPrice = async () => { throw new Error("Only partly changed") } }), /Not put live: Only partly changed/)
})

test("A copied product type is put right before it goes live, never on a live product or under a type collection", async () => {
  db = fakeDb({ listing_jobs: [job(1), job(2), job(3)] })
  const t = "Women's Wool Blend Belted Trench Coat"
  shop.set(gid(1), product({ title: t, type: "Home" }))
  shop.set(gid(2), product({ title: t, type: "Home", cols: [{ ruleSet: { rules: [{ column: "TYPE" }] } }] }))
  shop.set(gid(3), product({ title: t, type: "Coat" }))
  const r = (await patch({ action: "publish_batch", ids: [1, 2, 3] })).results
  assert.ok(r.every((x) => x.ok))
  assert.deepEqual(calls.typed, [["DRAFT", "Coat"]])
  assert.match(r.find((x) => x.id === 1).fixed, /product type Coat/)
})

test("Check all quotes leaves a product alone that was live and is a draft now", async () => {
  db = fakeDb({ listing_jobs: [job(1), job(2, { published_at: "2026-12-10T09:00:00.000Z" }), job(3, { notes: "Back to draft in Shopify." })], usadrop_prices: [] })
  for (const n of [1, 2, 3]) shop.set(gid(n), product({ price: 39.95 }))
  app.loadQuotes = async () => [q(1), q(2), q(3)]
  const r = await patch({ action: "quote_resync", apply: [1, 2, 3], only: [1, 2, 3] })
  assert.deepEqual([r.rows.map((x) => x.id), calls.priced], [[1], ["1"]])
})

// Owner, 26 Dec 2026: "make this work with our product launch so we know what it might cost cog"
test("LAUNCH-COST: only a product without a quote has an estimate; its price and status stay as they are", async () => {
  const coat = { after: { title: "Women's Wool Coat", description: "d", features: [], fileNames: [] } }
  db = fakeDb({
    listing_jobs: [job(1, coat), job(2, coat), job(3, coat)],
    sync_status: [{ key: "launch-costs", result: { found: { "a.com/products/p1": { type: "coat", cny: 65, mid: 70, n: 2, offer: "111", on: "2026-12-26T09:00:00.000Z" } } } }],
  })
  for (const n of [1, 2, 3]) shop.set(gid(n), product())
  app.usdRates = async () => ({ date: "2026-12-22", EUR: 0.9, all: { EUR: 0.9, CNY: 7 } })
  app.loadQuotes = async () => [{ id: `${WF}|https://a.com/products/p2`, status: "quoted", in_stock: true, sale: 49.95 }]
  const before = structuredClone(db.tables.listing_jobs)
  const r = await route.GET(req(null, "?sync=1")).then((x) => x.json())
  const est = (id) => r.jobs.find((j) => j.id === id).cost_est
  assert.deepEqual([est(1).cogs, est(1).rough, est(1).link.offer], [37.29, false, "111"])
  assert.equal(est(2), undefined)
  assert.equal(est(3).rough, true)
  assert.deepEqual([est(1).from, est(3).from], [undefined, undefined]) // p2's own quote says nothing about p1 and p3
  assert.equal(r.cost_error, null)
  assert.deepEqual(db.tables.listing_jobs, before)
  assert.deepEqual(calls.priced, [])
})

// Owner, 28 Dec 2026: "take it into account for estimating cogs"
test("LAUNCH-COST: USAdrop's price for the same link in another store is used before 1688, only on that product", async () => {
  const coat = { after: { title: "Women's Wool Coat", description: "d", features: [], fileNames: [] } }
  db = fakeDb({
    listing_jobs: [job(1, coat), job(2, coat)],
    sync_status: [{ key: "launch-costs", result: { found: { "a.com/products/p1": { type: "coat", cny: 65, mid: 70, n: 2, offer: "111", on: "2026-12-26T09:00:00.000Z" } } } }],
  })
  for (const n of [1, 2]) shop.set(gid(n), product())
  app.usdRates = async () => ({ date: "2026-12-22", EUR: 0.9, all: { EUR: 0.9, CNY: 7 } })
  app.loadQuotes = async () => [
    { id: `${WF}|https://a.com/products/p1`, store: WF, status: "waiting" },
    { id: "Susan & Allen|https://a.com/products/p1", store: "Susan & Allen", status: "quoted", in_stock: true, unit_usd: 34.31 },
  ]
  const r = await route.GET(req(null, "?sync=1")).then((x) => x.json())
  const est = (id) => r.jobs.find((j) => j.id === id).cost_est
  assert.deepEqual([est(1).usd, est(1).from, est(1).rough], [41.43, [{ country: "US", usd: 34.31 }], false])
  assert.deepEqual([est(2).from, est(2).rough], [undefined, true])
  assert.deepEqual([calls.priced, r.jobs.find((j) => j.id === 1).quote.sale], [[], null]) // no price changed, and it isn't shown as a quote
})

test("LAUNCH-COST: only new drafts that were never launched get the estimate from another store's price", async () => {
  const coat = { after: { title: "Women's Wool Coat", description: "d", features: [], fileNames: [] } }
  db = fakeDb({
    listing_jobs: [job(1, coat), job(2, { ...coat, published_at: "2026-12-10T09:00:00.000Z" }), job(3, { ...coat, notes: "Back to draft in Shopify." }), job(4, { ...coat, status: "published", published_at: "2026-12-27T09:00:00.000Z" }), job(5, { ...coat, status: "approved", shopify_product_id: null })],
    sync_status: [],
  })
  for (const n of [1, 2, 3]) shop.set(gid(n), product())
  shop.set(gid(4), product({ status: "ACTIVE" }))
  app.usdRates = async () => ({ date: "2026-12-22", EUR: 0.9, all: { EUR: 0.9, CNY: 7 } })
  app.loadQuotes = async () => [1, 2, 3, 4, 5].map((n) => ({ id: `Susan & Allen|https://a.com/products/p${n}`, store: "Susan & Allen", status: "quoted", in_stock: true, unit_usd: 34.31 }))
  const r = await route.GET(req(null, "?sync=1")).then((x) => x.json())
  const est = (id) => r.jobs.find((j) => j.id === id).cost_est
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => !!est(n)?.from), [true, false, false, false, false])
  assert.deepEqual([est(4), r.jobs.find((j) => j.id === 4).status], [undefined, "published"]) // a live product has no estimate at all
  assert.deepEqual(calls.priced, [])
})

test("Approve checks the season on our own title: no draft, still to check; Approve anyway makes it (owner, 30 Dec 2026)", async () => {
  const kinds = [{ terms: ["maxi skirt"], size: 5, status: "off_season", growth: -0.35, next: 0.7 }]
  const shopify = globalThis.fetch
  let asked = [], season = () => Response.json({ kinds, categories: [] })
  globalThis.fetch = async (url, init) => { if (!String(url).includes("/api/season")) return shopify(url, init); asked.push([new URL(url).search, init.headers.cookie]); return season() }
  const listing = (id, title, status = "review") => { const j = job(id, { status, shopify_product_id: null, price: 49.95 }); return { ...j, before: { ...j.before, images: ["https://a.com/1.jpg"] }, after: { title, description: "A long skirt with a matching top.", features: [], fileNames: [] } } }
  const approve = async (id, o = {}) => { const r = req({ id, action: "approve", ...o }); r.headers.set("cookie", "s=1"); const x = await route.PATCH(r); return [x.status, await x.json()] }
  const held = "Women's Floral Mesh Two Piece Set – Off Shoulder Top Maxi Skirt"
  db = fakeDb({ listing_jobs: [listing(1, held), listing(2, "Women's Wool Coat"), listing(3, held), listing(4, held, "approved"), listing(5, "Floral Mesh Two Piece Set")] })
  const [status, j] = await approve(1)
  assert.deepEqual([status, j.season_hold, row(1).status, shop.size], [409, true, "review", 0])
  assert.match(j.error, /^Season over: Searches for "maxi skirt" next month: -35%/)
  assert.deepEqual(asked, [["?country=IE&view=categories", "s=1"]])
  assert.match((await approve(5))[1].error, /^Season not checked/)
  assert.equal((await approve(2))[1].status, "in_shopify")
  asked = []
  assert.equal((await approve(1, { season_ok: true }))[1].status, "in_shopify")
  assert.equal((await approve(4))[1].status, "in_shopify") // approved before: not asked again
  assert.deepEqual(asked, [])
  // Not read: asked 3 times, then no draft; a coat too, although nothing says it is out of season
  db.tables.listing_jobs.push(listing(6, "Women's Wool Coat"), listing(7, "Women's Wool Coat"))
  season = () => new Response("busy", { status: 500 })
  const [s6, j6] = await approve(6)
  assert.deepEqual([s6, j6.season_unread, row(6).status, asked.length], [409, true, "review", 3])
  // Read at the second try = fine
  let n = 0
  season = () => (++n < 2 ? new Response("busy", { status: 500 }) : Response.json({ kinds, categories: [] }))
  assert.equal((await approve(6))[1].status, "in_shopify")
  // Loaded, but nothing uploaded for this market
  season = () => Response.json({ kinds: [], categories: [] })
  assert.match((await approve(7))[1].error, /^Season not checked: there is no season data for this market/)
})
