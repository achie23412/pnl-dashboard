// A Shopify draft whose answer got lost is found again, not made twice (src/lib/draft-mark.ts; audit, 22 Dec 2026). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { markOf, withMark, withoutMark, stillMaking, lostDraft } from "../src/lib/draft-mark.ts"

const T0 = "2026-12-22T10:00:00.000Z", T1 = "2026-12-22T16:00:00.000Z"

test("the mark keeps the owner's notes and the first try's time", () => {
  const a = withMark("Use UK words", T0)
  assert.deepEqual(markOf(a), { since: T0, last: T0 })
  const b = withMark(a, T1)
  assert.deepEqual(markOf(b), { since: T0, last: T1 })
  assert.equal(withoutMark(b), "Use UK words")
  assert.equal(withoutMark(withMark(null, T0)), null)
  assert.equal(markOf("Use UK words"), null)
  assert.equal(markOf(null), null)
})

test("no new try in the first 3 minutes: Shopify may still be finishing it", () => {
  const m = markOf(withMark(null, T0))
  assert.equal(stillMaking(m, Date.parse(T0) + 60_000), true)
  assert.equal(stillMaking(m, Date.parse(T0) + 4 * 60_000), false)
})

test("only a draft with exactly this title, made after the mark, that no other listing has", () => {
  const p = (id, over = {}) => ({ id: `gid://shopify/Product/${id}`, title: "Linen Midi Dress", status: "DRAFT", createdAt: "2026-12-22T10:00:20Z", ...over })
  const find = (products, taken = []) => lostDraft(products, { title: "Linen Midi Dress", since: T0, taken })?.id ?? null
  assert.equal(find([p(1)]), "gid://shopify/Product/1")
  assert.equal(find([p(1, { status: "ACTIVE" })]), null)
  assert.equal(find([p(1, { status: "ARCHIVED" })]), null)
  assert.equal(find([p(1, { title: "Linen Midi Dress Set" })]), null)
  assert.equal(find([p(1, { createdAt: "2026-12-21T10:00:00Z" })]), null)
  assert.equal(find([p(1)], ["1"]), null)
  assert.equal(find([p(1), p(2)], ["gid://shopify/Product/1"]), "gid://shopify/Product/2")
})
