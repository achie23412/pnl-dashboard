// Product Ideas: what is live already, or was live before, is no longer "approved, not live yet" (owner, 2 Jan 2027: "go fix
// all"). An idea keeps the status "Ready to publish" for good, so 467 were counted and the planner could pick 0. Drafts that
// wait for Put live still count. Real planner, routes and page; made-up products. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, load, stub, fakeDb } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/live", ["useLiveReload", "fireLive", "isChangeRequest"])
stub("next/navigation", ["useRouter", "usePathname", "useSearchParams"])
Object.assign(app, { useLiveReload: () => null, fireLive() {}, isChangeRequest: () => false, useRouter: () => ({ push() {} }), usePathname: () => "/opportunities", useSearchParams: () => new URLSearchParams() })
globalThis.setInterval = () => 0
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 100) t.unref(); return t }
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { search: "?tab=ready", hash: "" }, matchMedia: () => ({ matches: false }) }
globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" }

const { makePlan } = await load("src/lib/upload-plan.ts")
const { bestsellerLine } = await load("src/lib/competitor-rules.ts")
const { everLive } = await load("src/lib/launch-step.ts")
const importer = await load("src/app/api/opportunities/to-importer/route.ts")
const listings = await load("src/app/api/listing-workflow/route.ts")
const { default: Page } = await load("src/app/opportunities/page.tsx")

const WF = "Walsh & Farley"
const link = (id) => `https://shop.com/products/p${id}`
const job = (id, o = {}) => ({ id, store: WF, source_url: link(id), status: "in_shopify", published_at: null, notes: null, before: { title: `Listing ${id}` }, ...o })
const published = { status: "published", published_at: "2026-12-20T10:00:00Z" }, backToDraft = { published_at: "2026-12-20T10:00:00Z" }
const idea = (id, status, o = {}) => ({ id, status, title: `Product ${id}`, target_store: WF, markets: ["IE", "UK"], source_url: link(id), category: "Coats", gender: "men", priority: "high", priority_reason: bestsellerLine(3, "grow.com", { visits: 93000, before: 1400 }), evidence_score: 90, commercial_score: 80, competitor_count: 1, competitor_domains: [], evidence: [], last_import_job_id: null, ...o })

let db
beforeEach(() => { db = fakeDb({ opportunities: [], opportunity_history: [], listing_jobs: [] }); app.getServiceClient = () => db })
const brief = async () => (await (await listings.GET(Object.assign(new Request("https://dash.test/api/listing-workflow?brief=1"), { nextUrl: new URL("https://dash.test/api/listing-workflow?brief=1") }))).json()).jobs
const NEW = ["Men's Wool Coat", "Women's Leather Boots", "Men's Knit Sweater", "Women's Denim Jacket", "Men's Leather Belt", "Women's Midi Skirt"]
const plan = (opps, jobs, o = {}) => makePlan({ opps: [...NEW.map((title, i) => idea(i + 1, "new", { title })), ...opps], store: WF, days: 7, today: "2027-01-02", windowEnd: "2027-01-08", catalog: [], live: [], seasons: [], kinds: [], dates: {}, jobs, ...o })
const many = (from, n, f) => Array.from({ length: n }, (_, i) => f(from + i))

test("100 ideas that are live already don't take the planner's places; drafts that wait for Put live do", async () => {
  db.tables.listing_jobs = [...many(1000, 100, (id) => job(id, published)), ...many(2000, 20, (id) => job(id, backToDraft)), ...many(3000, 12, (id) => job(id)), job(4000, { notes: "Back to draft in Shopify. Drafted on 20 December" })]
  const opps = db.tables.listing_jobs.map((j) => idea(j.id, "ready_to_publish"))
  const p = plan(opps, await brief())
  assert.deepEqual([p.pipeline, p.amount, p.picks.length], [12, 6, 6]) // before: 133 on the way, 0 picked, "Finish those first"
  assert.ok(!p.notes.some((n) => /not live yet/.test(n)))
})

