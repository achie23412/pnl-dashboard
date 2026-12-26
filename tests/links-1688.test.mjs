// The 1688 link in the price messages (owner, 25 Dec 2026: "when supplier charges us a lot, send the AlphaShop link with it
// in the Slack channel"). The real files with a database in memory; Slack, Shopify, AlphaShop and Claude are fake.
import test, { mock } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const WF = "Walsh & Farley", SA = "Susan & Allen", HD = "Helen Downey"
const MONDAY = Date.parse("2026-12-28T09:45:00Z") // 10:45 in Amsterdam, 17:45 in China
mock.timers.enable({ apis: ["Date"], now: MONDAY })
const at = (iso) => mock.timers.setTime(Date.parse(iso))

const world = { sold: [], live: {}, readError: {}, cny: 6.6791, old: {} }
fake("@/lib/coach-report", { postText: async () => { throw new Error("no Slack in tests") }, slackApi: async () => { throw new Error("no Slack in tests") }, slackPaused: async () => true })
fake("@/lib/slack-channels", { channelId: async () => null, channelName: () => "" })
fake("@/lib/usadrop-cogs", { usadropProductUnits: async () => ({ failed: [], errors: [], products: world.sold }), fetchUsadropQuotes: async () => new Map(), usadropQuoteForHandle: () => null })
fake("@/lib/product-quotes", {
  LIVE_STORES: { [WF]: "walsh.test", [SA]: "susan.test", [HD]: "helen.test" },
  fetchLiveProducts: async (s) => ({ products: world.live[s] || [], ...(world.readError[s] ? { error: world.readError[s] } : {}) }),
  usdRates: async () => ({ EUR: 0.935, GBP: 0.783, AUD: 1.53, all: { CNY: world.cny } }), loadQuotes: async () => [], saveQuoteChanges: async () => null, quoteBase: (x) => x,
})
fake("@/lib/usadrop-quote-sheet", { addToQuoteSheet: async () => ({}), importSheetQuotes: async () => ({ quoted: [], no_stock: [], problems: [], live: [], cogs: 0 }), QUOTE_SHEET_URL: "", STORE_COUNTRY: {} })
fake("@/lib/deleted-quotes", { dropDeletedQuotes: async () => ({ removed: [], hidden: 0, sheet: { removed: 0, moved: 0, answered: [] } }) })
fake("@/lib/live-quote-rows", { liveQuoteRows: async () => ({ rows: [] }) })
fake("@/lib/shipgoods-old-quotes", { oldQuoteFor: (s, url) => world.old[url] || null, oldTotalUsd: (o) => o, oldQuoteText: (o) => `$${o.toFixed(2)}` })
fake("@/lib/pnl-refresh", { kickPnl: async () => null })
fake("@/lib/shipgoods", { fetchOrderCostItems: async () => [], mapStoreName: (s) => s, fetchOrders: async () => [], fetchProducts: async () => [] })
fake("@/lib/shipgoods-store", { readStoredShipgoods: async () => [] })
fake("@/lib/qc-trigger", { productInfo: async () => ({ url: null }), NOT_A_PRODUCT: /shipping protection/i })
fake("@/lib/links-1688-data", { DATA_ON: "2026-12-25T12:00:00.000Z", DATA: { [WF]: {
  1000001: ["coat", 80, 80, 1, "814409058799"], 1000002: ["top", 21, 24, 9, "1086181461551"], 1000003: ["coat", 85, 90, 2, "658134303388"], 1000004: 0,
  1000005: ["knit", 57, 60, 10, "1014022446853"], 1000006: ["dress", 65, 65, 3, "972320157561"], 1000007: ["shoes", 68, 68, 9, "1002484529097"],
}, [HD]: { 2000001: ["coat", 80, 80, 4, "814409058799"] } } })
// AlphaShop: photo → [{ id, cny }]; Claude: every question's answer in turn
const alpha = { offers: [], fail: null, calls: [] }
const claude = { answers: [], asked: [], stop: "end_turn" }
fake("@anthropic-ai/sdk", { default: class { beta = { messages: { create: async (p) => {
  claude.asked.push(p)
  if (claude.fail) throw new Error(claude.fail)
  return { stop_reason: claude.stop, content: [{ type: "text", text: JSON.stringify({ same: claude.answers.shift() || [] }) }] }
} } } } })
process.env.ANTHROPIC_API_KEY = "test"
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
globalThis.fetch = async (u, o) => {
  const url = String(u)
  if (url.endsWith("/api/supplier-data")) return Response.json({ products: [], invoices: [] })
  alpha.calls.push({ url, body: o?.body ? JSON.parse(o.body) : null })
  if (alpha.fail && url.includes(alpha.fail)) return new Response("no", { status: 503 })
  if (url.endsWith("/image/uploadV2")) return Response.json({ result: { imageUrl: "https://cbu01.alicdn.com/up.jpg", currentRegion: "1,2,3,4" } })
  if (url.endsWith("/alpha/imageSearch")) return Response.json({ success: true, data: alpha.offers.map((x) => ({ itemId: x.id, imageUrl: `https://cbu01.alicdn.com/${x.id}.jpg`, oriItemPrice: String(x.cny), oriCurrencyCode: "CNY" })) })
  return new Response(JPG)
}

