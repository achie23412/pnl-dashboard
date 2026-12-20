// Ready for Quotation saves only the saving run's own changes (mergeQuoteChanges in src/lib/quote-merge.ts). Run: npm test
// Audit, 20 Dec 2026: the 2-hourly USAdrop sheet import saved its older copy of the list, and the 10 listings the Full
// process added meanwhile vanished from Ready for Quotation.
import { test } from "node:test"
import assert from "node:assert/strict"
import { quoteBase, mergeQuoteChanges } from "../src/lib/quote-merge.ts"

const q = (id, o = {}) => ({ id, store: "Walsh & Farley", status: "waiting", ...o })

test("an item another writer added meanwhile stays", () => {
  const read = [q("a"), q("b")]
  const base = quoteBase(read)
  read[0].status = "quoted" // this run's change
  const now = [q("a"), q("b"), q("c")] // c added by another writer after this run read the list
  const out = mergeQuoteChanges(now, base, read)
  assert.deepEqual(out.map((x) => x.id), ["a", "b", "c"])
  assert.equal(out[0].status, "quoted")
})

test("an item this run added is saved", () => {
  const read = [q("a")]
  const base = quoteBase(read)
  read.push(q("n"))
  const out = mergeQuoteChanges([q("a")], base, read)
  assert.deepEqual(out.map((x) => x.id), ["a", "n"])
})

test("only the fields this run changed are written; another writer's fields stay", () => {
  const read = [q("a", { unit_usd: null, alerted_at: null })]
  const base = quoteBase(read)
  read[0].alerted_at = "2026-12-20T10:00:00Z" // the alert run
  const now = [q("a", { unit_usd: 12.5, status: "quoted", alerted_at: null })] // the sheet import quoted it meanwhile
  const [a] = mergeQuoteChanges(now, base, read)
  assert.equal(a.unit_usd, 12.5)
  assert.equal(a.status, "quoted")
  assert.equal(a.alerted_at, "2026-12-20T10:00:00Z")
})

test("a field this run removed is removed", () => {
  const read = [q("a", { note: "x" })]
  const base = quoteBase(read)
  delete read[0].note
  const [a] = mergeQuoteChanges([q("a", { note: "x" })], base, read)
  assert.equal("note" in a, false)
})

test("an item this run removed is removed; one removed elsewhere stays removed", () => {
  const read = [q("a"), q("b"), q("c")]
  const base = quoteBase(read)
  const left = read.filter((x) => x.id !== "a") // this run removes a
  const now = [q("a"), q("b")] // another writer removed c meanwhile
  const out = mergeQuoteChanges(now, base, left)
  assert.deepEqual(out.map((x) => x.id), ["b"])
})

test("both added the same item: the saved one stays", () => {
  const read = [q("a")]
  const base = quoteBase(read)
  read.push(q("n", { listing_job_id: 1 }))
  const out = mergeQuoteChanges([q("a"), q("n", { listing_job_id: 2 })], base, read)
  assert.deepEqual(out.map((x) => [x.id, x.listing_job_id]), [["a", undefined], ["n", 2]])
})

test("the base is a copy: changing items in place after reading doesn't change it", () => {
  const read = [q("a")]
  const base = quoteBase(read)
  read[0].status = "quoted"
  assert.equal(base.get("a").status, "waiting")
})