test("70 real drafts still fill the week: 0 picked, and the line says so", () => {
  const p = plan(many(3000, 70, (id) => idea(id, "ready_to_publish")), many(3000, 70, (id) => ({ ...job(id), live: false })))
  assert.deepEqual([p.pipeline, p.picks.length], [70, 0])
  assert.ok(p.notes.some((n) => /^70 products for .* are approved but not live yet\./.test(n)))
})

test("the newest listing of a link decides, another store's listing says nothing, and no listing = still on its way", () => {
  const opps = [idea(1, "ready_to_publish", { source_url: link(900) }), idea(2, "queued", { source_url: link(901) }), idea(3, "ready_to_publish", { source_url: link(902) })]
  const jobs = [{ store: WF, source_url: link(900), status: "in_shopify", title: null, live: false }, { store: WF, source_url: link(900), status: "published", title: null, live: true }, { store: "Carter & Collins", source_url: link(901), status: "published", title: null, live: true }]
  assert.equal(makePlan({ opps, store: WF, days: 7, today: "2027-01-02", windowEnd: "2027-01-08", catalog: [], live: [], seasons: [], kinds: [], dates: {}, jobs }).pipeline, 3)
})

test("Full process and Refill give their own number: the same picks with or without live products in the list", () => {
  const jobs = many(1000, 100, (id) => ({ ...job(id, published), title: null, live: true })), opps = many(1000, 100, (id) => idea(id, "ready_to_publish"))
  const ids = (p) => p.picks.map((o) => o.id)
  assert.deepEqual(ids(plan(opps, jobs, { amount: 4 })), ids(plan(opps, jobs.map((j) => ({ ...j, live: undefined })), { amount: 4 })))
  assert.equal(plan(opps, jobs, { amount: 4 }).picks.length, 4)
})

test("live = live now, or a draft that was live before (the date, or the sync's note on older ones)", () => {
  assert.deepEqual([published, { status: "in_shopify", ...backToDraft }, { status: "in_shopify", notes: "Back to draft in Shopify. x" }, { status: "in_shopify" }, { status: "error" }].map(everLive), [true, true, true, false, false])
})

// The page itself
const show = async (answer) => {
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u === "/api/opportunities") return Response.json({ opportunities: db.tables.opportunities, jobs: [], tab_counts: {} })
    if (u === "/api/opportunities/to-importer") return answer ? answer() : importer.GET()
    return Response.json({})
  }
  const page = open(Page)
  await page.settle()
  return { page, tab: page.find((p) => p.label === "Product ideas").tabs.find((t) => t.value === "ready").count, cards: page.all((p) => !!p.o && !!p.onExpand).map((p) => p.o.id), said: page.all((p, t) => t === "div").map((p) => textOf(p.children)) }
}

test("the Ready tab: its number is the list under it, and one line says how many are live already", async () => {
  db.tables.opportunities = [idea(1, "ready_to_publish"), idea(2, "ready_to_publish"), idea(3, "ready_to_publish"), idea(4, "ready_for_review")]
  db.tables.listing_jobs = [job(1), job(2, published), job(3, backToDraft)]
  const s = await show()
  assert.deepEqual([s.tab, s.cards], [2, [1, 4]])
  assert.ok(s.said.includes("2 more are live already, or were live before, so they aren't in this list."))
})

test("the Product Importer's list not loaded: all are counted and the page says so, never a quiet wrong number", async () => {
  db.tables.opportunities = [idea(1, "ready_to_publish"), idea(2, "ready_to_publish")]
  const s = await show(() => Response.json({ error: "busy" }, { status: 500 }))
  assert.deepEqual([s.tab, s.cards], [2, [1, 2]])
  assert.ok(s.said.some((t) => /^The Product Importer's list didn't load, so products that are live already are counted here too\.$/.test(t)))
})
