// The Drafting list's price advice (owner, 2 Jan 2027: "go fix all"): not for a product on a Price Ladder or with a new price in
// the last 7 days, "duplicate only" at 28-32% COGS, and no price advice at all when that can't be read. Real server code,
// fake database, made-up products. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const WF = "Walsh & Farley", CC = "Carter & Collins"
const world = { rows: [], incomplete: [], errors: [] }
fake("@/lib/cron-health", { cronLogged: (_job, run) => run, recordRun: async () => {} })
fake("@/lib/draft-pattern-server", { learnPattern: async () => ({}) })
fake("@/lib/gmc-health", { feedRoomToday: async () => ({ [WF]: { limit: 40, used: 0, left: 1, draftsLeft: 40, pct: 15 } }) })
fake("@/lib/google-product-metrics", { googleProductMetrics: async () => world })
fake("@/lib/feed-watch", { productStatusMap: async () => ({}) })
const { GET } = await import("../src/app/api/drafting-products/route.ts")
const { clearUsadropPrices } = await import("../src/lib/usadrop-prices.ts")
const ago = (days) => new Date(Date.now() - days * 86400000).toISOString()

const m = (x) => ({ spend_7d: 0, spend_14d: 0, spend_30d: 60, clicks_7d: 0, clicks_14d: 0, clicks_30d: 0, cpc_30d: 0.4, sales_7d: 0, sales_14d: 1, sales_30d: 2, revenue_7d: 0, revenue_14d: 0, revenue_30d: 90, roas_7d: 0, roas_14d: 0, roas_30d: 1.5, ...x })
const product = (id, title, x = {}, store = WF) => ({ store, id, title, metrics: m(x) })
const snap = (id, title, price_sig, store = WF) => ({ store, product_id: id, title, price_sig, status: "active", status_changed_at: null })
// €1 = $1.10 = £0.85. USAdrop's $16.50 = €15 or £12.75
const rates = async () => Response.json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } })
const list = async (rows, tables = {}, fail) => {
  clearUsadropPrices()
  globalThis.fetch = rates
  Object.assign(world, { rows })
  const db = fakeDb({ feed_snapshot: rows.map((r) => snap(r.id, r.title, "39.95,39.95", r.store)), feed_changes: [], price_changes: [], price_ladders: [], usadrop_prices: [], listing_jobs: [], sync_status: [], ...tables })
  if (fail) db.fail = (t) => fail[t] || null
  const j = await (await GET(new Request("https://dash.test/api/drafting-products"))).json()
  return { j, lines: Object.values(j.by_store).flat().map((c) => [c.product_title, c.action]), waiting: j.price_waiting.map((p) => p.product_title) }
}
const usd = (id, price_usd, store = WF) => ({ store, product_id: id, title: null, price_usd, updated_at: ago(3), updated_by: "listing-quote" })

test("on an active ladder, also under its old name, or a new price in the last 7 days: left out, and said in one line", async () => {
  const rows = [product("1", "Coat – Wool"), product("2", "Boots"), product("3", "Hat"), product("4", "Scarf"), product("5", "Gloves"), product("6", "Belt")]
  const { j, lines, waiting } = await list(rows, {
    price_ladders: [{ id: 1, store: WF, product_name: "Old Coat", status: "active" }, { id: 2, store: WF, product_name: "Hat", status: "completed" }, { id: 3, store: CC, product_name: "Belt", status: "active" }],
    feed_changes: [
      { id: 1, store: WF, product_id: "1", title: "Coat – Wool", kind: "title", status: "applied", old_value: "Old Coat", new_value: "Coat – Wool", applied_at: ago(20) },
      { id: 2, store: WF, product_id: "2", title: "Boots", kind: "price", status: "applied", old_value: "39.95", new_value: "44.95", applied_at: ago(6.9) },
      { id: 3, store: WF, product_id: "4", title: "Scarf", kind: "price", status: "applied", old_value: "39.95", new_value: "44.95", applied_at: ago(7.1) },
      { id: 4, store: WF, product_id: "5", title: "Gloves", kind: "price", status: "applied", old_value: "39.95", new_value: "39.95", applied_at: ago(1) }, // the same price: a compare-at fix
    ],
  })
  assert.deepEqual(waiting, ["Coat – Wool", "Boots"])
  assert.deepEqual(lines, [["Hat", "raise_price"], ["Scarf", "raise_price"], ["Gloves", "raise_price"], ["Belt", "raise_price"]])
  assert.deepEqual([j.summary.actionable, j.summary.raise_price, j.errors], [4, 4, []])
})

test("at 28-32% COGS of every size: the price is right, duplicate only; outside it, or no USAdrop price: the rule as it was", async () => {
  // €15 of €49.95 = 30.0%, of €39.95 = 37.5%; £12.75 of £44.95 = 28.4%; 46.95 = 31.9% and 46.80 = 32.1%
  const rows = [product("1", "Right"), product("2", "Too low"), product("3", "No quote"), product("4", "Pounds", {}, CC), product("5", "One size off"), product("6", "Down", { roas_30d: 2.1, roas_14d: 2, roas_7d: 1.5 })]
  const { j, lines } = await list(rows, {
    feed_snapshot: [snap("1", "Right", "49.95,49.95"), snap("2", "Too low", "39.95"), snap("3", "No quote", "49.95"), snap("4", "Pounds", "44.95", CC), snap("5", "One size off", "49.95,59.95"), snap("6", "Down", "46.95,49.95")],
    usadrop_prices: [usd("1", 16.5), usd("2", 16.5), usd("4", 16.5, CC), usd("5", 16.5), usd("6", 16.5)],
  })
  assert.deepEqual(Object.fromEntries(lines), { Right: "duplicate", "Too low": "raise_price", "No quote": "raise_price", Pounds: "duplicate", "One size off": "raise_price", Down: "duplicate" })
  const all = Object.values(j.by_store).flat(), of = (t) => all.find((c) => c.product_title === t)
  assert.equal(of("Right").reason, "30d ROAS 1.50 < 1.9 on €60 spend. COGS is 30% of the price: the price is right, duplicate only")
  assert.equal(of("Down").reason, "Downtrend: 30d 2.10 → 14d 2.00 → 7d 1.50. COGS is 30-31.9% of the price: the price is right, duplicate only")
  assert.deepEqual([j.summary.duplicate, j.summary.raise_price], [3, 3])
  // a copy is a draft: it takes no place in today's feed room (1 left at W&F) and has no "+10%" in its ranking
  assert.deepEqual([of("Right").when, of("Right").priority], [undefined, undefined])
  assert.equal(all.filter((c) => c.when === "today").length, 1)
})

test("ladders, price changes or USAdrop's prices not read: no price advice, and it says so; drafts stay", async () => {
  const rows = [product("1", "Coat"), product("2", "Boots", { roas_30d: 0.8 })]
  for (const t of ["price_ladders", "feed_changes", "price_changes", "usadrop_prices", "listing_jobs", "feed_snapshot"]) {
    const { j, lines, waiting } = await list(rows, {}, { [t]: "down" })
    assert.deepEqual([lines, waiting], [[["Boots", "draft"]], []], t)
    assert.equal(j.errors.length, 1, t)
    assert.match(j.errors[0], /^No price advice for 1 product: it isn't known which prices are busy or right already \(/, t)
  }
})

test("no price lines = nothing extra is read", async () => {
  const { j, lines } = await list([product("2", "Boots", { roas_30d: 0.8 })], {}, { price_ladders: "down" })
  assert.deepEqual([lines, j.errors], [[["Boots", "draft"]], []])
})
