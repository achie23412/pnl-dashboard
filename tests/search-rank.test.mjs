// The menu search: which results come first
import test from "node:test"
import assert from "node:assert/strict"
import { productsFirst } from "../src/lib/search-rank.ts"

const orders = [{ order: "#1001", customer: "Test Person" }, { order: "#2002", customer: null }]

test("a product name shows products above the orders that contain it", () => {
  assert.equal(productsFirst("puffer jacket", orders, 8), true)
})
test("a customer name or order number shows orders first", () => {
  assert.equal(productsFirst("person", orders, 3), false)
  assert.equal(productsFirst("1001", orders, 3), false)
  assert.equal(productsFirst("#2002", orders, 3), false)
})
test("no products found: orders first", () => {
  assert.equal(productsFirst("puffer", orders, 0), false)
})
