// Size chart labels: every letter size shows its market number (owner, 19 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { chartLabel, letterSize, sizeFixFor, standardSize, SIZE_ORDER } from "../src/lib/size-format.ts"

test("XS has its number in every store, like the other sizes", () => {
  assert.equal(chartLabel("Carter & Collins", "XS"), "XS (UK 6/8)")
  assert.equal(chartLabel("Walsh & Farley", "xs"), "XS (UK 6/8)")
  assert.equal(chartLabel("Susan & Allen", "XS"), "XS (US 0-2)")
  assert.equal(chartLabel("Walsh & Farley", "S"), "S (UK 8/10)")
  for (const st of ["Carter & Collins", "Walsh & Farley", "Susan & Allen"]) for (const l of SIZE_ORDER) assert.match(chartLabel(st, l), /^\w+ \((UK|US) \d/)
})
test("a label that is already right stays the same; a chest size in the name becomes the store's number", () => {
  for (const l of ["XS (UK 6/8)", "2XL (UK 16/18)"]) assert.equal(chartLabel("Carter & Collins", l), l)
  assert.equal(chartLabel("Susan & Allen", "XS (US 0-2)"), "XS (US 0-2)")
  assert.equal(chartLabel("Susan & Allen", "2XS (US 00)"), "2XS (US 00)")
  // The product's own numbers (an item that runs small) are kept
  for (const l of ["XS (UK 4–6 / US 0–2)", "M (UK 8 / US 4)"]) assert.equal(chartLabel("Carter & Collins", l), l)
  assert.equal(chartLabel("Walsh & Farley", "S | 35 - 38"), "S (UK 8/10)")
  assert.equal(chartLabel("Walsh & Farley", "2XL / 48 - 52"), "2XL (UK 16/18)")
})
test("shoe, waist and double sizes are left alone", () => {
  for (const l of ["UK 6", "UK 6 / EU 39", "32", "36 Regular", "XS-S", "S/M", "39 (5)", "One Size", "1XL (US 18–20)"]) {
    assert.equal(letterSize(l), null, l)
    assert.equal(chartLabel("Carter & Collins", l), l)
  }
})
test("the chart rules never rename a variant size on the product", () => {
  for (const l of ["XS | 32 - 34", "M / 39 - 41", "7XL", "8XL"]) {
    assert.equal(standardSize(l), l)
    assert.equal(sizeFixFor([{ name: "Size", values: [l, "S"] }]), null)
  }
  assert.equal(sizeFixFor([{ name: "Size", values: ["XS", "S", "M", "L", "XL", "2XL"] }]), null)
  assert.equal(chartLabel("Walsh & Farley", "8XL"), "8XL (UK 28/30)")
  assert.equal(chartLabel("Walsh & Farley", "XS | 32 - 34"), "XS (UK 6/8)")
})
