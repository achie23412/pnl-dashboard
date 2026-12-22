// USAdrop's login never gets our prices from Ready for Quotation (src/app/api/quotations/route.ts). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load } from "./helpers/app.mjs"

stub("@/lib/auth-role", ["getRole"])
stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/listing-workflow", ["WORKFLOW_STORES"])
stub("next/cache", ["revalidateTag"])
stub("@/lib/pnl-refresh", ["kickPnl"])
stub("@/lib/product-quotes", ["cleanPrices", "STORE_MARKET", "loadQuotes", "saveQuoteChanges", "quoteBase", "quoteKey", "fetchQuoteSource", "usdRates", "priceFromQuote", "LIVE_STORES", "fetchLiveProducts", "loadLiveAnswers", "saveLiveAnswer", "quoteCogsForListings"])
stub("@/lib/usadrop-prices", ["loadUsadropPrices", "clearUsadropPrices"])
stub("@/lib/our-prices", ["ourPricesNow"])
stub("@/lib/case-run", ["casesNow"])
stub("@/lib/case-costs", ["quotationAlert", "latestUrgent"])
stub("@/lib/usadrop-quote-sheet", ["importSheetQuotes", "applyQuoteAnswers", "checkSheetAccess", "QUOTE_SHEET_URL"])
stub("@/lib/usadrop-api", ["syncUsadropOrders", "lastUsadropOrderSync", "usadropLoginSet"])
stub("@/lib/live-quote-rows", ["liveQuoteRows"])
const { GET } = await load("src/app/api/quotations/route.ts")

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
