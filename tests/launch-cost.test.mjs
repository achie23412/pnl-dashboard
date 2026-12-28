// The estimated COGS on Product Launch (owner, 26 Dec 2026). Real files, a database in memory; AlphaShop and Claude are fake.
import test, { mock } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const IE = "Walsh & Farley", UK = "Carter & Collins", US = "Susan & Allen", AU = "Helen Downey"
mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-28T09:45:00Z") })
const world = { quotes: [], find: null, asked: [] }
fake("@/lib/product-quotes", {
  loadQuotes: async () => world.quotes,
  quoteKey: (s, u) => `${s}|${u}`, linkKey: (u) => u.replace("https://", ""),
})
fake("@/lib/links-1688", { findMatch: async (p, choose, n) => { world.asked.push(p.key); return world.find(p, choose, n) } })
process.env.ANTHROPIC_API_KEY = "test"
const { launchCost, costTone, bestSupplier, canEstimate, estPriceFix, pricedFor } = await import("../src/lib/launch-cost.ts")
const { findLaunchCosts, loadLaunchCosts } = await import("../src/lib/launch-costs.ts")

const rates = { all: { USD: 1, EUR: 0.9, GBP: 0.8, AUD: 1.5, CNY: 7 } }
const on = "2026-12-28T09:00:00.000Z"
const match = (o = {}) => ({ type: "coat", cny: 65, mid: 70, n: 3, offer: "111", on, ...o })

test("the same product on 1688: its middle price plus what USAdrop adds, in the store's currency", () => {
  const c = launchCost(US, "Women's Wool Coat", match(), rates)
  assert.equal(c.usd, 34.31) // 70/7 + 24.56 × 0.99
  assert.equal(c.cogs, 34.31)
  assert.equal(c.rough, false)
  assert.deepEqual(c.link, { offer: "111", cny: 65, n: 3 })
  assert.equal(launchCost(IE, "Women's Wool Coat", match(), rates).cogs, 37.29) // (10 + 24.56 × 1.28) × 0.9
  assert.ok(c.cogs / c.sale >= 0.28 && c.cogs / c.sale <= 0.32)
})

test("no match, or not looked up: rough, without a link", () => {
  const a = launchCost(UK, "Men's Knit Cardigan", undefined, rates), b = launchCost(UK, "Men's Knit Cardigan", { none: true, on }, rates)
  assert.deepEqual([a.rough, a.searched, a.link], [true, false, undefined])
  assert.deepEqual([b.rough, b.searched, b.cogs], [true, true, a.cogs])
})

test("never guessed: Australia, an unclear title, no rate", () => {
  assert.equal(launchCost(AU, "Women's Wool Coat", match(), rates), null)
  assert.equal(canEstimate(AU), false)
  assert.equal(launchCost(US, "Gift Card", undefined, rates), null)
  assert.equal(launchCost(US, "Women's Wool Coat", match(), { all: { USD: 1 } }), null)
})

// Owner, 28 Dec 2026, on what USAdrop adds per country and kind of product: "take it into account for estimating cogs"
const q = (store, unit_usd, o = {}) => ({ store, status: "quoted", unit_usd, in_stock: true, ...o })
test("already priced for another country: that price with this country's extra, before 1688", () => {
  const c = launchCost(UK, "Women's Wool Coat", match(), rates, pricedFor([q(US, 34.31)]))
  assert.equal(c.usd, 25.47) // item 34.31 - 24.56 × 0.99 = 9.9956, plus 24.56 × 0.63
  assert.equal(c.cogs, 20.37)
  assert.deepEqual([c.rough, c.from, c.link.offer], [false, [{ country: "US", usd: 34.31 }], "111"]) // the 1688 link stays
  assert.equal(launchCost(IE, "Women's Wool Coat", undefined, rates, pricedFor([q(US, 34.31)])).usd, 41.43)
  assert.equal(launchCost(IE, "Women's Wool Coat", undefined, rates, pricedFor([q(US, 34.31)])).rough, false) // USAdrop's own price, no 1688 needed
  // two countries = the middle of both
  const two = launchCost(IE, "Women's Wool Coat", undefined, rates, pricedFor([q(US, 34.31), q(UK, 30)]))
  assert.equal(two.usd, Math.round(((41.4324 + 45.964) / 2) * 100) / 100)
  // cheaper than what they normally add: all of it is extra, never under 0
  assert.equal(launchCost(UK, "Women's Wool Coat", undefined, rates, pricedFor([q(IE, 12.8)])).usd, 6.3)
})

