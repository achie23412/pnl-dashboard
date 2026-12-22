// The full process (Product Launch) when the database is busy for a moment (audit, 22 Dec 2026). Runs the real round with a
// fake database. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/session", ["createSession", "SESSION_COOKIE"])
stub("@/lib/product-quotes", ["loadQuotes", "quoteKey", "sourceCurrency"])
stub("@/lib/usadrop-quote-sheet", ["addToQuoteSheet", "STORE_COUNTRY"])
stub("@/lib/cron-health", ["cronLogged"])
app.cronLogged = (_name, fn) => fn
process.env.CRON_SECRET = "test-cron"
const { workRound, isStalled } = await load("src/lib/pipeline-run.ts")
const cron = await load("src/app/api/cron/pipeline/route.ts")

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString()
let db, asked
const run = () => db.tables.sync_status[0].result
const start = (state, o = {}) => ({ key: "pipeline-run", result: { id: "r", started_at: ago(30), stores: ["S"], batches: 1, phase: "working", plan: {}, items: Array.from({ length: 6 }, (_, i) => ({ opp_id: i + 1, store: "S", url: `https://a.com/products/p${i}`, title: `P${i}`, state })), ...o } })
beforeEach(() => {
  asked = []
  Object.assign(app, { getServiceClient: () => db, createSession: async () => "s", loadQuotes: async () => [], quoteKey: (s, u) => `${s}|${u}` })
  globalThis.fetch = async (url, init) => {
    asked.push(new URL(url).search)
    const b = JSON.parse(init.body)
    return Response.json(init.method === "POST" ? { id: asked.length, status: "review" } : { id: b.id, status: "in_shopify" })
  }
})

test("one failed read in the middle doesn't stop the round", async () => {
  let reads = 0
  db = fakeDb({ listing_jobs: [], sync_status: [start("waiting")] }, (q) => (q.op === "select" && q.table === "sync_status" && ++reads === 6 ? "busy" : null))
  assert.deepEqual(await workRound("https://dash.test", "Bearer x"), { done: 6, left: 0, phase: "done" })
  assert.deepEqual([run().phase, run().items.map((i) => i.state).join()], ["done", "draft,draft,draft,draft,draft,draft"])
})

test("a run cut off after its last listing is finished by the 10-minute job, not left on working", async () => {
  db = fakeDb({ listing_jobs: [], sync_status: [start("draft", { active_round: "old", heartbeat: ago(10) })] })
  assert.equal(isStalled(run()), true)
  assert.equal(isStalled({ ...run(), heartbeat: ago(1) }), false)
  const req = new Request("https://dash.test/api/cron/pipeline", { headers: { authorization: "Bearer test-cron" } })
  req.nextUrl = new URL(req.url)
  assert.equal((await (await cron.GET(req)).json()).phase, "done")
  assert.deepEqual([run().phase, asked], ["done", []])
})
