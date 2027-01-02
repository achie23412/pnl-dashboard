// What USAdrop still has to quote, in which order, and the daily Slack message about it (owner, 24 Dec 2026: "ALL
// PRODUCTS NEED TO BE REDONE" = live products without a price first, then the new listings). Real files; the database,
// the stores and Slack are fake, nothing is posted.
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"
import { toQuote } from "../src/lib/to-quote.ts"
import { quotationText } from "../src/lib/slack-words.ts"

const WF = "Walsh & Farley", CC = "Carter & Collins"
const comp = (n) => `https://shop.test/products/${n}`
const mine = (n) => `https://walshandfarley.com/products/${n}`

test("live products first by rank, then the new listings; one listing is asked once", () => {
  const live = (id, rank, o = {}) => ({ id, rank, status: "needs_quote", ...o })
  const wait = (id, o = {}) => ({ id, status: "waiting", ...o })
  const q = toQuote(
    [live("c", 3), live("a", 1), live("b", 2, { listing_quote: "L1" }), live("copy", 4, { listing_quote: "L1" }), live("priced", 5, { status: "has_price", listing_quote: "L2" }), live("no", 6, { status: "no_stock" })],
    [wait("new1"), wait("L1"), wait("L2"), wait("done", { status: "quoted" }), wait("new2")])
  assert.deepEqual(q.live.map((x) => [x.row.id, x.listing?.id ?? null]), [["a", null], ["b", "L1"], ["c", null]]) // the copy gets its price with L1
  assert.deepEqual(q.fresh.map((x) => x.id), ["new1", "new2"]) // L1 is in the first part, L2's live product has a price
})

test("a listing that was answered already doesn't hide its live product", () => {
  const q = toQuote([{ id: "a", rank: 1, status: "needs_quote", listing_quote: "L1" }], [{ id: "L1", status: "quoted" }])
  assert.deepEqual([q.live[0].listing, q.fresh], [null, []])
})

test("the Slack text: live first, then new, the link, and what to fill in", () => {
  const t = quotationText({ mention: "<@U1> ", total: 5, page: "https://x.test/quotations?tab=quote", live: [[WF, 2], [CC, 1]], fresh: [[CC, 2]], urgent: [{ title: "Coat", store: WF, qty: 6 }] })
  assert.match(t, /^<@U1> \*5 products ready for quotation, please quote them from top to bottom:\* <https:\/\/x\.test\/quotations\?tab=quote\|To quote list on our dashboard>/)
  assert.ok(t.indexOf("First, all our live products without a price from you (best sellers on top): Walsh & Farley 2 · Carter & Collins 1") < t.indexOf("Then, new listings: Carter & Collins 2"))
  assert.match(t, /- Coat · Walsh & Farley \(6 sold\)/)
  assert.doesNotMatch(t, /sheet|ShipGoods|undefined/i)
  assert.match(quotationText({ mention: "", total: 1, page: "p", live: [], fresh: [[CC, 1]], urgent: [] }), /^\*1 product ready[^]*\nNew listings: Carter & Collins 1\n/)
})

// ---- the server: real live-quote-rows.ts and case-costs.ts ----
const none = async () => null
const w = { posts: [], sheet: [], feeds: {}, prices: [], priceError: undefined, answers: [], quotes: [], facts: { rows: [], errors: [] }, quotesFail: false }
const slug = (u) => u.split("/").pop()
fake("@/lib/coach-report", { postText: async (_c, t) => { w.posts.push(t); return "1.1" }, slackPaused: async () => false })
fake("@/lib/slack-channels", { channelId: async () => "C1", channelName: () => "c" })
fake("@/lib/slack-cases", { openCase: none, patchCase: none, getCase: none, openCases: async () => [], syncToSlack: none, withProductId: (x) => x, tagSupplier: () => "", SUPPLIER_NAME: {}, CLOSED: [] })
fake("@/lib/usadrop-cogs", { usadropProductUnits: none, fetchUsadropQuotes: none, usadropQuoteForHandle: none })
fake("@/lib/product-quotes", {
  LIVE_STORES: { [WF]: "walshandfarley.com" }, fetchLiveProducts: async (s) => ({ products: (w.feeds[s] || []).map((p) => ({ store: s, image: null, variants: [], price: 50, compare_at: null, url: mine(p.id), title: p.id, ...p })) }),
  usdRates: none, loadLiveAnswers: async () => w.answers, loadQuotes: async () => { if (w.quotesFail) throw new Error("timeout"); return structuredClone(w.quotes) },
  saveQuoteChanges: none, quoteBase: () => new Map(), quoteKey: (s, u) => `${s}|${slug(u)}`,
})
fake("@/lib/usadrop-prices", { loadUsadropPrices: async () => ({ rows: w.prices, map: new Map(), error: w.priceError }), clearUsadropPrices: () => {} })
fake("@/lib/google-product-metrics", { googleProductMetrics: async () => w.facts })
fake("@/lib/usadrop-quote-sheet", { STORE_COUNTRY: { [WF]: "IE", [CC]: "UK" }, addToQuoteSheet: async (l) => { w.sheet = l; return { added: l.length, missing: [] } }, importSheetQuotes: none })
fake("@/lib/deleted-quotes", { dropDeletedQuotes: none })
fake("@/lib/shipgoods-old-quotes", { oldQuoteFor: none, oldTotalUsd: none, oldQuoteText: none })
fake("@/lib/pnl-refresh", { kickPnl: none })
fake("@/lib/shipgoods", { fetchOrderCostItems: none, mapStoreName: (s) => s })
fake("@/lib/qc-trigger", { productInfo: none, NOT_A_PRODUCT: /x^/ })
const { liveQuoteRows } = await import("../src/lib/live-quote-rows.ts")
const { quotationAlert } = await import("../src/lib/case-costs.ts")
process.env.SLACK_BOT_TOKEN = "fake"

