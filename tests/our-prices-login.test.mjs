// USAdrop's login never gets our prices from Ready for Quotation (src/app/api/quotations/route.ts). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/auth-role", ["getRole"])
stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/listing-workflow", ["WORKFLOW_STORES"])
stub("next/cache", ["revalidateTag"])
stub("@/lib/pnl-refresh", ["kickPnl"])
stub("@/lib/product-quotes", ["cleanPrices", "STORE_MARKET", "loadQuotes", "saveQuoteChanges", "quoteBase", "quoteKey", "linkKey", "fetchQuoteSource", "usdRates", "priceFromQuote", "LIVE_STORES", "fetchLiveProducts", "loadLiveAnswers", "saveLiveAnswer", "quoteCogsForListings"])
stub("@/lib/usadrop-prices", ["loadUsadropPrices", "clearUsadropPrices"])
stub("@/lib/our-prices", ["ourPricesNow"])
stub("@/lib/case-run", ["casesNow"])
stub("@/lib/case-costs", ["quotationAlert", "latestUrgent"])
stub("@/lib/usadrop-quote-sheet", ["importSheetQuotes", "applyQuoteAnswers", "checkSheetAccess", "cleanQuoteSheet", "QUOTE_SHEET_URL", "STORE_COUNTRY"])
stub("@/lib/deleted-quotes", ["dropDeletedQuotes"])
stub("@/lib/usadrop-api", ["syncUsadropOrders", "lastUsadropOrderSync", "usadropLoginSet"])
stub("@/lib/live-quote-rows", ["liveQuoteRows", "loadSavedLive"])
const { GET, POST } = await load("src/app/api/quotations/route.ts")

const ask = async (role) => {
  let read = 0
  Object.assign(app, { getRole: async () => role, loadQuotes: async () => [{ id: "a" }], ourPricesNow: async () => { read++; return { prices: { a: { price: { min: 94.95, max: 94.95, compare_at: null, status: "live" } } }, errors: [] } } })
  const r = await GET({ nextUrl: new URL("https://app.test/api/quotations?our_prices=1") })
  return { status: r.status, text: await r.text(), read }
}

test("USAdrop's login and nobody logged in: refused, our prices aren't even read", async () => {
  for (const role of ["supplier", null]) {
    const r = await ask(role)
    assert.equal(r.status, 403)
    assert.equal(r.read, 0)
    assert.doesNotMatch(r.text, /94\.95/)
  }
})

test("the owner and the coach get them", async () => {
  for (const role of ["owner", "coach"]) assert.equal(JSON.parse((await ask(role)).text).prices.a.price.min, 94.95)
})

test("a deleted product isn't on the page or in the count, for us and for USAdrop", async () => {
  const q = (id, o = {}) => ({ id, store: "Carter & Collins", source_url: `https://a.com/products/${id}`, title: id, variants: [], added_at: "2026-12-20", status: "waiting", ...o })
  Object.assign(app, { loadQuotes: async () => [q("a"), q("b", { status: "quoted", unit_usd: 9, deleted_at: "2026-12-22T10:00:00Z" })], usdRates: async () => null, priceFromQuote: () => null, usadropLoginSet: () => false, lastUsadropOrderSync: async () => null })
  app.getServiceClient = () => fakeDb({ listing_jobs: [] })
  for (const role of ["owner", "supplier"]) {
    app.getRole = async () => role
    const j = await (await GET({ nextUrl: new URL("https://app.test/api/quotations") })).json()
    assert.deepEqual([j.items.map((i) => i.id), j.waiting], [["a"], 1])
  }
})

test("the bin on Ready for Quotation takes it out of USAdrop's sheet too, not when another store waits for it", async () => {
  const items = [["CC", "a"], ["WF", "a"], ["CC", "b"]].map(([store, p]) => ({ id: `${store}|${p}`, store, source_url: p, status: "waiting" }))
  let left, clean
  Object.assign(app, { getRole: async () => "owner", loadQuotes: async () => items, quoteBase: () => new Map(), quoteKey: (s, u) => `${s}|${u}`, linkKey: (u) => u, saveQuoteChanges: async (_b, l) => { left = l.map((x) => x.id) }, cleanQuoteSheet: async (isDeleted, waiting) => { clean = [isDeleted("CC", "a"), isDeleted("WF", "a"), isDeleted("CC", "b"), waiting("a").length] } })
  const post = (body) => POST({ json: async () => body, nextUrl: new URL("https://app.test/api/quotations") }).then((r) => r.json())
  assert.deepEqual(await post({ action: "remove", id: "CC|a" }), { ok: true })
  assert.deepEqual([left, clean.slice(0, 3)], [["WF|a", "CC|b"], [true, false, false]])
  app.cleanQuoteSheet = async () => { throw new Error("no access") }
  assert.deepEqual(await post({ action: "remove", id: "CC|a" }), { ok: true, sheet_error: "no access" })
})
