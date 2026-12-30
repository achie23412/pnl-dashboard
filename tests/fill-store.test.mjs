// Run makes every product it was asked for (owner, 22 Dec 2026: "if i press run all get pushed"; that day 2 of 10, 12 of 17
// and 6 of 10 were made). Runs the real approve and send steps with a fake database and fake competitors. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
const { fillStore, notSentText } = await load("src/lib/fill-store.ts")
const bulk = await load("src/app/api/opportunities/bulk/route.ts")
const send = await load("src/app/api/opportunities/to-importer/route.ts")
const { sentBefore, makePlan } = await load("src/components/UploadPlanner.tsx")
const { bestsellerLine } = await load("src/lib/competitor-rules.ts")
const WF = "Walsh & Farley", CC = "Carter & Collins", HD = "Helen Downey"
const line = bestsellerLine(3, "grow.com", { visits: 93000, before: 1400 })

const SEASON = () => Response.json({ kinds: [{ terms: ["parasol"], size: 3, status: "evergreen", growth: 0, next: 1 }], categories: [] })
let db, gone
const idea = (id, target_store, o = {}) => ({ id, status: "under_review", title: `Product ${id}`, target_store, source_url: `https://shop.com/products/p${id}`, evidence: [], competitor_count: 1, ...o })
const post = async (url, body) => (await (url.endsWith("/bulk") ? bulk : send).POST(new Request(`https://dash.test${url}`, { method: "POST", body: JSON.stringify(body) }))).json()
// The planner, simple: the next open ideas in order
const picker = (tried) => async (amount) => ({ picks: db.tables.opportunities.filter((o) => o.status === "under_review" && !tried.has(o.id)).slice(0, amount), notes: ["Every product below was checked"] })
const fill = (wanted, o = {}) => { const tried = new Set(); return fillStore({ store: WF, wanted, tried, post, pick: picker(tried), ...o }) }
beforeEach(() => {
  gone = new Set()
  app.getServiceClient = () => db
  globalThis.fetch = async (url) => (gone.has(Number(String(url).match(/p(\d+)\.json/)?.[1])) ? new Response("", { status: 404 }) : Response.json({ product: {} }))
})
const DB = (list) => { db = fakeDb({ opportunities: list, opportunity_history: [], listing_jobs: [] }) }

test("a product first meant for another store goes to the store it was picked for", async () => {
  DB([idea(1, WF), idea(2, CC), idea(3, "Susan & Allen"), idea(4, null)])
  const r = await fill(4)
  assert.deepEqual(r.links.map((l) => l.id), [1, 2, 3, 4])
  assert.deepEqual(r.notSent, [])
  assert.deepEqual(db.tables.opportunities.map((o) => [o.target_store, o.status]), Array(4).fill([WF, "queued"]))
})
test("a product that is gone after all is replaced until the number is full", async () => {
  DB(Array.from({ length: 9 }, (_, i) => idea(i + 1, CC)))
  gone = new Set([2, 5, 6])
  const r = await fill(5)
  assert.deepEqual(r.links.map((l) => l.id), [1, 3, 4, 7, 8]) // 2 and 5 → 6 and 7, 6 → 8
  assert.equal(notSentText(r.notSent), "3 gone at every competitor (set to Rejected)")
  assert.equal(db.tables.opportunities.find((o) => o.id === 9).status, "under_review") // not one too many
})
test("too few products: says so, with the server's own reason", async () => {
  DB([idea(1, CC), idea(2, CC, { source_url: null })])
  const r = await fill(5)
  assert.deepEqual([r.links.length, notSentText(r.notSent)], [1, "1 not sent: no product link"])
  assert.match(r.notes.at(-1), /no other product fits/)
})
test("a failure later on keeps what was already sent; at the start it's an error", async () => {
  DB(Array.from({ length: 6 }, (_, i) => idea(i + 1, CC)))
  gone = new Set([1])
  let n = 0
  const flaky = (url, body) => (++n > 2 ? { error: "busy" } : post(url, body))
  const r = await fill(3, { post: flaky })
  assert.deepEqual([r.links.map((l) => l.id), r.notes.at(-1)], [[2, 3], "Not approved: busy"])
  await assert.rejects(fill(3, { post: async () => ({ error: "busy" }) }), /Not approved: busy/)
})
test("an idea chosen by hand keeps its own store; an unknown store is refused", async () => {
  DB([idea(1, CC), idea(2, null)])
  await post("/api/opportunities/bulk", { ids: [1, 2], to: "approved", target_store: WF })
  assert.deepEqual(db.tables.opportunities.map((o) => o.target_store), [CC, WF])
  assert.match((await post("/api/opportunities/bulk", { ids: [1], to: "approved", target_store: "Nope", move: true })).error, /Unknown store/)
})
test("sent earlier and never written: written too, except out of season, not a validated bestseller or twice the same link", async () => {
  globalThis.fetch = async () => SEASON()
  const o = (id, title, priority_reason = line, markets = ["UK"]) => ({ id, title, priority_reason, markets, status: "queued" })
  const list = [o(1, "Men's Wool Coat"), o(2, "Women's Linen Summer Dress"), o(3, "Men's Leather Belt", "Evidence 100/100"), o(4, "Men's Wool Coat Navy")]
  const wait = [1, 2, 3, 4].map((id) => ({ id, url: `https://a.com/products/p${id === 4 ? 1 : id}` }))
  const uk = await sentBefore(CC, wait, list)
  assert.ok(uk.write.some((x) => x.id === 1) && !uk.write.some((x) => x.id === 3 || x.id === 4))
  assert.equal(uk.write.length + uk.left, 4)
  assert.deepEqual((await sentBefore(HD, wait, list)).write, []) // UK bestsellers, not searched for in Australia now
})
test("just sent in this run counts as already in the store", () => {
  const o = { id: 1, title: "Men's Wool Coat", category: "Coats", gender: "men", status: "under_review", priority: "high", priority_reason: line, evidence_score: 90, commercial_score: 90, competitor_count: 1, launch_by: null, event_label: null, markets: ["UK"], target_store: CC, source_url: "https://a.com/products/p1" }
  const plan = (jobs) => makePlan({ opps: [o], store: CC, days: 1, today: "2026-12-22", windowEnd: "2026-12-23", catalog: [], live: [], seasons: [], kinds: [], dates: [], amount: 1, jobs }).picks.length
  assert.deepEqual([plan([]), plan([{ store: CC, source_url: o.source_url, status: "working", title: o.title }])], [1, 0])
})