const { syncCostCases } = await import("../src/lib/case-costs.ts")
const { render, slackText, applyReplyTo } = await import("../src/lib/slack-cases.ts")
const { findNextLink, loadLinks, linkIfTooHigh } = await import("../src/lib/links-1688.ts")
const { kindOf, normalCost, pick, priceSaid, toAskNow, costLines } = await import("../src/lib/cheaper-rules.ts")
const { clearUsadropSwitchCache } = await import("../src/lib/usadrop-switch.ts")
const { clearUsadropPrices } = await import("../src/lib/usadrop-prices.ts")

let db, id = 0
const lp = (store, pid, title, price = 99) => ({ store, id: pid, title, url: `https://${store === WF ? "walshfarley" : store === SA ? "susanandallen" : "helendowney"}.com/products/p${pid}`, image: `https://cdn.shopify.com/${pid}.jpg`, image2: `https://cdn.shopify.com/${pid}b.jpg`, variants: [], price, compare_at: null })
function start(products, prices, tables = {}) {
  clearUsadropSwitchCache(); clearUsadropPrices()
  at("2026-12-28T09:45:00Z")
  Object.assign(world, { sold: [], live: {}, readError: {}, cny: 6.6791, old: {} })
  Object.assign(alpha, { offers: [], fail: null, calls: [] }); Object.assign(claude, { answers: [], asked: [], stop: "end_turn", fail: null })
  for (const p of products) (world.live[p.store] ||= []).push(p)
  db = fakeDb({
    store_settings: [WF, SA, HD].map((store) => ({ store, usadrop_from_order: "#1", usadrop_from_date: "2026-12-01" })), usadrop_invoice_orders: [], sync_status: [], slack_cases: [],
    usadrop_prices: Object.entries(prices).map(([product_id, price_usd]) => ({ store: products.find((p) => p.id === product_id)?.store || WF, product_id, title: "x", price_usd, updated_at: "2026-12-10T08:00:00.000Z", updated_by: "usadrop-quote" })), ...tables,
  })
  db.defaults = { slack_cases: () => ({ id: ++id, opened_at: new Date().toISOString(), updated_at: new Date().toISOString(), closed_at: null, ts: null, channel: null, reminders: 0, overdue: false, needs_look: false }) }
}
const run = async () => { clearUsadropPrices(); return syncCostCases("http://x", {}) }
const cases = () => db.tables.slack_cases
const setPrice = (pid, usd) => { db.tables.usadrop_prices.find((r) => r.product_id === pid).price_usd = usd }
const COAT = lp(WF, "1000001", "Men's Longline Puffer Coat – Hooded"), TOP = lp(WF, "1000002", "Women's Asymmetrical Blouse"), AVIATOR = lp(WF, "1000003", "Men's Sherpa Aviator Coat")

