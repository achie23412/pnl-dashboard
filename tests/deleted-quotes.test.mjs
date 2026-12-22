// Deleted products leave Ready for Quotation and USAdrop's sheet (src/lib/deleted-quotes.ts). Run: npm test
// Owner, 22 Dec 2026: "these deleted ones should also be removed from the quoting page make that work so usadrop doesnt
// quote products we dont need anymore". Fake database and a fake Google Sheet that really applies each change.
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/merchant-api", ["googleToken", "serviceAccountEmail"])
stub("@/lib/usadrop-prices", ["loadUsadropPrices", "selectUsadropPrices"])
const { dropDeletedQuotes } = await load("src/lib/deleted-quotes.ts")
const { quoteKey, loadQuotes } = await load("src/lib/product-quotes.ts")
const { addToQuoteSheet } = await load("src/lib/usadrop-quote-sheet.ts")

const CC = "Carter & Collins", WF = "Walsh & Farley", SA = "Susan & Allen"
const L = (n) => `https://shop.example.com/products/p${n}`
const HEAD = ["Date", "Product link", "Country", "price($)", "note", "US price($)", "UK price($)", "IRL price($)", "AUS price($)"]
const row = (n, country, ...rest) => ["2026-12-20", L(n), country, ...rest]
let db, grid, writes, broken, onRead
const quote = (store, n, jobId, o = {}) => ({ id: quoteKey(store, L(n)), store, source_url: L(n), title: `P${n}`, image: null, variants: [], src_price: 40, src_compare_at: null, listing_job_id: jobId, added_at: "2026-12-20T10:00:00Z", status: "waiting", ...o })
const job = (id, store, n, status) => ({ id, store, source_url: L(n), status })
const setup = (jobs, quotes, rows) => {
  db = fakeDb({ listing_jobs: jobs, sync_status: [{ key: "product-quotations", ran_at: "2026-12-22T10:00:00Z", ok: true, result: { items: quotes } }] })
  grid = [HEAD, ...rows]
}
const list = () => db.tables.sync_status[0].result.items
const links = () => grid.slice(1).map((r) => `${r[1].split("/").pop()} ${r[2]}`)
const csv = () => grid.map((r) => HEAD.map((_, i) => `"${String(r[i] ?? "").replace(/"/g, '""')}"`).join(",")).join("\n")

