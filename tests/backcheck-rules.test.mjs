// The read-back right after every change (checkChange in src/lib/backcheck-rules.ts). Run: npm test
// Owner, 18 Dec 2026: "make this automatic when we change something back check it for all things we changed it should
// be accurate immediate". A change Shopify doesn't show (notThere) stops counting toward the 15%/20% feed limit.
import { test } from "node:test"
import assert from "node:assert/strict"
import { checkChange, listingProblem, SIZE_OPTION, MAX_OFF } from "../src/lib/backcheck-rules.ts"
import { SIZE_OPTION as SIZE_OPTION_APP } from "../src/lib/size-format.ts"
import { MAX_OFF as MAX_OFF_APP } from "../src/lib/sale-cap.ts"

const change = (o = {}) => ({ store: "Walsh & Farley", product_id: "1", title: "Coat", kind: "price", new_value: "34.95", reason: "Price Suggestions: r1", applied_at: null, ...o })
const live = (o = {}) => ({ id: "1", title: "Women's Reversible Long Puffer Coat", status: "ACTIVE", onlineStoreUrl: "online store", descriptionHtml: "<p>Warm coat</p>",
  options: [{ name: "Size", values: ["S", "M", "L"] }], variants: { nodes: [{ price: "34.95", compareAtPrice: "69.95" }, { price: "34.95", compareAtPrice: "69.95" }] }, ...o })

test("same size and sale rules as the app", () => {
  assert.equal(String(SIZE_OPTION), String(SIZE_OPTION_APP))
  assert.equal(MAX_OFF, MAX_OFF_APP)
})

test("price: the new price on every variant is OK; a price that isn't there at all is not counted", () => {
  assert.equal(checkChange(change(), live()).ok, true)
  const v = checkChange(change({ new_value: "39.95" }), live())
  assert.equal(v.ok, false)
  assert.equal(v.notThere, true)
  assert.match(v.problem, /expected 39\.95/)
})

test("price: in Shopify but variants differ = still counted, with the problem", () => {
  const v = checkChange(change(), live({ variants: { nodes: [{ price: "34.95", compareAtPrice: null }, { price: "29.95", compareAtPrice: null }] } }))
  assert.equal(v.ok, false)
  assert.ok(!v.notThere)
  assert.match(v.problem, /different prices/)
})

test("draft: still live = not counted; a deleted product is off the feed too", () => {
  const d = change({ kind: "draft", new_value: "draft" })
  assert.equal(checkChange(d, live({ status: "DRAFT" })).ok, true)
  assert.equal(checkChange(d, live({ status: "ARCHIVED" })).ok, true)
  const v = checkChange(d, live())
  assert.equal(v.notThere, true)
  assert.equal(checkChange(d, null).ok, true)
})

test("draft logged for sold-out sizes (USAdrop issue fix) is not read as a product draft", () => {
  const v = checkChange(change({ kind: "draft", new_value: "sold out: Black / M" }), live())
  assert.equal(v.ok, true)
})

test("publish: still a draft = not counted; live but not on the Online Store = counted, with the problem", () => {
  const p = change({ kind: "publish", new_value: "active", reason: "Listing workflow: published" })
  assert.equal(checkChange(p, live()).ok, true)
  assert.equal(checkChange(p, live({ status: "DRAFT" })).notThere, true)
  const v = checkChange(p, live({ onlineStoreUrl: null }))
  assert.equal(v.ok, false)
  assert.ok(!v.notThere)
})

test("title: a listing fix compares the product title; size labels compare the size option", () => {
  const t = change({ kind: "title", new_value: "Women's Reversible Long Puffer Coat", reason: "Listing fix: title" })
  assert.equal(checkChange(t, live()).ok, true)
  assert.equal(checkChange({ ...t, new_value: "Other title" }, live()).notThere, true)
  const s = change({ kind: "title", new_value: "S, M, L", reason: "Size labels to the store's one size format" })
  assert.equal(checkChange(s, live()).ok, true)
  assert.equal(checkChange({ ...s, new_value: "XS, S, M" }, live()).ok, false)
})

test("leftover AI text in the listing is found", () => {
  assert.equal(listingProblem(live()), null)
  assert.match(listingProblem(live({ title: "**" })), /title/)
  assert.match(listingProblem(live({ descriptionHtml: "" })), /empty/)
})
