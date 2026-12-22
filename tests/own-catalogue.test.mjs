// A half-read store list never replaces the full one (src/lib/own-catalogue.ts; audit, 22 Dec 2026). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { readCatalogue, ownIsDue } from "../src/lib/own-catalogue.ts"

const full = Array.from({ length: 250 }, (_, i) => i)
const pages = (...list) => async (n) => list[n - 1] ?? null

test("complete only when the last page was really reached", async () => {
  assert.deepEqual(await readCatalogue(pages(full, [1, 2])), { products: [...full, 1, 2], complete: true })
  assert.equal((await readCatalogue(pages(full, []))).complete, true)
  const failed = await readCatalogue(pages(full, null, [1]))
  assert.equal(failed.complete, false)
  assert.equal(failed.products.length, 250)
  assert.equal((await readCatalogue(pages(null))).complete, false)
  assert.equal((await readCatalogue(pages([]))).complete, false)
})

test("out of time or over the page limit is not complete", async () => {
  assert.equal((await readCatalogue(async () => full, (p) => p <= 4)).complete, false)
  assert.equal((await readCatalogue(async () => full, () => true, 3)).complete, false)
})

test("each store has its own 20 hours", () => {
  const now = Date.parse("2026-12-22T06:30:00Z")
  assert.equal(ownIsDue(null, now), true)
  assert.equal(ownIsDue("2026-12-21T06:30:00Z", now), true)
  assert.equal(ownIsDue("2026-12-22T01:00:00Z", now), false)
})
