// The To-do page opens at once with the last finished list (owner, 2 Jan 2027: "go fix all"). The real route; the database,
// Slack and the eight pages are fake.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/shopify-sessions", ["getShopifyToken"])
stub("@/lib/slack-channels", ["checkChannels"])
stub("@/lib/slack-asks", ["loadAsks"])
stub("@/lib/cost-week", ["loadCostWeek"])
stub("@/lib/refund-cancel", ["refundsToCancel"])
stub("@/lib/auth-role", ["getRole"])
const { isFinished, usableList } = await import("../src/lib/saved-todos.ts")
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 5000) t.unref(); return t }

const WF = "Walsh & Farley"
let db, pages, role, asked
const issue = (id) => ({ store: WF, offer_id: `o${id}`, product_id: `p${id}`, title: `Coat ${id}, Navy / S`, issue_code: "image", description: "x" })
// GMC Health sends its rows packed
const { packIssues } = await import("../src/lib/gmc-issues.ts")
const gmc = (...ids) => ({ issues: packIssues(ids.map(issue)) })
const fine = () => ({
  "/api/supplier-data": { products: [], invoices: [] }, "/api/supply-chain": { orders: [], products_at_risk: [] }, "/api/disputes": { disputes: [], stores: [], whop: [] },
  "/api/inbox": { rows: [], pending: 0, errors: [] }, "/api/gmc-health": gmc(1), "/api/price-suggestions": { suggestions: [] }, "/api/price-ladder": { ladders: [] },
  "/api/usadrop-cogs": { missing: [], orders: [], errors: [] },
})
beforeEach(() => {
  db = fakeDb({ sync_status: [{ key: "credits-sync", ran_at: new Date().toISOString(), result: { shipgoods_over: [] } }, { key: "quote-live-list", ran_at: new Date().toISOString(), result: { rows: [] } }], todos: [], cs_refunds: [], refunds: [], slack_cases: [], supplier_issues: [], cs_product_flags: [] })
  Object.assign(app, {
    getServiceClient: () => ({ from: (t) => { const q = db.from(t); q.or = () => q; q.like = () => q; return q } }),
    getShopifyToken: async () => "fake", checkChannels: async () => ({ missing: [], error: null }), loadAsks: async () => [], loadCostWeek: async () => ({ current: null, previous: null }),
    refundsToCancel: async () => ({ orders: [], unread: [] }), getRole: async () => role,
  })
  role = "owner"; pages = fine(); asked = []
  globalThis.fetch = async (u) => { const p = new URL(String(u)).pathname; asked.push(p); return pages[p] ? Response.json(pages[p]) : new Response("", { status: 500 }) }
})
const open = async (q = "") => { const { GET } = await load("src/app/api/todos/issues/route.ts"); return (await GET(new Request(`https://dash.test/api/todos/issues${q}`))).json() }
const row = (key) => db.tables.sync_status.find((r) => r.key === key)
const titles = (j) => j.auto.map((t) => t.title)

test("a finished list is saved and then comes back without reading a page, with its time", async () => {
  assert.deepEqual(await open("?saved=1"), { auto: null })
  const list = await open("?fresh=1")
  assert.deepEqual([titles(list), list.missing], [["Fix 1 product Google turned down"], []])
  asked.length = 0
  const saved = await open("?saved=1")
  assert.deepEqual([saved.auto, asked], [list.auto, []])
  assert.equal(saved.saved_at, row("todos-issues:owner").ran_at)
})

test("a tick made after the list was saved counts, and the saved list itself holds no ticks", async () => {
  const [t] = (await open("?fresh=1")).auto
  db.tables.todos.push({ source: "auto", auto_key: t.key, done: true, note: null })
  assert.deepEqual((await open("?saved=1")).auto.map((x) => x.done), [true])
  assert.ok(!("done" in row("todos-issues:owner").result.auto[0]))
  db.fail = (q) => (q.table === "todos" ? "timeout" : null)
  assert.deepEqual(await open("?saved=1"), { auto: null }) // ticks not read: no list that opens everything again
})

test("only the login it was made for gets it", async () => {
  await open("?fresh=1")
  for (const other of ["coach", "cs", null]) { role = other; assert.deepEqual(await open("?saved=1"), { auto: null }, String(other)) }
  await open("?fresh=1") // no login: nothing saved
  assert.deepEqual(db.tables.sync_status.filter((r) => r.key.startsWith("todos-issues:")).map((r) => r.key), ["todos-issues:owner"])
})

