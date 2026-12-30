// The full process (Product Launch) when the database is busy for a moment (audit, 22 Dec 2026). Runs the real round with a
// fake database. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/session", ["createSession", "SESSION_COOKIE"])
stub("@/lib/product-quotes", ["loadQuotes", "quoteKey", "sourceCurrency"])
stub("@/lib/usadrop-quote-sheet", ["addToQuoteSheet", "STORE_COUNTRY"])
stub("@/lib/cron-health", ["cronLogged", "recordRun"])
stub("@/lib/auth-role", ["getRole"])
app.cronLogged = (_name, fn) => fn
process.env.CRON_SECRET = "test-cron"
const { workRound, isStalled } = await load("src/lib/pipeline-run.ts")
const cron = await load("src/app/api/cron/pipeline/route.ts")
const api = await load("src/app/api/pipeline/route.ts")
const { plainClaudeError, KEY_REFUSED } = await load("src/lib/claude-key.ts")
const { checkProductLink, fetchSourceProduct } = await load("src/lib/listing-workflow.ts")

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

// ---- 25 Dec 2026: the Claude key had expired, and all 60 picked products failed one by one ----
const WF = "Walsh & Farley", CC = "Carter & Collins"
const REFUSED = '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_1"}'
const post = async (body) => { const r = await api.POST(Object.assign(new Request("https://dash.test/api/pipeline", { method: "POST", body: JSON.stringify(body) }), { nextUrl: new URL("https://dash.test/api/pipeline") })); return [r.status, await r.json()] }
// anthropic = what Anthropic answers to "is this key fine?"
const claude = (anthropic, listing) => {
  process.env.ANTHROPIC_API_KEY = "test"
  Object.assign(app, { getRole: async () => "owner", recordRun: async (...a) => { asked.push(a.slice(0, 2).join()) } })
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("anthropic.com")) return anthropic()
    if (String(url).includes("work=1")) { asked.push("kick"); return Response.json({}) }
    return Response.json(listing(init.method, JSON.parse(init.body)))
  }
}
const ok = () => Response.json({ data: [] }), refused = () => Response.json({ error: { message: "invalid x-api-key" } }, { status: 401 })

