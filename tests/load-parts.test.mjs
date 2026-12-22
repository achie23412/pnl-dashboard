// Product Actions → To do: a list that didn't load is named (src/lib/load-parts.ts). Run: npm test
// Audit, 22 Dec 2026: a failed load showed as "nothing to do".
import { test } from "node:test"
import assert from "node:assert/strict"
import { loadPart, notLoaded } from "../src/lib/load-parts.ts"

const answer = (status, body) => async () => new Response(JSON.stringify(body), { status })
const pick = (j) => j.products || []

test("a good answer is used and remembered", async () => {
  const p = { failed: [], last: new Map() }
  assert.deepEqual(await loadPart(p, "prices", answer(200, { products: [1] }), pick, []), [1])
  assert.deepEqual(notLoaded(p.failed), [])
})

test("a failed load is named; the last good list stays when there is one", async () => {
  const last = new Map([["prices", [1]]])
  const p = { failed: [], last }
  assert.deepEqual(await loadPart(p, "Google rejections", answer(500, { error: "x" }), pick, []), [])
  assert.deepEqual(await loadPart(p, "prices", async () => { throw new Error("timeout") }, pick, []), [1])
  assert.deepEqual(await loadPart(p, "Price Ladders", answer(200, { error: "no" }), pick, []), []) // an error inside a 200
  assert.deepEqual(await loadPart(p, "seasons UK", async () => new Response("<html>"), pick, []), []) // not JSON
  assert.deepEqual(notLoaded(p.failed), ["Not loaded: Google rejections, prices, Price Ladders, seasons UK. Reload to try again."])
})

test("not for this login (403) is empty without a warning", async () => {
  const p = { failed: [], last: new Map() }
  assert.deepEqual(await loadPart(p, "size charts", answer(403, { error: "Owner only" }), pick, []), [])
  assert.deepEqual(p.failed, [])
})
