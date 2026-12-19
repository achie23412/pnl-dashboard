// Product Launch mix and match (src/lib/launch-mix.ts). Run: npm test
// Owner, 19 Dec 2026: "fix the most optimal ranking but still mix and match so not all just jackets"
import { test } from "node:test"
import assert from "node:assert/strict"
import { mixOrder } from "../src/lib/launch-mix.ts"

const p = (id, type, score) => ({ id, type, score })
const ids = (l) => l.map((x) => x.id)
const run = (l) => mixOrder(l, (x) => x.score, (x) => x.type)

test("close scores: types alternate instead of all jackets first", () => {
  const list = [p(1, "jackets", 1.0), p(2, "jackets", 0.95), p(3, "jackets", 0.9), p(4, "knitwear", 0.8), p(5, "trousers", 0.7), p(6, "knitwear", 0.6)]
  assert.deepEqual(ids(run(list)), [1, 4, 5, 2, 6, 3])
})

test("a much stronger product of the same type still comes first", () => {
  const list = [p(1, "jackets", 1.0), p(2, "jackets", 0.9), p(3, "tops", 0.3)]
  assert.deepEqual(ids(run(list)), [1, 2, 3]) // 0.9 × 0.6 = 0.54 > 0.3
})

test("nothing is lost, ties keep the order they came in", () => {
  const list = [p(1, "a", 0.5), p(2, "b", 0.5), p(3, "a", 0.5), p(4, "b", 0.5)]
  const out = run(list)
  assert.equal(out.length, 4)
  assert.deepEqual(ids(out), [1, 2, 3, 4])
})
