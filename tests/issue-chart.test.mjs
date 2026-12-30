// USAdrop's size chart on a "Size" issue goes on our product by itself, or waits in "Fixes for our products" with the match
// filled in (owner, 30 Dec 2026: "these should go to the Fixes for our products … the sizechart for products automatic").
// USAdrop puts it in the "Alternative" photo box, which was never read. Made-up issues, a Shopify in memory and a made-up
// Claude answer; nothing goes over the network. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const HD = "Helen Downey", CC = "Carter & Collins"
const shop = { title: "", options: [], writes: [], fail: "" }
fake("@/lib/variant-images", {
  gql: async (_s, q, v) => {
    if (/metafieldsSet/.test(q)) { if (shop.fail) return { metafieldsSet: { userErrors: [{ message: shop.fail }] } }; shop.writes.push(JSON.parse(v.m[0].value)); return { metafieldsSet: { metafields: [{ id: 1 }], userErrors: [] } } }
    if (/metaobjectUpsert/.test(q)) { shop.writes.push(Object.fromEntries(v.m.fields.map((f) => [f.key, f.value]))); return { metaobjectUpsert: { metaobject: { id: 1 }, userErrors: [] } } }
    if (/metaobjectDefinitionByType/.test(q)) return { metaobjectDefinitionByType: { id: "def", fieldDefinitions: ["unit", "columns", "rows", "products", "advice"].map((key) => ({ key, name: key, required: false })) } }
    return { product: { id: v.id, title: shop.title, handle: "h", status: "ACTIVE", options: shop.options, variants: { nodes: [] } } }
  },
  fetchSourceJson: async () => null, linkVariantImages: async () => null, importedProducts: async () => [], sourcePhotoByKey: () => null,
})
fake("@/lib/gmc-health", { feedRoom: async () => { throw new Error("a size chart is no feed change") }, logFeedChange: async () => { throw new Error("a size chart is no feed change") }, shopifyGql: async () => ({}), shopify: async () => ({}), isGoogleStore: () => true })
process.env.ANTHROPIC_API_KEY = "test-only"
const claude = { answers: {}, asked: [], stop: "end_turn" }
fake("@anthropic-ai/sdk", { default: class { messages = { create: async (p) => {
  claude.asked.push(p)
  const a = claude.answers[p.messages[0].content[0].source.url]
  if (a instanceof Error) throw a
  return { stop_reason: claude.stop, content: [{ type: "thinking", thinking: "" }, { type: "text", text: JSON.stringify(a || { found: false }) }] }
} } } })
const { matchSizes, cmOnly, goesDown, isSure, rowName, chartPhotos, chartRead, pickRows, listed, forUsadrop, CHART_READ } = await import("../src/lib/issue-chart.ts")
const { productFixes } = await import("../src/lib/supplier-issues.ts")
const { syncIssueSizeCharts } = await import("../src/lib/issue-size-chart.ts")
const { applyFix } = await import("../src/lib/issue-fix-apply.ts")