test("a refused or missing Claude key: the full process doesn't start and nothing is saved", async () => {
  const before = start("draft", { phase: "done" })
  db = fakeDb({ listing_jobs: [], sync_status: [structuredClone(before)] })
  claude(refused)
  const [status, j] = await post({ action: "start", stores: [WF], batches: 1 })
  assert.equal(status, 503)
  assert.match(j.error, /^Not started: the Claude key doesn't work .* Nothing was changed\.$/)
  assert.deepEqual(db.tables.sync_status, [before])
  assert.deepEqual(asked, ["claude-key,false"])
  delete process.env.ANTHROPIC_API_KEY
  assert.equal((await post({ action: "start", stores: [WF], batches: 1 }))[0], 503)
  // A good key starts it; Anthropic being down or slow says nothing about the key, so it starts too
  for (const answer of [ok, () => new Response("busy", { status: 529 }), () => { throw new Error("timeout") }]) {
    db = fakeDb({ listing_jobs: [], sync_status: [structuredClone(before)] })
    claude(answer)
    assert.equal((await post({ action: "start", stores: [WF], batches: 1 }))[0], 200)
    assert.equal(run().phase, "planning")
  }
})

test("Try the failed ones again: each on its own listing, also with another store's link, and none twice", async () => {
  const item = (n, state, o = {}) => ({ opp_id: n, store: WF, url: `https://a.com/products/p${n}`, title: `P${n}`, state, ...o })
  const job = (id, n, status, error, o = {}) => ({ id, store: WF, source_url: `https://a.com/products/p${n}`, status, error, updated_at: ago(5), ...o })
  const tables = () => ({
    listing_jobs: [job(11, 1, "in_shopify", null), job(12, 2, "error", REFUSED), job(13, 3, "error", REFUSED, { source_url: "https://b.com/products/other" }), job(14, 4, "review", null),
      job(15, 5, "error", REFUSED, { store: CC }), job(16, 6, "error", "no photos"), job(17, 7, "error", KEY_REFUSED, { store: "Susan & Allen" }), job(18, 8, "rejected", REFUSED), job(19, 9, "rejected", REFUSED)],
    sync_status: [start("", { stores: [WF, CC], phase: "done", finished_at: ago(4), items: [item(1, "draft", { job_id: 11 }), item(2, "error", { job_id: 12, note: REFUSED }), item(3, "error", { job_id: 13, note: REFUSED }), item(4, "needs_check", { job_id: 14, note: "GMC" }), item(8, "error", { job_id: 18, note: REFUSED }), item(10, "error", { job_id: 20, note: REFUSED })] })],
  })
  db = fakeDb(tables())
  claude(refused)
  assert.equal((await post({ action: "retry" }))[0], 503)
  assert.deepEqual([run().phase, run().items[1].state], ["done", "error"])
  // The page shows the reason in plain words, also for the ones saved before
  const page = await (await api.GET({ nextUrl: new URL("https://dash.test/api/pipeline") })).json()
  assert.deepEqual(page.run.items.map((i) => i.note), [undefined, KEY_REFUSED, KEY_REFUSED, "GMC", KEY_REFUSED, KEY_REFUSED])

  asked = []
  const calls = []
  claude(ok, (method, b) => { calls.push([method, b.id ?? b.url, b.action].join(" ")); return { id: b.id ?? 99, status: b.action === "approve" ? "in_shopify" : "review" } })
  const [status, j] = await post({ action: "retry" })
  // 2 and 3 of the run, and 15: Carter & Collins' listing that failed on the key outside it. Not 16 (another reason), not 17 (a store that isn't in the run),
  // not 18 and 19 (rejected in the Product Importer since) and not 20 (deleted)
  assert.deepEqual([status, j.again, asked], [200, 3, ["claude-key,true", "kick"]])
  assert.deepEqual([run().phase, run().finished_at, run().items.map((i) => i.state).join()], ["working", undefined, "draft,waiting,waiting,needs_check,waiting"])
  assert.equal((await post({ action: "retry" }))[0], 409) // running
  assert.equal((await workRound("https://dash.test", "Bearer x")).phase, "done")
  assert.deepEqual(calls.sort(), ["PATCH 12 approve", "PATCH 12 retry", "PATCH 13 approve", "PATCH 13 retry", "PATCH 15 approve", "PATCH 15 retry"])
  assert.equal(run().items.map((i) => i.state).join(), "draft,draft,draft,needs_check,draft")
  assert.equal((await post({ action: "retry" }))[0], 400) // nothing failed any more
  // Everything that failed was rejected since: they leave the run, so the button goes too
  db = fakeDb({ listing_jobs: [job(18, 8, "rejected", REFUSED)], sync_status: [start("", { stores: [WF], phase: "done", finished_at: ago(4), items: [item(8, "error", { job_id: 18 })] })] })
  assert.equal((await post({ action: "retry" }))[0], 400)
  assert.deepEqual([run().phase, run().items], ["done", []])
  db = fakeDb({ listing_jobs: [], sync_status: [] })
  assert.equal((await post({ action: "retry" }))[0], 409)
})

test("only the key's own error is called the key, and a store behind a password page is closed", async () => {
  assert.deepEqual([REFUSED, "The store returned 403 for the product data.", ""].map(plainClaudeError), [KEY_REFUSED, "The store returned 403 for the product data.", ""])
  for (const [status, state] of [[401, "closed"], [402, "closed"], [403, "unknown"], [404, "gone"]]) {
    globalThis.fetch = async () => new Response("", { status })
    assert.equal((await checkProductLink("https://a.com/products/x")).state, state)
  }
  globalThis.fetch = async () => new Response("", { status: 401 })
  await assert.rejects(fetchSourceProduct("https://a.com/products/x"), /^Error: This store is closed: it is behind a password page/)
})

// ---- 30 Dec 2026: a set picked on the competitor's title turned out to be a maxi skirt, season over ----
test("our own title is out of season: no draft, it waits on Ready to check; no season data holds nothing", async () => {
  const kinds = [{ terms: ["maxi skirt"], size: 5, status: "off_season", growth: -0.35, next: 0.7 }]
  const ours = "Women's Floral Mesh Two Piece Set – Off Shoulder Top Maxi Skirt"
  const { STORE_COUNTRY } = await import("@/lib/usadrop-quote-sheet") // the stub
  STORE_COUNTRY[CC] = "UK"
  const go = async (season, { listing_jobs = [], title = ours, after = { title } } = {}) => {
    const calls = []
    db = fakeDb({ listing_jobs, sync_status: [start("", { items: [{ opp_id: 1, store: CC, url: "https://a.com/products/p1", title: "Mesh Set", state: "waiting" }] })] })
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("/api/season")) return season()
      const b = JSON.parse(init.body)
      calls.push(b.action || init.method)
      return Response.json(init.method === "POST" ? { id: 5, status: "review", after } : { id: 5, status: "in_shopify" })
    }
    await workRound("https://dash.test", "Bearer x")
    return [run().items[0].state, calls.join(), run().items[0].note || ""]
  }
  const data = () => Response.json({ kinds })
  const [state, calls, note] = await go(data)
  assert.deepEqual([state, calls], ["needs_check", "POST"])
  assert.match(note, /^Season over: Searches for "maxi skirt" next month: -35%/)
  // Picked up from a cut-off round: the title comes from the saved listing
  const saved = [{ id: 5, store: CC, source_url: "https://a.com/products/p1", status: "review", error: null, updated_at: ago(5), after: { title: ours } }]
  assert.deepEqual((await go(data, { listing_jobs: saved })).slice(0, 2), ["needs_check", ""])
  assert.deepEqual((await go(data, { title: "Women's Wool Coat" })).slice(0, 2), ["draft", "POST,approve"])
  assert.deepEqual((await go(() => new Response("busy", { status: 500 }))).slice(0, 2), ["draft", "POST,approve"])
  delete STORE_COUNTRY[CC]
})