test("a clearly too high price gets one message with the link; the exact text", async () => {
  start([COAT, TOP], { 1000001: 78.1, 1000002: 14 })
  const r = await run()
  assert.deepEqual(r.errors, [])
  assert.equal(cases().length, 1) // the blouse is a normal price for what it costs there
  assert.equal(slackText(cases()[0], render(cases()[0])), [
    "*CHEAPER ON 1688* · Men's Longline Puffer Coat – Hooded (Walsh & Farley)",
    "Quotation: $78.10",
    "Same product on 1688: ¥80 https://detail.1688.com/offer/814409058799.html",
    "Can you buy it there and send us a new price?",
    "Product link: https://walshfarley.com/products/p1000001",
    "Product ID: 1000001",
    "Status: waiting for USAdrop",
    "<@U0BHKJW287N> <@U0B8786K4L8> _Answer in this thread._",
  ].join("\n"))
  assert.doesNotMatch(JSON.stringify(cases()), /shipgoods|estimate/i)
})

test("the same run again changes nothing", async () => {
  start([COAT], { 1000001: 78.1 })
  await run(); const first = structuredClone(cases())
  await run()
  assert.deepEqual(cases(), first)
})

test("at most 3 new a day, the biggest difference first; the next ones on the next working day", async () => {
  const more = [["1000005", "Men's Knit Cardigan", 40], ["1000006", "Women's Corset Dress", 60], ["1000007", "Men's Penny Loafers", 90]].map(([i, t, u]) => [lp(WF, i, t), u])
  start([COAT, ...more.map((m) => m[0])], { 1000001: 78.1, ...Object.fromEntries(more.map(([p, u]) => [p.id, u])) })
  await run()
  assert.deepEqual(cases().map((c) => c.product).sort(), ["Men's Longline Puffer Coat – Hooded", "Men's Penny Loafers", "Women's Corset Dress"].sort())
  await run()
  assert.equal(cases().length, 3)
  at("2026-12-29T09:45:00Z"); await run()
  assert.equal(cases().length, 4)
})

test("nothing new at the weekend or at night in China", async () => {
  for (const t of ["2026-12-26T09:45:00Z", "2026-12-27T09:45:00Z", "2026-12-28T17:45:00Z"]) {
    start([COAT], { 1000001: 78.1 }); at(t); await run()
    assert.equal(cases().length, 0, t)
  }
})

test("no exact match, an old one, no yuan rate or a country without prices = no message", async () => {
  start([lp(WF, "1000004", "Men's Wool Coat"), lp(HD, "2000001", "Women's Puffer Coat")], { 1000004: 90, 2000001: 90 })
  await run(); assert.equal(cases().length, 0)
  start([COAT], { 1000001: 78.1 }); at("2027-01-11T09:45:00Z"); await run()
  assert.equal(cases().length, 0)
  assert.deepEqual(db.tables.sync_status.find((r) => r.key === "links-1688-queue").result.list.map((x) => x.key), [`${WF}|1000001`]) // looked up again first
  start([COAT], { 1000001: 78.1 }); world.cny = null
  const r = await run()
  assert.equal(cases().length, 0)
  assert.match(r.errors.join(), /no yuan rate/)
})

test("OLD SUPPLIER QUOTED LESS: a new one has the link in it, one that is in Slack gets it once in its thread", async () => {
  start([AVIATOR], { 1000003: 55 }); world.old[AVIATOR.url] = 48
  at("2026-12-27T09:45:00Z"); await run() // Sunday: the message as it always was
  assert.equal(cases().length, 1)
  assert.doesNotMatch(render(cases()[0]), /1688|Product link/)
  Object.assign(cases()[0], { ts: "1.1", channel: "C1" })
  at("2026-12-28T09:45:00Z"); await run()
  assert.deepEqual(render(cases()[0]).split("\n").slice(0, 6), [
    "*OLD SUPPLIER QUOTED LESS* · Men's Sherpa Aviator Coat (Walsh & Farley)", "Quotation: $55.00", "Our old supplier quoted: $48.00", "Can you do: $48.00 or less",
    "Same product on 1688: ¥85 https://detail.1688.com/offer/658134303388.html", "Product link: https://walshfarley.com/products/p1000003",
  ])
  const line = "Same product on 1688: ¥85 https://detail.1688.com/offer/658134303388.html\nCan you buy it there and send us a new price?"
  assert.deepEqual(cases()[0].data.outbox, [line])
  await run(); at("2026-12-29T09:45:00Z"); await run()
  assert.deepEqual(cases()[0].data.outbox, [line])
  assert.equal(cases().length, 1)
})

