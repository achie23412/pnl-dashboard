// Supplier cases: what closes a "cost too high" case, what is asked back, and when "Agreed" is posted. Real files; Slack,
// Shopify and the database are fake, nothing is posted. (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const WF = "Walsh & Farley", LUME = "LUMEGLASSES"
const TITLE = "Oversized Double Breasted Wool Coat"
const slack = { open: [], patched: [] }
fake("@/lib/slack-cases", {
  openCases: async () => slack.open.filter((c) => !slack.patched.some((p) => p.key === c.key)), getCase: async () => null, openCase: async () => null,
  patchCase: async (c, p) => { slack.patched.push({ key: c.key, ...p }) }, syncToSlack: async () => null, withProductId: (x) => x, tagSupplier: () => "", SUPPLIER_NAME: { usadrop: "USAdrop", shipgoods: "ShipGoods" },
})
fake("@/lib/coach-report", { postText: async () => { throw new Error("no Slack in tests") }, slackPaused: async () => true })
fake("@/lib/slack-channels", { channelId: async () => null, channelName: () => "" })
const units = { failed: [], errors: [], products: [] }
fake("@/lib/usadrop-cogs", { usadropProductUnits: async () => units, fetchUsadropQuotes: async () => new Map(), usadropQuoteForHandle: () => null })
const live = { products: [], error: null }
fake("@/lib/product-quotes", {
  LIVE_STORES: { [WF]: "walsh.test" }, fetchLiveProducts: async () => live, usdRates: async () => ({ EUR: 0.9, GBP: 0.8, AUD: 1.5 }), loadQuotes: async () => [], saveQuoteChanges: async () => null, quoteBase: (x) => x,
})
fake("@/lib/usadrop-quote-sheet", { addToQuoteSheet: async () => ({}), importSheetQuotes: async () => ({ quoted: [], no_stock: [], problems: [], live: [], cogs: 0 }), QUOTE_SHEET_URL: "", STORE_COUNTRY: {} })
fake("@/lib/deleted-quotes", { dropDeletedQuotes: async () => ({ removed: [], hidden: 0, sheet: { removed: 0, moved: 0, answered: [] } }) })
fake("@/lib/live-quote-rows", { liveQuoteRows: async () => [], soldNeedingQuote: async () => [] })
fake("@/lib/shipgoods-old-quotes", { oldQuoteFor: () => null, oldTotalUsd: () => null, oldQuoteText: () => "" })
fake("@/lib/pnl-refresh", { kickPnl: async () => null })
fake("@/lib/shipgoods", { fetchOrderCostItems: async () => [], mapStoreName: (s) => s, fetchOrders: async () => [], fetchProducts: async () => [] })
fake("@/lib/shipgoods-store", { readStoredShipgoods: async () => [] })
const info = { url: null }
fake("@/lib/qc-trigger", { productInfo: async () => info, NOT_A_PRODUCT: /shipping protection/i })
let supplierData = () => Response.json({ products: [], invoices: [] })
globalThis.fetch = async (u) => (String(u).endsWith("/api/supplier-data") ? supplierData() : Response.json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } }))
const { syncCostCases } = await import("../src/lib/case-costs.ts")
const { findAboveAgreed, saveAgreed } = await import("../src/lib/usadrop-agreed.ts")
const { syncPriceSlack } = await import("../src/lib/price-slack.ts")
const { clearUsadropSwitchCache } = await import("../src/lib/usadrop-switch.ts")
const { clearUsadropPrices } = await import("../src/lib/usadrop-prices.ts")

const base = (tables = {}) => {
  clearUsadropSwitchCache(); clearUsadropPrices()
  slack.open = []; slack.patched = []
  return fakeDb({ store_settings: [{ store: WF, usadrop_from_order: "#1133", usadrop_from_date: "2026-12-01" }], usadrop_prices: [], usadrop_invoice_orders: [], sync_status: [], ...tables })
}
const costCase = (store, supplier) => ({ key: `${store}|${TITLE}`, kind: "cost", store, supplier, status: "waiting_supplier", fields: [{ k: "Mode", v: "high" }], data: {} })

