// Products are picked only from the bestsellers of strong competitors (owner, 22 Dec 2026: "look at competitors that have
// great high monthly visitors, we take their bestsellers and the ones with most growth month over month"). Runs the real
// scan, rebuild, planner and ranking with a fake database and fake stores. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/db-client", ["db"])
const R = await load("src/lib/competitor-rules.ts")
const { rankedProducts, readBestsellers } = await load("src/lib/best-selling.ts")
const { runAutoScan } = await load("src/lib/opportunity-autoscan.ts")
const { recomputeOpportunities } = await load("src/lib/opportunity-db.ts")
const { linksOf } = await load("src/lib/opportunity-links.ts")
const { makePlan } = await load("src/components/UploadPlanner.tsx")
const { rankLaunch } = await load("src/lib/launch-rank.ts")
const day = new Date().toISOString().slice(0, 10)
const ago = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10)

test("strong = 20K+ visits, or 10K+ and doubled in a month; growth and size both count", () => {
  const s = (last, prior) => R.strengthOf({ last_full_month_visits: last, prior_month_visits: prior })
  assert.equal(s(1000, 100), null) // 10x, but still tiny
  assert.equal(s(19000, 15000), null)
  assert.equal(s(null, null), null) // no number = not strong, never a guess
  assert.ok(s(13300, 165).growing) // sagebailey.com
  assert.ok(s(20000, null) && !s(20000, null).growing)
  assert.ok(s(93000, 1400).points > s(147000, 140000).points) // growing fast beats bigger but flat
  assert.ok(s(300000, 290000).points > s(30000, 29000).points)
  assert.ok(s(50000, 100000).points < s(50000, 50000).points) // losing visits
})

const node = (i, title, o = {}) => ({ id: `gid://shopify/Product/${i}`, handle: title.toLowerCase().replace(/\W+/g, "-"), title, productType: null, vendor: "x", tags: [], publishedAt: "2026-11-01T00:00:00Z", onlineStoreUrl: "https://x/p", isGiftCard: false, featuredImage: null, priceRange: { minVariantPrice: { amount: "39.95" } }, compareAtPriceRange: { maxVariantPrice: { amount: "0.0" } }, ...o })

test("checkout extras, gift cards and hidden products take no place", () => {
  const l = rankedProducts([node(1, "Shipping Protection"), node(2, "Satin Dress"), node(3, "Gift Card", { isGiftCard: true }), node(4, "Fabric Swatch"), node(5, "Not on the site", { onlineStoreUrl: null }), node(6, "Teddy Jacket")])
  assert.deepEqual(l.map((p) => [p.id, p.bestseller_rank, p.price, p.compare_at_price]), [["2", 1, 39.95, null], ["6", 2, 39.95, null]])
})
test("a store that doesn't answer gets no bestsellers", async () => {
  for (const r of [() => new Response("no", { status: 429 }), () => Response.json({ errors: [{}] }), () => { throw new Error("down") }]) {
    globalThis.fetch = async () => r()
    assert.equal(await readBestsellers("a.com"), null)
  }
})

test("the scan: strong stores first, real order saved, old places cleared, a refused product list doesn't matter", async () => {
  const old = (domain, id, rank) => ({ competitor_domain: domain, shopify_product_id: id, bestseller_rank: rank, last_seen: ago(2) })
  const db = fakeDb({
    competitors: [{ id: 1, domain: "tiny.com", status: "watching", last_full_month_visits: 900 }, { id: 2, domain: "big.com", status: "watching", last_full_month_visits: 90000 }],
    competitor_scan_state: [], own_products: ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"].map((store, i) => ({ id: i, store, scanned_at: new Date().toISOString() })),
    competitor_products: [old("big.com", "77", 1), old("other.com", "78", 1)],
  })
  app.getServiceClient = () => db
  const asked = []
  globalThis.fetch = async (url) => {
    const u = new URL(url); asked.push(u.hostname)
    if (u.pathname.endsWith("products.json")) return u.hostname === "big.com" ? new Response("no", { status: 429 }) : Response.json({ products: [] })
    return Response.json({ data: { products: { nodes: [node(1, "Satin Dress"), node(2, "Teddy Jacket")] } } })
  }
  const r = await runAutoScan(db, { budgetMs: 1000, recompute: false })
  assert.equal(asked[0], "big.com")
  assert.deepEqual([r.scanned, r.failed.length, r.strong, r.ranked], [2, 0, 1, 1])
  const rank = (d, id) => db.tables.competitor_products.find((p) => p.competitor_domain === d && p.shopify_product_id === id).bestseller_rank
  assert.deepEqual([rank("big.com", "1"), rank("big.com", "2"), rank("big.com", "77"), rank("other.com", "78")], [1, 2, null, 1])
})

