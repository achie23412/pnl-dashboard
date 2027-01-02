// Product Launch opens with the list as it was saved and asks Shopify behind it (owner, 2 Jan 2027: "go fix all"). Until
// that answer is in, nothing is ticked, counted as ready or clickable, and the edit panel only works with the whole text.
// The real page with made-up products. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { app, load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

stub("@/lib/live", ["useLiveReload", "fireLive", "isChangeRequest"])
let live = []
Object.assign(app, { useLiveReload: (f) => live.push(f), fireLive() {}, isChangeRequest: () => false })
globalThis.setInterval = () => 0
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 100) t.unref(); return t }
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, confirm: () => true, location: { search: "", hash: "" }, matchMedia: () => ({ matches: false }) }
globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" }

const WF = "Walsh & Farley"
const TEXT = "A warm coat. It is long."
const draft = (id, title, o = {}) => ({ id, store: WF, source_url: `https://a.com/products/p${id}`, status: "in_shopify", before: { title, images: ["1.jpg"], price: 40 }, after: { title }, google: null, price: 49.95, shopify_product_id: `gid://shopify/Product/${id}`, shopify_admin_url: null, published_at: null, notes: null, error: null, created_at: "2026-12-30T10:00:00Z", updated_at: "2026-12-30T10:00:00Z", ...o })
const whole = (id, title) => ({ ...draft(id, title), before: { title, description: "x", productType: "", tags: [], images: ["1.jpg", "2.jpg"], variants: [], options: [] }, after: { title, description: TEXT, features: ["Warm"], fileNames: [] } })
let saved, checked, one, sent, urls, waits
globalThis.fetch = async (url, init) => {
  const u = String(url)
  if (init?.method) { sent.push(JSON.parse(init.body)); return Response.json({ ...whole(1, "New title"), after: { ...JSON.parse(init.body).after, fileNames: [] } }) }
  if (u.startsWith("/api/listing-workflow?")) {
    urls.push(u)
    if (u.includes("saved=1")) return Response.json(saved)
    if (u.includes("id=")) return Response.json(one, { status: one.error ? 500 : 200 })
    return new Promise((ok) => waits.push((a = checked) => ok(Response.json(a, { status: a.error ? 500 : 200 }))))
  }
  // Every other check behind the ticks has its answer, so only Shopify's own answer is still missing
  if (u.startsWith("/api/product-catalog")) return Response.json({ products: [] })
  if (u.startsWith("/api/season")) return Response.json({ categories: [], kinds: [] })
  return Response.json(u.startsWith("/api/listing-workflow/live") ? { runs: [] } : {})
}
const { default: Page } = await load("src/app/product-launch/page.tsx")
const list = (jobs, o = {}) => ({ jobs, publishedToday: {}, limit: 10, sync: { changed: 0, errors: [] }, ...o })
test.beforeEach(() => { live = []; sent = []; urls = []; waits = []; one = { job: whole(1, "Men's Slim Jeans") }; saved = list([draft(1, "Men's Slim Jeans"), draft(2, "Men's Wool Coat")], { sync: null }); checked = list([draft(1, "Men's Slim Jeans", { shop_price: { min: 49.95, max: 49.95 } }), draft(2, "Men's Wool Coat", { status: "published", published_at: "2026-12-10T10:00:00Z" })]) })

