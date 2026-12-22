// Saving a price change on the Prices tab (POST /api/price-suggestions) against the 7-day wait (audit, 22 Dec 2026).
// Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv } from "./_fake-world.mjs"

testEnv()
const STORE = "Carter & Collins"
const twoDays = new Date(Date.now() - 2 * 86400000).toISOString()
const inShopify = (to) => ({ id: 1, store: STORE, product_id: "11", title: "Test Coat", kind: "price", status: "applied", old_value: "49.95", new_value: to, applied_at: twoDays, created_at: twoDays })
const save = async (feed, saved = [], extra = {}) => {
  const world = fakeWorld({ tables: { feed_changes: feed, price_changes: saved, price_ladders: [], price_ladder_log: [], feed_snapshot: [{ store: STORE, product_id: "11", title: "Test Coat" }] } })
  const { POST } = await load("app/api/price-suggestions/route.ts")
  const body = { product_name: "Test Coat", store: STORE, product_id: "11", old_price: 49.95, new_price: 54.95, change_pct: 10, rule: "cogs_target", ...extra }
  const res = await POST({ json: async () => body })
  return { status: res.status, rows: world.tables.price_changes.length, ladders: world.tables.price_ladders.length }
}

test("the price was put in Shopify by hand first and then saved here: saved, with its ladder", async () => {
  const steps = { target_price: 59.95, all_steps: [{ price: 54.95 }, { price: 59.95 }] }
  assert.deepEqual(await save([inShopify("54.95,54.95")], [], steps), { status: 200, rows: 1, ladders: 1 })
})

test("another price two days ago, or the same one saved before: refused, nothing saved", async () => {
  assert.deepEqual(await save([inShopify("52.95")]), { status: 429, rows: 0, ladders: 0 })
  const before = [{ id: 1, store: STORE, product_name: "Test Coat", old_price: 49.95, new_price: 54.95, status: "applied", rule: "cogs_target", created_at: twoDays }]
  assert.deepEqual(await save([inShopify("54.95")], before), { status: 429, rows: 1, ladders: 0 })
})