const quote = (n, o = {}) => ({ id: `${WF}|${n}`, store: WF, source_url: comp(n), title: n, status: "waiting", ...o })
const job = (id, n, pid, o = {}) => ({ id, store: WF, source_url: comp(n), shopify_product_id: `gid://shopify/Product/${pid}`, status: "published", ...o })
const fact = (id, sales, spend) => ({ store: WF, id, metrics: { sales_30d: sales, spend_30d: spend, revenue_30d: 0 } })
function world() {
  Object.assign(w, {
    posts: [], sheet: [], priceError: undefined, answers: [], quotesFail: false,
    feeds: { [WF]: ["priced", "ads", "none", "sold", "fromlisting", "saidno"].map((id) => ({ id })) },
    prices: [{ store: WF, product_id: "priced", price_usd: 10, updated_by: "invoice" }],
    quotes: [quote("brandnew"), quote("l1"), quote("l2", { status: "no_stock", supplier_note: "gone", quoted_at: "2026-12-21", quoted_by: "USAdrop" })],
    facts: { rows: [fact("sold", 3, 5), fact("ads", 0, 40), fact("fromlisting", 0, 60)], errors: [] },
  })
  return fakeDb({ sync_status: [], listing_jobs: [job(1, "l1", "fromlisting"), job(2, "l2", "saidno"), job(3, "l1", "none", { status: "rejected" })] })
}

test("live rows: the open listing quote is found, 'not in stock' on the listing counts, a rejected listing doesn't", async () => {
  world()
  const { rows, errors } = await liveQuoteRows("supplier")
  assert.deepEqual(errors, [])
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.listing_quote]), [
    ["sold", "needs_quote", null], ["fromlisting", "needs_quote", `${WF}|l1`], ["ads", "needs_quote", null], ["none", "needs_quote", null], ["priced", "has_price", null], ["saidno", "no_stock", `${WF}|l2`]])
  const no = rows.find((r) => r.id === "saidno")
  assert.deepEqual([no.in_stock, no.note, no.quoted_by], [false, "gone", "USAdrop"])
  assert.ok(!("spend_30d" in rows[0]) && !("price" in rows[0])) // USAdrop's login never gets our spend or prices
})

test("USAdrop's own answer on the live product wins over the listing's", async () => {
  world()
  w.answers = [{ store: WF, id: "saidno", in_stock: true, note: "" }]
  const no = (await liveQuoteRows("owner")).rows.find((r) => r.id === "saidno")
  assert.deepEqual([no.status, no.listing_quote], ["needs_quote", null])
})

test("the listings can't be read: it's said, and the live products still show", async () => {
  world(); w.quotesFail = true
  const { rows, errors } = await liveQuoteRows("owner")
  assert.equal(rows.length, 6)
  assert.match(errors[0], /already wait for a quote.*timeout/)
})

test("the daily message counts live first and new listings second, once a day, again only for something new", async () => {
  const db = world()
  const r = await quotationAlert("https://x.test", [])
  assert.deepEqual([r.posted, r.total], [true, 5]) // sold, fromlisting, ads, none + brandnew
  assert.match(w.posts[0], /5 products ready[^]*live products[^\n]*Walsh & Farley 4\nThen, new listings: Walsh & Farley 1\n/)
  assert.deepEqual(w.sheet.map((x) => x.link), [comp("brandnew"), comp("l1"), mine("sold")]) // the sheet as before
  assert.equal((await quotationAlert("https://x.test", [])).why, "already today")
  const row = db.tables.sync_status.find((x) => x.key === "quote-alert")
  row.result.date = "2026-12-01"
  w.quotes.forEach((q) => { q.alerted_at = "2026-12-01" })
  assert.equal((await quotationAlert("https://x.test", [])).why, "nothing new")
  w.feeds[WF].push({ id: "extra" })
  assert.equal((await quotationAlert("https://x.test", [])).posted, true)
  assert.equal(w.posts.length, 2)
})

test("a product that is a draft again isn't in the message, its number or the sheet (2 Jan 2027)", async () => {
  const db = world()
  const off = quote("drafted", { id: `${WF}|${comp("drafted")}` })
  w.quotes.push(off)
  db.tables.listing_jobs.push(job(4, "drafted", "off1", { status: "in_shopify", published_at: "2026-12-10T09:00:00Z" }))
  const r = await quotationAlert("https://x.test", [])
  assert.deepEqual([r.posted, r.total], [true, 5]) // as without it
  assert.match(w.posts[0], /new listings: Walsh & Farley 1\n/)
  assert.ok(!w.sheet.some((x) => x.link === comp("drafted")))
  // The listings can't be read: nothing is sent
  const bad = world()
  bad.fail = (t) => (t === "listing_jobs" ? "timeout" : null)
  await assert.rejects(quotationAlert("https://x.test", [], true), /couldn't be read: listing_jobs: timeout/)
  assert.deepEqual([w.posts, w.sheet], [[], []])
})

test("USAdrop's prices can't be read: no message, and no live product goes in the sheet", async () => {
  world(); w.priceError = "timeout"; w.prices = []
  for (const force of [false, true]) {
    const r = await quotationAlert("https://x.test", [], force)
    assert.deepEqual([r.posted, /prices could not be read/.test(r.why)], [false, true])
  }
  assert.deepEqual([w.posts, w.sheet.map((x) => x.link)], [[], [comp("brandnew"), comp("l1")]])
})
