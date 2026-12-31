// Every imported product goes into its collections by itself (owner, 31 Dec 2026: "always already auto sort them in the
// right collections when importing"): the import step, the hourly job and what Product Launch gets to show. The real server
// files with a fake Shopify, a fake Claude and a database in memory; made-up products. Run: npm test
import { fake, fakeDb } from "./fake-app.mjs"
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"

const WF = "Walsh & Farley", CC = "Carter & Collins"
const DOMAIN = { [WF]: "qqs4yc-x4.myshopify.com", [CC]: "96bchi-7v.myshopify.com" }
const world = { claude: null, asked: [], calls: [], fail: () => null, cols: {}, products: new Map(), role: "owner" }
class Anthropic { messages = { create: async (p) => { world.asked.push(p.messages[0].content); return { content: [{ type: "text", text: world.claude(p.messages[0].content) }] } } } }
fake("@anthropic-ai/sdk", { default: Anthropic })
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "fake" })
fake("@/lib/draft-finish", { draftsToPrice: async () => [] })
fake("@/lib/auth-role", { getRole: async () => world.role })
fake("@/lib/gmc-health", { shopify: async (_s, path) => { const p = world.products.get(path.match(/(\d+)\.json/)[1]); return { product: { title: p.title, product_type: p.productType, tags: p.tags.join(", ") } } }, shopifyGql: async () => ({}), isGoogleStore: () => true })
fake("@/lib/product-settings", { scanStore: async () => ({}), scanSettings: async () => [], applySettings: async () => ({}), publishLiveEverywhere: async () => ({}), collectionsReport: async () => ({}), addApprovedTags: async () => [], publishEverywhere: async () => ({}), allPublications: async () => ({}) })
Object.assign(process.env, { ANTHROPIC_API_KEY: "test", CRON_SECRET: "c", ROLE_SECRET: "test-only" })
// The waits between tries and read backs, 100 times faster
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => later(f, (ms || 0) / 100, ...a)

const { planCollections, addToCollections, draftCollections } = await import("../src/lib/listing-workflow.ts")
const { GET } = await import("../src/app/api/cron/listing-drafts/route.ts")
const settings = await import("../src/app/api/product-settings/route.ts")

const collection = (tag, title = tag) => ({ id: `gid://shopify/Collection/${tag}`, title, ruleSet: { appliedDisjunctively: false, rules: [{ column: "TAG", relation: "EQUALS", condition: tag }] } })
const WF_COLS = [["women", "Women"], ["men", "Men"], ["men-coats-jackets", "Men's Coats & Jackets"], ["women-coats-jackets", "Women's Coats & Jackets"], ["men-shirts", "Men's Shirts"], ["women-tops", "Women's Tops"], ["women-dresses", "Women's Dresses"]].map(([t, n]) => collection(t, n))
const gid = (n) => `gid://shopify/Product/${n}`
const product = (id, title, o = {}) => { world.products.set(String(id), { status: "DRAFT", title, productType: "", tags: ["dashboard-import"], ...o }); return id }
const tags = (id) => world.products.get(String(id)).tags.slice(1)
const added = () => world.calls.filter((c) => c.what === "tagsAdd")
// Claude picks the options with these tags
const picks = (...want) => (text) => JSON.stringify({ pick: want.map((t) => Number(text.match(new RegExp(`^(\\d+)\\. .*via tags? ${t}$`, "m"))?.[1])).filter(Boolean) })
const busy = (status) => () => { throw Object.assign(new Error(`${status} busy`), { status, headers: { "retry-after": "60" } }) }

globalThis.fetch = async (url, init) => {
  const store = Object.keys(DOMAIN).find((s) => String(url).includes(DOMAIN[s]))
  assert.ok(store, `unexpected call to ${url}`)
  const { query, variables: v } = JSON.parse(init.body)
  const what = ["tagsAdd", "collections(first: 250)", "nodes(ids", "status title", "collections(first: 30)"].find((x) => query.includes(x))
  world.calls.push({ store, what, v })
  const no = world.fail(what, world.calls.filter((c) => c.what === what).length, v)
  if (no) return Response.json({ errors: "busy" }, { status: no })
  const inCols = (p) => ({ nodes: world.cols[store].filter((c) => c.ruleSet?.rules.every((r) => p.tags.map((t) => t.toLowerCase()).includes(r.condition))).map((c) => ({ title: c.title })) })
  const one = (g) => { const p = world.products.get(g.split("/").pop()); return p ? { id: g, ...p, collections: inCols(p) } : null }
  if (what === "tagsAdd") { const p = world.products.get(v.id.split("/").pop()); p.tags = Array.from(new Set([...p.tags, ...v.tags])); return Response.json({ data: { tagsAdd: { userErrors: [] } } }) }
  if (what === "collections(first: 250)") return Response.json({ data: { collections: { nodes: world.cols[store] } } })
  return Response.json({ data: v.ids ? { nodes: v.ids.map(one) } : { product: one(v.id) } })
}

