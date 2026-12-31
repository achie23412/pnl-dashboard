// The check "is this refund really paid in Shopify": a store without an answer never holds up the others (31 Dec 2026).
// Made-up refunds. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"
import { SHOPIFY_STORES } from "../src/lib/constants.ts"

const DOWN = "Walsh & Farley", UP = "Carter & Collins"
fake("@/lib/shopify-sessions", { getShopifyToken: async (domain) => { if (domain === SHOPIFY_STORES[DOWN].domain) throw new Error("token 401"); return "test-token" } })
const { checkRefunds, refundedInShopify } = await import("../src/lib/refund-control.ts")

const m = (n) => ({ shopMoney: { amount: String(n) }, presentmentMoney: { amount: String(n) } })
const row = (id, store, order = `9${id}`) => ({ id, store, shopify_order_id: order, amount: 20, approval_status: "not_needed", shopify_status: "not_refunded", created_at: "2026-12-01T10:00:00Z", refund_date: new Date().toISOString().slice(0, 10), shopify_checked_at: `2026-12-01T00:00:${String(id).padStart(2, "0")}Z` })
globalThis.fetch = async (_url, init) => {
  const id = JSON.parse(init.body).variables.id.split("/").pop()
  return Response.json({ data: { order: id === "gone" ? null : { totalRefundedSet: m(20), totalPriceSet: m(50), refunds: [{ createdAt: "2026-12-02T10:00:00Z", totalRefundedSet: m(20) }], transactions: [] } } })
}
const status = (db, store) => db.tables.cs_refunds.filter((r) => r.store === store).map((r) => r.shopify_status)

test("a store whose login is refused doesn't stop the run: the other stores are checked", async () => {
  const db = fakeDb({ cs_refunds: [1, 2, 3, 4, 5, 6].map((i) => row(i, DOWN)).concat([7, 8].map((i) => row(i, UP))), cs_refund_history: [], sync_status: [] })
  assert.deepEqual(await checkRefunds(), { checked: 2, notRefunded: 0, refunded: 2, noAnswer: 6 })
  assert.deepEqual(status(db, UP), ["refunded", "refunded"])
  assert.deepEqual(status(db, DOWN), Array(6).fill("not_refunded")) // no answer is not a status
})

test("rows without an answer go to the back of the line, so the next run gets to the rest", async () => {
  const rows = [row(1, DOWN), row(2, UP, "gone"), row(3, UP), row(4, UP)]
  const db = fakeDb({ cs_refunds: rows, cs_refund_history: [], sync_status: [] })
  await checkRefunds(2)
  assert.deepEqual(status(db, UP), ["not_refunded", "not_refunded", "not_refunded"])
  await checkRefunds(2)
  assert.deepEqual(status(db, UP), ["not_refunded", "refunded", "refunded"])
})

test("a refused login is no answer (null), so a store credit isn't made on it", async () => {
  assert.equal(await refundedInShopify(DOWN, "91"), null)
  assert.equal((await refundedInShopify(UP, "91")).total, 20)
})