// ---- The ideas
let pid = 0
const product = (domain, title, rank, o = {}) => ({ id: ++pid, competitor_domain: domain, competitor_name: domain, shopify_product_id: String(pid), handle: `p${pid}`, url: `https://${domain}/products/p${pid}`, title, image: null, product_type: null, vendor: null, tags: [], price: 40, currency: "USD", currency_assumed: true, compare_at_price: null, markets: ["US"], published_at: null, bestseller_rank: rank, first_seen: day, last_seen: day, scan_count: 1, ...o })
const store = (id, domain, last, prior) => ({ id, domain, status: "watching", last_full_month_visits: last, prior_month_visits: prior })
async function ideas(competitors, products, existing = []) {
  const db = fakeDb({ competitors, competitor_products: products, own_products: [], opportunities: existing, opportunity_history: [] })
  app.getServiceClient = () => db
  await recomputeOpportunities(db)
  return db.tables.opportunities
}
const STORES = [store(1, "grow.com", 93000, 1400), store(2, "big.com", 150000, 140000), store(3, "small1.com", 900, 100), store(4, "small2.com", 1000, 900), store(5, "small3.com", 3000, 2000)]

test("only strong stores' top-20 bestsellers become ideas, never what small stores list", async () => {
  const l = await ideas(STORES, [
    product("grow.com", "Suede Fringe Western Jacket", 3), product("big.com", "Pleated Satin Midi Skirt", 1), product("big.com", "Chunky Cable Cardigan", 21), product("big.com", "Velvet Wrap Dress", null),
    product("big.com", "Air Jordan 4 Retro Sneakers", 2), ...["small1.com", "small2.com", "small3.com"].map((d) => product(d, "Quilted Puffer Vest", 1)),
  ])
  assert.deepEqual(l.map((o) => o.title).sort(), ["Pleated Satin Midi Skirt", "Suede Fringe Western Jacket"])
  const w = l.find((o) => /Western/.test(o.title))
  assert.match(w.priority_reason, /^Bestseller #3 at grow\.com · 93K visits a month \(1\.4K the month before\)/)
  assert.ok(w.evidence_score > l.find((o) => /Skirt/.test(o.title)).evidence_score)
})
test("the strong store's product is the one imported, and the only kind of replacement", async () => {
  const [o] = await ideas(STORES, [product("small1.com", "Suede Fringe Western Jacket", 1), product("big.com", "Suede Fringe Western Jacket", 9), product("grow.com", "Suede Fringe Western Jacket", 4)])
  assert.deepEqual(linksOf(o).map((u) => new URL(u).hostname), ["grow.com", "big.com"])
})
test("a strong store that sells mostly gadgets gives no ideas", async () => {
  const l = await ideas(STORES, [product("big.com", "Satin Dress", 1), product("grow.com", "Leather Gloves", 1, { product_type: "Accessories" }), product("grow.com", "8TB Hard Drive", 2, { product_type: "SSD" }), product("grow.com", "Dog GPS Tracker", 3, { product_type: "GPS" }), product("grow.com", "Wool Coat", 4)])
  assert.deepEqual(l.map((o) => o.title), ["Satin Dress"])
})
test("too few bestsellers read, or no visits known: the ideas stay as they were and it says why", async () => {
  const kept = [{ id: 5, cluster_key: "k", title: "Old idea", evidence: [], status: "new" }]
  await assert.rejects(ideas([...STORES, store(6, "b2.com", 50000), store(7, "b3.com", 50000)], [product("grow.com", "Suede Jacket", 1)], kept), /only 1 of 4 strong/)
  await assert.rejects(ideas([store(1, "a.com", null)], [product("a.com", "Suede Jacket", 1)], kept), /No competitor has 20K/)
  await assert.rejects(ideas([store(1, "a.com", 50000)], [product("a.com", "Suede Jacket", 1, { last_seen: ago(9) })], kept), /only 0 of 1/) // an old place doesn't count
  assert.equal(kept.length, 1)
})
test("an idea already in the importer that isn't a strong bestseller stays, and says so", async () => {
  const l = await ideas([STORES[0]], [product("grow.com", "Suede Fringe Western Jacket", 1)], [{ id: 50, cluster_key: "old", title: "Old", evidence: [], status: "queued", priority: "high", evidence_score: 90 }, { id: 51, cluster_key: "old2", title: "Old 2", evidence: [], status: "new" }])
  assert.deepEqual([l.find((o) => o.id === 50).priority, l.find((o) => o.id === 50).priority_reason], ["low", R.NOT_STRONG])
  assert.equal(l.find((o) => o.id === 51), undefined)
})

// ---- The batch
const strongLine = (rank, last, prior) => R.bestsellerLine(rank, "grow.com", { visits: last, before: prior })
const idea = (id, title, o = {}) => ({ id, title, category: "Coats & Jackets", gender: "women", image: null, status: "new", priority: "high", priority_reason: strongLine(3, 93000, 1400), evidence_score: 80, commercial_score: 60, competitor_count: 1, launch_by: null, event_label: null, markets: ["US"], target_store: "Susan & Allen", catalogue_match: null, source_url: `https://grow.com/products/${id}`, first_source_url: null, ...o })
const plan = (opps, store = "Walsh & Farley", kinds = []) => makePlan({ opps, store, days: 1, today: "2026-12-22", windowEnd: "2026-12-23", catalog: [], live: [], seasons: [], kinds, dates: [], amount: 10 }).picks.map((p) => p.id)

test("a batch takes only strong bestsellers, the best first, from every English-speaking market", () => {
  assert.deepEqual(plan([
    idea(1, "Suede Jacket", { evidence_score: 55 }), idea(2, "Wool Coat"), idea(3, "Teddy Coat", { priority_reason: "Evidence 90/100 (4 competitors)", evidence_score: 90 }),
    idea(4, "Trench Coat", { priority_reason: R.NOT_STRONG }), idea(5, "Lederjacke Coat", { markets: ["DE"], target_store: null }), idea(6, "Parka Coat", { priority: "low" }),
  ]), [2, 1])
})
const kind = (terms, status, growth) => ({ terms, size: 50, status, growth, next: 1 })
test("from the other half of the world only what is searched for here now", () => {
  const kinds = [kind(["wool coat"], "off_season", -0.4), kind(["midi dress"], "in_season", 0.3)]
  const l = [idea(1, "Wool Coat"), idea(2, "Satin Midi Dress", { category: "Dresses" }), idea(3, "Leather Belt Bag", { category: "Bags" }), idea(4, "Denim Jacket", { target_store: "Helen Downey", markets: ["AU"] })]
  assert.deepEqual(plan(l, "Helen Downey", kinds).sort(), [2, 4])
  assert.deepEqual(plan(l, "Walsh & Farley").sort(), [1, 2, 3]) // no search data: the Australian one stays out
})
test("a deadline of the other half of the world doesn't count", () => {
  const l = [idea(1, "Satin Midi Dress", { category: "Dresses" }), idea(2, "Velvet Midi Dress", { category: "Dresses", target_store: "Helen Downey", markets: ["AU"], launch_by: "2026-12-23", evidence_score: 60 })]
  assert.deepEqual(plan(l, "Walsh & Farley", [kind(["midi dress"], "in_season", 0.3)]), [1, 2])
})
test("Product Launch: the bestseller line in green, a pick from before the rule in red and after it", () => {
  const r = rankLaunch({ store: "Walsh & Farley", items: [{ id: 1, title: "Wool Coat", idea: idea(1, "Wool Coat") }, { id: 2, title: "Suede Jacket", idea: idea(2, "Suede Jacket", { priority: "low", evidence_score: 0, priority_reason: R.NOT_STRONG }) }], catalog: null, seasons: null, kinds: null, dates: [], today: "2026-12-22" })
  assert.deepEqual([r.get(1).why[0].tag, r.get(1).why[0].tone, r.get(2).why[0].tag, r.get(2).why[0].tone], ["Bestseller #3", "green", "Not a strong bestseller", "red"])
  assert.ok(r.get(1).score > r.get(2).score)
})