beforeEach(() => {
  writes = []; broken = null; onRead = null
  Object.assign(app, { getServiceClient: () => db, googleToken: async () => "fake", serviceAccountEmail: () => "bot@example.com", loadUsadropPrices: async () => ({ map: new Map() }), selectUsadropPrices: async () => [] })
  globalThis.fetch = async (url, init) => {
    const u = decodeURIComponent(String(url))
    if (u.startsWith("https://docs.google.com/")) return new Response(csv())
    assert.match(u, /^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\//, `unexpected call to ${u}`)
    if (broken) return Response.json({ error: { message: broken } }, { status: 403 })
    if (u.includes("fields=sheets.properties")) return Response.json({ sheets: [{ properties: { sheetId: 5, title: "Other" } }, { properties: { sheetId: 0, title: "It's 1" } }] })
    if (u.includes("/values/A1:E1:append")) { grid.push(...JSON.parse(init.body).values); return Response.json({}) }
    if (u.includes("/values/")) { assert.match(u, /'It''s 1'!A2:Z$/); onRead?.(); return Response.json({ values: grid.slice(1) }) }
    assert.match(u, /:batchUpdate$/)
    const { requests } = JSON.parse(init.body)
    writes.push(requests)
    for (const r of requests) {
      if (r.deleteDimension) { const { sheetId, startIndex, endIndex } = r.deleteDimension.range; assert.equal(sheetId, 0); assert.ok(startIndex > 0); grid.splice(startIndex, endIndex - startIndex) }
      else { const { start, rows } = r.updateCells; grid[start.rowIndex][start.columnIndex] = rows[0].values[0].userEnteredValue.stringValue }
    }
    return Response.json({})
  }
})

test("deleted products leave the list and the sheet; everything else stays", async () => {
  setup([job(1, CC, 1, "rejected"), job(2, CC, 2, "in_shopify"), job(3, CC, 3, "rejected"), job(5, WF, 5, "error")],
    [quote(CC, 1, 1), quote(CC, 2, 2), quote(CC, 3, 3), quote(CC, 4, null), quote(WF, 5, 5)],
    [row(1, "UK"), row(2, "UK"), row(3, "UK"), row(4, "UK"), ["2026-12-20", "https://carterandcollins.com/products/p1", "UK"], row(5, "IE")])
  const r = await dropDeletedQuotes()
  assert.deepEqual(r.removed, [`${CC} · P1`, `${CC} · P3`])
  assert.deepEqual(list().map((q) => q.title), ["P2", "P4", "P5"]) // P4 was added by hand, P5's listing only failed
  assert.deepEqual(links(), ["p2 UK", "p4 UK", "p1 UK", "p5 IE"]) // our own live p1 isn't the competitor's p1
  assert.deepEqual([r.sheet.removed, r.sheet_error], [2, undefined])
  // the next run changes nothing
  const again = await dropDeletedQuotes()
  assert.deepEqual([again.removed.length, again.sheet.removed, writes.length], [0, 0, 1])
})

test("another store still waits for it: its row stays, for that store's country", async () => {
  setup([job(1, CC, 1, "rejected"), job(2, WF, 1, "in_shopify")], [quote(CC, 1, 1), quote(WF, 1, 2)], [row(9, "US"), row(1, "UK")])
  const r = await dropDeletedQuotes()
  assert.deepEqual(list().map((q) => q.store), [WF])
  assert.deepEqual(links(), ["p9 US", "p1 IE"])
  assert.deepEqual([r.sheet.removed, r.sheet.moved], [0, 1])
})

test("the row is another store's own: not touched when this store deletes the product", async () => {
  setup([job(1, CC, 1, "in_shopify"), job(2, WF, 1, "rejected")], [quote(CC, 1, 1), quote(WF, 1, 2)], [row(1, "UK")])
  await dropDeletedQuotes()
  assert.deepEqual([list().map((q) => q.store), links(), writes.length], [[CC], ["p1 UK"], 0])
})

test("deleted in one listing but listed again for the same store: stays", async () => {
  setup([job(1, CC, 1, "rejected"), job(2, CC, 1, "review")], [quote(CC, 1, 1)], [row(1, "UK")])
  const r = await dropDeletedQuotes()
  assert.deepEqual([r.removed.length, list().length, links()], [0, 1, ["p1 UK"]])
})

test("USAdrop's answers are never lost", async () => {
  setup([job(1, CC, 1, "rejected"), job(2, CC, 2, "rejected"), job(3, CC, 3, "rejected")],
    [quote(CC, 1, 1, { status: "quoted", unit_usd: 12.5, in_stock: true }), quote(CC, 2, 2), quote(CC, 3, 3)],
    [row(1, "UK", "12.5"), row(2, "UK", "9.80"), row(3, "UK", "", "", "", "", "", "", "")])
  const r = await dropDeletedQuotes()
  assert.deepEqual(links(), ["p1 UK", "p2 UK"]) // rows with an answer stay in the sheet
  assert.equal(r.hidden, 1)
  const [p1, p2] = list()
  assert.equal(p1.unit_usd, 12.5) // hidden, its price kept
  assert.ok(p1.deleted_at)
  assert.deepEqual([p2.title, p2.status], ["P2", "waiting"]) // answered in the sheet, not read yet: waits for that read
  assert.equal((await dropDeletedQuotes({ answersRead: true })).removed.length, 1)
  // listed again: on the page again, with the price USAdrop gave
  db.tables.listing_jobs.push(job(9, CC, 1, "review"))
  await dropDeletedQuotes()
  assert.deepEqual([(await loadQuotes())[0].deleted_at, list()[0].unit_usd], [undefined, 12.5])
})

test("rows that moved since the first look: the right one goes", async () => {
  setup([job(1, CC, 1, "rejected")], [quote(CC, 1, 1)], [row(1, "UK"), row(2, "UK")])
  let once = true
  onRead = () => { if (once) grid.splice(1, 0, row(7, "US")); once = false } // USAdrop put a row on top meanwhile
  await dropDeletedQuotes()
  assert.deepEqual(links(), ["p7 US", "p2 UK"])
})

test("the sheet can't be changed: said, off the list anyway, and the next run does the sheet", async () => {
  setup([job(1, CC, 1, "rejected")], [quote(CC, 1, 1), quote(CC, 2, 77)], [row(1, "UK"), row(2, "UK")]) // 77: listing deleted from the importer
  broken = "The caller does not have permission"
  const r = await dropDeletedQuotes()
  assert.match(r.sheet_error, /couldn't be changed: The caller does not have permission/)
  assert.deepEqual(list().map((q) => q.title), ["P2"]) // no listing to find its row by later: stays until the row is gone
  broken = null
  const next = await dropDeletedQuotes()
  assert.deepEqual([next.sheet.removed, list().length, links()], [2, 0, []])
})

test("listings can't be read: nothing is dropped", async () => {
  setup([job(1, CC, 1, "rejected")], [quote(CC, 1, 1)], [row(1, "UK")])
  db.fail = (q) => (q.table === "listing_jobs" ? "busy" : null)
  await assert.rejects(dropDeletedQuotes(), /busy/)
  assert.deepEqual([list().length, links().length], [1, 1])
})

test("a quote saved while the sheet is being changed stays", async () => {
  setup([job(1, CC, 1, "rejected"), job(2, SA, 2, "in_shopify")], [quote(CC, 1, 1)], [row(1, "UK")])
  onRead = () => { if (list().length === 1) { list().push(quote(SA, 2, 2)); db.tables.sync_status[0].ran_at = "2026-12-22T10:00:05Z" } }
  await dropDeletedQuotes()
  assert.deepEqual(list().map((q) => q.title), ["P2"])
})

test("added again after a delete: a new row for it", async () => {
  setup([job(1, CC, 1, "rejected")], [quote(CC, 1, 1)], [row(1, "UK")])
  await dropDeletedQuotes()
  assert.deepEqual(links(), [])
  await addToQuoteSheet([{ link: L(1), country: "UK" }])
  assert.deepEqual(links(), ["p1 UK"])
})
