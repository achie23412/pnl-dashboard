// Product Launch shows a Put live the server is doing, and lets you leave (owner, 1 Jan 2027: "make it so i can leave this
// page"). The real page with made-up products. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { app, load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

stub("@/lib/live", ["useLiveReload", "fireLive", "isChangeRequest"])
Object.assign(app, { useLiveReload: () => null, fireLive() {}, isChangeRequest: () => false })
let ticks = []
globalThis.setInterval = (f, ms) => { ticks.push([f, ms]); return ticks.length }
globalThis.clearInterval = () => {}
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 100) t.unref(); return t }
const listens = []
globalThis.window = { addEventListener: (n) => listens.push(n), removeEventListener() {}, dispatchEvent() {}, confirm: () => true, location: { search: "", hash: "" }, matchMedia: () => ({ matches: false }) }
globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" }

const WF = "Walsh & Farley"
const draft = (id, title, o = {}) => ({ id, store: WF, source_url: `https://a.com/products/p${id}`, status: "in_shopify", before: { title, images: [], tags: [], variants: [], options: [] }, after: { title, description: "", features: [], fileNames: [] }, price: 49.95, shopify_product_id: `gid://shopify/Product/${id}`, shopify_admin_url: null, published_at: null, notes: null, error: null, created_at: "2026-12-30T10:00:00Z", updated_at: "2026-12-30T10:00:00Z", shop_price: { min: 49.95, max: 49.95 }, ...o })
const item = (id, state, detail) => ({ id, title: `Product ${id}`, price: 49.95, state, detail, tries: 1 })
const run = (items, finished = false) => ({ store: WF, currency: "EUR", items, finished, started_at: "", updated_at: "" })
let jobs = [], runs = [], posts = [], reads = 0, answer = null
globalThis.fetch = async (url, init) => {
  const u = String(url)
  if (u.startsWith("/api/listing-workflow/live")) {
    if (init?.method === "POST") { posts.push(JSON.parse(init.body)); return Response.json(answer) }
    return runs ? Response.json({ runs }) : Response.json({ error: "busy" }, { status: 500 })
  }
  if (u.startsWith("/api/listing-workflow?")) { if (u === "/api/listing-workflow?fresh=1") reads++; return Response.json({ jobs, publishedToday: {}, limit: 10 }) }
  return Response.json({})
}
const { default: Page } = await load("src/app/product-launch/page.tsx")
const has = (page, re) => page.all((p, t) => typeof t === "string" && re.test(textOf(p.children))).length > 0
const button = (page, re) => page.all((p) => p.onClick && re.test(textOf(p.children)))
const tick = async (page) => { for (const [f, ms] of ticks.slice()) if (ms === 3000) await f(); await page.settle() }
test.beforeEach(() => { ticks = []; listens.length = 0; runs = []; posts = []; reads = 0; answer = null; jobs = [draft(1, "Men's Linen Shirt"), draft(2, "Men's Wool Coat")] })

test("coming back to a run: the progress shows, leaving asks nothing, and the list is read again when it's done", async () => {
  runs = [run([item(1, "live", "Active in Shopify"), item(2, "going")])]
  const page = open(Page)
  await page.settle()
  assert.ok(has(page, /^Putting live: 1 of 2 done…$/))
  assert.ok(has(page, /^You can leave this page, it goes on by itself\.$/))
  assert.equal(has(page, /Keep this page open/), false)
  assert.equal(listens.includes("beforeunload"), false)
  const before = reads
  runs = null // the server doesn't answer once: what was there stays
  await tick(page)
  assert.ok(has(page, /^Putting live: 1 of 2 done…$/) && has(page, /Progress not read just now/))
  assert.equal(reads, before)
  runs = [run([item(1, "live"), item(2, "failed", "not in stock")], true)]
  await tick(page)
  assert.ok(has(page, /^1 of 2 live · 1 not done$/))
  assert.equal(reads, before + 1)
  await tick(page)
  assert.equal(reads, before + 1) // once
  button(page, /^Close$/)[0].onClick()
  await page.settle()
  assert.deepEqual([has(page, /1 of 2 live/), posts], [false, [{ store: WF, close: true }]])
})

test("Put live sends the ticked products in one go; one that was live before keeps its mark", async () => {
  jobs = [draft(1, "Men's Linen Shirt"), draft(3, "Men's Wool Coat", { published_at: "2026-12-10T09:00:00Z" })]
  const page = open(Page)
  await page.settle()
  for (const re of [/^Select "Men's Linen Shirt"/, /^Put "Men's Wool Coat" live again/]) page.find((p) => p.onChange && re.test(p.label || "")).onChange()
  await page.settle()
  button(page, /^Put 2 live$/)[0].onClick()
  await page.settle()
  answer = { ok: true, run: run([item(3, "waiting"), item(1, "waiting")]) }
  runs = [answer.run]
  button(page, /^Yes, put 2 live$/)[0].onClick()
  await page.settle()
  assert.equal(posts.length, 1)
  assert.deepEqual([posts[0].store, posts[0].items.map((x) => [x.id, x.again]).sort()], [WF, [[1, false], [3, true]]])
  assert.ok(has(page, /^Putting live: 0 of 2 done…$/))
  const again = button(page, /^Putting live…$/)[0]
  assert.equal(again.disabled, true)
})

test("not started: the reason is said and the products stay ticked", async () => {
  const page = open(Page)
  await page.settle()
  page.find((p) => p.onChange && /^Select "Men's Linen Shirt"/.test(p.label || "")).onChange()
  await page.settle()
  button(page, /^Put 1 live$/)[0].onClick()
  await page.settle()
  answer = { error: "Walsh & Farley is already going live (3 of 10 done). Wait until it's done." }
  button(page, /^Yes, put 1 live$/)[0].onClick()
  await page.settle()
  assert.ok(has(page, /already going live/) || page.all((p) => /already going live/.test(textOf(p.children))).length)
  assert.equal(button(page, /^Put 1 live$/).length, 1)
})

test("not in stock at USAdrop: it doesn't ask for a collection", async () => {
  const cols = { gender: "in", category: "missing", in: ["Women"], why: "no collection for robes in this store", needs: "robes", at: "2026-12-31T16:35:00Z" }
  jobs = [draft(1, "Women's Blanket Robe", { cols, quote: { status: "no_stock" } })]
  let page = open(Page)
  await page.settle()
  assert.equal(has(page, /ollection/), false)
  jobs = [draft(1, "Women's Blanket Robe", { cols })] // in stock or not quoted yet: still said
  page = open(Page)
  await page.settle()
  assert.ok(has(page, /^draft has no robes collection in this store$/))
})
