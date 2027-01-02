// A Price Ladder is only held for "orders dropped" when the step before had 3 orders or more (owner, 2 Jan 2027: "go fix
// all"): 54 of 80 ladders waited, 40 of them because about 1 order a week went to 0. The rule, the 07:45 run and the page,
// with a fake Shopify and database. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

testEnv()
const { checkLadder, LADDER_MIN_ORDERS, LADDER_MIN_DAYS } = await load("lib/price-ladder-check.ts")
const DAY = 86400000
const ago = (days) => new Date(Date.now() - days * DAY).toISOString()
const day = (days) => ago(days).slice(0, 10)

const ladder = { id: 1, store: "Test Store", product_name: "Test Dress", current_step: 1, created_at: "2026-12-01T09:00:00Z" }
const logs = [{ ladder_id: 1, changed_at: "2026-12-10T06:45:00Z" }]
const now = Date.parse("2026-12-20T06:45:00Z")
// before = units in the days up to the step, after = since
const check = (before, after, l = {}) => checkLadder({ ...ladder, ...l }, logs, async (_s, _p, from) => (from < "2026-12-10" ? before : after), now)

test("the numbers: 7 days as before, 3 orders from now on", () => assert.deepEqual([LADDER_MIN_DAYS, LADDER_MIN_ORDERS], [7, 3]))

test("1 or 2 orders going to 0 is too few to compare: ready, with the reason, and no percentage", async () => {
  const one = await check(1, 0), two = await check(2, 0)
  assert.deepEqual([one.status, one.change_pct, two.status, two.change_pct], ["ready", null, "ready", null])
  assert.match(one.reason, /^Only 1 order on the step before: too few to compare \(3 or more needed\)\. 0\/day on this step/)
  assert.match(two.reason, /^Only 2 orders on the step before/)
  assert.equal((await check(2, 1)).status, "ready") // half is a drop too, on as few
})

test("from 3 orders a drop of 15% or more still holds the price", async () => {
  const c = await check(3, 0)
  assert.deepEqual([c.status, c.change_pct], ["wait", -100])
  assert.match(c.reason, /^Orders dropped 100% \(15% or more\).*Hold this price\.$/)
  assert.equal((await check(180, 153)).status, "wait") // 15% exactly
  assert.equal((await check(180, 154)).status, "ready")
})

