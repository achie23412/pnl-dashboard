// The listing route and the collections (owner, 31 Dec 2026: "always already auto sort them in the right collections when
// importing"): a new draft's notes say whether both are set, and the page's own list carries why one is missing. The real
// route with a fake database and a fake Shopify, without a Claude key; made-up products. Run: npm test
import { test } from "node:test"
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
stub("@/lib/claude-limit", ["askSonnet"])
delete process.env.ANTHROPIC_API_KEY
const route = await load("src/app/api/listing-workflow/route.ts")
const { addToCollections } = await load("src/lib/listing-workflow.ts")

const WF = "Walsh & Farley", gid = (n) => `gid://shopify/Product/${n}`
const cols = ["women", "men", "men-coats-jackets", "women-dresses"].map((t) => ({ id: t, title: t, ruleSet: { appliedDisjunctively: false, rules: [{ column: "TAG", relation: "EQUALS", condition: t }] } }))
const shop = new Map()
const job = (id, title, o = {}) => ({ id, store: WF, source_url: `https://a.com/products/p${id}`, status: "approved", before: { title, url: "", description: "", productType: "", tags: [], images: [], options: [], variants: [], price: 40 }, after: { title, description: "d", features: [], fileNames: [] }, price: 49.95, shopify_product_id: null, published_at: null, notes: null, error: null, created_at: "2026-12-30T10:00:00.000Z", updated_at: "2026-12-30T10:00:00.000Z", ...o })
let db
Object.assign(app, {
  getServiceClient: () => db, revalidateTag() {}, getShopifyToken: async () => "fake", isGoogleStore: () => true, loadSchedule: async () => [], feedRoomToday: async () => ({}), loadQuotes: async () => [], saveQuoteChanges: async () => {},
  quoteBase: () => ({}), quoteKey: (s, u) => `${s}|${u}`, linkKey: (u) => u, fetchQuoteSource: async () => ({ src_price: 40, src_compare_at: null, src_currency: "EUR" }), usdRates: async () => ({ date: "x", EUR: 1 }), competitorLaunch: () => null,
  importSheetQuotes: async () => ({ quoted: [], no_stock: [], problems: [], cogs: 0, live: [] }), addSizeChart: async () => "chart", sourceSizePlan: async () => null, setPrice: async () => {}, quoteCogsForListings: async () => 0,
  askSonnet: async () => ({ content: [{ type: "text", text: '{"pick": []}' }] }),
})
globalThis.fetch = async (_url, init) => {
  if (!init?.body) return new Response("gone", { status: 404 })
  const { query, variables: v } = JSON.parse(init.body)
  const one = (id) => { const p = shop.get(id); return p ? { id, ...p, collections: { nodes: cols.filter((c) => p.tags.includes(c.title)) }, media: { nodes: [] }, priceRangeV2: { minVariantPrice: { amount: 49.95 }, maxVariantPrice: { amount: 49.95 } } } : null }
  if (query.includes("productSet")) { const id = gid(900 + shop.size); shop.set(id, { status: "DRAFT", title: v.input.title, productType: "", tags: [...(v.input.tags || [])] }); return Response.json({ data: { productSet: { product: { id, handle: "h" }, userErrors: [] } } }) }
  if (query.includes("tagsAdd")) { shop.get(v.id).tags.push(...v.tags); return Response.json({ data: { tagsAdd: { userErrors: [] } } }) }
  if (query.includes("collections(first: 250)")) return Response.json({ data: { collections: { nodes: cols } } })
  return Response.json({ data: v.ids ? { nodes: v.ids.map(one) } : v.id ? { product: one(v.id) } : { products: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })
}
const req = (body, q = "") => { const r = new Request(`https://dash.test/api/listing-workflow${q}`, body ? { method: "POST", body: JSON.stringify(body) } : {}); r.nextUrl = new URL(r.url); return r }

test("a new draft is in its gender and category collection when it is made, and its notes say so", async () => {
  db = fakeDb({ listing_jobs: [job(1, "Men's Wool Overcoat \u2013 Belted")], usadrop_prices: [], sync_status: [] })
  const r = await route.PATCH(req({ id: 1, action: "draft" })).then((x) => x.json())
  assert.equal(r.status, "in_shopify")
  assert.deepEqual(shop.get(r.shopify_product_id).tags, ["men", "men-coats-jackets"])
  assert.match(r.notes, /collections: men, men-coats-jackets \(read back\); gender and category both set$/)
})

test("the list for Product Launch carries why a draft has no category", async () => {
  shop.set(gid(5), { status: "DRAFT", title: "Men's Leather Gloves", productType: "", tags: ["men"] })
  shop.set(gid(6), { status: "DRAFT", title: "Women's Midi Dress", productType: "", tags: ["women"] })
  db = fakeDb({ listing_jobs: [5, 6].map((n) => job(n, "x", { status: "in_shopify", shopify_product_id: gid(n) })), sync_status: [] })
  const get = async () => { const { jobs } = await route.GET(req(null, "?sync=1")).then((x) => x.json()); return [5, 6].map((n) => { const c = jobs.find((j) => j.id === n).cols; return [c.gender, c.category, c.why, c.needs] }) }
  assert.deepEqual(await get(), [["in", "missing", undefined, undefined], ["in", "missing", undefined, undefined]])
  process.env.ANTHROPIC_API_KEY = "test"
  try { await addToCollections(WF, gid(5), null, { draftOnly: true }) } finally { delete process.env.ANTHROPIC_API_KEY } // the hourly job's step
  assert.deepEqual(await get(), [["in", "missing", "no collection for gloves in this store", "accessories"], ["in", "missing", undefined, undefined]])
})

test("the competitor's own Women and men-coats tags don't come along: only our own sorting adds those", async () => {
  const j = job(3, "Men's Wool Overcoat \u2013 Belted")
  db = fakeDb({ listing_jobs: [{ ...j, before: { ...j.before, tags: ["Women", " MEN ", "women-dresses", "Men-Knitwear", "womens", "Wool"] } }], usadrop_prices: [], sync_status: [] })
  const r = await route.PATCH(req({ id: 3, action: "draft" })).then((x) => x.json())
  assert.deepEqual(shop.get(r.shopify_product_id).tags, ["womens", "Wool", "men", "men-coats-jackets"])
})
