// Product Launch and Product Importer open with the saved list; Shopify is asked behind it (owner, 2 Jan 2027: "go fix
// all"). The list has no long texts, and an opened listing is read whole. The real route, with a fake database and a fake
// Shopify. Run: npm test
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
app.unstable_cache = (f) => f
const route = await load("src/app/api/listing-workflow/route.ts")
const { shortListing, googleCheck, cutText } = await load("src/lib/listing-short.ts")
const ideas = await load("src/app/api/opportunities/route.ts")

const WF = "Walsh & Farley", gid = (n) => `gid://shopify/Product/${n}`
const LONG = "A warm coat for cold days. ".repeat(40)
const before = (id) => ({ title: `Source ${id}`, url: `https://a.com/products/p${id}`, description: `SOURCE ${LONG}`, bodyHtml: `<p>${LONG}</p>`, productType: "Coat", vendor: "V", tags: ["wool"], images: [`https://a.com/${id}-1.jpg`, `https://a.com/${id}-2.jpg`], options: [{ name: "Size", values: ["S", "M"] }], variants: [{ title: "S", price: "40", sku: "A", options: ["S"] }, { title: "M", price: "40", sku: "B", options: ["M"] }], price: 40, currency: "USD", srcPrice: 40, compareAt: 80 })
const after = (id, o = {}) => ({ title: `Coat ${id}`, description: `OURS ${LONG}`, features: ["Warm", "Soft", "Long"], fileNames: ["coat-1.jpg"], ...o })
const old = "2026-12-01T09:00:00.000Z"
const job = (id, status, o = {}) => ({ id, store: WF, source_url: `https://a.com/products/p${id}`, status, before: before(id), after: after(id), price: 49.95, shopify_product_id: ["in_shopify", "published"].includes(status) ? gid(id) : null, shopify_admin_url: null, published_at: null, notes: null, error: null, gmc: [], created_at: old, updated_at: old, ...o })
let db, shop, asked
beforeEach(() => {
  shop = new Map(); asked = 0
  Object.assign(app, {
    getServiceClient: () => db, revalidateTag() {}, unstable_cache: (f) => f, getShopifyToken: async () => "fake", isGoogleStore: () => true, loadSchedule: async () => [], loadQuotes: async () => [],
    quoteKey: (s, u) => `${s}|${u}`, linkKey: (u) => u, usdRates: async () => ({ date: "x", EUR: 1 }), competitorLaunch: () => null,
  })
  globalThis.fetch = async (_u, init) => {
    asked++
    const { variables: v } = JSON.parse(init.body)
    return Response.json({ data: { nodes: (v.ids || []).map((id) => (shop.has(id) ? { id, status: shop.get(id), tags: [], collections: { nodes: [] }, priceRangeV2: { minVariantPrice: { amount: 44.95 }, maxVariantPrice: { amount: 44.95 } } } : null)), collections: { nodes: [] } } })
  }
  db = fakeDb({ listing_jobs: [
    job(1, "review"), job(2, "review", { after: after(2, { title: "SALE coat" }) }), job(3, "approved"), job(4, "rejected"), job(5, "in_shopify"),
    job(6, "published", { published_at: new Date(Date.now() - 86400000).toISOString() }), job(7, "published", { published_at: old, notes: "Published to: everything" }), job(8, "working", { before: null, after: null, price: null, updated_at: new Date().toISOString() }),
  ], opportunities: [], sync_status: [] })
  shop.set(gid(5), "DRAFT"); shop.set(gid(6), "ACTIVE"); shop.set(gid(7), "DRAFT")
})
const req = (q = "", body) => { const r = new Request(`https://dash.test/api/listing-workflow${q}`, body ? { method: "POST", body: JSON.stringify(body) } : {}); r.nextUrl = new URL(r.url); return r }
const get = async (q) => { const r = await route.GET(req(q)); return { http: r.status, ...(await r.json()) } }
const row = (id) => db.tables.listing_jobs.find((j) => j.id === id)
const of = (r, id) => r.jobs.find((j) => j.id === id)