const LOAFERS = "Men's Slip-On Round Toe Penny Loafers – Low Heel Smart Casual Office", WEDGES = "Women's Espadrille Wedge Sandals – Ankle Strap Woven Platform"
const PANTS = "Men's Linen Blend Drawstring Straight Leg Pants – Summer", TANK = "Women's Ribbed Ruched Tank Top – Wide Strap"
// The tables USAdrop sent (30 Dec 2026)
const MEN = { columns: ["US", "UK", "EU", "Foot length"], rows: [["5.5", "5.5", "5", "38", "23.3"], ["6", "6", "5.5", "38.5", "23.7"], ["6.5", "6.5", "6", "39", "24.1"], ["7", "7", "6", "40", "24.5"], ["7.5", "7.5", "6.5", "40.5", "25.0"], ["8", "8", "7", "41", "25.4"], ["9", "9", "8.0", "42.5", "26.2"]] }
const WOMEN = { columns: ["US", "UK", "EU", "Foot length"], rows: [["3.5", "3.5", "1.5", "33.5", "20.8"], ["4", "4", "1.5", "34.5", "21.2"], ["4.5", "4.5", "2.0", "35", "21.6"], ["5", "5", "2.5", "35.5", "22.0"], ["5.5", "5.5", "3.0", "36", "22.4"], ["6", "6", "3.5", "36.5", "22.9"]] }
const TROUSERS = { columns: ["Length", "Waist"], rows: [["S", "102 / 40.16", "72 / 28.35"], ["M", "104 / 40.94", "76 / 29.92"], ["L", "106 / 41.73", "80 / 31.50"], ["XL", "108 / 42.52", "84 / 33.07"], ["XXL", "110 / 43.31", "88 / 34.64"], ["XXXL", "112 / 44.09", "92 / 36.22"]] }
const TOP = { columns: ["Chest", "Length"], rows: [["XS", "72", "48"], ["S", "76", "49"], ["M", "80", "50"], ["L", "86", "51"]] }

const photo = (kind, at = "2026-12-30T08:00:00Z", by = "USAdrop", path = `issues/7/${kind}-${at}`) => ({ path, name: "x.png", by, uploaded_at: at, kind })
const ASK = { by: "Keano", text: "Please send us the exact size chart for this product.", at: "2026-12-27T10:30:00Z" }
const issue = (o = {}) => ({ id: 7, store: HD, product_id: "111", product_name: PANTS, problem: "Size", variant: null, order_number: null, details: null, messages: [ASK], photos: [photo("problem", undefined, "Keano"), photo("alternative")], decision: "pending", supplier_done: true, status: "waiting_owner", product_fixes: {}, updated_at: new Date().toISOString(), created_by: "Keano", ...o })
const LETTERS = ["S", "M", "L", "XL", "2XL", "3XL"]
function setup(o = {}, title = PANTS, sizes = LETTERS, chart = TROUSERS) {
  Object.assign(shop, { title, options: [{ name: "Colour", values: ["Beige"] }, { name: "Size", values: sizes }], writes: [], fail: "" })
  Object.assign(claude, { answers: chart ? { "issues/7/alternative-2026-12-30T08:00:00Z": { found: true, ...chart } } : {}, asked: [], stop: "end_turn" })
  const db = fakeDb({ supplier_issues: [issue({ product_name: title, ...o })], sync_status: [] })
  db.storage = { from: () => ({ createSignedUrl: async (p) => ({ data: { signedUrl: p } }) }) }
  return db
}
const row = (db) => db.tables.supplier_issues[0]
const said = (db) => row(db).messages.filter((m) => m.by === "Dashboard").map((m) => m.text)

test("shoes: men AU = UK, women AU = US, and two rows with the same number are told apart", () => {
  const au = (...n) => n.map((x) => `AU ${x}`)
  const m = matchSizes(MEN, au(2, 5, 6, 7), HD, LOAFERS)
  assert.deepEqual(m, { map: { "AU 5": "US 5.5 / UK 5 / EU 38", "AU 6": "US 7 / UK 6 / EU 40", "AU 7": "US 8 / UK 7 / EU 41" }, many: [], none: ["AU 2"] })
  assert.deepEqual(matchSizes(WOMEN, au(3, 4, 5), HD, WEDGES), { map: { "AU 4": "US 4 / UK 1.5 / EU 34.5", "AU 5": "US 5 / UK 2.5 / EU 35.5" }, many: [], none: ["AU 3"] })
  // Unisex: men's and women's numbers differ, so nothing is matched
  assert.deepEqual(matchSizes(MEN, au(5, 6), HD, "Unisex Loafers").none, ["AU 5", "AU 6"])
  // Only the UK column: nothing tells the two UK 6 rows apart, so Keano picks
  const uk = { columns: ["UK", "Foot length"], rows: MEN.rows.map((r) => [r[2], r[2], r[4]]) }
  assert.deepEqual(matchSizes(uk, au(5, 6), HD, LOAFERS).many, ["AU 6"])
  assert.deepEqual(matchSizes(MEN, ["UK 5", "UK 6"], CC, "Unisex Loafers"), { map: { "UK 5": "US 5.5 / UK 5 / EU 38" }, many: ["UK 6"], none: [] })
  // A UK store with UK and EU on the button: both have to be right
  assert.deepEqual(matchSizes(MEN, ["UK 6 / EU 39", "UK 7 / EU 42"], "Walsh & Farley", LOAFERS), { map: { "UK 6 / EU 39": "US 6.5 / UK 6 / EU 39" }, many: [], none: ["UK 7 / EU 42"] })
  assert.deepEqual(matchSizes(MEN, ["EU 40", "EU 44"], CC, LOAFERS), { map: { "EU 40": "US 7 / UK 6 / EU 40" }, many: [], none: ["EU 44"] })
})

