// The planner doesn't pick what the store already has, drafts included (src/lib/already-listed.ts; audit, 22 Dec 2026). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { load } from "./helpers/app.mjs"

const { alreadyListed } = await load("src/lib/already-listed.ts")
const { catalogueMatch, signature } = await load("src/lib/opportunity-engine.ts")

const norm = (u) => u.toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "")
const inStore = [{ store: "Carter & Collins", shopify_product_id: "", title: "Women's Suede Fringe Western Jacket", product_type: null }] // a draft in the importer
const store = {
  norm, links: new Set([norm("https://www.shop.com/products/western-jacket")]),
  similar: (t, c) => !!catalogueMatch(signature(t), c, inStore, "Carter & Collins"),
}
const idea = (o) => ({ title: "Linen Midi Dress", category: "Dresses", source_url: null, first_source_url: null, ...o })

test("same link, whichever of the idea's two links it is", () => {
  assert.equal(alreadyListed(idea({ source_url: "https://shop.com/products/western-jacket?variant=1" }), store), true)
  assert.equal(alreadyListed(idea({ first_source_url: "https://shop.com/products/western-jacket/" }), store), true)
})
test("another competitor's link, the same product by title", () => {
  assert.equal(alreadyListed(idea({ title: "Suede Fringe Western Jacket for Women", category: "Coats & Jackets", source_url: "https://other.com/products/x" }), store), true)
})
test("a different product can be picked", () => {
  assert.equal(alreadyListed(idea({ source_url: "https://other.com/products/linen" }), store), false)
  assert.equal(alreadyListed(idea({}), store), false)
})
