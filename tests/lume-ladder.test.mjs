// Lumé's prices and Price Ladders (31 Dec 2026): a price change from here only reaches the US dollar price, so its result
// says that and the 07:45 run makes no Lumé steps; and a step looks at the live price first. The real server code with a
// fake Shopify and database. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

testEnv()
const ago = (days) => new Date(Date.now() - days * 86400000).toISOString()
const US = /US dollar price only, the 6 country prices are unchanged/
const LUME = "LUMEGLASSES", BLINKY = "Blinky", NAME = "Test Frames"
const { movedPrice } = await load("lib/price-ladder-check.ts")

// One shop with one product at `price`; a price change is kept, so it is read back. asked = every call that changes something
function shop({ store = LUME, price = 59.95, current_step = 1, since = 12, noPrice = false }) {
  let now = price
  const changed = []
  const ladder = { id: 1, store, product_name: NAME, steps: [54.95, 59.95, 64.95, 69.95], current_step, status: "active", target_price: 69.95, max_drop_pct: 15, created_at: ago(30) }
  const world = fakeWorld({
    tables: { price_ladders: [ladder], price_ladder_log: current_step ? [{ id: 1, ladder_id: 1, changed_at: ago(since) }] : [], price_changes: [], feed_changes: [], feed_snapshot: [] }, keys: { sync_status: ["key"] },
    hosts: { "frankfurter.dev": () => json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } }), "myshopify.com": (url, body) => {
      if (url.pathname.endsWith("graphql.json")) {
        if (/productVariantsBulkUpdate/.test(body?.query)) { now = Number(body.variables.variants[0].price); changed.push(now); return json({ data: { productVariantsBulkUpdate: { userErrors: [] } } }) }
        return json({ data: { product: { variants: { nodes: [{ id: "v1", price: now.toFixed(2), compareAtPrice: null }], pageInfo: { hasNextPage: false } } } } })
      }
      const p = { id: 11, title: NAME, status: "active", variants: noPrice ? [] : [{ price: now.toFixed(2), compare_at_price: null }] }
      return json({ products: [p], product: p, orders: [] })
    } },
  })
  return { ladder: () => world.tables.price_ladders[0], changed }
}
const get = async (path) => {
  const { GET } = await load(path)
  return (await GET(Object.assign(new Request("https://dash.test/x", { headers: { authorization: "Bearer test-cron" } }), { nextUrl: new URL("https://dash.test/x"), cookies: { get: () => undefined } }))).json()
}
const cron = () => get("app/api/cron/price-advance/route.ts")
const page = async () => (await get("app/api/price-ladder/route.ts")).ladders[0]
const step = async (s) => (await load("lib/product-apply.ts")).applyLadderStep(s.ladder(), "test", "target")

test("the 07:45 run makes no Lumé step, says why, and stays green; another store's step still goes", async () => {
  const lume = shop({})
  const r = await cron()
  assert.deepEqual([r.error, r.stepped, r.results.map((x) => x.status), lume.changed, lume.ladder().current_step], [undefined, [], ["hold"], [], 1])
  assert.match(r.results[0].reason, US)
  const blinky = shop({ store: BLINKY })
  const b = await cron()
  assert.deepEqual([b.error, b.stepped[0]?.ok, blinky.changed, blinky.ladder().current_step], [undefined, true, [64.95], 2])
  assert.doesNotMatch(b.stepped[0].msg, US)
})

test("the page: a Lumé step that is ready can be clicked, and never says it goes by itself", async () => {
  shop({})
  const ready = await page()
  assert.equal(ready.can_advance, true)
  assert.match(ready.advance_reason, US)
  assert.match(ready.advance_reason, /doesn't go by itself/)
  assert.match(ready.by_hand, US)
  shop({ since: 3 })
  const early = await page()
  assert.equal(early.can_advance, false)
  assert.match(early.advance_reason, /more days on this price.*doesn't go by itself/)
  shop({ store: BLINKY })
  const other = await page()
  assert.deepEqual([other.can_advance, other.by_hand], [true, undefined])
  assert.match(other.advance_reason, /Goes to Shopify by itself/)
})

test("Product Actions: a Lumé step is one to tick, not one that goes at 07:45", async () => {
  const { ladderAlerts, waitingLadders } = await load("lib/product-alerts.ts")
  const l = { id: 1, store: LUME, product_name: NAME, current_price: 59.95, next_price: 64.95, is_last: false, can_advance: true, advance_reason: "Orders held", status: "active", by_hand: "US dollar price only, the 6 country prices are unchanged" }
  assert.match(ladderAlerts([l], () => "$")[0].fix, /^Tick it.*US dollar price only/)
  assert.match(ladderAlerts([{ ...l, by_hand: undefined }], () => "$")[0].fix, /by itself at 07:45/)
  const [w] = waitingLadders([{ ...l, can_advance: false, ready_at: "2099-01-01T06:45:00.000Z" }], () => "$")
  assert.match(w.why, /doesn't go by itself: US dollar price only/)
})

test("every Lumé price change says it is the US dollar price only", async () => {
  const s = shop({})
  const r = await step(s)
  assert.deepEqual([r.ok, s.changed, s.ladder().current_step], [true, [64.95], 2])
  assert.match(r.msg, US)
  const { setPrice } = await load("lib/product-apply.ts")
  assert.match(await setPrice(LUME, "11", 64.95, 74.95), US)
  shop({ store: BLINKY })
  assert.doesNotMatch(await setPrice(BLINKY, "11", 59.95, 74.95), US)
})

test("a price changed in Shopify holds the ladder: no step, shown on the page, and the run doesn't go red", async () => {
  // 79.95 by hand: the next step (64.95) would have lowered it
  const s = shop({ store: BLINKY, price: 79.95 })
  const r = await cron()
  assert.deepEqual([r.error, r.stepped[0].ok, s.changed, s.ladder().current_step], [undefined, false, [], 1])
  assert.equal(r.stepped[0].msg, "Price was changed in Shopify to 79.95: check this ladder")
  const l = await page()
  assert.deepEqual([l.can_advance, l.orders_dropped, l.ready_at], [false, false, null])
  assert.match(l.advance_reason, /^Held: Price was changed in Shopify to 79\.95: check this ladder \(the ladder is on 59\.95\)/)
  // Already at the next step's price: a step would be counted that never happened
  const same = shop({ price: 64.95 })
  assert.deepEqual([(await step(same)).msg, same.changed, same.ladder().current_step], ["Price was changed in Shopify to 64.95: check this ladder", [], 1])
  // A real problem still makes the run red
  shop({ store: BLINKY, noPrice: true })
  assert.match((await cron()).error, /live price couldn't be read/)
})

test("before the first step the start is the average price it sold at: only a price at or past the next step stops it", () => {
  const steps = [52.3, 59.95, 64.95]
  assert.deepEqual([49.95, 52.3, 54.95].map((p) => movedPrice(steps, 0, [p])), [null, null, null])
  assert.deepEqual([59.95, 79.95].map((p) => movedPrice(steps, 0, [p])), [59.95, 79.95])
  assert.deepEqual([movedPrice([64.95, 59.95], 0, [59.95]), movedPrice([64.95, 59.95], 0, [62.95])], [59.95, null])
  // On a step: any other price, also on one variant
  assert.equal(movedPrice(steps, 1, [59.95, 59.95]), null)
  assert.equal(movedPrice(steps, 1, [59.95, 54.95]), 54.95)
})