let db
const listing = (title, productType = "") => ({ title, productType, tags: [] })
beforeEach(() => {
  Object.assign(world, { claude: picks(), asked: [], calls: [], fail: () => null, cols: { [WF]: WF_COLS, [CC]: WF_COLS }, products: new Map(), role: "owner" })
  db = fakeDb({ listing_jobs: [], sync_status: [] })
})
const memory = () => db.tables.sync_status.find((r) => r.key === "collections-no-fit")?.result || {}

test("Claude leaves the category out: the title fills it, and the text says both are set", async () => {
  world.claude = picks("men")
  product(1, "Men's Wool Overcoat")
  const r = await addToCollections(WF, gid(1), listing("Men's Wool Overcoat \u2013 Belted"))
  assert.deepEqual(tags(1), ["men", "men-coats-jackets"])
  assert.equal(r.text, "collections: Men, Men's Coats & Jackets (read back); gender and category both set")
  assert.deepEqual([r.missing, r.why, r.failed], [[], null, null])
})

test("nothing in the store fits: the gender is set, the reason is in the text, and it is remembered", async () => {
  product(1, "Men's Leather Gloves")
  const r = await addToCollections(WF, gid(1), listing("Men's Leather Gloves \u2013 Touchscreen"))
  assert.deepEqual(tags(1), ["men"])
  assert.equal(r.text, "collections: Men (read back); NO category: no collection for gloves in this store")
  assert.deepEqual([r.missing, r.failed], [["category"], null])
  assert.deepEqual([memory()[gid(1)].why, memory()[gid(1)].needs], ["no collection for gloves in this store", "accessories"])
  // Product Launch gets the reason with it
  const c = (await draftCollections(WF, [gid(1)]))[gid(1)]
  assert.deepEqual([c.gender, c.category, c.why, c.needs, c.at], ["in", "missing", "no collection for gloves in this store", "accessories", memory()[gid(1)].at])
})

test("Claude doesn't answer: the title sorts it when it says both; else it is a failure, never 'nothing fits'", async () => {
  world.claude = busy(529)
  product(1, "Women's Midi Dress"); product(2, "Men's Leather Gloves"); product(3, "Wool Coat")
  const r = await addToCollections(WF, gid(1), listing("Women's Midi Dress"))
  assert.deepEqual([tags(1), r.failed, r.missing], [["women", "women-dresses"], null, []])
  assert.equal(world.asked.length, 1) // the title knew both: no second try needed
  const g = await addToCollections(WF, gid(2), listing("Men's Leather Gloves"))
  assert.match(g.text, /^collections: Men \(read back\); NO category: Claude is too busy \(529\)/)
  assert.match(g.failed, /too busy/)
  assert.equal(world.asked.length, 3) // one more try
  assert.match((await addToCollections(WF, gid(3), listing("Wool Coat"))).text, /^collections: NO gender and NO category: Claude is too busy/)
  world.claude = () => "I can't say"
  assert.equal((await addToCollections(WF, gid(3), listing("Wool Coat"))).failed, "Claude's answer couldn't be read")
  assert.deepEqual(memory(), {})
  assert.deepEqual((await draftCollections(WF, [gid(2)]))[gid(2)].why, undefined) // the hourly job tries it again
})

test("Shopify busy: one more try; a request it refuses isn't tried again", async () => {
  product(1, "Men's Linen Shirt")
  world.claude = picks("men", "men-shirts")
  world.fail = (what, n) => (what === "collections(first: 250)" && n === 1 ? 503 : null)
  assert.match((await addToCollections(WF, gid(1), listing("Men's Linen Shirt"))).text, /both set$/)
  product(2, "Men's Linen Shirt")
  world.calls = []; world.fail = (what) => (what === "tagsAdd" ? 429 : null)
  const r = await addToCollections(WF, gid(2), listing("Men's Linen Shirt"))
  assert.match(r.failed, /^Shopify 429/)
  assert.deepEqual([added().length, tags(2)], [2, []])
  world.calls = []; world.fail = (what) => (what === "tagsAdd" ? 401 : null)
  assert.match((await addToCollections(WF, gid(2), listing("Men's Linen Shirt"))).failed, /^Shopify 401/)
  assert.equal(added().length, 1)
})