test("letters: the same letter however it is written; factory labels in order; a photo that is cut off is never shifted", () => {
  const rows = (...l) => ({ columns: ["Length"], rows: l.map((x, i) => [x, String(60 + i)]) })
  assert.deepEqual(matchSizes(rows("S", "M", "L", "XL", "XXL", "XXXL"), LETTERS, HD, PANTS).map, { S: "S", M: "M", L: "L", XL: "XL", "2XL": "XXL", "3XL": "XXXL" })
  assert.deepEqual(matchSizes(rows("165/S", "170/M", "175/L"), ["S", "M", "L"], HD, PANTS).map, { S: "165/S", M: "170/M", L: "175/L" })
  assert.deepEqual(matchSizes(rows("170/M", "175/XL", "180/2XL"), ["XS", "S", "M"], HD, PANTS).map, { XS: "170/M", S: "175/XL", M: "180/2XL" })
  // Factory labels, but one size short: no order to go by
  assert.deepEqual(matchSizes(rows("170/M", "175/XL"), ["XS", "S", "M"], HD, PANTS), { map: { M: "170/M" }, many: [], none: ["XS", "S"] })
  assert.deepEqual(matchSizes(rows("165/S", "170/M"), ["M", "S"], HD, PANTS).map, { M: "170/M", S: "165/S" })
  // XS to L in the photo, S to XL on our product: four and four, but the XL is simply not in it
  assert.deepEqual(matchSizes(TOP, ["S", "M", "L", "XL"], HD, TANK), { map: { S: "S", M: "M", L: "L" }, many: [], none: ["XL"] })
  assert.deepEqual(matchSizes(rows("S", "M", "L"), ["28", "30", "32"], HD, PANTS).none, ["28", "30", "32"])
})

test("numbers: cm out of cm / inch only when the inches prove it, and a size that gets smaller is no sure chart", () => {
  assert.deepEqual(cmOnly(TROUSERS).rows[0], ["S", "102", "72"])
  assert.deepEqual(cmOnly(MEN).rows[6], ["9", "9", "8", "42.5", "26.2"])
  assert.deepEqual(cmOnly({ columns: ["A"], rows: [["S", "102 / 104"], ["M", "40-42"]] }).rows, [["S", "102 / 104"], ["M", "40-42"]])
  const bad = { columns: ["Chest", "Length"], rows: [["S", "76", "49"], ["M", "60", "50"]] }
  assert.deepEqual(goesDown(bad), ["Chest"])
  assert.deepEqual(goesDown({ columns: ["Chest"], rows: [["S", "84-88"], ["M", "88-92"], ["L", "88-96"]] }), [])
  assert.equal(isSure(bad, matchSizes(bad, ["S", "M"], HD, PANTS)), false)
  assert.equal(isSure(TOP, matchSizes(TOP, ["S", "M"], HD, TANK)), true)
  assert.equal(rowName(TOP, 0), "XS")
  assert.deepEqual(pickRows(TOP, ["M", "S", "XL"], { S: "S", M: "M", XL: "" }), [["M", "80", "50"], ["S", "76", "49"]])
  assert.equal(listed(["XL", "2XL", "3XL"]), "XL, 2XL and 3XL")
})

