// The daily read of our own stores, with a page that fails (audit, 22 Dec 2026). Runs the real scan. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
const { runAutoScan } = await load("src/lib/opportunity-autoscan.ts")
const { SHOPIFY_STORES } = await load("src/lib/constants.ts")
const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString()
const rows = (store, n, scanned_at) => Array.from({ length: n }, (_, i) => ({ id: `${store}${i}`, store, shopify_product_id: String(i), title: `Old ${i}`, scanned_at }))
const feed = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: from + i, handle: `h${from + i}`, title: `New ${from + i}` }))

async function scan(own, answer) {
  const db = fakeDb({ competitors: [], competitor_scan_state: [], own_products: own })
  app.getServiceClient = () => db
  const asked = []
  globalThis.fetch = async (url) => {
    const u = new URL(url)
    const store = Object.keys(SHOPIFY_STORES).find((s) => SHOPIFY_STORES[s].domain === u.hostname)
    asked.push(store)
    const products = answer(store, Number(u.searchParams.get("page")))
    return products ? Response.json({ products }) : new Response("busy", { status: 429 })
  }
  const r = await runAutoScan(db, { budgetMs: 1000, recompute: false })
  const count = (store, title = "") => db.tables.own_products.filter((p) => p.store === store && p.title.startsWith(title)).length
  return { r, asked, count }
}

test("a page that fails keeps the full list from before", async () => {
  const { r, count } = await scan([...rows("Walsh & Farley", 400, ago(30)), ...rows("Carter & Collins", 5, ago(30))],
    (store, page) => (store === "Walsh & Farley" ? (page === 1 ? feed(250) : null) : feed(7)))
  assert.equal(count("Walsh & Farley", "Old"), 400)
  assert.equal(count("Carter & Collins", "New"), 7)
  assert.match(r.own.find((x) => x.startsWith("Walsh & Farley")), /only 250 read/)
})

test("the store that failed is read again next round, the fresh ones aren't", async () => {
  const { asked, count } = await scan([...rows("Walsh & Farley", 3, ago(30)), ...["Carter & Collins", "Susan & Allen", "Helen Downey"].flatMap((s) => rows(s, 3, ago(1)))], () => feed(9))
  assert.deepEqual(asked, ["Walsh & Farley"])
  assert.equal(count("Walsh & Farley", "New"), 9)
})