test("a HIGH COST product that was never posted becomes the 1688 message; the held one never posts by itself", async () => {
  start([COAT], { 1000001: 78.1 }); world.sold = [{ store: WF, title: COAT.title, qty: 3 }]
  at("2026-12-27T09:45:00Z"); await run()
  assert.equal(cases()[0].fields.find((f) => f.k === "Mode").v, "high")
  at("2026-12-28T09:45:00Z"); await run()
  assert.equal(cases().length, 1)
  assert.match(render(cases()[0]), /^\*CHEAPER ON 1688\*/)
  assert.doesNotMatch(render(cases()[0]), /COGS|Price:|Can you do/)
})

test("closes when the price is normal or the product is gone, never on a store or list that couldn't be read", async () => {
  start([COAT], { 1000001: 78.1 }); await run()
  world.readError[WF] = "HTTP 503"; world.live[WF] = []; await run()
  assert.equal(cases()[0].closed_at, null)
  world.readError = {}; world.live[WF] = [COAT]; world.cny = null; await run()
  assert.equal(cases()[0].closed_at, null)
  world.cny = 6.6791; setPrice("1000001", 45); await run()
  assert.equal(cases()[0].data.note, "price is in line with 1688 now")
  setPrice("1000001", 78.1); await run()
  assert.ok(cases()[0].closed_at) // asked once: quiet for 30 days
  at("2027-01-28T09:45:00Z"); db.tables.sync_status.push({ key: "links-1688", result: { found: { [`${WF}|1000001`]: { type: "coat", cny: 80, mid: 80, n: 1, offer: "814409058799", on: "2027-01-27T09:00:00.000Z" } } } })
  await run()
  assert.equal(cases()[0].closed_at, null)
  start([COAT], { 1000001: 78.1 }); await run(); world.live[WF] = [TOP]; await run()
  assert.equal(cases()[0].data.note, "not for sale any more")
})

test("an older match doesn't close an open message", async () => {
  start([COAT], { 1000001: 78.1 }); await run()
  at("2027-01-11T09:45:00Z"); await run()
  assert.equal(cases()[0].closed_at, null)
})

test("a product with an open price request gets no second message", async () => {
  start([COAT], { 1000001: 78.1 }, { slack_cases: [{ id: 9001, kind: "price", key: `${WF}|${COAT.title}`, store: WF, supplier: "usadrop", title: "x", status: "waiting_supplier", closed_at: null, fields: [], data: {}, history: [] }] })
  await run()
  assert.equal(cases().length, 1)
  assert.match(await linkIfTooHigh(WF, "1000001", 78.1), /^¥80 https:\/\/detail\.1688\.com\/offer\/814409058799\.html$/)
  assert.equal(await linkIfTooHigh(WF, "1000001", 45), null)
  assert.equal(await linkIfTooHigh(WF, "1000004", 90), null)
})

test("answers: a price waits for Keano, can't = Keano decides, anything else is read first", async () => {
  start([COAT], { 1000001: 78.1 }); await run()
  const say = (raw) => applyReplyTo(cases()[0], { raw }, true)
  assert.deepEqual([say("can do 45.5").status, say("can do 45.5").data.offer.next], ["waiting_keano", "45.5"])
  assert.equal(say("sorry we can't, quality is bad").status, "waiting_keano")
  for (const t of ["the 1688 price is without shipping", "¥80 is only the item", "ok will check", "it is 45 or 48", "https://detail.1688.com/offer/814409058799.html", "in 2 days", "no problem, let me ask"]) assert.equal(say(t), null, t)
  start([AVIATOR], { 1000003: 55 }); world.old[AVIATOR.url] = 48; await run()
  assert.equal(say("the 1688 price ¥85 is without shipping"), null) // no "thanks, put it in your dashboard"
  assert.match(say("48").line, /dashboard/)
})

