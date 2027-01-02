// The Full process plans on the server (owner, 1 Jan 2027: "go fix after", with "Not approved: TypeError: Load failed").
// Three times that day a page lost the answer after the server had approved the picks: 32 products were approved and never
// written. Runs the real rounds, approve and send steps with a fake database; made-up products. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/session", ["createSession", "SESSION_COOKIE"])
stub("@/lib/product-quotes", ["loadQuotes", "quoteKey", "sourceCurrency"])
stub("@/lib/usadrop-quote-sheet", ["addToQuoteSheet", "STORE_COUNTRY"])
stub("@/lib/cron-health", ["cronLogged", "recordRun"])
stub("@/lib/auth-role", ["getRole"])
stub("@/lib/claude-key", ["claudeKeyProblem", "plainClaudeError", "isKeyError", "KEY_REFUSED"])
app.cronLogged = (_name, fn) => fn
process.env.CRON_SECRET = "test-cron"
const { workRound, isStalled } = await load("src/lib/pipeline-run.ts")
const api = await load("src/app/api/pipeline/route.ts")
const cron = await load("src/app/api/cron/pipeline/route.ts")
const bulk = await load("src/app/api/opportunities/bulk/route.ts")
const send = await load("src/app/api/opportunities/to-importer/route.ts")
const { bestsellerLine } = await load("src/lib/competitor-rules.ts")
const WF = "Walsh & Farley", CC = "Carter & Collins"
const line = bestsellerLine(3, "grow.com", { visits: 93000, before: 1400 })
const ago = (sec) => new Date(Date.now() - sec * 1000).toISOString()

const THINGS = ["Men's Wool Coat", "Women's Leather Ankle Boots", "Men's Cable Knit Jumper", "Women's Satin Blouse", "Men's Corduroy Trousers", "Women's Quilted Gilet", "Men's Denim Jacket", "Women's Cashmere Scarf"]
const TYPES = ["Coats", "Boots", "Knitwear", "Blouses", "Trousers", "Gilets", "Jackets", "Scarves"]
const idea = (id, o = {}) => ({ id, title: THINGS[id - 1], category: TYPES[id - 1], gender: id % 2 ? "men" : "women", status: "new", priority: "high", priority_reason: line, evidence_score: 90 - id, commercial_score: 90, competitor_count: 1, launch_by: null, event_label: null, markets: ["UK"], target_store: WF, catalogue_match: null, source_url: `https://a.com/products/p${id}`, evidence: [], ...o })

let db, asked, days, on
const run = () => db.tables.sync_status.find((r) => r.key === "pipeline-run")?.result
const call = (route, path, init = {}) => route(Object.assign(new Request(`https://dash.test${path}`, init), { nextUrl: new URL(`https://dash.test${path}`) }))
const act = async (body) => { const r = await call(api.POST, "/api/pipeline", { method: "POST", body: JSON.stringify(body) }); return [r.status, await r.json()] }
const round = () => workRound("https://dash.test", "Bearer test-cron")
const status = () => Object.fromEntries(db.tables.opportunities.map((o) => [o.id, o.status]))
const DB = (ideas, o = {}) => { db = fakeDb({ opportunities: ideas, opportunity_history: [], listing_jobs: [], sync_status: [], ...o }) }
const planning = (o = {}) => ({ key: "pipeline-run", result: { id: "r", started_at: ago(5), stores: [WF], batches: 0, coming: { [WF]: 7 }, phase: "planning", items: [], plan: {}, heartbeat: ago(5), ...o } })
beforeEach(() => {
  asked = []; days = []; on = null
  Object.assign(app, { getServiceClient: () => db, createSession: async () => "s", getRole: async () => "owner", claudeKeyProblem: async () => null, plainClaudeError: (x) => x, loadQuotes: async () => [] })
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    if (url.host !== "dash.test") return Response.json({ product: {} }) // a competitor's product page: it is there
    const path = url.pathname + url.search
    asked.push(path)
    const own = on?.(path, init)
    if (own) return own
    const go = (f) => f(new Request(url, { method: init.method, body: init.body }))
    if (url.pathname === "/api/opportunities") return Response.json({ opportunities: url.search ? [] : db.tables.opportunities })
    if (url.pathname === "/api/opportunities/bulk") return go(bulk.POST)
    if (url.pathname === "/api/opportunities/to-importer") return init.method === "POST" ? go(send.POST) : send.GET()
    if (url.pathname === "/api/opportunities/check-links") return Response.json({ results: JSON.parse(init.body).ids.map((id) => ({ id, title: "", state: "live" })) })
    if (url.pathname === "/api/listings") return Response.json({ listings: [] })
    if (url.pathname === "/api/season") return Response.json({ categories: [], kinds: [] })
    if (url.pathname === "/api/product-catalog") return Response.json({ products: [], errors: [], incomplete_sales: [] })
    if (path === "/api/listing-workflow?brief=1") return Response.json({ jobs: db.tables.listing_jobs })
    if (url.pathname === "/api/upload-schedule") { days.push(JSON.parse(init.body)); return Response.json({ ok: true }) }
    if (url.pathname === "/api/pipeline") return Response.json({})
    throw new Error(`not in this test: ${path}`)
  }
})
const times = (p) => asked.filter((x) => x.startsWith(p)).length

