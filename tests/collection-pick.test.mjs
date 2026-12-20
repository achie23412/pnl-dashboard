// A new product goes into one gender and one category collection (onePerKind in src/lib/collection-pick.ts). Run: npm test
// Owner rule "1 gender + 1 category tag"; audit, 20 Dec 2026: Claude's reply could put a draft in two categories.
import { test } from "node:test"
import assert from "node:assert/strict"
import { onePerKind } from "../src/lib/collection-pick.ts"

const women = { title: "Women", tags: ["women"] }
const men = { title: "Men", tags: ["men"] }
const coats = { title: "Women's Coats", tags: ["women-coats"] }
const knit = { title: "Women's Knitwear", tags: ["women-knitwear"] }
const sale = { title: "Sale" }

test("one gender and one category", () => {
  assert.deepEqual(onePerKind([women, coats, knit], "Women's Long Wool Coat"), [women, coats])
})

test("a second gender only for a unisex title", () => {
  assert.deepEqual(onePerKind([women, men, coats], "Long Wool Coat"), [women, coats])
  assert.deepEqual(onePerKind([women, men, coats], "Unisex Long Wool Coat"), [women, men, coats])
})

test("a category tag wins over a collection without one", () => {
  assert.deepEqual(onePerKind([sale, women, coats], "Women's Coat"), [women, coats])
})

test("no category tag: the first other pick", () => {
  assert.deepEqual(onePerKind([men, sale], "Men's Shirt"), [men, sale])
})

test("a gender collection without tags is known by its title", () => {
  const w = { title: "Women" }
  assert.deepEqual(onePerKind([w, coats, knit], "Women's Coat"), [w, coats])
})