test("a list with a page or a small read missing is never saved; the last finished one stays", async () => {
  await open("?fresh=1")
  const was = structuredClone(row("todos-issues:owner").result)
  pages = { ...fine(), "/api/gmc-health": gmc(1, 2), "/api/usadrop-cogs": { missing: [], orders: [], errors: ["Walsh & Farley: HTTP 429"] } }
  assert.deepEqual((await open("?fresh=1")).missing, ["USAdrop prices"])
  assert.deepEqual(row("todos-issues:owner").result, was)
  pages = { ...fine(), "/api/gmc-health": gmc(1, 2) }
  app.loadAsks = async () => null
  await open("?fresh=1")
  assert.deepEqual(row("todos-issues:owner").result, was)
  // Tickets that CommsLayer hasn't given yet: saved with that note
  app.loadAsks = async () => []
  pages["/api/inbox"] = { rows: [], pending: 24, errors: [] }
  await open("?fresh=1")
  assert.deepEqual((await open("?saved=1")).missing, ["Inbox Queue (24 tickets not read yet)"])
  assert.equal(titles(await open("?saved=1"))[0], "Fix 2 products Google turned down")
})

test("something handled after the list was read: it isn't shown any more, also not when an older page answer is used", async () => {
  await open("?fresh=1")
  pages = { ...fine(), "/api/gmc-health": null }
  await new Promise((r) => setTimeout(r, 5))
  await open("?fresh=1") // the page asks this after every save; GMC Health didn't answer now
  assert.deepEqual(await open("?saved=1"), { auto: null })
  await open() // pages from this server's memory, of before the save
  assert.deepEqual(await open("?saved=1"), { auto: null })
  pages = fine()
  await open("?fresh=1")
  assert.equal((await open("?saved=1")).auto.length, 1)
})

test("its time is that of the oldest page answer, and an older list never replaces a newer one", async () => {
  await open("?fresh=1")
  const read = Date.now()
  await new Promise((r) => setTimeout(r, 15))
  await open() // the pages come from this server's memory
  assert.ok(Date.parse((await open("?saved=1")).saved_at) <= read)
  // Another server saved a change and a new list meanwhile
  const at = new Date().toISOString(), newer = { auto: [], missing: [] }
  Object.assign(row("todos-issues-changed"), { ran_at: at })
  Object.assign(row("todos-issues:owner"), { ran_at: at, result: newer })
  await open()
  assert.deepEqual([row("todos-issues:owner").ran_at, row("todos-issues:owner").result], [at, newer])
})

test("older than 6 hours, or the change moment not read: no saved list", () => {
  const now = Date.now(), at = (h) => new Date(now - h * 3600_000).toISOString()
  const list = (h) => ({ key: "todos-issues:owner", ran_at: at(h), result: { auto: [], missing: [] } })
  assert.equal(usableList([list(5.9)], "owner", now).saved_at, at(5.9))
  assert.equal(usableList([list(6.1)], "owner", now), null)
  assert.equal(usableList([list(2), { key: "todos-issues-changed", ran_at: at(1), result: {} }], "owner", now), null)
  assert.equal(usableList([{ ...list(1), ran_at: null }], "owner", now), null)
  assert.deepEqual([usableList(null, "owner", now), usableList([list(1)], null, now)], [null, null])
  assert.deepEqual([isFinished([], [1, []]), isFinished(["Inbox Queue (1 ticket not read yet)"], []), isFinished(["Inbox Queue"], []), isFinished([], [null]), isFinished([], [false])], [true, true, false, false, false])
})

test("the page shows its time, doesn't keep it as today's list, and the browser asks for it only without one", () => {
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")
  const panel = src("components/TodoPanel.tsx")
  assert.match(panel, /savedAt \? `List of \$\{/)
  assert.match(panel, /halfList \|\| savedAt\) return\n\s*writeCache\(CACHE_KEY/)
  assert.match(panel, /c\.today !== amsterdamDay\(\)\) \{[^}]*savedIssues\(\)/)
  assert.match(src("lib/todo-pages.ts"), /Date\.parse\(d\.saved_at\) > \(readCache<number>\(CHANGED_CACHE\) \|\| 0\)/)
  assert.match(src("app/api/cron/warm/route.ts"), /findNextLink\(\)[\s\S]*warm\("\/api\/todos\/issues"\)/) // after the heavy reads
})
