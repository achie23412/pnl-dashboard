// Lists the dashboard saves over or counts with: a read that failed is an error, never an empty list, and a list longer than
// 1,000 rows is read in full. The real routes with a fake database (audit, 22 Dec 2026). Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("next/cache", ["revalidateTag", "unstable_cache"])
stub("@/lib/auth-role", ["getRole"])
stub("@/lib/session", ["createSession", "SESSION_COOKIE"])
stub("@/lib/product-quotes", ["loadQuotes", "quoteKey", "sourceCurrency"])
stub("@/lib/usadrop-quote-sheet", ["addToQuoteSheet", "STORE_COUNTRY"])
stub("@/lib/pnl-refresh", ["refreshDailyCogs"])
stub("@/lib/shipgoods", ["fetchOrders", "fetchProducts", "fetchSummary", "resolveStore"])
stub("@/lib/commslayer", ["cl", "clAll", "pool", "commslayerTokens", "inboxNames", "conversationUrl", "storeFromName", "priorityOf", "detailsFromMessages", "withDetails", "sortInbox", "RateLimited", "SLA_HOURS"])
stub("@/lib/usadrop-switch", ["loadUsadropSwitch", "isUsadropOrderNo"])
app.unstable_cache = (fn) => fn
process.env.CRON_SECRET = "test-cron"

const WF = "Walsh & Farley"
let db
const kv = (key) => db.tables.sync_status.find((r) => r.key === key)?.result
const link = (n) => `https://a.com/products/p${n}`
const listing = (id, o = {}) => ({ id, store: WF, source_url: link(id), status: "in_shopify", error: null, updated_at: "2026-12-01T10:00:00.000Z", ...o })
const request = (path, body, headers = {}) => { const r = new Request(`https://dash.test${path}`, body ? { method: "POST", body: JSON.stringify(body), headers } : { headers }); r.nextUrl = new URL(r.url); return r }
const answer = async (p) => { const r = await p; return { status: r.status, ...(await r.json()) } }
beforeEach(() => Object.assign(app, { getServiceClient: () => db, getRole: async () => "owner", createSession: async () => "s", loadQuotes: async () => [], quoteKey: (s, u) => `${s}|${u}`, revalidateTag() {}, isUsadropOrderNo: () => false }))

test("COGS-4: a cancel mark never saves over marks that couldn't be read", async () => {
  const { markSupplierCancelled, loadSupplierCancels } = await load("src/lib/supplier-cancels.ts")
  const mark = (order) => ({ store: WF, order, supplier: "USAdrop", by: "USAdrop", at: new Date().toISOString(), text: "cancelled" })
  db = fakeDb({ sync_status: [{ key: "supplier-cancelled", result: { rows: [mark("#1")] } }] })
  db.fail = (q) => (q.op === "select" ? "busy" : null)
  await assert.rejects(markSupplierCancelled(mark("#2")), /busy/)
  await assert.rejects(loadSupplierCancels(true), /busy/)
  db.fail = null
  await markSupplierCancelled(mark("#2"))
  assert.deepEqual(kv("supplier-cancelled").rows.map((r) => r.order), ["#1", "#2"])
})