test("only real USAdrop prices of other countries count", () => {
  assert.deepEqual(pricedFor([q(US, 20, { in_stock: false }), q(US, 20, { status: "no_stock", in_stock: null, prices: { UK: 18 } }), q(US, null), { store: IE, status: "waiting", unit_usd: 99 }]), [])
  // a price per country on a row that still waits for its own, and USAdrop's own price wins over an older one in the list
  assert.deepEqual(pricedFor([{ store: IE, status: "waiting", prices: { UK: 18 } }, q(US, 21, { prices: { US: 19 } })]), [{ country: "US", usd: 21 }, { country: "UK", usd: 18 }])
  const from1688 = launchCost(US, "Women's Wool Coat", match(), rates)
  assert.deepEqual(launchCost(US, "Women's Wool Coat", match(), rates, [{ country: "US", usd: 99 }]), from1688) // its own country is a quote, not an estimate
  assert.deepEqual(launchCost(US, "Women's Wool Coat", match(), rates, [{ country: "AU", usd: 99 }]), from1688) // Australia: not known what they add
  assert.equal(launchCost(AU, "Women's Wool Coat", undefined, rates, [{ country: "US", usd: 30 }]), null)
  assert.equal(launchCost(UK, "Gift Card", undefined, rates, [{ country: "US", usd: 30 }]), null)
})

test("green to 32%, orange to 40%, red above", () => assert.deepEqual([32, 33, 40, 41].map(costTone), ["green", "orange", "orange", "red"]))

test("the best supplier: sells well and no warnings, never a price far under the rest", () => {
  const o = (id, cny, sold, notes = [], tags = []) => ({ id, cny, image: "x", sold, notes, tags })
  assert.equal(bestSupplier([]), null)
  assert.equal(bestSupplier([o("a", 60, 5), o("b", 65, 4000), o("c", 15, 900)]).best.id, "b")
  const r = bestSupplier([o("a", 60, 9000, ["❗Quality refund rate is 12%"]), o("b", 62, 800, ["✅Quality refund rate is 0%"], ["Super factory"])])
  assert.equal(r.best.id, "b")
  assert.deepEqual(r.facts, { sold: 800, refund: 0, service: null, seller: "Super factory", warning: null })
  assert.equal(bestSupplier([o("a", 60, 3)]).facts.warning, "Fewer than 100 sold in the past year")
})

let n = 0
const job = (store, url, o = {}) => ({ id: ++n, store, source_url: `https://${url}`, status: "in_shopify", published_at: null, title: "Women's Wool Coat", src_title: null, images: ["https://x.test/1.jpg"], ...o })
let db
const start = (jobs, saved) => {
  world.quotes = []; world.asked = []; world.find = async () => match()
  db = fakeDb({ listing_jobs: jobs, sync_status: saved ? [{ key: "launch-costs", result: saved }] : [] })
  globalThis.__fakeApp.db = db
}

test("only what waits without a quote is looked up, once per product link, drafts first", async () => {
  start([job(IE, "a", { status: "approved" }), job(IE, "b"), job(UK, "b"), job(US, "quoted"), job(AU, "au"), job(US, "live", { published_at: on }), job(US, "fresh"), job(US, "nophoto", { images: [] })],
    { found: { fresh: match() }, failed: {} })
  world.quotes = [{ id: `${US}|https://quoted`, status: "quoted" }, { id: `${IE}|https://b`, status: "waiting" }]
  const r = await findLaunchCosts()
  assert.deepEqual(world.asked, ["b", "a"])
  assert.deepEqual([r.searched, r.matched, r.waiting, r.error], [2, 2, 0, undefined])
  assert.deepEqual(Object.keys(await loadLaunchCosts()).sort(), ["a", "b", "fresh"])
  world.asked = []; await findLaunchCosts()
  assert.deepEqual(world.asked, [])
})