test("both photo boxes count, not what Keano rejected and not our own photos", () => {
  const it = issue({ photos: [photo("problem"), photo("alternative"), photo("rejected"), photo("problem", undefined, "Keano")] })
  assert.deepEqual(chartPhotos(it).map((p) => p.kind), ["problem", "alternative"])
})

test("a chart with every size goes on the product by itself, shows in Fixes and closes the issue", async () => {
  const db = setup()
  const r = await syncIssueSizeCharts()
  assert.deepEqual([r.checked, r.updated.length, r.flagged, r.errors], [1, 1, [], []])
  assert.deepEqual(shop.writes, [{ unit: "cm", columns: ["Length", "Waist"], rows: LETTERS.map((size, i) => ({ size, values: [String(102 + 2 * i), String(72 + 4 * i)] })) }])
  assert.match(claude.asked[0].messages[0].content[1].text, /Linen Blend/)
  assert.ok(claude.asked[0].max_tokens >= 8000)
  const it = row(db), st = it.product_fixes["size-chart"]
  assert.equal(it.status, "resolved")
  assert.deepEqual([st.status, st.auto, st.applied.what], ["approved", true, "Supplier chart on the store: S, M, L, XL, 2XL, 3XL"])
  assert.deepEqual(said(db), ["Size chart updated to your chart (Length, Waist, cm). The sizes are the same as ours."])
  assert.deepEqual(productFixes(it).map((f) => [f.key, f.why]), [["size-chart", "It has every size we sell"]])
  // Not read again, not written again
  await syncIssueSizeCharts()
  assert.deepEqual([claude.asked.length, shop.writes.length, said(db).length], [1, 1, 1])
})

test("on an order: an Alternative photo can be about another item, so Keano approves; the problem photo goes on by itself and the issue stays open", async () => {
  let db = setup({ order_number: "#51298" })
  await syncIssueSizeCharts()
  assert.deepEqual([shop.writes, row(db).status, productFixes(row(db)).length], [[], "waiting_owner", 1])
  db = setup({ order_number: "#51298", photos: [photo("problem", undefined, "USAdrop", "issues/7/alternative-2026-12-30T08:00:00Z")] })
  await syncIssueSizeCharts()
  assert.deepEqual([shop.writes.length, row(db).status], [1, "waiting_owner"])
  // Closed with an order: done, nothing is read any more
  db = setup({ order_number: "#51298", status: "resolved" })
  await syncIssueSizeCharts()
  assert.deepEqual([claude.asked.length, shop.writes], [0, []])
})

test("an issue in which nobody asked for the chart stays open after it went on; an approved alternative keeps its status", async () => {
  let db = setup({ messages: [{ by: "USAdrop", text: "This runs small, see the size chart. Is that OK?", at: "2026-12-30T07:00:00Z" }] })
  await syncIssueSizeCharts()
  assert.deepEqual([shop.writes.length, row(db).status], [1, "waiting_owner"])
  db = setup({ decision: "approved", status: "waiting_supplier" }, TANK, ["S", "M", "XL"], TOP)
  await syncIssueSizeCharts()
  assert.equal(row(db).status, "waiting_supplier")
})

test("two tables read as one (the same size twice) are not used", async () => {
  const db = setup({}, TANK, ["S", "M"], { columns: ["Chest"], rows: [["S", "76"], ["M", "80"], ["S", "90"], ["M", "94"]] })
  await syncIssueSizeCharts()
  assert.deepEqual([shop.writes, chartRead(row(db)), row(db).status], [[], null, "waiting_supplier"])
})

