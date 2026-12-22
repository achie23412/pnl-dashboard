// The saved lists around USAdrop (quotes, stock answers, credits, "not a USAdrop order" marks) and listing costs. One
// failed read must never look like an empty list: the next save then wiped everything. Real files, fake database.
// (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake, fakeDb } from "./fake-app.mjs"

fake("@/lib/shipgoods", { fetchOrderCostItems: async () => [], fetchOrders: async () => [], fetchProducts: async () => [] })
globalThis.fetch = async () => Response.json({ rates: { "2026-12-01": { USD: 1.1, GBP: 0.85, AUD: 1.7 } } })
const q = await import("../src/lib/product-quotes.ts")
const inv = await import("../src/lib/usadrop-invoices.ts")
const marks = await import("../src/lib/usadrop-not-ours.ts")
const { clearUsadropSwitchCache } = await import("../src/lib/usadrop-switch.ts")

const saved = (key, result) => ({ sync_status: [{ key, ran_at: "2026-12-20T10:00:00.000Z", ok: true, result }] })
const down = (t, a) => (t === "sync_status" && a === "select" ? "timeout" : null)
const answer = (id, more = {}) => ({ store: "Walsh & Farley", id, title: `Product ${id}`, in_stock: true, unit_usd: 10, quoted_at: "2026-12-22T09:00:00.000Z", ...more })
// The key each list is saved under, read from the file itself
const src = (f) => readFileSync(new URL(`../src/lib/${f}`, import.meta.url), "utf8")
const liveKey = src("product-quotes.ts").match(/LIVE_KV = "([^"]+)"/)[1]
const quoteKey = src("product-quotes.ts").match(/\bKV = "([^"]+)"/)[1]
const marksKey = src("usadrop-not-ours.ts").match(/\bKEY = "([^"]+)"/)[1]

test("USAdrop's quote list not readable is an error, never 'nothing quoted'", async () => {
  fakeDb(saved(quoteKey, { items: [{ id: "a" }] })).fail = down
  await assert.rejects(q.loadQuotes(), /couldn't be read: timeout/)
})

test("stock answers: a failed read saves nothing, and two saves at once both stay", async () => {
  const db = fakeDb({ ...saved(liveKey, { items: [answer("1")] }), usadrop_prices: [] })
  db.fail = down
  await assert.rejects(q.saveLiveAnswers([answer("2")]), /couldn't be read/)
  assert.deepEqual(db.tables.sync_status[0].result.items.map((x) => x.id), ["1"]) // was only "2"
  db.fail = () => null
  db.wait = 3 // each database call takes a moment, so both saves read before either writes
  await Promise.all([q.saveLiveAnswers([answer("2")]), q.saveLiveAnswers([answer("3")])])
  assert.deepEqual(db.tables.sync_status[0].result.items.map((x) => x.id).sort(), ["1", "2", "3"]) // was "1" and one of the two
  assert.equal(db.tables.usadrop_prices.length, 2)
})

test("a product's first USAdrop price stays, also when there are more than 1,000 prices", async () => {
  const prices = Array.from({ length: 1500 }, (_, i) => ({ store: "Walsh & Farley", product_id: String(10000 + i), title: "x", price_usd: 7, updated_at: "2026-12-10", updated_by: "invoice" }))
  const jobs = Array.from({ length: 1500 }, (_, i) => ({ id: i + 1, store: "Walsh & Farley", source_url: `https://shop.com/products/p${i}`, shopify_product_id: `gid://shopify/Product/${20000 + i}`, status: "in_shopify", after: null, before: null }))
  jobs[0].shopify_product_id = "gid://shopify/Product/11499" // has a price already, past the first 1,000
  const db = fakeDb({ usadrop_prices: prices, listing_jobs: jobs })
  const quotes = jobs.map((j) => ({ id: q.quoteKey(j.store, j.source_url), title: "x", status: "quoted", in_stock: true, unit_usd: 9 }))
  assert.equal(await q.quoteCogsForListings(quotes), 1499) // stopped at the first 1,000 listings before
  assert.equal(db.tables.usadrop_prices.find((p) => p.product_id === "21499").price_usd, 9)
  assert.equal(db.tables.usadrop_prices.find((p) => p.product_id === "11499").price_usd, 7)
})

test("invoice credits: a failed read saves nothing", async () => {
  const old = { order: "#1", kind: "discount", usd: 3, store: "Walsh & Farley", file: "a.csv", at: "2026-12-20" }
  const db = fakeDb(saved("usadrop-invoice-credits", { credits: [old] }))
  db.fail = down
  await assert.rejects(inv.saveInvoiceCredits("b.csv", [{ ...old, order: "#2" }]), /couldn't be read/)
  assert.deepEqual(db.tables.sync_status[0].result.credits, [old])
  db.fail = () => null
  // Same number for another store on the same file is another credit; the same one again isn't
  await inv.saveInvoiceCredits("a.csv", [old, { ...old, store: "Carter & Collins" }])
  assert.deepEqual(db.tables.sync_status[0].result.credits.map((c) => c.store), ["Walsh & Farley", "Carter & Collins"])
})

test("'not a USAdrop order' marks: a failed read is an error and keeps the earlier marks", async () => {
  const db = fakeDb(saved(marksKey, { rows: [{ store: "Walsh & Farley", order: "#1130", at: "2026-12-10" }] }))
  db.fail = down
  await assert.rejects(marks.loadNotOurs(true), /timeout/)
  await assert.rejects(marks.setNotOurs("Walsh & Farley", "#1131", true, "owner"))
  assert.deepEqual(db.tables.sync_status[0].result.rows.map((r) => r.order), ["#1130"])
  db.fail = () => null
  assert.equal((await marks.loadNotOurs()).rows.length, 1) // the failed answer wasn't kept
})

test("two stores with the same order number on one invoice are two orders", async () => {
  clearUsadropSwitchCache()
  fakeDb({ store_settings: [
    { store: "Walsh & Farley", usadrop_from_order: "#1133", usadrop_from_date: "2026-12-01" },
    { store: "Carter & Collins", usadrop_from_order: "#1064", usadrop_from_date: "2026-12-01" },
  ] })
  const csv = [
    "Order Number,Order Date,Payment Date,Product Name,Quantity,Product Price,Shipping Address,Order Amount($)",
    "#1150,2026-12-18,2026-12-19,Wool Coat,1,20,1 Main St Dublin Ireland,30",
    "#1150,2026-12-18,2026-12-19,Scarf,1,10,1 Main St Dublin Ireland,30",
    "#1150,2026-12-17,2026-12-19,Boots,1,25,2 High St London United Kingdom,25",
    "Total amount,,,,,,,55",
  ].join("\n")
  const { orders, problems } = await inv.parseInvoice(Buffer.from(csv), "invoice.csv")
  assert.deepEqual(problems, [])
  assert.deepEqual(orders.map((o) => [o.store, o.order_name, o.billed_usd, o.lines.length]), [["Walsh & Farley", "#1150", 30, 2], ["Carter & Collins", "#1150", 25, 1]])
})
