// One USAdrop quote row per product, whatever the number of stores it's listed in (src/lib/quote-rows.ts). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { quoteRowsToAdd } from "../src/lib/quote-rows.ts"

const L = "https://shop.example.com/products/cable-knit-cardigan"
const row = (country, price = "", note = "", prices) => ({ link: L, country, price, note, ...(prices ? { prices } : {}) })

test("a product listed in two stores gets one row (the first store's country)", () => {
  assert.deepEqual(quoteRowsToAdd([], [{ link: L, country: "IE" }, { link: L + "?variant=1", country: "UK" }]), [{ link: L, country: "IE" }])
})

test("a row not answered yet: no second row for another country", () => {
  assert.deepEqual(quoteRowsToAdd([row("IE")], [{ link: L, country: "IE" }, { link: L, country: "UK" }]), [])
})

test("answered with the other country's price: no new row", () => {
  assert.deepEqual(quoteRowsToAdd([row("IE", "18.5", "", { UK: "19.2" })], [{ link: L, country: "GB" }]), [])
})

test("answered without the other country's price: that country gets its own row", () => {
  assert.deepEqual(quoteRowsToAdd([row("IE", "18.5")], [{ link: L, country: "UK" }, { link: L, country: "US" }]), [{ link: L, country: "UK" }])
})

test("not in stock for one country: the other country is asked once", () => {
  assert.deepEqual(quoteRowsToAdd([row("IE", "no")], [{ link: L, country: "UK" }]), [{ link: L, country: "UK" }])
  assert.deepEqual(quoteRowsToAdd([row("IE", "no"), row("UK")], [{ link: L, country: "UK" }]), [])
})

test("different products each get their row", () => {
  const M = "https://other.example.com/products/wool-coat"
  assert.deepEqual(quoteRowsToAdd([row("IE")], [{ link: M, country: "US" }, { link: L, country: "IE" }]), [{ link: M, country: "US" }])
})
