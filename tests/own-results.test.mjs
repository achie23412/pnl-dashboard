// The best products first, and weak ones not picked at all: one rule for the first pick and for Product Launch
// (src/lib/own-results.ts). Owner, 29 Dec 2026: "the top 10 should be automatically the best … overall and not per batch.
// also that it filters out products that are not as optimal. but that should already be done first time when choosing".
// Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/listing-workflow", ["checkProductLink"])
stub("@/lib/opportunity-db", ["setStatus"])
const O = await load("src/lib/own-results.ts")
const R = await load("src/lib/competitor-rules.ts")
const { rankLaunch, mixedByRank } = await load("src/lib/launch-rank.ts")
const { makePlan, pickChecked } = await load("src/components/UploadPlanner.tsx")
const { holidayWindow, seasonFit } = await load("src/lib/launch-fit.ts")

const S = "Walsh & Farley"
let n = 0
const row = (product_name, spend, revenue, o = {}) => ({ product_name, store: S, units_sold: revenue > 0 ? Math.max(1, Math.round(revenue / 50)) : 0, sales_revenue: revenue, ad_spend: spend, product_ids: [String(++n)], ...o })
const rows = [
  row("Women's Wide Leg Trousers", 70, 0), row("Women's Pleated Trousers", 82, 0), // women's trousers: €152, no sales
  row("Men's Chino Trousers", 100, 300), // men's trousers 3.0
  row("Women's Floral Midi Dress", 311, 435), // 1.4
  row("Men's Wool Coat", 50, 60), // 1.2, but under €60
  row("Men's Knit Jumper", 100, 200), // 2.0
  row("Men's Leather Belt", 19, 0), // too little
]
const own = O.ownResults(rows)

test("a type: men and women apart, weak = ROAS under 1.8 from €60 spend", () => {
  const f = (g, c) => { const t = O.typeFit(own, g, c); return t && [t.mult, t.weak] }
  assert.deepEqual(f("women", "Trousers"), [0.4, true])
  assert.deepEqual(f("men", "Trousers"), [1.4, false])
  assert.deepEqual(f("women", "Dresses"), [0.5, true])
  assert.deepEqual(f("men", "Coats & Jackets"), [0.5, false]) // low, but too little spend to leave it out
  assert.deepEqual(f("men", "Knitwear"), [1, false])
  assert.deepEqual(f("unknown", "Trousers"), [0.5, true]) // both together: €252, ROAS 1.19
  assert.equal(f("men", "Accessories"), null)
  assert.equal(f("men", "Shoes"), null)
  assert.equal(O.typeLine(O.typeFit(own, "women", "Trousers")), "Women's trousers: €152 spent, no sales")
  assert.equal(O.typeLine(O.typeFit(own, "women", "Dresses")), "Women's dresses: ROAS 1.4 on €311")
  // exactly on the lines
  const at = (spend, rev) => O.typeFit(O.ownResults([row("Men's Wool Coat", spend, rev)]), "men", "Coats & Jackets")
  assert.deepEqual([at(60, 107).weak, at(60, 108).weak, at(59, 0).weak, at(20, 50).mult, at(19.9, 0)], [true, false, false, 1.4, null])
})
test("EUR numbers go before the store's own currency", () => {
  const t = O.typeFit(O.ownResults([row("Men's Wool Coat", 500, 0, { eur: { revenue: 300, ad_spend: 100, profit: null } })]), "men", "Coats & Jackets")
  assert.deepEqual([t.spend, t.roas], [100, 3])
})
test("a price: how products up to 15% cheaper or dearer do here, against the store's average", () => {
  const p = [row("Men's A Coat", 100, 400), row("Men's B Coat", 100, 100), row("Men's C Coat", 30, 0)]
  const prices = new Map([[p[0].product_ids[0], 40], [p[1].product_ids[0], 80], [p[2].product_ids[0], 200]])
  const o = O.ownResults(p, prices) // average 500 / 230 = 2.17
  const m = (x) => O.priceBand(o, x)?.mult ?? null
  assert.deepEqual([m(40), m(47), m(80), m(200), m(60), m(null)], [1.4, 1.4, 0.7, null, null, null]) // 200: under €60 spend; 60: nothing near
  assert.equal(m(47.5), null) // 40 is more than 15% under it
  assert.equal(O.priceBand(O.ownResults(p), 40), null) // our prices not read: the price says nothing
  const even = O.ownResults(p.slice(0, 1), prices)
  assert.equal(O.priceBand(even, 40).mult, 1)
  // a product not in the store any more counts at the price it sold for
  assert.equal(O.ownResults([row("Men's D Coat", 60, 100, { units_sold: 2 })], new Map([["x", 1]])).points[0].price, 50)
})
test("our prices: only this store's, null when they couldn't be read", () => {
  const l = { listings: [{ id: 7, store: S, price: 39.95 }, { id: 8, store: "Susan & Allen", price: 20 }, { id: 9, store: S, price: 0 }] }
  assert.deepEqual(Array.from(O.pricesOf(l, S)), [["7", 39.95]])
  assert.deepEqual([O.pricesOf(null, S), O.pricesOf({ error: "x" }, S), O.pricesOf(l, "Carter & Collins")], [null, null, null])
})

