// Which drafts are ready to go live (src/lib/launch-step.ts). Run: npm test
// Owner, 14 Dec 2026: "if i manually put it in draft dont turn it live again" (audit, 22 Dec 2026)
import { test } from "node:test"
import assert from "node:assert/strict"
import { stepOf, needsPrice, wasLive, mayGoLive, pickedIds } from "../src/lib/launch-step.ts"

const draft = { id: 1, status: "in_shopify", price: 49.95, published_at: null, notes: "Draft made · price 49.95 EUR", quote: null, shop_price: { min: 49.95, max: 49.95 } }
const quoted = { ...draft, quote: { status: "quoted", sale: 49.95 } }

test("a product that was live before is never ready, also at the right price", () => {
  assert.equal(stepOf(draft), "ready")
  assert.equal(stepOf({ ...draft, published_at: "2026-12-10T09:00:00Z" }), "was_live")
  assert.equal(stepOf({ ...quoted, published_at: "2026-12-10T09:00:00Z" }), "was_live")
  // older rows without the date have the sync's note
  assert.equal(stepOf({ ...draft, notes: "Back to draft in Shopify." }), "was_live")
  assert.equal(wasLive({ status: "published", published_at: "2026-12-10T09:00:00Z", notes: null }), false)
})

test("the server puts it live only when it was ticked by hand", () => {
  const back = { ...draft, published_at: "2026-12-10T09:00:00Z" }
  assert.equal(mayGoLive(back, undefined), false)
  assert.equal(mayGoLive(back, [2, 3]), false)
  assert.equal(mayGoLive(back, true), false)
  assert.equal(mayGoLive(back, [1]), true)
  assert.equal(mayGoLive(draft, undefined), true)
})

test("ticks: the best ready ones by themselves, a was-live one only by hand", () => {
  const a = { ready: [1, 2, 3], good: [1, 2], back: [9], left: 10, checked: true }
  assert.deepEqual(pickedIds(a), [1, 2])
  assert.deepEqual(pickedIds({ ...a, checked: false }), [])
  assert.deepEqual(pickedIds({ ...a, again: [9] }), [9, 1, 2])
  assert.deepEqual(pickedIds({ ...a, again: [9], left: 2 }), [9, 1])
  // ticked as a new product, then drafted by hand: the old tick doesn't carry over
  assert.deepEqual(pickedIds({ ...a, own: [3, 9] }), [3])
  assert.deepEqual(pickedIds({ ...a, own: [] }), [])
})

test("the owner's own ticks have no maximum: they can be deleted too (22 Dec 2026)", () => {
  const a = { ready: [1, 2, 3, 4], good: [1, 2, 3], back: [9], left: 2, checked: true }
  assert.deepEqual(pickedIds(a), [1, 2]) // by itself never more than today's places
  assert.deepEqual(pickedIds({ ...a, own: [1, 2, 3, 4], again: [9] }), [9, 1, 2, 3, 4])
  assert.deepEqual(pickedIds({ ...a, own: [4], left: 0 }), [4]) // today's 10 are live: nothing can go live, deleting still works
  assert.deepEqual(pickedIds({ ...a, left: 0 }), [])
  // after Delete: what's gone isn't replaced by the next best one
  assert.deepEqual(pickedIds({ ...a, ready: [3, 4], good: [3, 4], own: [1, 2] }), [])
})

test("exchange rates not read: a quoted draft doesn't ask for a new sale price", () => {
  const noRate = { ...quoted, quote: { status: "quoted", sale: null } }
  assert.equal(stepOf(noRate, true), "ready")
  assert.equal(stepOf(noRate, false), "price")
  assert.equal(needsPrice({ ...quoted, quote: { status: "quoted", sale: 54.95 } }, true), true)
})

test("the price step as before", () => {
  assert.equal(stepOf(quoted), "ready")
  assert.equal(stepOf({ ...quoted, shop_price: { min: 49.95, max: 59.95 } }), "price")
  assert.equal(stepOf({ ...quoted, price: null, shop_price: null }), "price")
  assert.equal(stepOf({ ...draft, quote: { status: "no_stock", sale: null } }), "no_stock")
  assert.equal(stepOf({ status: "approved" }), "draft")
})
