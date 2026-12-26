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
const { launchCost, costTone, bestSupplier, canEstimate } = await import("../src/lib/launch-cost.ts")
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
