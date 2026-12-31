// "Auto-match" on Competitors: what you checked or set by hand stays, every own product is compared, and nothing is saved
// when a list can't be read (31 Dec 2026). The real route with a database in memory.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
const { POST } = await load("src/app/api/competitors/coverage/route.ts")
const best = (id, title) => ({ id, title, product_type: "Dress", competitor_domain: "shop.test", bestseller_rank: id })
const row = (id, o) => ({ competitor_product_id: id, own_product_id: null, own_product_title: null, status: "not_covered", auto_matched: true, verified: false, notes: null, ...o })
let db
beforeEach(() => {
  db = fakeDb({
    competitor_products: [best(1, "Linen Wrap Dress"), best(2, "Velvet Party Dress"), best(3, "Checked Wool Coat")],
    // The matching product comes after the first 1,000 rows
    own_products: [...Array.from({ length: 1200 }, (_, i) => ({ id: i + 1, store: "Walsh & Farley", title: `Zebra${i} Thing${i}`, product_type: "Hat", handle: `z${i}` })), { id: 5000, store: "Walsh & Farley", title: "Checked Wool Coat", product_type: "Dress", handle: "coat" }],
    product_coverage: [row(1, { status: "covered", verified: true, own_product_title: "Mine", notes: "checked" }), row(2, { status: "partly_covered", auto_matched: false, own_product_title: "By hand" }), row(3, {})],
  })
  app.getServiceClient = () => db
})
const match = async () => { const r = await POST(new Request("https://dash.test/", { method: "POST", body: JSON.stringify({ action: "auto_match", domain: "shop.test" }) })); return { status: r.status, ...(await r.json()) } }
const saved = (id) => db.tables.product_coverage.find((c) => c.competitor_product_id === id)

test("a checked match and one set by hand stay as they are; the rest is matched again", async () => {
  const before = structuredClone([saved(1), saved(2)])
  assert.equal((await match()).status, 200)
  assert.deepEqual([saved(1), saved(2)], before)
  assert.equal(saved(3).status, "covered")
})

test("own products after the first 1,000 are compared too", async () => {
  await match()
  assert.equal(saved(3).own_product_id, 5000)
})

test("a list that can't be read: an error, and nothing is saved", async () => {
  for (const table of ["own_products", "product_coverage"]) {
    const before = structuredClone(db.tables.product_coverage)
    db.fail = (q) => (q.table === table && q.op === "select" ? "timeout" : null)
    const r = await match()
    assert.equal(r.status, 500, table)
    assert.match(r.error, /timeout/)
    assert.deepEqual(db.tables.product_coverage, before, table)
  }
})

test("a save that failed is an error, not 'ok'", async () => {
  db.fail = (q) => (q.op === "upsert" ? "read only" : null)
  assert.deepEqual([(await match()).status, (await match()).error], [500, "read only"])
})
