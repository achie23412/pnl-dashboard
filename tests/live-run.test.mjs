// Put live goes on when the page is closed (owner, 1 Jan 2027: "make it so i can leave this page"). The real server files
// with a fake database and a fake Shopify; made-up products. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/auth-role", ["getRole"])
stub("next/cache", ["revalidateTag", "unstable_cache"])
stub("@/lib/shopify-sessions", ["getShopifyToken"])
stub("@/lib/gmc-health", ["shopify", "shopifyGql", "feedRoom", "logFeedChange", "feedRoomToday", "isGoogleStore"])
stub("@/lib/product-quotes", ["loadQuotes", "saveQuoteChanges", "quoteBase", "quoteKey", "linkKey", "fetchQuoteSource", "usdRates", "priceFromQuote", "competitorLaunch", "quoteCogsForListings"])
stub("@/lib/usadrop-quote-sheet", ["importSheetQuotes"])
stub("@/lib/deleted-quotes", ["dropDeletedQuotes"])
stub("@/lib/pnl-refresh", ["kickPnl"])
stub("@/lib/product-apply", ["setPrice"])
stub("@/lib/product-settings", ["allPublications", "publishEverywhere"])
stub("@/lib/apply-items", ["fixDraftSizes"])
stub("@/lib/size-chart", ["addSizeChart"])
stub("@/lib/source-sizes", ["sourceSizePlan"])
stub("@/lib/variant-images", ["fetchSourceJson", "linkVariantImages"])
stub("@/lib/upload-schedule", ["loadSchedule"])
stub("@/lib/rule-prices", ["loadRulePrices"])
Object.assign(process.env, { CRON_SECRET: "c", ROLE_SECRET: "test-only" })
delete process.env.ANTHROPIC_API_KEY
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => later(f, (ms || 0) / 1000, ...a) // the waits before a second try
AbortSignal.timeout = () => undefined // no real time limits in a test

const live = await load("src/app/api/listing-workflow/live/route.ts")
const { PATCH } = await load("src/app/api/listing-workflow/route.ts")
const { resumeRuns, saveRun, workRun } = await load("src/lib/live-run-server.ts")
const { applyResults, nextGroup, showRun, stalledRun } = await load("src/lib/live-run.ts")
const hourly = await load("src/app/api/cron/listing-drafts/route.ts")

const WF = "Walsh & Farley", SA = "Susan & Allen"
const gid = (n) => `gid://shopify/Product/${n}`
const ago = (ms) => new Date(Date.now() - ms).toISOString()
let db, shop, sent, workers, drop, shopifyBusy, rooms
const job = (id, o = {}) => ({ id, store: WF, source_url: `https://a.com/products/p${id}`, status: "in_shopify", before: { title: `P${id}`, tags: [], images: [], options: [], variants: [] }, after: { title: `P${id}` }, price: 49.95, shopify_product_id: String(id), published_at: null, notes: null, error: null, created_at: ago(9e7), updated_at: ago(9e7), ...o })
const item = (id, o = {}) => ({ id, title: `P${id}`, price: 49.95, state: "waiting", tries: 0, ...o })
const saved = (o = {}) => { const run = { store: WF, currency: "EUR", items: [item(1)], finished: false, started_at: ago(0), updated_at: ago(0), ...o }; db.tables.sync_status.push({ key: `live-run:${run.store}`, ran_at: run.updated_at, ok: true, result: run }); return run }
const run = (store = WF) => db.tables.sync_status.find((r) => r.key === `live-run:${store}`)?.result
const states = (store) => run(store).items.map((x) => x.state)

const ORIGIN = "https://dash.test"
const ask = (method, path, body, headers = {}) => { const r = new Request(ORIGIN + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }); r.nextUrl = new URL(r.url); return r }
const post = (body) => live.POST(ask("POST", "/api/listing-workflow/live", body)).then(async (r) => ({ status: r.status, ...(await r.json()) }))
const get = () => live.GET(ask("GET", "/api/listing-workflow/live")).then(async (r) => ({ status: r.status, ...(await r.json()) }))
const workersDone = async () => { while (workers.length) await workers.shift() }