test("what was there stays: no orders at all, orders up, a renamed product, orders not read, under 7 days", async () => {
  assert.match((await check(0, 0)).reason, /^No orders on this step or the step before/)
  assert.deepEqual([(await check(1, 2)).status, (await check(1, 2)).change_pct], ["ready", 100])
  for (const before of [0, 1, 2, 3]) assert.equal((await check(before, 0, { renamed: true })).status, "wait")
  for (const [b, a] of [[null, 0], [1, null]]) {
    const c = await check(b, a)
    assert.deepEqual([c.status, c.change_pct], ["wait", null])
    assert.match(c.reason, /^Couldn't read the orders/)
  }
  assert.equal(await checkLadder(ladder, [{ ladder_id: 1, changed_at: "2026-12-14T06:45:00Z" }], async () => 1, now), null)
})

// n ladders at Blinky, 12 days on step 1 (59.95); sold = orders per product before that step, none since. Every ladder
// carries the check of an earlier morning: held for dropped orders
function shop(sold) {
  const changed = []
  const price = new Map(sold.map((_, i) => [11 + i, 59.95]))
  const held = { check_status: "wait", check_reason: "Orders dropped 100% (15% or more): 0/day on this step vs 0.09/day on the step before. Hold this price.", check_change_pct: -100, checked_at: ago(1) }
  const ladders = sold.map((_, i) => ({ id: i + 1, store: "Blinky", product_name: `Frame ${i + 1}`, steps: [54.95, 59.95, 64.95, 69.95], current_step: 1, status: "active", target_price: 69.95, max_drop_pct: 15, created_at: ago(40), ...held }))
  const orders = sold.flatMap((n, i) => Array.from({ length: n }, (_, k) => [100 * (i + 1) + k, day(14 + k), [[i, 1, 54.95, -1]]]))
  const copy = { v: 1, from: "2026-08-01", synced: new Date().toISOString(), full: new Date().toISOString(), products: sold.map((_, i) => [`Frame ${i + 1}`, String(11 + i)]), orders, variants: [], detail: true, net: true, paid: true }
  const world = fakeWorld({
    tables: { price_ladders: ladders, price_ladder_log: ladders.map((l) => ({ id: l.id, ladder_id: l.id, changed_at: ago(12) })), price_changes: [], feed_changes: [], feed_snapshot: [], sync_status: [{ key: "sales:Blinky", ok: true, ran_at: copy.synced, result: copy }] },
    keys: { sync_status: ["key"] },
    hosts: { "frankfurter.dev": () => json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } }), "myshopify.com": (url, body) => {
      const product = (id) => ({ id, title: `Frame ${id - 10}`, status: "active", variants: [{ price: price.get(id).toFixed(2), compare_at_price: null }] })
      if (url.pathname.endsWith("graphql.json")) {
        const id = Number(String(body.variables?.id || body.variables?.productId || "").split("/").pop())
        if (/productVariantsBulkUpdate/.test(body.query)) { price.set(id, Number(body.variables.variants[0].price)); changed.push(id); return json({ data: { productVariantsBulkUpdate: { userErrors: [] } } }) }
        return json({ data: { product: { variants: { nodes: [{ id: "v1", price: price.get(id)?.toFixed(2), compareAtPrice: null }], pageInfo: { hasNextPage: false } } } } })
      }
      const one = Number(url.pathname.match(/products\/(\d+)\.json/)?.[1])
      const title = url.searchParams.get("title")
      const all = Array.from(price.keys()).map(product).filter((p) => !title || p.title === title)
      return json(one ? { product: product(one) } : { products: all, orders: [] })
    } },
  })
  return { ladders: () => world.tables.price_ladders, changed }
}
const get = async (path) => {
  const { GET } = await load(path)
  return (await GET(Object.assign(new Request("https://dash.test/x", { headers: { authorization: "Bearer test-cron" } }), { nextUrl: new URL("https://dash.test/x"), cookies: { get: () => undefined } }))).json()
}
const cron = () => get("app/api/cron/price-advance/route.ts")
const page = async () => (await get("app/api/price-ladder/route.ts")).ladders

test("the 07:45 run checks a held ladder again: 1 order before = the step goes, 3 orders before = it stays held", async () => {
  const s = shop([1, 3])
  const r = await cron()
  assert.deepEqual([r.error, r.ready, r.wait, s.changed], [undefined, 1, 1, [11]])
  const [few, many] = s.ladders()
  assert.deepEqual([few.current_step, few.check_status, few.check_change_pct], [2, "ready", null])
  assert.deepEqual([many.current_step, many.check_status, many.check_change_pct], [1, "wait", -100])
})

test("the page keeps the check of the last morning run; a new one on few orders is ready and not 'orders dropped'", async () => {
  const s = shop([1, 3])
  assert.deepEqual((await page()).map((l) => [l.can_advance, l.orders_dropped]), [[false, true], [false, true]]) // as saved, until 07:45
  for (const l of s.ladders()) Object.assign(l, { check_status: null, checked_at: null })
  const [few, many] = await page()
  assert.deepEqual([few.can_advance, few.orders_dropped, few.orders_drop_pct, many.can_advance, many.orders_dropped], [true, false, null, false, true])
  assert.match(few.advance_reason, /^Only 1 order on the step before: too few to compare \(3 or more needed\)\. .*Goes to Shopify by itself in the next morning run \(07:45\)/)
})

test("after 4 minutes the run starts no new step: the rest stays ready for the next morning and the run isn't red", async () => {
  const s = shop([1, 1, 1])
  const real = Date.now
  let late = 0
  Date.now = () => real() + late
  // the first step takes 4 minutes
  const before = globalThis.fetch
  globalThis.fetch = async (input, init) => { const r = await before(input, init); if (s.changed.length) late = 241_000; return r }
  try {
    const r = await cron()
    assert.deepEqual([r.error, r.stepped.length, r.ready, s.changed, r.next_morning], [undefined, 1, 3, [11], ["Frame 2 (Blinky)", "Frame 3 (Blinky)"]])
    assert.deepEqual(s.ladders().map((l) => [l.current_step, l.check_status]), [[2, "ready"], [1, "ready"], [1, "ready"]])
  } finally { Date.now = real; globalThis.fetch = before }
})
