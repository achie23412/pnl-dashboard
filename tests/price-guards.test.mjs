// Price suggestions with a fake catalog and database: no advice, and nothing saved, on a half-read answer. The checks before
// a price reaches Shopify are in apply-items.test.mjs, the catalog itself in product-catalog.test.mjs. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"
import { CATALOG_PARTS, catalogNotComplete, noGoogleAdvice } from "../src/lib/catalog-save.ts"

const db = fakeDb()
const kept = new Map()
fake("next/cache", { unstable_cache: (fn, key) => async (...a) => { const k = JSON.stringify([key, a]); if (!kept.has(k)) kept.set(k, structuredClone(await fn(...a))); return structuredClone(kept.get(k)) }, revalidateTag: () => {}, revalidatePath: () => {} })
const { GET } = await import("../src/app/api/price-suggestions/route.ts")
const { clearUsadropPrices } = await import("../src/lib/usadrop-prices.ts")

// EXTRA PLATFORM-3 / MONEY-6 / COGS-1: advice made while Google's ad spend, the media buyer fee or the USAdrop start orders
// weren't read is not shown and not saved. Both routes use the same words from lib/catalog-save, and the real answer of
// price suggestions is checked with a catalog that has them.
test("no Google price advice, and nothing saved, without Google's ad spend, the fee or the USAdrop start orders", async () => {
  for (const part of ["spend", "fees", "usadrop"]) {
    assert.equal(noGoogleAdvice({ errors: [`${CATALOG_PARTS[part]}: HTTP 500`] }), true, part)
    assert.equal(catalogNotComplete({ errors: [`${CATALOG_PARTS[part]}: HTTP 500`] }), true, part)
  }
  assert.equal(noGoogleAdvice({ errors: ["ShipGoods: timeout"] }), false)
  assert.equal(noGoogleAdvice({}), false)

  // COGS $30 on £59.95 is about 39%: a raise
  const product = { product_name: "Men's Wool Coat", store: "Carter & Collins", cogs_usd: 30, cogs_source: "usadrop", retail_price: "59.95", cog_pct: "", category: "", units_sold: 4, sales_revenue: 191.84, list_revenue: 239.8, ad_spend: 40, roas: 4.8, be_roas: 1.6, product_ids: ["11"] }
  const stores = ["Carter & Collins"].map((store) => ({ store, revenue: 191.84, ad_spend: 40, roas: 4.8, be_roas: 1.6 }))
  let errors = [], reads = 0
  globalThis.fetch = async (u) => {
    const url = String(u)
    if (url.includes("frankfurter")) return Response.json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } })
    if (url.includes("/api/product-catalog")) { reads++; return Response.json({ products: [product], stores, period: {}, incomplete_sales: [], errors }) }
    return new Response("{}", { status: 500 })
  }
  const ask = async () => (await GET({ nextUrl: new URL("http://dash.test/api/price-suggestions"), cookies: { get: () => undefined } })).json()
  for (const part of [CATALOG_PARTS.spend, CATALOG_PARTS.fees, CATALOG_PARTS.usadrop]) {
    errors = [`${part}: HTTP 500`]
    const before = reads
    const half = await ask()
    assert.deepEqual([half.suggestions, half.duplicates], [[], []], part)
    assert.ok(half.not_ready.includes("Carter & Collins") && half.not_ready.includes("Walsh & Farley"), part)
    await ask()
    assert.equal(reads - before, 2, `${part}: not saved, so the next load reads the catalog again`)
  }
  // Another part missing (our own products): shown, but not kept for 30 minutes either (PLATFORM-10)
  errors = [`${CATALOG_PARTS.own}: HTTP 500`]
  const before = reads
  await ask(); await ask()
  assert.equal(reads - before, 2)
  // The catalog is complete, but the USAdrop prices can't be read here: a quoted product would look unquoted
  errors = []
  clearUsadropPrices()
  db.fail = (table) => (table === "usadrop_prices" ? "timeout" : null)
  const unquoted = await ask()
  assert.deepEqual([unquoted.suggestions, unquoted.not_ready.includes("Carter & Collins")], [[], true])
  db.fail = () => null
  const full = await ask()
  assert.equal(full.suggestions[0]?.store, "Carter & Collins")
  assert.equal(full.suggestions[0].current_price, 59.95) // before the 20% discount, not 47.96 (ACTIONS-11)
  assert.deepEqual(full.not_ready, [])
  const saved = reads
  await ask()
  assert.equal(reads, saved, "a complete answer is saved")
  // "No price changed this week" is never what a failed read looks like (ACTIONS-2)
  for (const table of ["price_changes", "price_ladders", "feed_changes"]) {
    db.fail = (t) => (t === table ? "timeout" : null)
    const r = await ask()
    assert.match(r.error || "", /could not be read .*timeout.*no price advice now/, table)
    assert.equal(r.suggestions, undefined, table)
  }
  db.fail = () => null
})

// ACTIONS-7: the average price it sold at is behind a raise that is live already
test("a bestseller copy is offered on today's live price, not on the price it sold at", async () => {
  process.env.SHOPIFY_TOKEN_CARTER_COLLINS = "x"
  const product = { product_name: "Women's Boots", store: "Carter & Collins", cogs_usd: 30, cogs_source: "usadrop", retail_price: "", cog_pct: "", category: "", units_sold: 6, sales_revenue: 359.7, ad_spend: 40, roas: 4.8, be_roas: 1.6, product_ids: ["12"] }
  let live
  globalThis.fetch = async (u) => {
    const url = String(u)
    if (url.includes("frankfurter")) return Response.json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } })
    if (url.includes("/api/product-catalog")) return Response.json({ products: [product], stores: [], period: {}, incomplete_sales: [], errors: [] })
    if (url.includes("/products.json")) return Response.json({ products: url.includes("96bchi-7v") ? [{ id: 12, title: "Women's Boots", variants: [{ price: live, compare_at_price: null }] }] : [] })
    return new Response("{}", { status: 404 })
  }
  const copies = async (price) => { live = price; kept.clear(); return (await (await GET({ nextUrl: new URL("http://dash.test/api/price-suggestions"), cookies: { get: () => undefined } })).json()).duplicates.map((d) => d.current_price) }
  assert.deepEqual(await copies("59.95"), [59.95])
  assert.deepEqual(await copies("79.95"), []) // raised since: a copy would cost about the same
})