test("a chart that misses sizes waits in Fixes with the match filled in; Approve writes what the page shows and asks USAdrop", async () => {
  const sizes = ["XS", "S", "M", "L", "XL", "2XL"]
  const db = setup({}, TANK, sizes, TOP)
  const r = await syncIssueSizeCharts()
  assert.deepEqual([r.updated, r.flagged.length, shop.writes], [[], 1, []])
  const it = row(db)
  assert.deepEqual([it.status, said(db), it.product_fixes["size-chart"]], ["waiting_owner", [], undefined])
  assert.deepEqual(productFixes(it), [{ key: "size-chart", title: "USAdrop's size chart on our product", why: "Not in their chart: XL and 2XL" }])
  assert.deepEqual([chartRead(it).ours, chartRead(it).photo], [sizes, "issues/7/alternative-2026-12-30T08:00:00Z"])
  // Read once: no second question to Claude, also not on Approve
  await syncIssueSizeCharts()
  const st = { status: "approved", at: "x", mapping: { XS: "XS", S: "S", M: "M", L: "L", XL: "", "2XL": "" } }
  const a = await applyFix(it, "size-chart", st)
  assert.equal(claude.asked.length, 1)
  assert.equal(a.applied.what, "Supplier chart on the store: XS, S, M, L; not in their chart: XL and 2XL (USAdrop is asked)")
  assert.deepEqual(shop.writes[0].rows.map((x) => [x.size, ...x.values]), [["XS (AU 6)", "72", "48"], ["S (AU 8)", "76", "49"], ["M (AU 10)", "80", "50"], ["L (AU 12)", "86", "51"]])
  assert.deepEqual(said(db), ["Size chart updated to your chart (Chest, Length, cm). The sizes are the same as ours. We also sell XL and 2XL, and your chart doesn't have them. Please add a photo of the chart with them, or write that you don't have them."])
  assert.equal(row(db).status, "waiting_supplier")
  // USAdrop adds the whole chart: it goes on by itself
  row(db).photos.push(photo("alternative", new Date(Date.now() + 1000).toISOString(), "USAdrop", "issues/7/whole"))
  claude.answers["issues/7/whole"] = { found: true, columns: TOP.columns, rows: [...TOP.rows, ["XL", "92", "52"], ["XXL", "98", "53"]] }
  await syncIssueSizeCharts()
  assert.deepEqual([shop.writes.length, shop.writes[1].rows.length, row(db).status], [2, 6, "resolved"])
})

test("a shoe chart goes on with the countries' columns, matched to AU", async () => {
  const db = setup({}, LOAFERS, ["AU 5", "AU 6", "AU 7"], MEN)
  await syncIssueSizeCharts()
  assert.deepEqual(shop.writes[0].rows.map((x) => [x.size, ...x.values]), [["AU 5", "5.5", "5", "38", "23.3"], ["AU 6", "7", "6", "40", "24.5"], ["AU 7", "8", "7", "41", "25.4"]])
  assert.match(said(db)[0], /AU 6 = US 7 \/ UK 6 \/ EU 40/)
})

test("a chart Keano disapproved doesn't go on by itself when USAdrop sends another photo: he decides again", async () => {
  const db = setup({ product_fixes: { "size-chart": { status: "rejected", at: "2026-12-29T08:00:00Z" } } })
  await syncIssueSizeCharts()
  assert.deepEqual([shop.writes, row(db).product_fixes["size-chart"], productFixes(row(db)).length], [[], undefined, 1])
})