const has = (page, re) => page.all((p, t) => typeof t === "string" && re.test(textOf(p.children))).length > 0
const head = (page) => textOf(page.all((p) => p.left)[0].left) // above the products
const boxes = (page) => page.all((p) => p.onChange && /^(Select|Put) "/.test(p.label || ""))
const named = (page, re) => page.all((p) => p.onClick && (re.test(p["aria-label"] || "") || re.test(textOf(p.children))))
const tile = (page, label) => page.all((p) => Array.isArray(p.tiles))[0].tiles.find((t) => t.label === label).value
const coming = (page) => page.all((p, t) => typeof t === "function" && t.name === "FullProcess")[0].coming

test("the saved list shows at once; nothing is ready, ticked or clickable until Shopify answered", async () => {
  const page = open(Page)
  await page.settle()
  assert.deepEqual(urls, ["/api/listing-workflow?saved=1", "/api/listing-workflow?fresh=1"])
  assert.ok(has(page, /^Men's Wool Coat$/))
  assert.match(head(page), /^2 drafts as last savedchecking Shopify…$/)
  assert.deepEqual(["Ready to go live", "Ready, not quoted yet", "Stores needing products"].map((t) => tile(page, t)), ["…", "…", "…"])
  assert.equal(coming(page), undefined) // the Full process can't start on a saved count
  assert.deepEqual(boxes(page).map((b) => [b.on, b.disabled]), [[false, true], [false, true]])
  for (const re of [/^Edit$/, /^Delete$/, /^Put 0 live$/, /^Delete 0$/, /^€49\.95$/]) {
    const hit = named(page, re)
    assert.ok(hit.length, String(re))
    assert.ok(hit.every((b) => b.disabled), `${re} is off`)
  }
  const quotes = () => page.all((p) => p.actions)[0].actions.props.disabled // Check all quotes
  assert.equal(quotes(), true)
  waits[0]()
  await page.settle()
  assert.equal(quotes(), false)
  // Shopify's own answer replaces the list: one of them is live already
  assert.match(head(page), /^1 ready to go live/)
  assert.deepEqual([tile(page, "Ready to go live"), boxes(page).length, boxes(page)[0].disabled], ["1", 1, false])
  assert.equal(boxes(page)[0].on, true) // ticked by itself, now that every check is in
  assert.equal(coming(page)[WF], 1)
  assert.equal(has(page, /Checking/), false)
})

test("Shopify's answer doesn't come: the saved list stays, it is said, and everything stays off", async () => {
  const page = open(Page)
  await page.settle()
  waits[0]({ error: "listing_jobs: busy" })
  await page.settle()
  const note = page.all((p, t) => typeof t === "function" && t.name === "Notice" && /Couldn't load/.test(textOf(p.children))).map((p) => textOf(p.children))
  assert.deepEqual(note, ["Couldn't load: listing_jobs: busy. It retries by itself. This is the list as it was saved; nothing can be changed until it is checked with Shopify."])
  assert.ok(boxes(page).length === 2 && boxes(page).every((b) => b.disabled))
  assert.equal(coming(page), undefined)
})

test("one check at a time, and the newest answer wins", async () => {
  const page = open(Page)
  await page.settle()
  const count = () => urls.filter((u) => u.includes("fresh=1")).length
  for (const why of ["fresh", "tick", "sync"]) live[0](why)
  await page.settle()
  assert.equal(count(), 1)
  live[0]("change") // something was saved: read again
  await page.settle()
  assert.equal(count(), 2)
  waits[1](list([draft(1, "Newest", { shop_price: { min: 49.95, max: 49.95 } })]))
  await page.settle()
  waits[0]() // the older one comes in last
  await page.settle()
  assert.ok(has(page, /^Newest$/))
  assert.equal(has(page, /^Men's Slim Jeans$/), false)
  live.at(-1)("fresh") // the list is never an answer the browser kept
  await page.settle()
  assert.equal(count(), 2)
})

test("a store Shopify didn't answer for is said, and nothing is ticked there by itself", async () => {
  checked = list([draft(1, "Men's Slim Jeans")], { sync: { changed: 0, errors: [] } })
  checked.sync.errors = ["Walsh & Farley: 503", "Helen Downey: 503"]
  const page = open(Page)
  await page.settle()
  waits[0]()
  await page.settle()
  assert.deepEqual(boxes(page).map((b) => [b.on, b.disabled]), [[false, false]])
  assert.ok(page.all((p, t) => typeof t === "function" && t.name === "Notice" && /^Not everything could be checked with Shopify \(Walsh & Farley: 503; Maeve & Shelby: 503\)/.test(textOf(p.children))).length)
})

// The edit panel, drawn as the page draws it
const part = (page, name) => { const hit = []; page.all((p, t) => { if (typeof t === "function" && t.name === name) hit.push([t, p]); return false }); return hit[0] }
const editor = async () => {
  const page = open(Page)
  await page.settle(); waits[0](); await page.settle()
  named(page, /^Edit$/)[0].onClick()
  await page.settle()
  const [Editor, props] = part(page, "DraftEditor")
  const panel = open(Editor, props)
  await panel.settle()
  return { page, panel }
}
test("the edit panel reads the whole text first and saves the whole text", async () => {
  const { page, panel } = await editor()
  assert.equal(urls.at(-1), "/api/listing-workflow?id=1&fresh=1")
  const [Form, props] = part(panel, "DraftForm")
  const form = open(Form, props)
  await form.settle()
  assert.deepEqual(form.all((p, t) => /input|textarea/.test(t)).map((p) => p.value), ["Men's Slim Jeans", TEXT, "Warm"])
  form.all((p, t) => t === "input")[0].onChange({ target: { value: "New title" } })
  await form.settle()
  form.find((p) => p.onClick && textOf(p.children) === "Save").onClick()
  await form.settle(); await page.settle()
  assert.deepEqual(sent, [{ action: "edit_draft", id: 1, after: { title: "New title", description: TEXT, features: ["Warm"] } }])
  assert.ok(has(page, /^New title$/))
})
test("the text can't be read: no fields at all, so nothing can be saved over it", async () => {
  one = { error: "busy" }
  const { panel } = await editor()
  assert.equal(part(panel, "DraftForm"), undefined)
  assert.ok(has(panel, /The text didn't load: busy/))
  one = { job: whole(1, "Men's Slim Jeans") }
  panel.find((p) => p.onClick && textOf(p.children) === "Try again").onClick()
  await panel.settle()
  assert.ok(part(panel, "DraftForm"))
})