test("?saved=1: every listing at once, without asking Shopify and without one long text", async () => {
  const r = await get("?saved=1")
  assert.equal(asked, 0)
  assert.equal(r.sync, null)
  assert.deepEqual(r.jobs.map((j) => j.id).sort(), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.doesNotMatch(JSON.stringify(r), /warm coat|bodyHtml|description|fileNames|variants|-2\.jpg/)
  // What a row shows is there
  assert.deepEqual(of(r, 4).before, { title: "Source 4", images: ["https://a.com/4-1.jpg"], price: 40, currency: "USD", srcPrice: 40, compareAt: 80, switchedFrom: null })
  assert.deepEqual([of(r, 4).after, of(r, 8).before, of(r, 8).after], [{ title: "Coat 4" }, null, null])
  // The Google check is the one on the whole text, counted; a rejected listing isn't checked until it is opened
  for (const id of [1, 2, 3]) assert.deepEqual(of(r, id).google, googleCheck(row(id)))
  assert.equal(of(r, 1).google.critical, 0)
  assert.ok(of(r, 2).google.critical > 0)
  assert.deepEqual([of(r, 4).google, of(r, 8).google], [null, null])
  // Live for longer than a week: only counted
  assert.deepEqual([of(r, 7).after, of(r, 7).notes, of(r, 7).status], [{ title: "Coat 7" }, undefined, "published"])
  assert.equal(row(7).status, "published") // nothing was changed by looking
})

test("the list behind it has Shopify's own status and price; the Sync button also checks older live ones", async () => {
  const r = await get("?fresh=1")
  assert.ok(asked > 0)
  assert.deepEqual(of(r, 5).shop_price, { min: 44.95, max: 44.95 })
  assert.deepEqual([of(r, 7).status, row(7).status], ["published", "published"])
  assert.doesNotMatch(JSON.stringify(r), /warm coat|description/)
  const all = await get("?all=1&fresh=1")
  assert.deepEqual([all.sync.changed, of(all, 7).status, row(7).status], [1, "in_shopify", "in_shopify"])
  assert.equal(of(all, 7).updated_at, row(7).updated_at) // so an opened row knows it must be read again
})

test("?id= gives the whole listing; gone or not read = said, never a part", async () => {
  const { job: full } = await get("?id=5&fresh=1")
  const { bodyHtml: _h, ...rest } = before(5)
  assert.deepEqual([full.before, full.after], [rest, after(5)])
  assert.deepEqual(await get("?id=99").then((r) => [r.http, r.job, r.error]), [404, undefined, "This listing isn't in the list any more: reload the page"])
  db.fail = () => "busy"
  assert.deepEqual(await get("?id=5").then((r) => [r.http, r.error]), [500, "busy"])
})

test("the list can't be read = an error, never an empty or half list", async () => {
  for (const cols of [/src_title/, /^id,before,after,price$/]) {
    db.fail = (q) => (q.table === "listing_jobs" && cols.test(q.cols) ? "busy" : null)
    assert.deepEqual(await get("?saved=1").then((r) => [r.http, r.jobs, r.error]), [500, undefined, "listing_jobs: busy"])
  }
})

test("the hourly job's answer is as complete as before", async () => {
  const r = await get("?sync=1")
  assert.deepEqual([of(r, 1).after, of(r, 4).before.description, of(r, 4).before.images.length], [after(1), before(4).description, 2])
  assert.equal(row(7).status, "in_shopify") // and it checked every live product
})

test("a cut or emptied text is never saved over the real one; a whole one is", async () => {
  const save = async (a) => { const r = await route.PATCH(req("", { id: 1, action: "save", price: 49.95, after: a })); return { http: r.status, ...(await r.json()) } }
  const list = of(await get("?saved=1"), 1)
  const was = structuredClone(row(1))
  for (const a of [list.after, undefined, null, { ...after(1), description: "" }, { ...after(1), description: undefined }, { ...after(1), title: " " }, { ...after(1), features: undefined }]) {
    const r = await save(a)
    assert.equal(r.http, 400)
    assert.match(r.error, /nothing was saved/)
  }
  assert.deepEqual(row(1), was)
  await save(after(1, { description: "New text." }))
  assert.equal(row(1).after.description, "New text.")
  assert.equal(cutText(null, after(1)), null)
})

test("the answer of an action becomes the same row the list gives", async () => {
  const fromList = of(await get("?saved=1"), 2)
  const short = shortListing(row(2))
  assert.deepEqual([short.after, short.google, short.before.images], [fromList.after, fromList.google, fromList.before.images])
})

test("Is there anything to pick? One short answer with the same rule; not read = an error", async () => {
  const ask = async () => { const r = new Request("https://dash.test/api/opportunities?usable=1&fresh=1"); r.nextUrl = new URL(r.url); const x = await ideas.GET(r); return { http: x.status, ...(await x.json()) } }
  const { isStrongPick, bestsellerLine } = await load("src/lib/competitor-rules.ts")
  const good = bestsellerLine(3, "shop.com", { visits: 93000, before: 1400 }), weak = bestsellerLine(3, "shop.com", { visits: 21000, before: 0 })
  const idea = (id, status, priority_reason) => ({ id, status, priority_reason })
  assert.deepEqual([isStrongPick(good), isStrongPick(weak)], [true, false])
  db = fakeDb({ opportunities: [idea(1, "queued", good), idea(2, "rejected", good), idea(3, "new", "Evidence 100/100"), idea(4, "new", weak)] })
  assert.deepEqual(await ask(), { http: 200, usable: false })
  db.tables.opportunities = [...Array.from({ length: 1000 }, (_, i) => idea(i + 1, "new", weak)), idea(2000, "under_review", good)] // on the second page
  assert.deepEqual(await ask(), { http: 200, usable: true })
  db.fail = () => "busy"
  assert.deepEqual(await ask(), { http: 500, error: "busy" })
})