test("a chart with a number that isn't plain, or that gets smaller, never goes on by itself", async () => {
  for (const cell of ["60", "about 76"]) {
    const db = setup({}, TANK, ["XS", "S"], { columns: ["Chest"], rows: [["XS", "72"], ["S", cell]] })
    await syncIssueSizeCharts()
    assert.deepEqual([shop.writes, row(db).status, row(db).product_fixes["size-chart"]], [[], "waiting_owner", undefined])
  }
  assert.match((await applyFix(row(setup({ product_fixes: { [CHART_READ]: { at: "x", photo: null, ours: ["XS", "S"], columns: ["Chest"], rows: [["XS", "72"], ["S", "about 76"]] } } }, TANK, ["XS", "S"])), "size-chart", { status: "approved", at: "x", mapping: { XS: "XS", S: "S" } })).error, /aren't plain numbers/)
})

test("no chart in the photo: USAdrop is asked for the whole chart when we asked for one, nothing is said about another item's photo", async () => {
  let db = setup({}, PANTS, LETTERS, null)
  await syncIssueSizeCharts()
  assert.deepEqual([said(db), row(db).status, productFixes(row(db))], [["Size chart not changed: we can't read a size chart in your photos. Please add a photo of the whole chart, with every size."], "waiting_supplier", []])
  db = setup({ order_number: "#1", details: "The customer needs an M. Is this one OK?", messages: [] }, PANTS, LETTERS, null)
  await syncIssueSizeCharts()
  await syncIssueSizeCharts()
  assert.deepEqual([said(db), row(db).status, claude.asked.length], [[], "waiting_owner", 1])
})

test("Claude doesn't answer or the answer is cut off: nothing changes and the next run tries again", async () => {
  const db = setup()
  claude.answers = { "issues/7/alternative-2026-12-30T08:00:00Z": new Error("429") }
  assert.equal((await syncIssueSizeCharts()).errors.length, 1)
  claude.answers = { "issues/7/alternative-2026-12-30T08:00:00Z": { found: true, ...TROUSERS } }; claude.stop = "max_tokens"
  assert.match((await syncIssueSizeCharts()).errors[0], /cut off/)
  assert.deepEqual([shop.writes, row(db).messages.length, row(db).product_fixes], [[], 1, {}])
  claude.stop = "end_turn"; shop.fail = "Shopify is down"
  assert.match((await syncIssueSizeCharts()).errors[0], /Shopify is down/)
  assert.deepEqual([row(db).messages.length, row(db).product_fixes], [1, {}])
  shop.fail = ""
  await syncIssueSizeCharts()
  assert.equal(shop.writes.length, 1)
})

test("closed this week without its chart: the chart still goes on and the issue stays closed; older ones are left alone", async () => {
  let db = setup({ status: "resolved" })
  await syncIssueSizeCharts()
  assert.deepEqual([shop.writes.length, row(db).status, row(db).product_fixes["size-chart"].auto], [1, "resolved", true])
  db = setup({ status: "resolved", updated_at: new Date(Date.now() - 9 * 86400000).toISOString() })
  await syncIssueSizeCharts()
  assert.equal(shop.writes.length, 0)
})

test("no more than four charts in one run, and none when the run's time is over", async () => {
  const db = setup()
  db.tables.supplier_issues = [1, 2, 3, 4, 5].map((id) => ({ ...issue(), id }))
  assert.equal((await syncIssueSizeCharts()).checked, 4)
  assert.equal((await syncIssueSizeCharts(Date.now() - 1)).checked, 0)
  assert.equal((await syncIssueSizeCharts()).checked, 1)
})

test("an issue from before: only the dashboard's message, the chart is read from the photo on Approve", async () => {
  const old = { by: "Dashboard", text: "Size chart not changed: the supplier's sizes (S, M, L) don't line up with ours (S, M). Keano decides.", at: "2026-12-30T09:00:00Z" }
  const db = setup({ messages: [old] }, TANK, ["S", "M"], TOP)
  assert.equal(productFixes(row(db))[0].title, "Update our size chart to the supplier's measurements")
  const r = await applyFix(row(db), "size-chart", { status: "approved", at: "x", mapping: { S: "S", M: "M" } })
  assert.deepEqual([r.applied.what, claude.asked.length], ["Supplier chart on the store: S, M", 1])
})

test("Slack only gets a size chart line when USAdrop has to do something with it", async () => {
  const lines = []
  let db = setup(); await syncIssueSizeCharts(); lines.push(...said(db)) // complete, same sizes
  db = setup({}, PANTS, LETTERS, null); await syncIssueSizeCharts(); lines.push(...said(db)) // no chart in the photo
  db = setup({}, LOAFERS, ["AU 5", "AU 6"], MEN); await syncIssueSizeCharts(); lines.push(...said(db)) // another size system
  assert.deepEqual(lines.map(forUsadrop), [false, true, true])
  assert.equal(forUsadrop("This size is off in our store now."), true)
})

test("why a chart waits: sizes missing, two rows for one size, or a number that gets smaller", () => {
  const why = (title, ours, chart) => productFixes(issue({ product_name: title, product_fixes: { [CHART_READ]: { at: "x", photo: null, ours, ...chart } } }))[0].why
  const uk = { columns: ["UK", "Foot length"], rows: MEN.rows.map((r) => [r[2], r[2], r[4]]) }
  assert.equal(why(LOAFERS, ["AU 2", "AU 6"], uk), "Not in their chart: AU 2. Two rows fit AU 6: pick one")
  assert.equal(why(TANK, ["S", "M"], { columns: ["Chest", "Length"], rows: [["S", "76", "49"], ["M", "60", "50"]] }), "Chest gets smaller in a bigger size: check the photo")
})

test("Approve: only sizes that are on the product and rows that are in the chart; every chosen row or nothing", async () => {
  const chart = (rows, ours) => ({ product_fixes: { [CHART_READ]: { at: "x", photo: null, ours, columns: ["Chest"], rows } } })
  const approve = (db, mapping) => applyFix(row(db), "size-chart", { status: "approved", at: "x", mapping })
  const rows = [["S", "76"], ["M", "80"], ["L", "86"]]
  assert.match((await approve(setup(chart(rows, ["S", "M", "L"]), TANK, ["S", "M"]), { S: "S", M: "M", L: "L" })).error, /not a size on the product any more: L/)
  assert.match((await approve(setup(chart(rows, ["S", "M"]), TANK, ["S", "M"]), { S: "S", M: "XL" })).error, /XL isn't in it, pick again/)
  assert.match((await approve(setup(chart([...rows.slice(0, 2), ["L", "about 86"]], ["S", "M", "L"]), TANK, ["S", "M", "L"]), { S: "S", M: "M", L: "L" })).error, /aren't plain numbers/)
  assert.deepEqual(shop.writes, [])
  // On an order USAdrop isn't asked for the missing size, and the issue stays where it is
  let db = setup({ ...chart(rows, ["S", "M", "XL"]), order_number: "#1", status: "waiting_supplier" }, TANK, ["S", "M", "XL"])
  assert.equal((await approve(db, { S: "S", M: "M", XL: "" })).applied.what, "Supplier chart on the store: S, M; not in their chart: XL")
  assert.deepEqual([row(db).status, /Please add/.test(said(db)[0])], ["waiting_supplier", false])
  // Closed: Approve doesn't open it again
  db = setup({ ...chart(rows, ["S", "M", "XL"]), status: "resolved" }, TANK, ["S", "M", "XL"])
  await approve(db, { S: "S", M: "M", XL: "" })
  assert.deepEqual([shop.writes.length, row(db).status], [1, "resolved"])
  // Factory labels: USAdrop has to know which one is ours
  db = setup(chart([["165/S", "76"], ["170/M", "80"]], ["S", "M"]), TANK, ["S", "M"])
  await approve(db, { S: "165/S", M: "170/M" })
  assert.match(said(db)[0], /Ship by this size mapping from now on: S = 165\/S, M = 170\/M/)
})