test("a new product is looked up once: same product by Claude, looked at twice, saved", async () => {
  const NEW = lp(WF, "1000099", "Women's Wool Coat – Belted")
  start([NEW], { 1000099: 90 }); await run()
  assert.equal(cases().length, 0)
  alpha.offers = [{ id: "11", cny: 100 }, { id: "22", cny: 20 }, { id: "33", cny: 90 }]
  claude.answers = [[1, 2, 3], [], [1]] // 33 is the lowest normal price, falls off on the second look; then 11
  assert.deepEqual(await findNextLink(), { searched: NEW.title, match: true, waiting: 0 })
  const f = (await loadLinks()).get(`${WF}|1000099`)
  assert.deepEqual([f.type, f.offer, f.cny], ["coat", "11", 100])
  const sent = JSON.stringify(alpha.calls)
  assert.doesNotMatch(sent.replace(/https:\/\/cdn\.shopify\.com\/\S+?"/g, ""), /walsh|farley|1000099|keano/i) // only the photo goes there
  assert.deepEqual(await findNextLink(), { waiting: 0 })
  await run()
  assert.equal(cases().length, 1)
})

test("no match and failures: nothing guessed, tried again later, an error only after three in a row", async () => {
  const P = ["1000091", "1000092", "1000093", "1000094"].map((i) => lp(WF, i, `Women's Wool Coat ${i}`))
  start(P, Object.fromEntries(P.map((p) => [p.id, 90]))); await run()
  alpha.offers = [{ id: "11", cny: 100 }]; claude.answers = [[]]
  assert.equal((await findNextLink()).match, false)
  assert.ok((await loadLinks()).get(`${WF}|1000091`).none)
  alpha.fail = "/alpha/imageSearch"
  const a = await findNextLink(), b = await findNextLink(), c = await findNextLink()
  assert.deepEqual([!!a.failed, !!a.error, !!b.error, !!c.error], [true, false, false, true])
  assert.match(c.error, /AlphaShop answered 503/)
  assert.deepEqual(await findNextLink(), { waiting: 0 })
  assert.equal((await loadLinks()).has(`${WF}|1000092`), false)
  alpha.fail = null; at("2026-12-28T16:00:00Z"); claude.answers = [[1], [1]]
  assert.equal((await findNextLink()).match, true)
  claude.stop = "refusal"
  assert.match((await findNextLink()).failed, /no answer/)
})

test("the small rules", () => {
  assert.equal(normalCost({ type: null, cny: 1, mid: 1, n: 1, offer: "1", on: "" }, "UK", 7), null)
  assert.equal(normalCost({ type: "coat", cny: 1, mid: 70, n: 1, offer: "1", on: "" }, "US", 7).toFixed(2), "34.31")
  assert.equal(pick([]), null)
  assert.equal(pick([{ id: "a", cny: 5 }, { id: "b", cny: 40 }, { id: "c", cny: 50 }]).best.id, "b")
  assert.deepEqual(["Men's Oxford Shirt – Button Down", "Women's Dress Shoes – Block Heel", "Men's Quilted Gilet", "Women's Knit Dress", "Leather Belt"].map(kindOf), ["top", "shoes", "jacket", "dress", null])
  assert.deepEqual([priceSaid("$21,50"), priceSaid("new price: 21.5 usd"), priceSaid("moq 100 pcs, 21"), priceSaid("we can buy it on 1688, new price 45"), priceSaid("ok")], [21.5, 21.5, 21, 45, null])
  const c = (key, over, asked = false, quiet = false) => ({ key, over, asked, quiet })
  assert.deepEqual([...toAskNow([c("a", 1), c("b", 5), c("c", 9, true), c("d", 8, false, true), c("e", 3)], 1, true)].sort(), ["b", "c", "e"])
  assert.deepEqual([...toAskNow([c("a", 1), c("c", 9, true)], 0, false)], ["c"])
  assert.deepEqual(costLines([{ k: "Mode", v: "shipgoods" }, { k: "Link", v: "x" }, { k: "Same product on 1688", v: "y" }]).map((f) => f.k), ["Mode", "Same product on 1688", "Link"])
})
