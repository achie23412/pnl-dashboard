// The daily Product Ideas rebuild ran past its 5 minutes since 30 Dec 2026. Two parts of it slowed down every day as the
// list of competitor products grew: reading them (most rows ended up in one lane) and grouping them (time grew with the
// square of the count). Same result as before, checked against the plain way (31 Dec 2026). Made-up products.
import test from "node:test"
import assert from "node:assert/strict"
import { stub, load } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
const { clusterProducts, jaccard, SIMILARITY_THRESHOLD } = await load("src/lib/opportunity-engine.ts")
const { selectAllFast } = await load("src/lib/opportunity-db.ts")
let seed = 1
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296 }
const product = (id, title) => ({ id, title, competitor_domain: `s${id % 9}.com`, competitor_name: null, vendor: null, tags: [], product_type: null })

// ---- grouping ----
// Every product against every group: the group with the highest score, the earliest one when two are equal
function plain(items) {
  const groups = []
  for (const it of items) {
    let best = null, score = 0
    for (const g of groups) { const s = jaccard(it.sig, g.sig); if (s > score) { score = s; best = g } }
    if (best && score >= SIMILARITY_THRESHOLD) best.ids.push(it.id)
    else groups.push({ sig: it.sig, ids: [it.id] })
  }
  return groups.map((g) => g.ids)
}

test("the same groups as comparing every product with every group", () => {
  for (let round = 0; round < 150; round++) {
    const voc = 4 + Math.floor(rnd() * 40)
    const word = () => `w${Math.floor(Math.exp(rnd() * Math.log(voc)))}q` // some words are in most names, as in real ones
    const list = Array.from({ length: 150 }, (_, id) => product(id, Array.from({ length: 1 + Math.floor(rnd() * 8) }, word).join(" ")))
    const items = list.map((p) => ({ id: p.id, sig: Array.from(new Set(p.title.split(" "))) }))
    assert.deepEqual(clusterProducts(list).map((c) => c.items.map((i) => i.p.id)), plain(items), `round ${round}`)
  }
})

test("a word that is in every name doesn't compare every product with every group", () => {
  const list = Array.from({ length: 4000 }, (_, i) => product(i, `vintage n${i}a n${i}b n${i}c`))
  const kept = [Set.prototype.has, Map.prototype.set]
  let work = 0
  Set.prototype.has = function (...a) { work++; return kept[0].apply(this, a) }
  Map.prototype.set = function (...a) { work++; return kept[1].apply(this, a) }
  try { assert.equal(clusterProducts(list).length, 4000) } finally { [Set.prototype.has, Map.prototype.set] = kept }
  assert.ok(work < 4000 * 100, `${work} steps`) // was 8 million
})

// ---- reading ----
// A database where every question takes one turn: turns = how many pages were read one after another
// late: some answers come in later than others, in any order
function table(ids, { failOnce, late } = {}) {
  const t = { turns: 0, most: 0, waiting: [] }
  const answer = (s) => {
    if (failOnce?.(s)) return { data: null, error: { message: "canceling statement due to statement timeout" } }
    if (s.desc) return { data: ids.slice(-1).map((id) => ({ id })), error: null }
    let from = 0, to = ids.length
    while (from < to) { const m = (from + to) >> 1; if (ids[m] <= s.gt) from = m + 1; else to = m }
    const data = []
    for (let i = from; i < ids.length && data.length < s.max && ids[i] < s.lt; i++) data.push({ id: ids[i] })
    return { data, error: null }
  }
  const next = () => {
    const all = t.waiting.splice(0), now = late ? all.filter((_, i) => i === 0 || rnd() < 0.5) : all
    t.waiting.push(...all.filter((x) => !now.includes(x)))
    if (t.waiting.length) setImmediate(next)
    t.turns++; t.most = Math.max(t.most, now.length); for (const [ok, s] of now) ok(answer(s))
  }
  t.from = () => {
    const s = { gt: -Infinity, lt: Infinity, max: 1000 }
    const q = { select: () => q, gt: (_c, v) => { s.gt = v; return q }, lt: (_c, v) => { s.lt = v; return q }, order: (_c, o) => { s.desc = o?.ascending === false; return q }, limit: (n) => { s.max = n; return q },
      then: (ok, no) => new Promise((r) => { if (!t.waiting.length) setImmediate(next); t.waiting.push([r, s]) }).then(ok, no) }
    return q
  }
  return t
}
const read = async (t) => (await selectAllFast(t, "competitor_products", "id")).map((r) => r.id)
const sameRows = (got, ids) => { assert.equal(got.length, ids.length); assert.equal(got.findIndex((x, i) => x !== ids[i]), -1) } // a full comparison of 100,000 rows takes minutes when it fails
// 100,000 old products with ids close together, then two weeks in which 2,000 new ones came and a million ids were used up
const lopsided = [...Array.from({ length: 100_000 }, (_, i) => 5_000 + i), ...Array.from({ length: 2_000 }, (_, i) => 200_000 + i * 500)]

test("rows bunched together in the ids are read by all lanes, every row once and in order", async () => {
  const t = table(lopsided)
  sameRows(await read(t), lopsided)
  assert.ok(t.turns < 30, `${t.turns} pages one after another`) // 102 pages over 8 lanes = 13; it was 100
  assert.ok(t.most <= 8, `${t.most} at once`) // never more questions at the same time than before
})

test("rows spread evenly, few rows, one row and an empty table", async () => {
  for (const ids of [Array.from({ length: 30_000 }, (_, i) => i * 3 + 1), [4, 9, 5_000_000], [7]]) sameRows(await read(table(ids)), ids)
  assert.deepEqual(await read(table([])), [])
})

test("any spread of the ids, answers in any order: every row once and in order", async () => {
  for (let round = 0; round < 40; round++) {
    const ids = []
    for (let at = 1; ids.length < 15_000;) { const step = rnd() < 0.5 ? 1 : 1 + Math.floor(rnd() * 400); for (let i = Math.floor(rnd() * 3000); i >= 0; i--) ids.push((at += step)) }
    sameRows(await read(table(ids, { late: true })), ids)
  }
})

test("a page that times out is read again: nothing missing, nothing twice", async () => {
  let failed = 0
  const t = table(lopsided, { failOnce: (s) => s.max === 1000 && s.gt > 40_000 && s.gt < 60_000 && failed++ < 2 })
  sameRows(await read(t), lopsided)
  assert.ok(failed >= 2)
})
