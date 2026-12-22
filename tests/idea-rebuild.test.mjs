// The Product Ideas rebuild keeps what was decided while it ran (audit, 22 Dec 2026). Runs the real rebuild. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
const { recomputeOpportunities } = await load("src/lib/opportunity-db.ts")
const day = new Date().toISOString().slice(0, 10)

const product = (id, domain, title) => ({ id, competitor_domain: domain, shopify_product_id: String(id), handle: `p${id}`, url: `https://${domain}/products/p${id}`, competitor_name: domain, title, image: null, product_type: null, vendor: null, tags: [], price: 40, currency: "EUR", currency_assumed: true, compare_at_price: null, markets: ["IE"], published_at: null, bestseller_rank: 1, first_seen: day, last_seen: day, scan_count: 3 })
async function rebuild(whileRunning) {
  const names = ["Suede Fringe Western Jacket", "Pleated Satin Midi Skirt", "Chunky Cable Cardigan"]
  const products = names.flatMap((t, i) => ["a.com", "b.com", "c.com"].map((d, k) => product(i * 10 + k + 1, d, t)))
  const competitors = ["a.com", "b.com", "c.com"].map((domain, i) => ({ id: i + 1, domain, status: "watching", last_full_month_visits: 50000, prior_month_visits: 20000 }))
  const db = fakeDb({ competitors, competitor_products: products, own_products: [], opportunities: [], opportunity_history: [] })
  app.getServiceClient = () => db
  await recomputeOpportunities(db)
  const ideas = db.tables.opportunities
  assert.equal(ideas.length, 3)
  for (const o of ideas) o.notes = ""
  const extra = { ...structuredClone(ideas[0]), id: 99, cluster_key: "gone", title: "Gone", evidence: [], status: "new", notes: "" } // no longer sold anywhere
  ideas.push(extra)
  await whileRunning.before?.(ideas)
  db.tables.opportunity_history = []
  // the decisions land after the rebuild has read the ideas
  const r = await recomputeOpportunities(db, async (phase) => { if (/^built/.test(phase)) await whileRunning.during(ideas) })
  return { db, r, idea: (id) => db.tables.opportunities.find((o) => o.id === id), ids: ideas.map((o) => o.id) }
}

test("approved, rejected or given a store during the rebuild: stays", async () => {
  const { idea, ids } = await rebuild({ during: (o) => { o[0].status = "approved"; o[1].status = "rejected"; o[2].target_store = "Helen Downey"; o[3].status = "queued" } })
  assert.equal(idea(ids[0]).status, "approved")
  assert.equal(idea(ids[1]).status, "rejected")
  assert.equal(idea(ids[2]).target_store, "Helen Downey")
  assert.equal(idea(99)?.status, "queued") // not deleted: someone acted on it
})

test("an untouched idea that is gone everywhere is still removed, and counted", async () => {
  const { idea, r } = await rebuild({ during: () => {} })
  assert.equal(idea(99), undefined)
  assert.equal(r.removed, 1)
})

test("a rejected idea comes back with 2+ more competitors, only when it is still rejected", async () => {
  const before = (o) => { for (const x of [o[0], o[1]]) { x.status = "rejected"; x.competitor_count_at_decision = 1 } }
  const { db, r, idea, ids } = await rebuild({ before, during: (o) => { o[1].status = "approved" } })
  assert.equal(idea(ids[0]).status, "new")
  assert.equal(idea(ids[1]).status, "approved")
  assert.equal(r.resurfaced, 1)
  assert.deepEqual(db.tables.opportunity_history.map((h) => h.opportunity_id), [ids[0]])
})

test("an empty store is filled in, a chosen one stays", async () => {
  const { idea, ids } = await rebuild({ before: (o) => { o[0].target_store = null; o[1].target_store = "Helen Downey" }, during: () => {} })
  assert.equal(idea(ids[0]).target_store, "Walsh & Farley")
  assert.equal(idea(ids[1]).target_store, "Helen Downey")
})