// ---- Product Launch
const strong = R.bestsellerLine(3, "grow.com", { visits: 93000, before: 1400 }, 0)
const idea = (id, title, o = {}) => ({ id, title, category: "Trousers", gender: "men", image: null, status: "new", priority: "high", priority_reason: strong, evidence_score: 80, commercial_score: 60, competitor_count: 1, launch_by: null, event_label: null, markets: ["IE"], target_store: S, catalogue_match: null, source_url: `https://grow.com/products/${id}`, ...o })
const rank = (items, o = {}) => { const r = rankLaunch({ store: S, items, catalog: rows, seasons: null, kinds: null, dates: [], today: "2026-12-30", ...o }); return { r, order: mixedByRank(items, r).map((i) => i.id) } }

test("Product Launch: a type that does badly here is held at the bottom, however strong the competitor", () => {
  const items = [
    { id: 1, title: "Women's Wide Leg Trousers", idea: idea(1, "", { gender: "women", evidence_score: 100 }) },
    { id: 2, title: "Men's Slim Trousers", idea: idea(2, "", { evidence_score: 50 }) },
    { id: 3, title: "Men's Wool Coat", idea: idea(3, "", { evidence_score: 100 }) },
  ]
  const { r, order } = rank(items)
  assert.deepEqual(order, [2, 3, 1])
  assert.deepEqual([r.get(1).hold, r.get(2).hold, r.get(3).hold], ["Too low here. Women's trousers: €152 spent, no sales", null, null])
  assert.deepEqual(r.get(1).why.filter((w) => w.tone === "red").map((w) => w.tag), ["No sales here"])
})
test("Product Launch: of two equal products the one at a price that does well here goes first", () => {
  const cat = [row("Men's A Shirt", 100, 400), row("Men's B Shirt", 100, 100)]
  const prices = new Map([[cat[0].product_ids[0], 40], [cat[1].product_ids[0], 80]])
  const items = [{ id: 1, title: "Men's Wool Coat", price: 79.95, idea: idea(1, "") }, { id: 2, title: "Men's Slim Trousers", price: 39.95, idea: idea(2, "") }]
  const { r, order } = rank(items, { catalog: cat, prices })
  assert.deepEqual(order, [2, 1])
  assert.deepEqual([r.get(1).why.at(-1).tag, r.get(1).why.at(-1).tone, r.get(2).why.at(-1).tag, r.get(2).why.at(-1).tone], ["Price does worse here", "orange", "Price sells well here", "green"])
  assert.deepEqual(rank(items, { catalog: cat }).order, [1, 2]) // no prices read: no price label, no change
})
test("a holiday product only in its weeks: from 12 to 2 weeks before the day", () => {
  const w = (t, d) => { const x = holidayWindow(t, d); return x && [x.open, x.opens] }
  const H = "Men's Halloween Skull Blazer"
  assert.deepEqual(w(H, "2026-12-30"), [false, "2027-08-08"])
  assert.deepEqual([w(H, "2026-08-07")[0], w(H, "2026-08-08")[0], w(H, "2026-10-16")[0], w(H, "2026-10-17")[0]], [false, true, true, false])
  assert.deepEqual(w("Women's Christmas Print Top", "2026-12-11"), [false, "2027-10-02"])
  assert.deepEqual(w("Valentine's Satin Dress", "2026-12-30"), [true, "2026-11-22"])
  assert.equal(w("Men's Santander Coat", "2026-12-30"), null)
  const f = seasonFit({ title: H, kinds: null, dates: [], today: "2026-12-30" })
  assert.deepEqual([f.hold, f.tag], [true, "Halloween item: from 8 Aug"])
  assert.deepEqual(rank([{ id: 1, title: H, idea: idea(1, "") }, { id: 2, title: "Men's Knit Jumper", idea: idea(2, "", { evidence_score: 20 }) }]).order, [2, 1])
})

