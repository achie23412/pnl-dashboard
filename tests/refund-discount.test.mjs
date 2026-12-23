// "Not verified" on refunds that were paid back in full (owner, 23 Dec 2026): logged at the price before the order's
// discount, refunded at the price the customer paid. Made-up orders. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

fake("@/lib/shopify-sessions", { getShopifyToken: async () => "test-token" })
const { checkRefunds } = await import("../src/lib/refund-control.ts")

const both = (amount, customer = amount, cur = "EUR") => ({ shop_money: { amount: String(amount), currency_code: "EUR" }, presentment_money: { amount: String(customer), currency_code: cur } })
const line = (list, paid, quantity = 1) => ({ quantity, subtotal_set: both(paid), line_item: { price_set: both(list) } })
const back = (amount, lines, status = "success", currency = "EUR") => ({ refund_line_items: lines, transactions: [{ kind: "refund", status, amount: String(amount), currency }] })

// One order in the log and in Shopify → the row after the check, the history lines and how often the items were read
async function check({ logged, refunds, orderTotal = 200, itemsFail = false, rate = 1 }) {
  const rows = [].concat(logged).map((amount, i) => ({ id: i + 1, store: "Walsh & Farley", shopify_order_id: "900001", amount, approval_status: "not_needed", shopify_status: "partial", created_at: "2026-12-18T10:00:00Z", refund_date: new Date().toISOString().slice(0, 10), shopify_checked_at: null }))
  const db = fakeDb({ cs_refunds: rows, cs_refund_history: [], sync_status: [] })
  const sum = (status) => refunds.flatMap((r) => r.transactions).filter((t) => t.status === status).reduce((a, t) => a + Number(t.amount), 0)
  const m = (n) => ({ shopMoney: { amount: String(n / rate) }, presentmentMoney: { amount: String(n) } })
  let reads = 0
  globalThis.fetch = async (url) => {
    if (String(url).includes("/refunds.json")) { reads++; return itemsFail ? new Response("", { status: 500 }) : Response.json({ refunds }) }
    return Response.json({ data: { order: {
      totalRefundedSet: m(sum("success")), totalPriceSet: m(orderTotal), refunds: [{ createdAt: "2026-12-18T17:50:26Z", totalRefundedSet: m(sum("success")) }],
      transactions: refunds.flatMap((r) => r.transactions).map((t) => ({ kind: "REFUND", status: t.status.toUpperCase(), createdAt: "2026-12-18T17:50:26Z", amountSet: m(Number(t.amount)) })),
    } } })
  }
  await checkRefunds()
  return { status: db.tables.cs_refunds.map((r) => r.shopify_status), row: db.tables.cs_refunds[0], history: db.tables.cs_refund_history, reads }
}

test("logged before the discount, refunded what the customer paid = refunded; the logged amount stays as typed", async () => {
  const a = await check({ logged: 49.95, refunds: [back(42.46, [line(49.95, 42.46)])], orderTotal: 63.67 })
  assert.deepEqual(a.status, ["refunded"])
  assert.equal(a.row.amount, 49.95)
  assert.equal(a.row.shopify_refunded, 42.46)
  assert.equal(a.history[0].changes.note, "Logged 49.95 is the price before the discount of 7.49. The customer paid 42.46 and got all of it back.")
  assert.deepEqual((await check({ logged: 39.95, refunds: [back(33.96, [line(39.95, 33.96)])], orderTotal: 39.95 })).status, ["refunded"])
  assert.deepEqual((await check({ logged: 99.9, refunds: [back(84.92, [line(49.95, 84.92, 2)])] })).status, ["refunded"], "two pieces")
})

test("a refund that is really too small stays 'partly refunded'", async () => {
  assert.deepEqual((await check({ logged: 49.95, refunds: [back(20, [])] })).status, ["partial"], "no items on the refund")
  assert.deepEqual((await check({ logged: 49.95, refunds: [back(20, [line(49.95, 42.46)])] })).status, ["partial"], "less than they paid")
  assert.deepEqual((await check({ logged: 49.95, refunds: [back(42.46, [line(42.46, 42.46)])] })).status, ["partial"], "no discount on the item")
  assert.deepEqual((await check({ logged: 80, refunds: [back(42.46, [line(49.95, 42.46)])] })).status, ["partial"], "one of two items")
  assert.deepEqual((await check({ logged: 45, refunds: [back(42.46, [line(49.95, 42.46)])] })).status, ["partial"], "another difference than the discount")
})

test("still processing = pending, two logs on one order count together, no answer = unchanged", async () => {
  const p = await check({ logged: 49.95, refunds: [back(42.46, [line(49.95, 42.46)], "pending")] })
  assert.deepEqual([p.status, p.history.length], [["pending"], 0])
  assert.deepEqual((await check({ logged: [49.95, 5], refunds: [back(5, []), back(42.46, [line(49.95, 42.46)])] })).status, ["refunded", "refunded"])
  assert.deepEqual((await check({ logged: 49.95, refunds: [back(42.46, [line(49.95, 42.46)])], itemsFail: true })).status, ["partial"])
})

test("logged in the customer's currency; amounts that already match don't read the items", async () => {
  const usd = { quantity: 1, subtotal_set: both(40, 80, "AUD"), line_item: { price_set: both(50, 100, "AUD") } }
  assert.deepEqual((await check({ logged: 100, refunds: [back(80, [usd], "success", "AUD")], orderTotal: 300, rate: 2 })).status, ["refunded"])
  const same = await check({ logged: 42.46, refunds: [back(42.46, [line(49.95, 42.46)])] })
  assert.deepEqual([same.status, same.reads, same.history.length], [["refunded"], 0, 0])
})