beforeEach(() => {
  shop = new Map(); sent = []; workers = []; drop = () => false; shopifyBusy = () => null; rooms = { [WF]: { hardLeft: 50 }, [SA]: { hardLeft: 50 } }
  db = fakeDb({ listing_jobs: [], sync_status: [], feed_changes: [] })
  Object.assign(app, {
    getServiceClient: () => db, getRole: async () => "owner", revalidateTag() {}, getShopifyToken: async () => "fake", isGoogleStore: () => true, loadSchedule: async () => [],
    feedRoomToday: async () => rooms, feedRoom: async () => ({ ok: true }), logFeedChange: async (x) => { db.tables.feed_changes.push(x) },
    loadQuotes: async () => [], quoteKey: (s, u) => `${s}|${u}`, usdRates: async () => ({ EUR: 1 }), loadRulePrices: async () => ({ rows: [], error: null }),
    allPublications: async () => ({ pubs: [] }), fixDraftSizes: async () => ({ ok: true }), shopify: async () => ({ product: {} }), shopifyGql: async () => ({ product: { productType: "Dress" } }),
    publishEverywhere: async (_s, id) => { const no = shopifyBusy(id); if (no) throw new Error(no); shop.set(id, "ACTIVE"); return { on: ["Online Store", "Google"], missing: [] } },
  })
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    if (u.origin === ORIGIN && init.method === "PUT") { workers.push(live.PUT(ask("PUT", u.pathname + u.search, null, init.headers))); return Response.json({}) }
    if (u.origin === ORIGIN && init.method === "PATCH") {
      assert.equal(init.headers.authorization, "Bearer c")
      const b = JSON.parse(init.body)
      sent.push(b)
      const lost = drop(sent.length)
      if (lost === "before") throw new Error("fetch failed")
      const r = await PATCH(ask("PATCH", u.pathname, b))
      if (lost === "after") throw new Error("fetch failed")
      return r
    }
    assert.match(u.hostname, /myshopify\.com$/, `unexpected call to ${url}`)
    const { variables: v } = JSON.parse(init.body)
    return Response.json({ data: { nodes: (v.ids || []).map((id) => ({ id, status: shop.get(id) || "DRAFT", priceRangeV2: { minVariantPrice: { amount: 49.95 }, maxVariantPrice: { amount: 49.95 } } })) } })
  }
})

test("one click and the server does all of them, also with the page closed; the result is there when you come back", async () => {
  db.tables.listing_jobs = [1, 2, 3, 4, 5, 6, 7].map((n) => job(n))
  const r = await post({ store: WF, items: [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, title: `P${id}`, img: "https://cdn.shopify.com/x.jpg", price: 49.95 })) })
  assert.deepEqual([r.ok, r.run.items.length, r.run.finished], [true, 7, false])
  await workersDone() // nobody asks the server anything in between
  assert.deepEqual(sent.map((x) => x.ids), [[1, 2, 3, 4, 5], [6, 7]])
  assert.deepEqual([states(), run().finished, shop.size], [Array(7).fill("live"), true, 7])
  assert.equal(run().items[0].detail, "Active in Shopify, on 2 channels · price €49.95")
  assert.equal(db.tables.listing_jobs.every((j) => j.status === "published"), true)
  assert.equal(db.tables.feed_changes.length, 7)
  const back = await get()
  assert.deepEqual([back.runs.length, back.runs[0].finished], [1, true])
  await post({ store: WF, close: true })
  assert.deepEqual((await get()).runs, [])
})

test("the same checks as before: what may not go live stays a draft and says why", async () => {
  db.tables.listing_jobs = [job(1), job(2), job(3, { published_at: ago(5e8) }), job(4, { published_at: ago(5e8) })]
  app.loadQuotes = async () => [{ id: `${WF}|https://a.com/products/p2`, status: "no_stock" }]
  await post({ store: WF, items: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4, again: true }] })
  await workersDone()
  assert.deepEqual(states(), ["live", "failed", "failed", "live"]) // 3 was live before and not ticked by hand
  assert.match(run().items[1].detail, /not in stock/)
  assert.match(run().items[2].detail, /live before/)
  assert.deepEqual([shop.has(gid(2)), shop.has(gid(3)), sent.length], [false, false, 1]) // a real no isn't tried again
  // the day's 10 and the feed's maximum
  db.tables.listing_jobs = [job(5), job(6)]
  rooms[WF].hardLeft = 1
  await post({ store: WF, items: [{ id: 5 }, { id: 6 }] })
  await workersDone()
  assert.deepEqual(states(), ["live", "failed"])
  assert.match(run().items[1].detail, /20% maximum/)
})

