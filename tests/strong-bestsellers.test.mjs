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
const rankMod = await load("src/lib/launch-rank.ts")
const { rankLaunch } = rankMod
const day = new Date().toISOString().slice(0, 10)
const ago = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10)

test("strong = 20K+ visits, or 10K+ and doubled in a month; growth and size both count", () => {
  const s = (last, prior) => R.strengthOf({ last_full_month_visits: last, prior_month_visits: prior })
  assert.equal(s(1000, 100), null) // 10x, but still tiny
  assert.equal(s(19000, 15000), null)
  assert.equal(s(null, null), null) // no number = not strong, never a guess
  assert.ok(s(13300, 165).growing) // sagebailey.com
  // No growth number (0 the month before, or not known): only a really big store (owner, 23 Dec 2026)
  for (const before of [0, null]) {
    assert.deepEqual([s(15500, before), s(33700, before), s(99999, before)], [null, null, null])
    assert.ok(s(100000, before) && !s(100000, before).growing)
    assert.equal(s(500000, before).points, s(500000, 500000).points) // and no growth points
  }
  assert.ok(s(20000, 19000) && s(19300, 1458).growing) // austinpenn.com: +1,224%
  assert.ok(s(93000, 1400).points > s(147000, 140000).points) // growing fast beats bigger but flat
  assert.ok(s(300000, 290000).points > s(30000, 29000).points)
  // "good MoM": never a store that is losing visits, however big (owner, 22 Dec 2026)
  assert.equal(s(500000, 510000), null)
  assert.ok(s(50000, 50000) && s(50000, 25000).points > s(50000, 50000).points)
})
test("the card says which validated competitor it comes from, the place there, its visits and its growth", () => {
  const line = (...a) => R.pickSource(`${R.bestsellerLine(...a)}. Potential 80/100 (launch within 6 days, gap in our catalogue).`)
  assert.deepEqual(line(3, "grow.com", { visits: 300000, before: 136000 }, 2), { rank: 3, domain: "grow.com", visits: "300K", growth: "+121% in a month (was 136K)", up: true, others: 2 })
  assert.deepEqual(line(12, "a-b.co.uk", { visits: 20000, before: null }), { rank: 12, domain: "a-b.co.uk", visits: "20K", growth: "growth not known yet", up: false, others: 0 })
  assert.equal(line(1, "a.com", { visits: 13300, before: 165 }).growth, "+7,961% in a month (was 165)")
  assert.equal(line(1, "a.com", { visits: 13300, before: 0 }).growth, "had 0 visits the month before")
  assert.equal(line(1, "a.com", { visits: 1200000, before: 1200000 }, 1).growth, "same as the month before")
  // ideas saved before this wording
  assert.deepEqual(R.pickSource("Bestseller #3 at grow.com · 93K visits a month (1.4K the month before) · also a bestseller at 1 other strong store. Potential 60/100 (evergreen)."), { rank: 3, domain: "grow.com", visits: "93K", growth: "1.4K the month before", up: false, others: 1 })
  assert.equal(R.pickSource("Bestseller #2 at a.com · 20K visits a month · also a bestseller at 3 other strong stores").growth, "")
  for (const x of [R.NOT_STRONG, "Evidence 100/100 (32 competitors)", null]) assert.equal(R.pickSource(x), null)
  // A saved line without a growth number and under 100K is not a pick any more, also before the list is rebuilt
  const reason = (visits, before, others) => `${R.bestsellerLine(7, "a.com", { visits, before }, others)}. Potential 80/100 (evergreen).`
  for (const r of [reason(15500, 0), reason(33700, null, 2), "Bestseller #2 at a.com · 20K visits a month · also a bestseller at 3 other strong stores"]) assert.deepEqual([R.isStrongPick(r), R.isNotStrong(r)], [false, true], r)
  for (const r of [reason(15500, 165), reason(120000, 0), reason(1200000, null), reason(49900, 14940)]) assert.deepEqual([R.isStrongPick(r), R.isNotStrong(r)], [true, false], r)
  assert.ok(R.isNotStrong(R.NOT_STRONG) && R.isNotStrong("Not a bestseller of a strong competitor (20K+ visits a month, or 10K+ and doubled)"))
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
  const old = (domain, id, rank, seen = ago(2)) => ({ id: Number(id) + 900, competitor_domain: domain, shopify_product_id: id, bestseller_rank: rank, last_seen: seen })
  const db = fakeDb({
    competitors: [{ id: 1, domain: "tiny.com", status: "watching", last_full_month_visits: 900 }, { id: 2, domain: "big.com", status: "watching", last_full_month_visits: 90000, prior_month_visits: 60000 }],
    competitor_scan_state: [], own_products: ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"].map((store, i) => ({ id: i, store, scanned_at: new Date().toISOString() })),
    competitor_products: [old("big.com", "77", 1), old("other.com", "78", 1), old("big.com", "79", 2, day)], // 79: placed this morning, out of the list now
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
  assert.deepEqual([rank("big.com", "1"), rank("big.com", "2"), rank("big.com", "77"), rank("other.com", "78"), rank("big.com", "79")], [1, 2, null, 1, null])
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
  assert.match(w.priority_reason, /^Bestseller #3 at grow\.com · 93K visits a month · \+6,543% in a month \(was 1\.4K\)/)
  assert.ok(w.evidence_score > l.find((o) => /Skirt/.test(o.title)).evidence_score)
})
test("a big store that is losing visits gives no ideas", async () => {
  const l = await ideas([...STORES, store(8, "falling.com", 600000, 900000)], [product("falling.com", "Pleated Satin Midi Skirt", 1), product("grow.com", "Suede Fringe Western Jacket", 3), product("big.com", "Teddy Coat", 2)])
  assert.deepEqual(l.map((o) => o.title).sort(), ["Suede Fringe Western Jacket", "Teddy Coat"])
})
test("a store that had 0 visits the month before gives no ideas, a proven one with the same product does", async () => {
  const l = await ideas([...STORES, store(8, "zero.com", 15500, 0), store(9, "unknown.com", 60000, null), store(10, "giant.com", 400000, null)], [
    product("zero.com", "Raglan Zip Hoodie", 1), product("unknown.com", "Pleated Satin Midi Skirt", 1), product("giant.com", "Chunky Cable Cardigan", 1), product("zero.com", "Suede Fringe Western Jacket", 1), product("grow.com", "Suede Fringe Western Jacket", 4), product("big.com", "Teddy Coat", 2)])
  assert.deepEqual(l.map((o) => o.title).sort(), ["Chunky Cable Cardigan", "Suede Fringe Western Jacket", "Teddy Coat"])
  assert.match(l.find((o) => /Western/.test(o.title)).priority_reason, /^Bestseller #4 at grow\.com/)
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
  await assert.rejects(ideas([...STORES, store(6, "b2.com", 50000, 40000), store(7, "b3.com", 50000, 40000)], [product("grow.com", "Suede Jacket", 1)], kept), /only 1 of 4 validated/)
  await assert.rejects(ideas([store(1, "a.com", null)], [product("a.com", "Suede Jacket", 1)], kept), /No competitor has 20K/)
  await assert.rejects(ideas([store(1, "a.com", 50000, 40000)], [product("a.com", "Suede Jacket", 1, { last_seen: ago(9) })], kept), /only 0 of 1/) // an old place doesn't count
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
  assert.deepEqual([r.get(1).why[0].tag, r.get(1).why[0].tone, r.get(2).why[0].tag, r.get(2).why[0].tone], ["Bestseller #3", "green", "Not a validated bestseller", "red"])
  assert.ok(r.get(1).score > r.get(2).score)
})
test("Product Launch: a weak competitor's product is never ticked by itself and stands under all others", () => {
  const { mixedByRank } = rankMod
  const items = [[1, "Men's Long Sleeve Polo Shirt", 15500, 0], [2, "Men's Mac Coat", 49900, 14940], [3, "Men's Sherpa Bomber Jacket", 33700, 0], [4, "Men's Knit Hat", 250000, 0]].map(([id, title, v, b]) => ({ id, title, idea: idea(id, title, { priority_reason: strongLine(5, v, b), evidence_score: id === 1 ? 99 : 60 }) }))
  const r = rankLaunch({ store: "Carter & Collins", items, catalog: null, seasons: null, kinds: null, dates: [], today: "2026-12-23" })
  assert.deepEqual(items.map((i) => !!r.get(i.id).hold), [true, false, true, false])
  assert.deepEqual([r.get(1).why[0].tag, r.get(1).why[0].tone], ["Weak competitor", "red"])
  assert.match(r.get(1).hold, /15\.5K visits a month, had 0 visits the month before/)
  assert.deepEqual(mixedByRank(items, r).map((i) => i.id).slice(2).sort(), [1, 3])
})

// ---- The rule changed: the list is rebuilt once by itself
const { resumeStalledScan } = await load("src/lib/scan-watchdog.ts")
test("a new rule rebuilds the ideas once, never while a scan runs and never in a loop", async () => {
  process.env.CRON_SECRET = "x"
  const min = (n) => new Date(Date.now() - n * 60000).toISOString()
  const run = async (result, ran = min(2)) => {
    const asked = []
    globalThis.fetch = async (u) => { asked.push(String(u)); return Response.json({}) }
    const db = fakeDb({ sync_status: [{ key: "competitor-scan-daily", ran_at: ran, ok: true, result }] })
    const a = await resumeStalledScan(db, "http://t"), b = await resumeStalledScan(db, "http://t") // two open pages
    return [a, b, asked.map((u) => u.split("?")[1])]
  }
  const done = { run_started: min(60), finished: true, finished_at: min(30) }
  assert.deepEqual(await run(done), ["rebuild", null, ["rebuild=1"]])
  assert.deepEqual(await run({ ...done, rule: R.IDEA_RULE }), [null, null, []]) // already done
  assert.deepEqual(await run({ ...done, rule: R.IDEA_RULE, error: "failed" }), [null, null, []]) // tried and failed: the daily run does it
  assert.deepEqual(await run({ ...done, finished_at: min(4 * 1440) }), [null, null, []]) // places too old
  assert.deepEqual(await run({ run_started: min(5), running: true, round: 1 }), [null, null, []]) // a scan runs: its own rebuild follows
  assert.deepEqual(await run({ run_started: min(40), running: true, round: 2, remaining: 50 }, min(10)), ["round 3", null, ["round=3"]]) // a stalled scan, as before
})

// ---- 22 Dec 2026, the owner's picture: "1,652 of 1,652, 0 still to read", "Scanning, batch 1" for 51 minutes, no ideas
stub("next/cache", ["revalidateTag"])
app.revalidateTag = () => {}
const cron = await load("src/app/api/cron/opportunities/route.ts")
const { NextRequest } = await import("next/server.js")
// The chain as it runs on the server: every call the route makes to itself is run after it, until it is quiet
async function chain(db, first, world) {
  process.env.CRON_SECRET = "x"
  app.getServiceClient = () => db
  const todo = [first], ran = []
  globalThis.fetch = async (url) => {
    const u = new URL(url)
    if (u.hostname === "t") { if (u.pathname === "/api/cron/opportunities") todo.push(u.search.slice(1)); return Response.json({}) }
    return world(u)
  }
  while (todo.length && ran.length < 12) {
    const q = todo.shift(); ran.push(q)
    await cron.GET(new NextRequest(`http://t/api/cron/opportunities?${q}`, { headers: { authorization: "Bearer x" } }))
  }
  return { ran, state: db.tables.sync_status.find((r) => r.key === "competitor-scan-daily").result }
}
const morning = "2026-12-22T05:31:00.000Z"
const stuck = (over = {}) => fakeDb({
  competitors: ["a.com", "b.com", "c.com"].map((d, i) => store(i + 1, d, 90000, 30000)),
  competitor_scan_state: ["a.com", "b.com", "c.com"].map((domain) => ({ domain, last_scanned: morning, last_ok: true })), // read this morning, the old way
  competitor_products: [product("a.com", "Hand Picked Wool Coat", 1)], // a place from a.com's hand-filled collection
  own_products: ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"].map((s, i) => ({ id: i + 1, store: s, title: "x", scanned_at: new Date().toISOString() })),
  opportunities: [{ id: 1, cluster_key: "old", title: "NORA | Linen Button-Down Blouse", evidence: [], status: "new", priority_reason: "Evidence 100/100 (32 competitors)" }], opportunity_history: [],
  sync_status: [{ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: false, result: { round: 1, run_started: new Date(Date.now() - 51 * 60000).toISOString(), remaining: 0, queue_total: 1652, finished: false, error: "Rebuilding the product ideas failed", ...over } }],
})
const titles = { "a.com": "Suede Fringe Western Jacket", "b.com": "Pleated Satin Midi Skirt", "c.com": "Chunky Cable Cardigan" }
const good = (u) => (u.pathname.endsWith("products.json") ? Response.json({ products: [] }) : Response.json({ data: { products: { nodes: [node(u.hostname.charCodeAt(0), titles[u.hostname])] } } }))

test("a scan stuck on stores read the old way reads them and fills the list by itself", async () => {
  const db = stuck(), { ran, state } = await chain(db, "rebuild=1", good)
  assert.deepEqual(ran.map((q) => q.replace("&", " ")), ["rebuild=1", "round=2", "round=2 rebuild=1"])
  assert.deepEqual([state.finished, state.running, state.error ?? null, state.recompute.validated], [true, false, null, 3])
  assert.deepEqual(db.tables.opportunities.map((o) => o.title).sort(), Object.values(titles).sort()) // no NORA, no hand-picked coat
  assert.ok(db.tables.opportunities.every((o) => /^Bestseller #1 at [abc]\.com · 90K visits a month · \+200%/.test(o.priority_reason)))
})
test("stores that don't answer: one extra read, then it stops and says why; the ideas stay", async () => {
  const db = stuck(), { ran, state } = await chain(db, "rebuild=1", () => new Response("no", { status: 429 }))
  assert.equal(ran.length, 3)
  assert.deepEqual([state.finished, state.running], [true, false])
  assert.match(state.error, /Bestsellers read for only \d of 3 validated competitors/)
  assert.equal(db.tables.opportunities.length, 1)
})
test("any other failure is tried 3 times, never for hours", async () => {
  const db = stuck(); db.fail = (q) => (q.table === "competitor_products" && q.op === "select" ? "database is busy" : null)
  const left = []
  for (let i = 0; i < 3; i++) left.push((await chain(db, "rebuild=1", good)).state.finished)
  const { state } = await chain(stuck({ tries: 3, rebuilding: true, error: null }), "rebuild=1", good) // Vercel stopped it 3 times
  assert.deepEqual([left, state.finished, /too long/.test(state.error)], [[false, false, true], true, true])
})

test("Product Launch says why that competitor: its own visits and growth, never another store's", async () => {
  const { whyStore, bestsellerLine, NOT_STRONG } = await load("src/lib/competitor-rules.ts")
  const line = (s, others) => bestsellerLine(3, "grow.com", s, others)
  assert.deepEqual(whyStore(line({ visits: 512000, before: 46461 }, 2), "Grow.com"), { at: null, visits: "512K", growth: "+1,002% in a month", up: true, others: 2 })
  assert.deepEqual(whyStore(`${line({ visits: 93000, before: null })}. Potential 80/100`, "grow.com"), { at: null, visits: "93K", growth: "growth not known yet", up: false, others: 0 })
  assert.equal(whyStore(line({ visits: 93000, before: 0 }), "grow.com").growth, "had 0 visits the month before")
  assert.equal(whyStore(line({ visits: 93000, before: 1400 }), "second.com").at, "grow.com") // read from another store: says whose numbers they are
  for (const x of [null, "", NOT_STRONG, "Evidence 100/100 (32 competitors)"]) assert.equal(whyStore(x, "grow.com"), null)
})