// ---- The first pick
const base = { store: S, days: 1, today: "2026-12-30", windowEnd: "2026-12-31", live: [], seasons: [], kinds: [], dates: [], amount: 10 }
const ideas = [
  idea(1, "Women's Barrel Leg Trousers", { gender: "women", evidence_score: 100 }), idea(2, "Men's Slim Trousers"),
  idea(3, "Women's Satin Slip Dress", { gender: "women", category: "Dresses" }), idea(4, "Men's Wool Overcoat", { category: "Coats & Jackets" }),
  idea(5, "Halloween Skull Blazer", { category: "Coats & Jackets" }), idea(6, "Women's Barrel Trousers in Wool", { gender: null }),
]
test("the first pick leaves out what Product Launch would hold", () => {
  const p = makePlan({ ...base, opps: ideas, catalog: rows })
  assert.deepEqual(p.picks.map((o) => o.id).sort(), [2, 4])
  assert.match(p.notes.join("\n"), /Left out 3 products of types that do badly in Walsh & Farley \(ROAS under 1\.8, last 30 days\): Women's trousers: €152 spent, no sales · Women's dresses: ROAS 1\.4 on €311/)
  // The same products on Product Launch: exactly the picked ones aren't held
  const { r } = rank(ideas.map((o) => ({ id: o.id, title: o.title, idea: o })))
  assert.deepEqual(ideas.filter((o) => !r.get(o.id).hold).map((o) => o.id), [2, 4])
})
test("no gender on the idea: the title says it, so women's and men's results aren't mixed", () => {
  const cat = [row("Women's Wide Leg Trousers", 152, 0), row("Men's Chino Trousers", 300, 1500)] // together 3.3, women's alone no sales
  const p = makePlan({ ...base, opps: [idea(8, "Women's Barrel Trousers", { gender: null }), idea(9, "Men's Slim Trousers", { gender: null })], catalog: cat })
  assert.deepEqual(p.picks.map((o) => o.id), [9])
})
test("sales not complete: no type is left out on half the numbers", () => {
  const p = makePlan({ ...base, opps: ideas, catalog: [], salesMissing: true })
  assert.deepEqual(p.picks.map((o) => o.id).sort(), [1, 2, 3, 4, 6])
  assert.doesNotMatch(p.notes.join("\n"), /do badly/)
})
test("the first pick: priced over 2x the highest price sold here is replaced, an unknown price stays", async () => {
  const sold = [row("Men's Polo Shirt", 100, 2000, { units_sold: 40 })] // sold at 50
  const asked = []
  globalThis.fetch = async (u, o) => {
    const url = String(u)
    if (url.includes("product-catalog")) return Response.json({ products: sold, incomplete_sales: [] })
    if (url.includes("check-links")) { const b = JSON.parse(o.body); asked.push(b.store); return Response.json({ results: b.ids.map((id) => ({ id, title: "x", state: "live", price: { 2: 100.01, 4: 100 }[id] ?? null })) }) }
    if (url.includes("listing-workflow")) return Response.json({ jobs: [] })
    return Response.json({})
  }
  const opps = [idea(2, "Men's Slim Trousers", { evidence_score: 100 }), idea(4, "Men's Wool Overcoat", { category: "Coats & Jackets" }), idea(7, "Men's Knit Jumper", { category: "Knitwear", evidence_score: 40 })]
  const p = await pickChecked({ opps, store: S, days: 1, amount: 2, listings: {} })
  assert.deepEqual(p.picks.map((o) => o.id).sort(), [4, 7])
  assert.match(p.notes.join("\n"), /Left out 1 product priced over 2x the highest price sold in Walsh & Farley/)
  assert.deepEqual(new Set(asked), new Set([S]))
})

// ---- The price that comes back from the link check
test("the price is the one of the link that is live; an assumed currency or no price is no price", async () => {
  const { checkIdeaLinks } = await load("src/lib/opportunity-links.ts")
  const ev = (d, price, currency, o = {}) => ({ url: `https://${d}/products/x`, price, currency, visits: 9, ...o })
  const row = (id, ...evidence) => ({ id, status: "new", title: "x", source_url: null, evidence })
  app.getServiceClient = () => ({ from: () => ({ select: () => ({ in: async () => ({ data: [
    row(1, ev("gone.com", 11, "USD"), ev("live.com", 22, "GBP")), row(2, ev("live.com", 30, "USD", { currency_assumed: true })), row(3, ev("live.com", null, "USD")), row(4, ev("live.com", 30, null))], error: null }) }) }) })
  app.checkProductLink = async (u) => (u.includes("gone.com") ? { state: "gone", status: 404 } : { state: "live", status: 200 })
  const r = await checkIdeaLinks([1, 2, 3, 4], { reject: false })
  assert.deepEqual(r.sort((x, y) => x.id - y.id).map((x) => x.price), [{ amount: 22, currency: "GBP" }, null, null, null])
})
stub("@/lib/opportunity-links", ["checkIdeaLinks"])
stub("@/lib/product-quotes", ["usdRates"])
const { POST } = await load("src/app/api/opportunities/check-links/route.ts")
const ask = async (body) => (await (await POST(new Request("http://t", { method: "POST", body: JSON.stringify(body) }))).json()).results.map((r) => r.price)
test("the competitor's price in our currency at today's rate, null when anything isn't known", async () => {
  app.checkIdeaLinks = async () => [{ id: 1, price: { amount: 100, currency: "USD" } }, { id: 2, price: { amount: 80, currency: "GBP" } }, { id: 3, price: { amount: 5, currency: "XXX" } }, { id: 4, price: null }]
  app.usdRates = async () => ({ all: { USD: 1, EUR: 0.9, GBP: 0.8 } })
  assert.deepEqual(await ask({ ids: [1], store: S }), [90, 90, null, null])
  assert.deepEqual(await ask({ ids: [1] }), [null, null, null, null])
  app.usdRates = async () => { throw new Error("no rates") }
  assert.deepEqual(await ask({ ids: [1], store: S }), [null, null, null, null])
})