test("Shopify was busy: one more try by itself, then it says so", async () => {
  db.tables.listing_jobs = [job(1), job(2)]
  let n = 0
  shopifyBusy = (id) => (id === gid(1) && n++ === 0 ? "Shopify 503: busy" : id === gid(2) ? "Shopify 429: too many" : null)
  await post({ store: WF, items: [{ id: 1 }, { id: 2 }] })
  await workersDone()
  assert.deepEqual([sent.map((x) => x.ids), states(), run().finished], [[[1, 2], [1, 2]], ["live", "failed"], true])
  assert.match(run().items[1].detail, /429/)
})

test("an answer that got lost: what is live already isn't done twice", async () => {
  db.tables.listing_jobs = [job(1), job(2)]
  drop = (n) => n === 1 && "after"
  await post({ store: WF, items: [{ id: 1 }, { id: 2 }] })
  await workersDone()
  assert.deepEqual([states(), run().items[0].detail, db.tables.feed_changes.length], [["live", "live"], "was already live", 2])
  // no answer twice = not done, with the reason, and it ends
  db.tables.listing_jobs = [job(3)]
  drop = () => "before"
  await post({ store: WF, items: [{ id: 3 }] })
  await workersDone()
  assert.deepEqual([states(), run().finished], [["failed"], true])
  assert.match(run().items[0].detail, /no answer from the server/)
})

test("two stores at the same time, one run per store, no second start on another screen", async () => {
  db.tables.listing_jobs = [job(1), job(2, { store: SA })]
  await post({ store: WF, items: [{ id: 1 }] })
  const again = await post({ store: WF, items: [{ id: 1 }] })
  assert.deepEqual([again.status, /already going live \(0 of 1 done\)/.test(again.error)], [409, true])
  assert.equal((await post({ store: SA, items: [{ id: 2 }] })).ok, true)
  await workersDone()
  assert.deepEqual([states(WF), states(SA), run(SA).currency], [["live"], ["live"], "USD"])
})

test("two workers on one run: only one does the work", async () => {
  db.tables.listing_jobs = [job(1), job(2)]
  saved({ items: [item(1), item(2)] })
  await Promise.all([workRun(ORIGIN, WF), workRun(ORIGIN, WF)])
  assert.deepEqual([sent.length, states()], [1, ["live", "live"]])
  // a save on top of someone else's save doesn't go through
  const old = run()
  const mine = await saveRun(old, old)
  assert.ok(mine)
  assert.equal(await saveRun(old, old), null)
})

test("a worker that stopped half-way: it goes on when a page looks or within the hour, and only then", async () => {
  db.tables.listing_jobs = [job(1, { status: "published" }), job(2), job(3)]
  saved({ updated_at: ago(60_000), items: [item(1, { state: "live", tries: 1 }), item(2, { state: "going", tries: 1 }), item(3)] })
  await get()
  assert.equal(workers.length, 0) // a minute without news is normal
  Object.assign(db.tables.sync_status[0], { ran_at: ago(200_000), result: { ...run(), updated_at: ago(200_000) } })
  db.tables.sync_status[0].ran_at = db.tables.sync_status[0].result.updated_at
  await Promise.all([get(), get()])
  assert.equal(workers.length, 1) // two screens looking = one worker
  await workersDone()
  assert.deepEqual([states(), run().finished], [["live", "live", "live"], true])
  assert.deepEqual(sent.map((x) => x.ids), [[3], [2]]) // the ones not tried yet first
})

test("stopped twice at the same product, or for 3 hours: it ends and never goes live unexpectedly", async () => {
  db.tables.listing_jobs = [job(1), job(2)]
  saved({ updated_at: ago(200_000), items: [item(1, { state: "going", tries: 2 }), item(2)] })
  await resumeRuns(ORIGIN)
  await workersDone()
  assert.deepEqual([states(), sent.map((x) => x.ids)], [["failed", "live"], [[2]]])
  db.tables.sync_status = []
  sent = []
  saved({ started_at: ago(4 * 3_600_000), updated_at: ago(3.9 * 3_600_000), items: [item(1)] })
  await resumeRuns(ORIGIN)
  await workersDone()
  assert.deepEqual([states(), run().finished, sent.length], [["failed"], true, 0])
})

