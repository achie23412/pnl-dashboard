// The Approve and apply job (src/lib/apply-queue.ts). Run: npm test
// Audit, 22 Dec 2026: one failed save made the same fix run twice, and a timeout made a second bestseller copy.
import { test } from "node:test"
import assert from "node:assert/strict"
import { feedOutcome, hiccup, runQueue, unsureSizes } from "../src/lib/apply-queue.ts"

const clone = (x) => JSON.parse(JSON.stringify(x))
// A fake database with one job in it. failSaves = which saves (1, 2, 3 …) fail; failLoads the same for reads
function setup(items, { failSaves = [], failLoads = [], answers = {} } = {}) {
  let row = { items, ok: 0, failed: 0, busy: [], queued: items.map((i) => i.id), results: {}, finished: false }
  let saves = 0, loads = 0
  const made = []
  return {
    made, row: () => row, change: (f) => f(row),
    deps: {
      load: async () => { if (failLoads.includes(++loads)) throw new Error("read failed"); return clone(row) },
      save: async (j) => { if (failSaves.includes(++saves)) throw new Error("write failed"); row = clone(j) },
      apply: async (it) => { made.push(it.id); const a = answers[it.id]; const r = Array.isArray(a) ? a.shift() : a; if (r instanceof Error) throw r; return r || { ok: true, msg: "done" } },
      room: () => true,
    },
  }
}
const ladder = { id: "l1", kind: "ladder" }, price = { id: "p1", kind: "price" }, copy = { id: "d1", kind: "duplicate" }

test("every fix once, in order", async () => {
  const s = setup([ladder, price])
  const { job, error } = await runQueue(s.deps)
  assert.equal(error, undefined)
  assert.deepEqual(s.made, ["l1", "p1"])
  assert.equal(job.finished, true)
  assert.equal(s.row().ok, 2)
})

test("one failed save: the fix still runs once", async () => {
  const s = setup([ladder, price], { failSaves: [1] })
  await runQueue(s.deps)
  assert.deepEqual(s.made, ["l1", "p1"])
})

test("the claim can't be saved at all: nothing is changed and the job stops", async () => {
  const s = setup([ladder, price], { failSaves: [1, 2] })
  const { error } = await runQueue(s.deps)
  assert.deepEqual(s.made, [])
  assert.match(error, /could not be saved/)
  assert.deepEqual(s.row().queued, ["l1", "p1"]) // still there for "Continue"
})

test("an old record read back doesn't put the finished fix in the queue again", async () => {
  const s = setup([ladder, price])
  const load = s.deps.load
  let first
  s.deps.load = async () => { const j = await load(); if (!first) { first = clone(j); return j } return s.made.length === 1 ? clone(first) : j }
  await runQueue(s.deps)
  assert.deepEqual(s.made, ["l1", "p1"])
})

test("the read after a fix fails: it goes on with its own list", async () => {
  const s = setup([ladder, price], { failLoads: [2] })
  await runQueue(s.deps)
  assert.deepEqual(s.made, ["l1", "p1"])
  assert.equal(s.row().finished, true)
})

test("Stop while a fix runs: the rest isn't made", async () => {
  const s = setup([ladder, price])
  const apply = s.deps.apply
  s.deps.apply = async (it) => { s.change((r) => { r.stop = true }); return apply(it) }
  await runQueue(s.deps)
  assert.deepEqual(s.made, ["l1"])
  assert.equal(s.row().finished, true)
})

test("no time left: the fix stays in the queue for the next worker", async () => {
  const s = setup([ladder, copy])
  s.deps.room = (it) => it.kind !== "duplicate"
  const { job } = await runQueue(s.deps)
  assert.deepEqual(s.made, ["l1"])
  assert.deepEqual(job.queued, ["d1"])
  assert.equal(job.finished, false)
})

// ACTIONS-3 and PLATFORM-3
test("a Shopify timeout: a price is tried once more, a bestseller copy never", async () => {
  const s = setup([copy, price], { answers: {
    d1: { ok: false, msg: "Draft made but NOT live: The operation was aborted due to timeout" },
    p1: [new Error("Shopify 503"), { ok: true, msg: "done" }],
  } })
  await runQueue(s.deps)
  assert.deepEqual(s.made, ["d1", "p1", "p1"])
  assert.equal(s.row().results.d1.ok, false)
  assert.equal(s.row().results.p1.ok, true)
  assert.equal(hiccup("duplicate", { ok: false, msg: "fetch failed" }), false) // made in Shopify, answer never came
  assert.equal(hiccup("price", { ok: false, msg: "Feed room used" }), false)
})

// ACTIONS-10
test("a draft that was in the queue already is waiting, not done", () => {
  assert.equal(feedOutcome([{ status: "skipped" }]), "waiting")
  assert.equal(feedOutcome([{ status: "applied" }]), "applied")
  assert.equal(feedOutcome([{ status: "applied" }, { status: "queued" }]), "queued")
  assert.equal(feedOutcome([{ status: "skipped" }, { status: "failed" }]), "failed")
})

// LAUNCH-11
test("the competitor's page didn't answer: try again first; otherwise name the country", () => {
  const busy = unsureSizes({ why: "Not sure these are UK sizes", failed: "HTTP 429" })
  assert.match(busy, /didn't answer \(HTTP 429\): try again in a few minutes/)
  assert.match(busy, /name them with their country/) // the way out when it never answers
  assert.equal(unsureSizes({ why: "Not sure these are UK sizes" }), "Not sure these are UK sizes. Name the sizes with their country in Shopify (UK 5, US 7), then put it live again")
})