test("one click: the server picks, approves, sends and plans the days; the page has nothing to do", async () => {
  DB(THINGS.map((_, i) => idea(i + 1)))
  const [code, j] = await act({ action: "start", stores: [WF], batches: 0, coming: { [WF]: 7, [CC]: 3 } })
  assert.deepEqual([code, j.run.phase, j.run.coming, asked], [200, "planning", { [WF]: 7 }, ["/api/pipeline?work=1"]])
  assert.deepEqual(await round(), { done: 1, left: 0, phase: "working" })
  assert.equal(run().items.length, 3) // 7 coming: 3 to a round 10
  assert.ok(run().items.every((i) => i.state === "waiting" && i.title && i.date && i.store === WF))
  assert.deepEqual(run().items.map((i) => status()[i.opp_id]), ["queued", "queued", "queued"])
  assert.deepEqual([run().plan[WF].wanted, run().plan[WF].picked, run().plan[WF].waiting, run().step, run().active_round], [3, 3, 7, undefined, null])
  assert.deepEqual([days.length, days[0].store, days[0].items.length], [1, WF, 3])
  assert.equal(asked.at(-1), "/api/pipeline?work=1") // the writing starts by itself
})

test("approved before but never sent (the page lost the answer): sent first, and no new ones are picked for their places", async () => {
  DB([idea(1), idea(2), idea(3), idea(4, { status: "approved" }), idea(5, { status: "approved" }), idea(6, { status: "approved", target_store: CC })], { sync_status: [planning()] })
  await round()
  const ids = run().items.map((i) => i.opp_id)
  assert.deepEqual([ids.length, ids.includes(4), ids.includes(5)], [3, true, true])
  assert.deepEqual([status()[4], status()[5], status()[6]], ["queued", "queued", "approved"]) // another store's stays
  assert.match(run().plan[WF].note, /2 approved earlier and not sent yet are in it/)
  // More of them than there are places: the rest waits for the next run
  DB([1, 2, 3, 4, 5].map((id) => idea(id, { status: "approved" })), { sync_status: [planning()] })
  await round()
  assert.deepEqual([run().items.length, Object.values(status()).filter((x) => x === "approved").length, times("/api/opportunities/bulk")], [3, 2, 1])
})

test("the answer gets lost right after approving: the second try sends those same products, not three others", async () => {
  DB(THINGS.map((_, i) => idea(i + 1)), { sync_status: [planning()] })
  let lost = 0
  on = (path, init) => { if (path === "/api/opportunities/to-importer" && init.method === "POST" && !lost++) throw new TypeError("Load failed") }
  await round()
  assert.deepEqual([run().phase, run().items.length, run().tries[WF]], ["working", 3, 2])
  assert.deepEqual([...run().sent[WF]].sort(), run().items.map((i) => i.opp_id).sort())
  assert.equal(Object.values(status()).filter((x) => x !== "new").length, 3)
})

test("sent from before, then the picking fails: the second try doesn't count them as extra", async () => {
  DB([idea(1), idea(2), idea(3), idea(4, { status: "approved" })], { sync_status: [planning()] })
  let busy = 0
  on = (path) => (path === "/api/opportunities/check-links" && !busy++ ? Response.json({ error: "busy" }) : null)
  await round()
  assert.deepEqual([run().tries[WF], run().items.length, run().plan[WF].wanted, run().items.some((i) => i.opp_id === 4)], [2, 3, 3, true])
})