test("a cost case stays open when its store couldn't be read, and closes after a good read", async () => {
  const run = async () => { slack.patched = []; await syncCostCases("http://x", {}); return slack.patched.map((p) => p.key) }
  base()
  slack.open = [costCase(WF, "usadrop"), costCase(LUME, "shipgoods")]
  Object.assign(units, { failed: [WF], errors: [`${WF}: HTTP 429`], products: [] })
  supplierData = () => Response.json({ error: "ShipGoods 429" }, { status: 500 })
  assert.deepEqual(await run(), []) // both were closed as "cost share now 32% or less"
  supplierData = () => Response.json({ products: [], stale: true })
  assert.deepEqual(await run(), [])
  Object.assign(units, { failed: [], errors: [], products: [{ store: WF, title: TITLE, qty: 3 }] })
  live.error = "Walsh & Farley: products.json HTTP 503"
  assert.deepEqual(await run(), [])
  live.error = null
  supplierData = () => Response.json({ products: [] })
  assert.deepEqual((await run()).sort(), [`${LUME}|${TITLE}`, `${WF}|${TITLE}`])
})

test("a lower agreed price never asks money back for invoices or quotes from before it", async () => {
  const inv = (order_key, paid_date, unit_usd) => ({ store: WF, order_key, order_name: `#${order_key}`, order_date: "2026-12-09", paid_date, billed_usd: unit_usd, uploaded_at: paid_date, file: "x", lines: [{ title: TITLE, qty: 1, unit_usd }] })
  base({
    sync_status: [{ key: "usadrop-agreed-prices", ran_at: "x", result: { prices: [{ store: WF, handle: "coat", title: TITLE, price_usd: 15, added_at: "2026-12-22T09:00:00.000Z" }] } }],
    usadrop_invoice_orders: [inv("1150", "2026-12-10", 18), inv("1160", "2026-12-23", 18)],
    usadrop_prices: [{ store: WF, product_id: "11", title: TITLE, price_usd: 18, updated_at: "2026-12-10T08:00:00.000Z", updated_by: "usadrop-quote" }],
  })
  assert.deepEqual((await findAboveAgreed()).map((f) => [f.kind, f.order]), [["billed", "#1160"]]) // also had #1150 and the old quote
})

test("saving the same agreed price again keeps the day it was agreed; a new price starts today", async () => {
  const db = base()
  await saveAgreed([{ store: WF, handle: "coat", title: TITLE, price_usd: 15 }])
  const row = db.tables.sync_status.find((r) => r.key === "usadrop-agreed-prices")
  row.result.prices[0].added_at = "2026-12-01T00:00:00.000Z"
  await saveAgreed([{ store: WF, handle: "coat", title: TITLE, price_usd: 15 }])
  assert.equal(row.result.prices[0].added_at, "2026-12-01T00:00:00.000Z")
  await saveAgreed([{ store: WF, handle: "coat", title: TITLE, price_usd: 14 }])
  assert.notEqual(row.result.prices[0].added_at, "2026-12-01T00:00:00.000Z")
})

test("'Agreed' is only posted once the agreed price is really saved", async () => {
  const db = base({ cs_product_flags: [{ store: WF, product_title: TITLE, kind: "price", status: "agreed", note: null, data: { agreed_price: 15 } }], slack_cases: [] })
  slack.open = [{ key: `${WF}|${TITLE}`, kind: "price", store: WF, supplier: "usadrop", product: TITLE, status: "waiting_keano", closed_at: null, fields: [], data: { product_id: "11" } }]
  const saved = () => db.tables.sync_status.find((r) => r.key === "usadrop-agreed-prices")?.result.prices || []
  info.url = null // no product link known
  let r = await syncPriceSlack()
  assert.deepEqual([slack.patched.length, saved().length], [0, 0]) // was closed with "Agreed: $15.00" and no price saved
  assert.match(r.error, /\$15\.00 isn't saved/)
  info.url = "https://walshfarley.com/products/wool-coat"
  db.fail = (t, a) => (t === "sync_status" && a === "upsert" ? "timeout" : null)
  r = await syncPriceSlack()
  assert.equal(slack.patched.length, 0)
  db.fail = () => null
  r = await syncPriceSlack()
  assert.deepEqual([r.error, r.agreed, slack.patched[0].status, saved()[0].handle, saved()[0].price_usd], [undefined, 1, "resolved", "wool-coat", 15])
})
