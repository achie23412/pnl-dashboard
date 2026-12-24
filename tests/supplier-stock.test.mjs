// What a supplier's "out of stock" takes offline (src/lib/supplier-stock-words.ts). Run: npm test
// Owner, 21 Dec 2026: USAdrop said "this color is out of stock" / "This color needs to be taken down" for a jacket in Blue
// → that colour in every size goes offline through Product Actions.
import { test } from "node:test"
import assert from "node:assert/strict"
import { scopeOf, lineFor, colourOf, backInStock } from "../src/lib/supplier-stock-words.ts"

test("the supplier's own words decide colour or one variant", () => {
  for (const t of ["this color is out of stock. Please contact the customer to see if they would accept a different color", "This color needs to be taken down.",
    "This product is out of stock in this color. Would it be okay to ship it in a different color?", "We've looked, but we couldn't find this colour available on the market right now"]) {
    assert.equal(scopeOf(t), "colour", t)
  }
  for (const t of ["out of stock", "size not available: XL", "this size is out of stock", "this color in size XL is out of stock", "sold out", ""]) {
    assert.equal(scopeOf(t), "variant", t)
  }
})

test("the order line comes from the case's own product text, never a guess", () => {
  const one = [{ title: "Women's Retro Stripe Puffer Jacket – Hooded Zip Front Ribbed Cuffs", variant_title: "Blue / XL" }]
  assert.equal(lineFor(one, "anything"), one[0])
  const two = [{ title: "Linen Shirt" }, { title: "Pleated Trousers" }]
  assert.equal(lineFor(two, "1x Pleated  Trousers (Black / M)"), two[1])
  assert.equal(lineFor(two, "1x Wool Coat (Grey / L)"), null)
  assert.equal(lineFor([{ title: "Shirt" }, { title: "Shirt Dress" }], "1x Shirt Dress (Red / S)"), null) // both match: left out
  assert.equal(lineFor([], "x"), null)
})

test("colour comes from the variant's Color/Colour option only", () => {
  assert.deepEqual(colourOf([{ name: "Color", value: "Blue" }, { name: "Size", value: "XL" }]), { option: "Color", value: "Blue" })
  assert.deepEqual(colourOf([{ name: "Size", value: "M" }, { name: "Colour", value: "Teal" }]), { option: "Colour", value: "Teal" })
  assert.equal(colourOf([{ name: "Size", value: "M" }]), null)
  assert.equal(colourOf([{ name: "Title", value: "Default Title" }]), null)
})

test("the whole style, or every size of a colour (24 Dec 2026)", () => {
  for (const t of ["The entire style is out of stock", "sorry, the whole product is sold out", "all colors and sizes are out of stock", "All colours are currently not available"]) assert.equal(scopeOf(t), "whole", t)
  for (const t of ["all sizes are out of stock", "all sizes of this color are sold out"]) assert.equal(scopeOf(t), "colour", t)
  for (const t of ["the whole size is out of stock", "all sizes are available except M", "the entire order is late"]) assert.equal(scopeOf(t), "variant", t)
})
test("back in stock is only what is so now", () => {
  for (const t of ["It's back in stock", "in stock again, will ship tomorrow", "restocked", "not out of stock any more, back in stock now"]) assert.equal(backInStock(t), true, t)
  for (const t of ["will be back in stock next week", "we ship once it's back in stock", "is it back in stock?", "blue is out of stock, green is back in stock", "not back in stock", "back in stock in 2 weeks", "It isn't restocked"]) assert.equal(backInStock(t), false, t)
})