test("cut off after sending: the next round counts what was sent and only adds what is missing", async () => {
  DB([idea(1, { status: "queued" }), idea(2, { status: "queued" }), idea(3), idea(4), idea(5), idea(6, { status: "queued" })],
    { sync_status: [planning({ sent: { [WF]: [1, 2] }, tries: { [WF]: 1 }, active_round: "dead", heartbeat: ago(400) })] })
  assert.equal(isStalled(run()), true)
  await round()
  const ids = run().items.map((i) => i.opp_id)
  assert.deepEqual([ids.includes(1), ids.includes(2), ids.includes(6), ids.length], [true, true, true, 4]) // 6 was sent before this run: written on top of the 3
  assert.equal(run().plan[WF].wanted, 4)
  assert.equal(new Set(ids).size, 4)
})

test("Vercel blocks the chain: no store is planned from half the answers, no try is lost, and the page or cron goes on", async () => {
  DB(THINGS.map((_, i) => idea(i + 1)), { sync_status: [planning()] })
  on = (path) => (path.startsWith("/api/product-catalog") ? new Response("", { status: 508 }) : null)
  await round()
  assert.deepEqual([run().phase, run().items.length, run().plan, run().tries[WF], times("/api/opportunities/bulk")], ["planning", 0, {}, 0, 0])
  assert.equal(isStalled(run()), true)
  on = null
  assert.equal((await (await call(cron.GET, "/api/cron/pipeline", { headers: { authorization: "Bearer test-cron" } })).json()).phase, "working")
  assert.equal(run().items.length, 3)
})

test("blocked three rounds in a row: it ends and says why", async () => {
  DB([idea(1)], { sync_status: [planning()] })
  on = (path) => (path === "/api/pipeline?work=1" ? null : new Response("", { status: 508 }))
  for (let i = 0; i < 3; i++) await round()
  assert.equal(run().phase, "done")
  assert.match(run().plan[WF].error, /blocked the planning 3 times/)
})

test("Stop while it picks: nothing is approved any more", async () => {
  DB(THINGS.map((_, i) => idea(i + 1)), { sync_status: [planning()] })
  on = (path) => { if (path.endsWith("/check-links")) { run().phase = "stopped"; run().finished_at = ago(0) } }
  await round()
  assert.deepEqual([run().phase, run().items.length, times("/api/opportunities/bulk")], ["stopped", 0, 0])
  assert.ok(Object.values(status()).every((x) => x === "new"))
})

