// The small rules behind the supplier cost pages: the edge cases. The files that use them are tested in
// supplier-data, saved-lists, usadrop-costs, supplier-cases and cashflow-orders. (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { afterAgreed, chargedUsd, copyLifeMs, costCaseChecked, groupInvoiceRows, keepUnreadStores, orderCost, reloadHeavy, unitsInFulfilment, unitsToBuy, unreadStores } from "../src/lib/supplier-guards.ts"

test("invoice rows: a row without an address joins the order with that number, whichever comes first", () => {
  const r = (order, address, market = null) => ({ order, address, market })
  assert.deepEqual(groupInvoiceRows([r("1150", "Dublin", "IE"), r("1150", ""), r("", "")]), [{ order: "1150", rows: [0, 1] }])
  assert.deepEqual(groupInvoiceRows([r("1150", ""), r("1150", "Dublin", "IE"), r("1150", "London", "UK")]), [{ order: "1150", rows: [0, 1] }, { order: "1150", rows: [2] }])
  assert.deepEqual(groupInvoiceRows([r("1150", "Main St 1"), r("1150", " main st 1 ")]), [{ order: "1150", rows: [0, 1] }]) // country unknown, same address
})

test("units to buy: what is left, or what was shipped; an answer without currentQuantity keeps the ordered number", () => {
  assert.deepEqual([unitsToBuy(3, 1), unitsToBuy(3, 0, 2), unitsToBuy(3, 0, 5), unitsToBuy(3, null), unitsToBuy(3, 3)], [1, 2, 3, 3, 3])
  const f = (status, quantity) => ({ status, fulfillmentLineItems: { nodes: [{ quantity, lineItem: { id: "a" } }] } })
  assert.equal(unitsInFulfilment([f("SUCCESS", 1), f("CANCELLED", 1), f("SUCCESS", 1)]).get("a"), 2)
})

test("ShipGoods rows: a refund gets a minus, a charge is always a cost, a fee adds up", () => {
  assert.deepEqual([chargedUsd(-12, "order_charge"), chargedUsd(-12, null), chargedUsd(5, "refund"), chargedUsd(-2, "fee"), chargedUsd(null, "refund")], [12, 12, -5, 2, 0])
  assert.deepEqual([orderCost(0, true, 9), orderCost(0, false, 9), orderCost(undefined, false, 9), orderCost(7, true, 9), orderCost(undefined, false, null)], [0, 9, 9, 7, null])
})

test("agreed prices: no date or no agreement day means nothing is asked back", () => {
  assert.equal(afterAgreed("2026-12-22T09:00:00Z", "2026-12-22"), true) // the same day counts
  assert.equal(afterAgreed("2026-12-22T09:00:00Z", "2026-12-22T08:00:00Z"), false)
  assert.equal(afterAgreed("2026-12-22T09:00:00Z", null), false)
  assert.equal(afterAgreed(undefined, "2026-12-22"), false)
})

test("a store on ShipGoods isn't held open by a USAdrop failure, and the other way around", () => {
  const read = { usadropOk: false, pricesOk: true, ratesOk: true, shipgoodsOk: true, unread: new Set(["A"]) }
  assert.equal(costCaseChecked({ supplier: "shipgoods", store: "L" }, read), true)
  assert.equal(costCaseChecked({ supplier: "usadrop", store: "B" }, read), false)
  assert.equal(costCaseChecked({ supplier: "usadrop", store: "A", mode: "shipgoods" }, read), false)
  assert.equal(costCaseChecked({ supplier: "usadrop", store: "B", mode: "shipgoods" }, read), true)
})

test("older lines: at most 24 hours, only for the store that failed, never from a copy that missed the store too", () => {
  const now = Date.parse("2026-12-22T12:00:00Z"), at = "2026-12-22T11:00:00Z"
  const old = { products: [{ store: "A", n: 1 }, { store: "B", n: 1 }], generated_at: at }
  assert.deepEqual(keepUnreadStores([{ store: "A", n: 2 }, { store: "B", n: 2 }], ["A"], old, now), { products: [{ store: "B", n: 2 }, { store: "A", n: 1 }], unread: { A: at } })
  assert.deepEqual(keepUnreadStores([{ store: "A", n: 2 }], ["A"], { ...old, generated_at: "2026-12-21T11:00:00Z" }, now), { products: [{ store: "A", n: 2 }], unread: { A: null } })
  assert.equal(keepUnreadStores([], ["A"], { ...old, usadrop_errors: ["A: HTTP 429"], usadrop_unread: { A: null } }, now).unread.A, null)
  assert.equal(keepUnreadStores([], ["A"], { ...old, usadrop_errors: ["A: HTTP 429"] }, now).unread.A, null) // saved by the old code
  assert.equal(keepUnreadStores([], ["A"], null, now).unread.A, null)
  assert.deepEqual([copyLifeMs([]), copyLifeMs(undefined), copyLifeMs(["x"])], [70 * 60_000, 70 * 60_000, 10 * 60_000])
})

test("cashflow: a stopped store and a store Windsor had are not missing", () => {
  assert.deepEqual(unreadStores(["a", "b", "c"], ["b"], { a: "Walsh & Farley", c: "Blinky" }, { Blinky: "2026-11-26" }), ["Walsh & Farley"])
})

test("a list that reads every store from Shopify isn't reloaded by a tick or by each save", () => {
  assert.deepEqual(["tick", "change", "focus", "sync", "fresh"].filter(reloadHeavy), ["focus", "sync", "fresh"])
})
