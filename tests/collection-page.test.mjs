// Product Launch: a draft without its collection says what is going on (owner, 31 Dec 2026: "always already auto sort them
// in the right collections when importing"). The real page with made-up products. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { app, load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

stub("@/lib/live", ["useLiveReload", "fireLive", "isChangeRequest"])
Object.assign(app, { useLiveReload: () => null, fireLive() {}, isChangeRequest: () => false })
globalThis.setInterval = () => 0
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 100) t.unref(); return t }
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, confirm: () => true, location: { search: "", hash: "" }, matchMedia: () => ({ matches: false }) }
globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" }
const draft = (id, title, cols) => ({ id, store: "Walsh & Farley", source_url: `https://a.com/products/p${id}`, status: "in_shopify", before: { title, images: [], tags: [], variants: [], options: [] }, after: { title, description: "", features: [], fileNames: [] }, price: 49.95, shopify_product_id: `gid://shopify/Product/${id}`, shopify_admin_url: null, published_at: null, notes: null, error: null, created_at: "2026-12-30T10:00:00Z", updated_at: "2026-12-30T10:00:00Z", shop_price: { min: 49.95, max: 49.95 }, cols })
let jobs = []
globalThis.fetch = async (url) => Response.json(String(url).startsWith("/api/listing-workflow") ? { jobs, publishedToday: {}, publishLimit: 10 } : {})
const { default: Page } = await load("src/app/product-launch/page.tsx")
const auto = { gender: "in", category: "missing", in: ["Men"] }
const stuck = { ...auto, why: "no collection for gloves in this store", needs: "accessories", at: "2026-12-31T09:35:00Z" }
// The store's to-do line about collections (the small text next to its button)
const line = async () => { const page = open(Page); await page.settle(); return { page, hit: page.all((p, t) => t === "span" && /ollection/.test(textOf(p.children)) && !!p.title) } }

test("sorted by itself: the line doesn't ask you to do it, the button is still there", async () => {
  jobs = [draft(1, "Men's Linen Shirt", auto), draft(2, "Men's Linen Shirt", { gender: "in", category: "tagged", in: ["Men"] })]
  const { page, hit } = await line()
  assert.deepEqual(hit.map((p) => textOf(p.children)), ["draft without its collection, sorted by itself within the hour"])
  assert.equal(page.all((p) => p.onClick && textOf(p.children) === "Sort into collections").length, 1)
})

test("no collection for it in this store: which one is missing, details on hover", async () => {
  jobs = [draft(1, "Men's Leather Gloves", stuck), draft(2, "Men's Leather Gloves", stuck)]
  const { page, hit } = await line()
  assert.deepEqual(hit.map((p) => textOf(p.children)), ["drafts have no accessories collection in this store"])
  assert.match(hit[0].title, /2: no collection for gloves in this store/)
  // the label on the product itself
  const label = page.all((p, t) => typeof t === "function" && t.name === "ColLabel")
  assert.equal(label.length, 2)
})