test("a failed read back doesn't pick again (that could add a second category), and doesn't say it was read back", async () => {
  product(1, "Men's Linen Shirt")
  let n = 0
  world.claude = (t) => picks("men", n++ ? "men-coats-jackets" : "men-shirts")(t)
  world.fail = (what) => (what === "collections(first: 30)" ? 503 : null)
  const r = await addToCollections(WF, gid(1), listing("Men's Linen Shirt"))
  assert.deepEqual([tags(1), world.asked.length], [["men", "men-shirts"], 1])
  assert.match(r.text, /added, not read back \(Shopify 503/)
  assert.doesNotMatch(r.text, /both set/)
})

test("a category it already has in Shopify is never joined by a second one; New In and sale are never offered", async () => {
  world.cols[WF] = [...WF_COLS, collection("new-in", "New In"), collection("sale", "Sale"), { id: "x", title: "New Arrivals", ruleSet: null }]
  product(1, "Women's Knit Top", { tags: ["dashboard-import", "women-tops"] })
  world.claude = picks("women", "women-dresses")
  await addToCollections(WF, gid(1), listing("Women's Knit Top"))
  assert.deepEqual(tags(1), ["women-tops", "women"])
  assert.doesNotMatch(world.asked[0], /new-in|New Arrivals|sale/i)
})

// ── The hourly job
const job = (id, o = {}) => ({ id, store: WF, status: "in_shopify", shopify_product_id: gid(id), notes: null, updated_at: "2026-12-30T10:00:00.000Z", error: null, ...o })
const run = async (q = "") => (await GET(Object.assign(new (class extends Request { get nextUrl() { return new URL(this.url) } })(`https://dash.test/api/cron/listing-drafts${q}`, { headers: { authorization: "Bearer c" } })))).json()
const cronRow = () => db.tables.sync_status.find((r) => r.key === "cron:listing-drafts")

test("the hourly job sorts drafts without a collection, drafts only; a missing collection is no failure", async () => {
  const live = product(3, "Men's Linen Shirt", { status: "ACTIVE" })
  product(1, "Men's Wool Overcoat"); product(2, "Men's Leather Gloves"); product(4, "Women's Midi Dress", { tags: ["x", "women", "women-dresses"] }); product(6, "Men's Linen Shirt")
  db.tables.listing_jobs = [job(1), job(2), job(live), job(4), job(5), job(6, { notes: "Draft made \u00b7 size chart, collections and photos not checked yet", updated_at: new Date().toISOString() })]
  const r = await run()
  assert.deepEqual([r.ok, r.error, r.sorted.map((x) => x.id), r.no_collection, r.sort_left], [true, undefined, [1], [{ id: 2, store: WF, why: "no collection for gloves in this store" }], 0])
  assert.deepEqual([tags(1), tags(2)], [["men", "men-coats-jackets"], ["men"]])
  assert.deepEqual([tags(3), tags(6)], [[], []]) // live, and one that is being made right now
  assert.equal(world.asked.length, 2) // Claude isn't even asked about those
  assert.deepEqual([cronRow().ok, cronRow().result.error], [true, null])
})

test("put live or sorted by hand while Claude was looking: the hourly job adds nothing", async () => {
  db.tables.listing_jobs = [job(product(1, "Men's Linen Shirt")), job(product(2, "Men's Linen Shirt"))]
  world.claude = (t) => { world.products.get("1").status = "ACTIVE"; world.products.get("2").tags.push("men-coats-jackets"); return picks("men", "men-shirts")(t) }
  const r = await run()
  assert.deepEqual([r.ok, r.sorted, added().length], [true, [], 0])
})

test("nothing fits: not asked again for 24 hours, unless the store's collections changed", async () => {
  product(2, "Men's Leather Gloves")
  db.tables.listing_jobs = [job(2)]
  await run()
  assert.equal(world.asked.length, 1)
  assert.deepEqual([(await run()).no_collection, world.asked.length], [[], 1])
  memory()[gid(2)].at = new Date(Date.now() - 25 * 3_600_000).toISOString()
  await run()
  assert.equal(world.asked.length, 2)
  // Men's Accessories is made: the very next run uses it (the saved list is 10 minutes old at most)
  world.cols[WF] = [...WF_COLS, collection("men-accessories", "Men's Accessories")]
  const real = Date.now
  Date.now = () => real() + 11 * 60_000
  try { assert.deepEqual((await run()).sorted.map((x) => x.id), [2]) } finally { Date.now = real }
  assert.deepEqual(tags(2), ["men", "men-accessories"])
})

test("at most 15 a run, the rest the next one; ?only=prices sorts nothing", async () => {
  db.tables.listing_jobs = Array.from({ length: 20 }, (_, i) => job(product(100 + i, "Men's Linen Shirt"), { store: i % 2 ? CC : WF }))
  assert.equal((await run("?only=prices")).sorted, undefined)
  assert.equal(added().length, 0)
  const r = await run()
  assert.deepEqual([r.sorted.length, r.sort_left, added().length], [15, 5, 15])
  assert.equal((await run()).sorted.length, 5)
})

test("products that are live by now don't use up the 15 places", async () => {
  const live = Array.from({ length: 16 }, (_, i) => job(product(200 + i, "Men's Linen Shirt", { status: "ACTIVE" })))
  db.tables.listing_jobs = [...live, job(product(300, "Men's Linen Shirt"))]
  const r = await run()
  assert.deepEqual([r.sorted.map((x) => x.id), r.sort_left, added().length], [[300], 0, 1])
})

test("what didn't work shows in the job's own result; the other store still goes on", async () => {
  product(1, "Wool Coat"); product(2, "Men's Linen Shirt")
  db.tables.listing_jobs = [job(1), job(2)]
  world.claude = busy(529)
  let r = await run()
  assert.deepEqual([r.ok, r.sorted.map((x) => x.id)], [false, [2]])
  assert.match(r.error, /^Drafts not sorted into collections: Walsh & Farley #1: Claude is too busy \(529\)/)
  assert.match(cronRow().result.error, /too busy/)
  product(3, "Men's Linen Shirt")
  db.tables.listing_jobs = [job(1), job(3, { store: CC })]
  world.claude = picks(); world.fail = (what, _n, v) => (what === "nodes(ids" && v.ids.includes(gid(1)) ? 500 : null)
  r = await run()
  assert.match(r.error, /Walsh & Farley: Shopify 500/)
  assert.deepEqual(r.sorted.map((x) => x.id), [3])
})

test("Sort into collections shows what it would add and what has no collection", async () => {
  product(1000001, "Men's Leather Gloves", { tags: ["dashboard-import"] }); product(1000002, "Men's Linen Shirt", { tags: ["dashboard-import", "men"] })
  const post = (body) => settings.POST(new Request("https://dash.test/api/product-settings", { method: "POST", body: JSON.stringify(body) })).then((r) => r.json())
  const r = await post({ store: WF, ids: ["1000001", "1000002"], collections: true, dry: true })
  assert.deepEqual(r.results.map((x) => [x.result, x.plan.tags]), [["would add Men; NO category: no collection for gloves in this store", ["men"]], ["would add Men's Shirts", ["men-shirts"]]])
  assert.equal(added().length, 0)
  assert.match((await post({ store: WF, ids: ["1000002"], collections: true })).results[0].result, /both set$/)
})

test("a store that doesn't sort by gender and category tags works as before", async () => {
  world.cols[CC] = [{ id: "gid://shopify/Collection/9", title: "Winter Coats", ruleSet: null }]
  const plan = await planCollections(CC, listing("Men's Wool Overcoat"))
  assert.deepEqual(plan, { error: "none matched, add it by hand" })
  assert.deepEqual(await draftCollections(CC, [gid(product(1, "Men's Wool Overcoat"))]), {})
})

test("Quick import and approved ideas are sorted by the hourly job too: the last 14 days, each product once", async () => {
  const day = (n) => new Date(Date.now() - n * 86400_000).toISOString()
  const quick = (n, o = {}) => ({ id: n, store: WF, status: "imported", shopify_product_id: String(n), updated_at: day(1), ...o })
  for (const n of [1, 2, 3, 4]) product(n, "Men's Linen Shirt")
  db.tables.listing_jobs = [job(1)]
  db.tables.import_jobs = [quick(1), quick(2), quick(3, { updated_at: day(20) }), quick(4, { status: "failed" })]
  const r = await run()
  assert.deepEqual([r.ok, r.sorted.map((x) => x.id), added().length], [true, [1, 2], 2])
  assert.deepEqual([tags(2), tags(3), tags(4)], [["men", "men-shirts"], [], []])
})

test("Quick import leaves the competitor's own gender and category tags behind too", async () => {
  const { buildShopifyPayload } = await import("../src/lib/shopify-import.ts")
  const src = { title: "Men's Linen Shirt", handle: "linen-shirt", tags: "Women, men-shirts, Linen, sale", options: [], variants: [{ price: "20.00" }], images: [] }
  assert.equal(buildShopifyPayload(src, WF, { type: "keep" }, ["dashboard-import"]).product.tags, "Linen, dashboard-import")
})