test("LAUNCH-6 + 8: the planned days: not read = nothing saved over them, and the newest of 1,500 listings counts", async () => {
  const { GET, POST } = await load("src/app/api/upload-schedule/route.ts")
  const day = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const plan = (opp_id) => ({ store: WF, opp_id, title: `P${opp_id}`, date: day, planned_at: "x" })
  db = fakeDb({
    sync_status: [{ key: "upload-schedule", result: { items: [plan(1), plan(2)] } }],
    opportunities: [1, 2].map((id) => ({ id, status: "queued", source_url: link(id), target_store: WF })),
    // idea 1: rejected first, listed again as the newest job. Idea 2: listed first, rejected later
    listing_jobs: [listing(1, { status: "rejected" }), listing(2), ...Array.from({ length: 1500 }, (_, i) => listing(i + 3)), listing(1600, { source_url: link(1) }), listing(1601, { source_url: link(2), status: "rejected" })],
  })
  const ok = await answer(GET(request("/api/upload-schedule")))
  assert.deepEqual([ok.status, ok.short[WF]?.items.map((x) => x.opp_id)], [200, [2]])
  db.fail = (q) => (q.table === "listing_jobs" ? "busy" : null)
  assert.deepEqual(await answer(GET(request("/api/upload-schedule"))), { status: 500, error: "listing_jobs: busy" })
  db.fail = (q) => (q.table === "sync_status" && q.op === "select" ? "busy" : null)
  assert.equal((await answer(GET(request("/api/upload-schedule")))).status, 500)
  const saved = await answer(POST(request("/api/upload-schedule", { store: WF, items: [{ opp_id: 3, title: "P3", date: day }] })))
  assert.match(saved.error, /planned go-live days couldn't be read/)
  assert.deepEqual(kv("upload-schedule").items.map((i) => i.opp_id), [1, 2])
})

test("LAUNCH-6: the full-process run not read is an error, never 'no run' (a second one can't start over it)", async () => {
  const { GET, POST } = await load("src/app/api/pipeline/route.ts")
  const run = { id: "r1", started_at: new Date().toISOString(), heartbeat: new Date().toISOString(), stores: [WF], batches: 1, phase: "working", items: [{ opp_id: 1, store: WF, url: link(1), title: "P1", state: "waiting" }], plan: {} }
  db = fakeDb({ sync_status: [{ key: "pipeline-run", result: run }] })
  assert.equal((await answer(GET(request("/api/pipeline")))).run.id, "r1")
  db.fail = (q) => (q.op === "select" ? "busy" : null)
  assert.deepEqual(await answer(GET(request("/api/pipeline"))), { status: 500, error: "Couldn't read the run: busy" })
  assert.equal((await answer(POST(request("/api/pipeline", { action: "start", stores: [WF], batches: 1 })))).status, 500)
  assert.equal((await answer(POST(request("/api/pipeline?work=1", {}, { authorization: "Bearer test-cron" })))).status, 500)
  assert.equal(kv("pipeline-run").id, "r1")
})

test("PLATFORM-9: a round finds a listing past the first 1,000, and writes nothing when it can't check", async () => {
  const { workRound } = await load("src/lib/pipeline-run.ts")
  const start = (items) => ({ key: "pipeline-run", result: { id: "r", started_at: new Date().toISOString(), stores: [WF], batches: 1, phase: "working", plan: {}, items: items.map((n) => ({ opp_id: n, store: WF, url: link(n), title: `P${n}`, state: "waiting" })) } })
  const asked = []
  globalThis.fetch = async (url, init) => { asked.push([init.method, new URL(url).pathname]); return Response.json({ id: 9000, status: "in_shopify" }) }
  const jobs = Array.from({ length: 1500 }, (_, i) => listing(i + 1))
  db = fakeDb({ sync_status: [start([1])], listing_jobs: [...jobs, listing(1600, { source_url: link(1), status: "rejected" })] })
  app.loadQuotes = async () => { throw new Error("USAdrop quotes couldn't be read: busy") }
  await workRound("https://dash.test", "Bearer x")
  assert.deepEqual([asked, kv("pipeline-run").items.map((i) => [i.job_id, i.state])], [[], [[1, "draft"]]])
  assert.deepEqual(kv("pipeline-run").sheet, { added: 0, error: "USAdrop quotes couldn't be read: busy" })
  db = fakeDb({ sync_status: [start([1])], listing_jobs: jobs }, (q) => (q.table === "listing_jobs" ? "busy" : null))
  await workRound("https://dash.test", "Bearer x")
  assert.deepEqual(asked, [])
  assert.match(kv("pipeline-run").items[0].note, /already listed \(listing_jobs: busy\), so nothing was written/)
})

test("LAUNCH-8: ideas sent to the importer: the newest listing of a product counts, also past 1,000; a failed read is an error", async () => {
  const { GET } = await load("src/app/api/opportunities/to-importer/route.ts")
  const idea = (id, o = {}) => ({ id, status: "ready_for_review", target_store: WF, source_url: link(id), last_import_job_id: null, ...o })
  db = fakeDb({
    opportunities: [...Array.from({ length: 1200 }, (_, i) => idea(i + 1)), idea(1201, { status: "queued", source_url: link("new") })],
    listing_jobs: [...Array.from({ length: 1200 }, (_, i) => listing(i + 1, { status: "review" })), listing(1300, { source_url: link(1), status: "approved" })],
  })
  const r = await answer(GET())
  assert.deepEqual([r.links[1].jobId, r.links[1].status, r.links[1200].jobId], [1300, "approved", 1200])
  assert.deepEqual(r.waiting, { [WF]: [{ id: 1201, url: link("new") }] })
  for (const table of ["listing_jobs", "opportunities"]) {
    db.fail = (q) => (q.table === table ? "busy" : null)
    assert.deepEqual(await answer(GET()), { status: 500, error: `${table}: busy` })
  }
})

test("COGS-7 + PLATFORM-12: new costs clear Cashflow, then Supplier Costs is read again; a failed run clears nothing", async () => {
  const { GET } = await load("src/app/api/cron/cogs/route.ts")
  const steps = []
  app.revalidateTag = (t) => steps.push(`clear ${t}`)
  globalThis.fetch = async (url, init) => { steps.push(`${new URL(url).pathname}${new URL(url).search} ${init.headers.authorization}`); throw new Error("timeout") }
  app.refreshDailyCogs = async () => { steps.push("costs"); return { rows: 3, errors: [] } }
  const run = () => answer(GET(request("/api/cron/cogs", null, { authorization: "Bearer test-cron" })))
  assert.equal((await run()).ok, true)
  assert.deepEqual(steps.splice(0), ["costs", "clear cashflow", "/api/supplier-data?fresh=1 Bearer test-cron"])
  app.refreshDailyCogs = async () => { throw new Error("busy") }
  assert.equal((await run()).status, 500)
  assert.deepEqual(steps, [])
})

test("COGS-1: the USAdrop switch not read is an error, not every USAdrop order waiting at ShipGoods", async () => {
  Object.assign(app, { fetchOrders: async () => [], fetchProducts: async () => [], fetchSummary: async () => ({}), resolveStore: () => WF, loadUsadropSwitch: async () => { throw new Error("store_settings: busy") } })
  const { GET } = await load("src/app/api/supply-chain/route.ts")
  const r = await answer(GET(request("/api/supply-chain")))
  assert.deepEqual([r.status, /store_settings: busy/.test(r.error)], [500, true])
})

test("PLATFORM-9: a ticket keeps its note past the first 1,000; notes not read is an error, not tickets without a note", async () => {
  Object.assign((await import("@/lib/commslayer")).RateLimited, { prototype: {} }) // a class in the real file
  const conv = { id: 1400, account_id: 7, display_id: 1, contact_id: 3, status: "open", subject: "Where is my order", last_activity_at: "2026-12-22T08:00:00Z", created_at: "2026-12-22T08:00:00Z" }
  Object.assign(app, {
    commslayerTokens: () => [{ name: "T", token: "t" }], cl: async (_t, path) => ({ data: path === "/account" ? { id: 7, name: "A" } : [] }), clAll: async (_t, _p, q) => (q["filter[status]"] === "open" ? [conv] : []),
    pool: async () => [], inboxNames: () => new Map(), conversationUrl: () => "", storeFromName: () => null, priorityOf: () => "P3", withDetails: (r) => r, sortInbox: (r) => r,
  })
  const { GET } = await load("src/app/api/inbox/route.ts")
  db = fakeDb({ cs_tickets: Array.from({ length: 1500 }, (_, i) => ({ id: i + 1, account_id: 7, conversation_id: i + 1, note: `note ${i + 1}` })) })
  const get = () => answer(GET(request("/api/inbox?fresh=1")))
  assert.equal((await get()).rows[0].note, "note 1400")
  db.fail = () => "busy"
  const bad = await get()
  assert.deepEqual([bad.status, bad.error, bad.rows], [500, "Our ticket notes couldn't be read (cs_tickets: busy)", undefined])
})