test("the hourly job lets a stopped run go on, and says it when that can't be read", async () => {
  db.tables.listing_jobs = [job(1, { shopify_product_id: "1", status: "published" }), job(2, { status: "in_shopify" })]
  const hour = (q = "") => hourly.GET(ask("GET", `/api/cron/listing-drafts${q}`, null, { authorization: "Bearer c" })).then((r) => r.json())
  const stopped = () => { db.tables.sync_status = []; saved({ updated_at: ago(200_000), items: [item(2)] }) }
  stopped()
  await hour("?only=prices") // that one only sets prices
  assert.equal(workers.length, 0)
  stopped()
  await hour()
  assert.equal(workers.length, 1)
  await workersDone()
  assert.deepEqual(states(), ["live"])
  db.fail = (q) => (q.table === "sync_status" && q.op === "select" && q.cols === "key,result" ? "timeout" : null)
  assert.match((await hour()).error, /Put live couldn't be read/)
})

test("only the owner starts it, the worker needs the secret, and a database that doesn't answer starts nothing", async () => {
  db.tables.listing_jobs = [job(1)]
  app.getRole = async () => "coach"
  assert.equal((await post({ store: WF, items: [{ id: 1 }] })).status, 403)
  assert.equal((await get()).status, 200)
  app.getRole = async () => "cs"
  assert.equal((await get()).status, 403)
  app.getRole = async () => "owner"
  assert.equal((await live.PUT(ask("PUT", `/api/listing-workflow/live?store=${encodeURIComponent(WF)}`, null, { authorization: "Bearer x" }))).status, 401)
  assert.equal((await post({ store: "Nobody", items: [{ id: 1 }] })).status, 400)
  assert.equal((await post({ store: WF, items: [] })).status, 400)
  db.fail = (q) => (q.table === "sync_status" && q.op === "insert" ? "timeout" : null)
  const r = await post({ store: WF, items: [{ id: 1 }] })
  assert.deepEqual([r.status, /Nothing was put live/.test(r.error), workers.length], [500, true, 0])
  db.fail = (q) => (q.table === "sync_status" ? "timeout" : null)
  assert.equal((await get()).status, 500) // never "no run"
})

test("progress not saved = the next group isn't sent", async () => {
  db.tables.listing_jobs = [1, 2, 3, 4, 5, 6].map((n) => job(n))
  saved({ items: [1, 2, 3, 4, 5, 6].map((n) => item(n)) })
  let updates = 0
  db.fail = (q) => (q.table === "sync_status" && q.op === "update" && ++updates > 1 ? "timeout" : null)
  await assert.rejects(workRun(ORIGIN, WF), /couldn't be saved/)
  assert.deepEqual(sent.map((x) => x.ids), [[1, 2, 3, 4, 5]])
})

test("the small rules: who is next, how long a result stays, another price than expected", () => {
  const r = { store: WF, currency: "EUR", finished: false, started_at: ago(0), updated_at: ago(0), items: [item(1, { tries: 1 }), item(2, { state: "failed" }), ...[3, 4, 5, 6, 7, 8].map((n) => item(n))] }
  assert.deepEqual(nextGroup(r).map((x) => x.id), [3, 4, 5, 6, 7])
  assert.equal(stalledRun({ ...r, finished: true, updated_at: ago(1e9) }, Date.now()), false)
  assert.deepEqual([showRun({ ...r, finished: true }, Date.now()), showRun({ ...r, finished: true, updated_at: ago(25 * 3_600_000) }, Date.now()), showRun({ ...r, finished: true, closed: true }, Date.now())], [true, false, false])
  const x = applyResults({ ...r, items: [item(1, { state: "going", tries: 1 })] }, [1], [{ id: 1, ok: true, on: ["Online Store"], missing: ["Google"], price: { min: 39.95, max: 49.95 }, expected: 49.95 }]).items[0]
  assert.equal(x.detail, "Active in Shopify, on 1 channel · NOT on: Google · price in Shopify €39.95-€49.95 (expected €49.95)")
})