test("one failure is kept for 6 hours and is no error; nothing reachable stops the run and says so", async () => {
  start([job(IE, "a"), job(IE, "b")])
  world.find = async (p) => { if (p.key === "a") throw new Error("photo gone"); return { none: true, on } }
  const r = await findLaunchCosts()
  assert.deepEqual([r.searched, r.matched, r.failed.length, r.error], [1, 0, 1, undefined])
  world.asked = []; await findLaunchCosts(); assert.deepEqual(world.asked, [])
  start(Array.from({ length: 12 }, (_, i) => job(IE, `p${i}`))); world.find = async () => { throw new Error("HTTP 503") }
  const bad = await findLaunchCosts()
  assert.match(bad.error, /HTTP 503/)
  assert.ok(world.asked.length <= 5)
})

test("a list that can't be read is an error, never an empty one", async () => {
  start([job(IE, "a")]); db.fail = (t) => (t === "sync_status" ? { message: "down" } : null)
  await assert.rejects(loadLaunchCosts(), /down/)
})

// Set to 28-32% on Product Launch (owner, 28 Dec 2026: "the prices should sync to 28-32% go make button to fix that")
const est = (cogs, sale, o = {}) => ({ usd: cogs, cogs, sale, rough: false, searched: true, ...o })
const at = (p, cost_est, o = {}) => ({ price: p, shop_price: { min: p, max: p }, cost_est, ...o })

test("a price outside 28-32% of the estimate gets the one inside it, up or down", () => {
  assert.deepEqual(estPriceFix(at(34.95, est(27.17, 89.95))), { from: 34.95, to: 89.95, pct: 77.7, newPct: 30.2 })
  assert.deepEqual(estPriceFix(at(59.95, est(9.93, 34.95))), { from: 59.95, to: 34.95, pct: 16.6, newPct: 28.4 })
  assert.equal(estPriceFix(at(34.95, est(25.11, 84.95, { rough: true }))).to, 84.95) // a rough one too
})

test("the price it gives is the estimate's own, on 4.95/9.95 and never over 32%", () => {
  for (const store of [US, UK, IE]) for (const t of ["Women's Wool Coat", "Men's Leather Sneakers", "Women's Cotton T-Shirt", "Men's Knit Cardigan"]) for (const mid of [8, 30, 70, 160]) {
    const c = launchCost(store, t, match({ mid }), rates), f = estPriceFix(at(1.95, c))
    assert.equal(f.to, c.sale)
    assert.equal(Math.round(f.to * 100) % 500, 495)
    assert.ok(f.newPct <= 32, `${store} ${t} ${mid}: ${f.newPct}`)
    assert.equal(estPriceFix(at(f.to, c)), null) // done after one click, also when a cheap item ends just under 28%
  }
})

test("nothing to change: inside the band, no estimate, not looked up on 1688 yet, no price known", () => {
  assert.equal(estPriceFix(at(89.95, est(28.18, 94.95))), null) // 31.3%
  assert.equal(estPriceFix(at(29.95, est(8.14, 29.95))), null) // 27.2%, the nearest that isn't over 32%
  assert.equal(estPriceFix(at(34.95, null)), null)
  assert.equal(estPriceFix(at(34.95, est(27.17, 89.95, { searched: false, rough: true }))), null)
  assert.equal(estPriceFix(at(34.95, est(27.17, 89.95, { searched: false, from: [{ country: "US", usd: 34 }] }))).to, 89.95) // USAdrop's own price elsewhere is enough
  assert.equal(estPriceFix({ price: null, shop_price: null, cost_est: est(27.17, 89.95) }), null)
})

test("Shopify's price counts, not the saved one; sizes with different prices get one price", () => {
  assert.equal(estPriceFix({ price: 34.95, shop_price: { min: 89.95, max: 89.95 }, cost_est: est(27.17, 89.95) }), null)
  assert.equal(estPriceFix({ price: 34.95, shop_price: null, cost_est: est(27.17, 89.95) }).from, 34.95)
  assert.equal(estPriceFix({ price: 89.95, shop_price: { min: 89.95, max: 99.95 }, cost_est: est(27.17, 89.95) }).to, 89.95)
})