test("one store that keeps failing doesn't stop the others; what it was sent before is still written", async () => {
  DB([...THINGS.slice(0, 5).map((_, i) => idea(i + 1, { target_store: CC })), idea(6, { status: "queued" })], { sync_status: [planning({ stores: [WF, CC], coming: { [WF]: 7, [CC]: 8 } })] })
  on = (path, init) => (path === "/api/opportunities/check-links" && JSON.parse(init.body).store === WF ? Response.json({ error: "busy" }) : null)
  await round()
  assert.match(run().plan[WF].note, /New products not picked: The product links couldn't be checked: busy/)
  assert.deepEqual([run().tries[WF], run().items.filter((i) => i.store === WF).map((i) => i.opp_id)], [2, [6]])
  assert.deepEqual([run().items.filter((i) => i.store === CC).length, run().phase], [2, "working"])
})

test("our live products or the importer's list not read: never planned without them", async () => {
  for (const what of ["/api/listings", "/api/listing-workflow?brief=1", "/api/opportunities/to-importer"]) {
    DB(THINGS.map((_, i) => idea(i + 1)), { sync_status: [planning()] })
    on = (path, init) => (path === what && init.method !== "POST" ? Response.json({ error: "database busy" }, { status: 500 }) : null)
    await round()
    assert.match(run().plan[WF].error, /didn't load/, what)
    assert.deepEqual([run().phase, run().items.length], ["done", 0], what)
  }
})

test("a product picked for one store also goes in the next one, without approving it twice", async () => {
  DB([idea(1), idea(2)], { sync_status: [planning({ stores: [WF, CC], coming: { [WF]: 8, [CC]: 8 } })] })
  await round()
  assert.deepEqual(run().items.map((i) => `${i.store} ${i.opp_id}`).sort(), [`${CC} 1`, `${CC} 2`, `${WF} 1`, `${WF} 2`])
  assert.match(run().plan[CC].note, /2 also picked for another store/)
  assert.equal(times("/api/opportunities/bulk"), 1)
})

test("already round and nothing sent before: that store is done at once", async () => {
  DB([idea(1)], { sync_status: [planning({ coming: { [WF]: 20 } })] })
  await round()
  assert.deepEqual([run().phase, run().plan[WF].note], ["done", "Already round: 20 coming (2 full days of 10)."])
})

test("start: an old page, a run that is busy, and a start that got lost", async () => {
  DB([idea(1)])
  let [code, j] = await act({ action: "start", stores: [WF], batches: 1 })
  assert.deepEqual([code, run()], [400, undefined])
  assert.match(j.error, /Reload it/)
  DB([idea(1)], { sync_status: [planning({ active_round: "x" })] })
  ;[code] = await act({ action: "start", stores: [WF], batches: 1, coming: { [WF]: 0 } })
  assert.equal(code, 409)
  // No round took it: the page's check starts it after half a minute, not before
  for (const [sec, kicks] of [[10, 0], [45, 1]]) {
    DB([idea(1)], { sync_status: [planning({ heartbeat: ago(sec) })] })
    asked = []
    const r = await (await call(api.GET, "/api/pipeline")).json()
    assert.deepEqual([r.active, asked.length], [true, kicks])
  }
  // A run an old page was planning ends with a plain reason
  DB([idea(1)], { sync_status: [planning({ coming: undefined, heartbeat: ago(900) })] })
  await round()
  assert.deepEqual([run().phase, run().plan[WF].error], ["done", "Started before an update of the dashboard. Run it again."])
})

// ---- The page: one click, and from then on it only shows the run ----
test("the page sends what is coming once, shows the server's own step, and never asks to stay open", async () => {
  const { open, textOf } = await import("./helpers/page.mjs")
  const { FullProcess } = await load("src/components/FullProcess.tsx")
  const posted = [], asked = []
  let saved = null, usable = { usable: false }
  globalThis.window = Object.assign(new EventTarget(), { __test: true })
  globalThis.localStorage = { getItem: () => null, setItem() {} }
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("/api/opportunities")) { asked.push(String(url)); return Response.json(usable) }
    if (init.method === "POST") { posted.push(JSON.parse(init.body)); saved = { ...planning().result, stores: [WF, CC], plan: { [WF]: { picked: 3, wanted: 3, waiting: 7 } }, step: "Carter & Collins: picking 10 new products…" }; return Response.json({ ok: true, run: saved }) }
    return Response.json({ run: saved, active: !!saved })
  }
  const timers = []
  const real = globalThis.setInterval
  globalThis.setInterval = (fn, ms) => { timers.push(ms); return 0 }
  try {
    const page = open(FullProcess, { coming: { [WF]: 7, [CC]: 10, "Susan & Allen": 8, "Helen Downey": 0 } })
    await page.settle()
    const button = (text) => page.find((p) => typeof p.onClick === "function" && textOf(p.children) === text)
    button("Open").onClick()
    page.all((p) => p.className === "chip" && ["Susan & Allen", "Maeve & Shelby"].includes(textOf(p.children))).forEach((c) => c.onClick())
    await page.settle()
    // Nothing on Product Ideas, or not known: nothing starts and it says why (one short question, never the whole list)
    const said = () => page.all((p) => /^[^{]*Nothing was/.test(textOf(p.children))).map((p) => textOf(p.children)).join()
    button("Run the full process").onClick()
    await page.settle()
    assert.deepEqual(asked.splice(0), ["/api/opportunities?usable=1&fresh=1", "/api/opportunities/scan-all"])
    assert.match(said(), /Nothing was started/)
    usable = { error: "busy" }
    button("Run the full process").onClick()
    await page.settle()
    assert.match(said(), /Product Ideas didn't load: busy\. Nothing was changed\./)
    assert.deepEqual(posted, [])
    usable = { usable: true }
    button("Run the full process").onClick()
    await page.settle()
    assert.deepEqual(posted, [{ action: "start", stores: [WF, CC], batches: 1, coming: { [WF]: 7, [CC]: 10 } }])
    const shown = page.all((p) => p.className === "flex-1 min-w-[240px]").map((p) => textOf(p.children)).join()
    assert.match(shown, /Carter & Collins: picking 10 new products….*you can close this page/)
    assert.doesNotMatch(shown, /Keep this page open/)
    assert.ok(timers.includes(4000)) // it keeps asking how far it is
    assert.ok(button("Stop")) // also while it plans
  } finally { globalThis.setInterval = real; delete globalThis.window; delete globalThis.localStorage }
})
