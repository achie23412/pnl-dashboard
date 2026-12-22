// Google Price Ladders when a price list could not be read: the ladder waits, its steps stay as they are. A failed read
// looked like "USAdrop never quoted this", so a quoted product went on to its old competitor price (audit, 22 Dec 2026).
// Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

testEnv()
const STORE = "Carter & Collins", NAME = "Test Wool Coat"
const quote = { store: STORE, product_id: "11", title: NAME, price_usd: 22, updated_at: "2026-12-18T10:00:00Z" } // £17 = 28-32% at 54.95-59.95
const sync = async (fail, quotes = [quote], targets = [{ store: STORE, title: NAME }]) => {
  const row = { id: 1, store: STORE, product_name: NAME, steps: [49.95, 54.45, 59.9, 89.95], current_step: 1, status: "active", target_price: 89.95 }
  const world = fakeWorld({
    tables: { price_ladders: [row], usadrop_prices: quotes, competitor_price_targets: targets, feed_changes: [], feed_snapshot: [{ store: STORE, product_id: "11", title: NAME }] },
    hosts: { "frankfurter.dev": () => json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } }) }, fail: (table) => (table === fail ? "timeout" : null),
  })
  const { clearUsadropPrices } = await load("lib/usadrop-prices.ts")
  clearUsadropPrices()
  const { syncGoogleLadders } = await load("lib/google-ladder.ts")
  const ladder = structuredClone(row)
  const live = new Map([[STORE, new Map([["test wool coat", { price: 54.95, compareAt: null, id: "11", title: NAME }]])]])
  const notes = await syncGoogleLadders([ladder], live)
  return { ladder, note: notes.get(1), saved: world.tables.price_ladders[0] }
}

test("everything read: a quoted product goes to 28-32% COGS, an unquoted one on to its competitor price", async () => {
  const quoted = await sync(null)
  assert.ok(quoted.saved.steps.at(-1) < 65 || quoted.saved.status === "completed", JSON.stringify(quoted.saved))
  const unquoted = await sync(null, [])
  assert.equal(unquoted.note, undefined)
  assert.equal(unquoted.saved.steps.at(-1), 89.95)
})

test("USAdrop prices not read: the ladder is held and its steps are not changed", async () => {
  const { ladder, note, saved } = await sync("usadrop_prices")
  assert.match(note?.hold || "", /USAdrop prices could not be read/)
  assert.deepEqual(saved.steps, [49.95, 54.45, 59.9, 89.95])
  assert.deepEqual(ladder.steps, [49.95, 54.45, 59.9, 89.95])
})

test("competitor prices not read: an unquoted product says that, not 'no USAdrop price yet'", async () => {
  const { note, saved } = await sync("competitor_price_targets", [])
  assert.match(note?.hold || "", /Competitor prices could not be read/)
  assert.deepEqual(saved.steps, [49.95, 54.45, 59.9, 89.95])
})

test("the 07:45 run and the page stop when the ladder history can't be read: no history looked like 7 days on every price", async () => {
  const ago = (days) => new Date(Date.now() - days * 86400000).toISOString()
  const shopify = []
  const run = async (path, fail) => {
    fakeWorld({
      tables: {
        price_ladders: [{ id: 1, store: STORE, product_name: NAME, steps: [49.95, 54.95, 59.95, 64.95], current_step: 2, status: "active", target_price: 64.95, created_at: ago(20) }],
        price_ladder_log: [{ id: 1, ladder_id: 1, changed_at: ago(12) }, { id: 2, ladder_id: 1, changed_at: ago(1) }], // stepped yesterday
        usadrop_prices: [{ ...quote, price_usd: 26 }], feed_changes: [], feed_snapshot: [{ store: STORE, product_id: "11", title: NAME }],
      }, keys: { sync_status: ["key"] }, fail: (table, method) => (table === fail && method === "GET" ? "timeout" : null),
      hosts: { "frankfurter.dev": () => json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } }), "myshopify.com": (url, body, init) => {
        shopify.push(`${init.method || "GET"} ${url.pathname.split("/").pop()}`)
        return json({ products: [{ id: 11, title: NAME, variants: [{ price: "59.95", compare_at_price: null }] }], orders: [] })
      } },
    })
    const { clearUsadropPrices } = await load("lib/usadrop-prices.ts")
    clearUsadropPrices()
    const { GET } = await load(path)
    const res = await GET(Object.assign(new Request("https://dash.test/x", { headers: { authorization: "Bearer test-cron" } }), { nextUrl: new URL("https://dash.test/x"), cookies: { get: () => undefined } }))
    return { status: res.status, ...(await res.json()) }
  }
  const CRON = "app/api/cron/price-advance/route.ts"
  const fine = await run(CRON, null)
  assert.deepEqual([fine.status, fine.under_7_days, fine.stepped, fine.error], [200, 1, [], undefined])
  shopify.length = 0
  const cron = await run(CRON, "price_ladder_log")
  assert.deepEqual([cron.status, shopify], [500, []])
  assert.match(cron.error, /history not read: .*timeout.*No steps today/)
  assert.deepEqual(await run("app/api/price-ladder/route.ts", "price_ladder_log"), { status: 500, error: "price_ladder_log: timeout" })
})