const cand = (id, title, category, o = {}) => ({ id, title, category, gender: "women", status: "under_review", priority: "high", priority_reason: line, evidence_score: 90, commercial_score: 90, competitor_count: 1, launch_by: null, event_label: null, markets: ["UK"], target_store: CC, source_url: `https://a.com/products/p${id}`, ...o })
const planOf = (opps, o = {}) => makePlan({ opps, store: CC, days: 1, today: "2026-12-30", windowEnd: "2026-12-31", catalog: [], live: [], seasons: [], kinds: [], dates: [], amount: 10, jobs: [], ...o })
test("a set whose title doesn't say what it is isn't picked, and the plan says so (owner, 30 Dec 2026)", async () => {
  const mesh = cand(1, "Floral Embroidered Mesh Two Piece Set", "Dresses")
  const p = planOf([mesh, cand(2, "Women's Wool Coat", "Coats & Jackets")])
  assert.deepEqual(p.picks.map((x) => x.id), [2])
  assert.ok(p.notes.some((n) => /^Left out 1 set with a title that doesn't say what it is/.test(n)))
  globalThis.fetch = async () => SEASON()
  assert.deepEqual((await sentBefore(CC, [{ id: 1, url: mesh.source_url }], [mesh])).write, []) // sent earlier: not written either
})
test("a type that clearly loses money gets at most 10% of the batch, also when it sells a lot", () => {
  const names = ["Red", "Blue", "Green", "Black", "White", "Pink", "Grey", "Brown", "Navy", "Cream", "Olive", "Beige"]
  const mats = ["Wool", "Suede", "Velvet", "Denim", "Quilted", "Cotton", "Corduroy", "Tweed", "Leather", "Satin", "Canvas", "Cashmere"]
  const many = (from, noun, cat) => names.map((n, i) => cand(from + i, `Women's ${n} ${mats[i]} ${noun}`, cat))
  const opps = [...many(1, "Coat", "Coats & Jackets"), ...many(101, "Skirt", "Skirts"), ...many(201, "Jeans", "Jeans"), ...many(301, "Boots", "Shoes")]
  const row = (spend, rev) => ({ store: CC, product_name: "Women's Pleated Skirt", units_sold: 40, ad_spend: spend, sales_revenue: rev })
  const skirts = (catalog) => { const p = planOf(opps, { catalog }); return [p.picks.filter((x) => x.id > 100 && x.id < 200).length, p.picks.length] }
  assert.deepEqual(skirts([row(300, 300)]), [1, 10]) // ROAS 1.0: capped, the places go to the other types
  assert.ok(skirts([row(300, 900)])[0] > 1) // ROAS 3.0: not capped
  assert.ok(skirts([row(60, 60)])[0] > 1) // too little spend to call it
})

test("season data not read: nothing is picked and nothing sent earlier is written (owner, 30 Dec 2026)", async () => {
  const o = cand(1, "Women's Wool Coat", "Coats & Jackets")
  const { pickChecked } = await load("src/components/UploadPlanner.tsx")
  for (const [answer, why] of [[() => new Response("busy", { status: 500 }), /season data didn't load/], [() => Response.json({ kinds: [], categories: [] }), /no season data for this market/]]) {
    globalThis.fetch = async (url) => (String(url).includes("/api/season") ? answer() : Response.json({ jobs: [], products: [], listings: [], opportunities: [] }))
    await assert.rejects(pickChecked({ opps: [o], store: CC, days: 1, amount: 1 }), why)
    assert.deepEqual(await sentBefore(CC, [{ id: 1, url: o.source_url }], [o]), { write: [], left: 1, unread: true })
  }
})
