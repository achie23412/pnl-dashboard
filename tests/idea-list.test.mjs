// The Full process looks at Product Ideas before it starts (owner, 22 Dec 2026: "Build the check"). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { load } from "./helpers/app.mjs"
const { hasIdeas, emptyListText } = await load("src/lib/idea-list.ts")
const { bestsellerLine, NOT_STRONG } = await load("src/lib/competitor-rules.ts")
const { makePlan } = await load("src/components/UploadPlanner.tsx")
const line = bestsellerLine(3, "grow.com", { visits: 93000, before: 1400 })

test("only an open bestseller of a validated competitor counts as something to pick", () => {
  assert.equal(hasIdeas([]), false)
  assert.equal(hasIdeas([{ status: "queued", priority_reason: line }, { status: "imported", priority_reason: line }]), false) // already in the importer
  assert.equal(hasIdeas([{ status: "new", priority_reason: "Evidence 100/100 (32 competitors)" }, { status: "under_review", priority_reason: NOT_STRONG }]), false)
  assert.equal(hasIdeas([{ status: "new", priority_reason: line }]), true)
})
test("the line says why it's empty, and never guesses when the scan can't be read", () => {
  assert.match(emptyListText({ running: true, error: "x" }), /^The competitor scan isn't done yet\. Nothing was started\./)
  assert.match(emptyListText({ running: false, error: "Bestsellers read for only 1 of 3." }), /^The last competitor scan stopped: Bestsellers read for only 1 of 3\. Nothing was started\.$/)
  assert.match(emptyListText({ running: false }), /Click Scan all competitors now/)
  assert.doesNotMatch(emptyListText(null), /scan/i)
})
test("a plan without bestsellers says so once", () => {
  const p = makePlan({ opps: [], store: "Walsh & Farley", days: 1, today: "2026-12-22", windowEnd: "2026-12-23", catalog: [], live: [], seasons: [], kinds: [], dates: [], amount: 10 })
  assert.equal(p.notes.filter((n) => /validated competitors/.test(n)).length, 1)
  assert.ok(!p.notes.some((n) => /Only 0/.test(n)))
})
