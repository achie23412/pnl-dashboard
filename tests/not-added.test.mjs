// Pasted links that get no listing are said, not dropped (src/lib/not-added.ts; audit, 22 Dec 2026). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { notAdded, notAddedText } from "../src/lib/not-added.ts"

const norm = (u) => u.toLowerCase().replace(/[?#].*$/, "")
const failed = [{ url: "https://a.com/products/1", why: "HTTP 500" }, { url: "https://a.com/products/2?x=1", why: "no answer from the server" }]
const a = { store: "Walsh & Farley", before: new Set(["5"]), norm }

test("a link that did get its listing (only the answer got lost) isn't counted", () => {
  const jobs = [{ id: 9, store: "Walsh & Farley", source_url: "https://a.com/products/2" }]
  assert.deepEqual(notAdded(failed, jobs, a).map((f) => f.url), ["https://a.com/products/1"])
})
test("an older listing or another store's is no proof; an unread list neither", () => {
  assert.equal(notAdded(failed, [{ id: 5, store: "Walsh & Farley", source_url: "https://a.com/products/2" }], a).length, 2)
  assert.equal(notAdded(failed, [{ id: 9, store: "Helen Downey", source_url: "https://a.com/products/2" }], a).length, 2)
  assert.equal(notAdded(failed, null, a).length, 2)
})
test("one line with the reasons", () => {
  assert.equal(notAddedText(failed), "2 links not added: HTTP 500; no answer from the server.")
  assert.equal(notAddedText([{ url: "x", why: "Bad link." }, { url: "y", why: "Bad link." }].slice(0, 1)), "1 link not added: Bad link.")
  assert.equal(notAddedText([]), "")
})
