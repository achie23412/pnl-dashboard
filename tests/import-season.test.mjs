// Quick import (Product Importer) checks the season before anything goes to Shopify (owner, 30 Dec 2026). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/shopify-import", ["importToShopify", "handleFromUrl", "productIdFromAdminUrl", "applyPriceRule"])
stub("@/lib/product-quotes", ["loadQuotes", "quoteKey", "usdRates", "priceFromQuote", "sourceCurrency"])
stub("@/lib/source-sizes", ["sourceSizePlan"])
stub("@/lib/variant-images", ["fetchSourceJson", "linkVariantImages"])
stub("@/lib/size-chart", ["addSizeChart"])
stub("@/lib/listing-workflow", ["addToCollections"])
const route = await load("src/app/api/import-jobs/route.ts")

test("out of season: nothing imported and the job stays queued; Import anyway imports it", async () => {
  const db = fakeDb({ import_jobs: ["Women's Maxi Skirt", "Women's Wool Coat"].map((t, i) => ({ id: i + 1, store: "Carter & Collins", source_url: `https://a.com/products/${t.length}`, status: "queued", attempts: 0, updated_at: "2026-12-30T10:00:00Z" })), opportunities: [] })
  let made = 0
  Object.assign(app, {
    getServiceClient: () => db, handleFromUrl: () => "h", loadQuotes: async () => [], quoteKey: () => "k", sourceCurrency: async () => "EUR", applyPriceRule: (p) => p, usdRates: async () => ({ all: { EUR: 1, GBP: 0.85, USD: 1.1 } }),
    sourceSizePlan: async () => null, importToShopify: async () => { made++; return { productId: "9", adminUrl: "u", existed: true } },
  })
  globalThis.fetch = async () => Response.json({ kinds: [{ terms: ["maxi skirt"], size: 5, status: "off_season", growth: -0.35, next: 0.7 }], categories: [] })
  const go = async (title, o = {}) => {
    const r = new Request("https://dash.test/api/import-jobs", { method: "POST", body: JSON.stringify({ action: "run", source_url: `https://a.com/products/${title.length}`, store: "Carter & Collins", product: { handle: "h", title, variants: [{ price: "40" }], options: [] }, ...o }) })
    r.nextUrl = new URL(r.url)
    const x = await route.POST(r)
    return [x.status, await x.json()]
  }
  const [status, j] = await go("Women's Maxi Skirt")
  assert.deepEqual([status, j.season_hold, made, db.tables.import_jobs[0].status], [409, true, 0, "queued"])
  await go("Women's Maxi Skirt", { season_ok: true })
  assert.deepEqual([made, db.tables.import_jobs[0].status], [1, "imported"])
  await go("Women's Wool Coat")
  assert.equal(made, 2)
  db.tables.import_jobs[1].status = "queued"
  globalThis.fetch = async () => { throw new Error("timeout") } // season not read = not imported
  assert.equal((await go("Women's Wool Coat"))[1].season_unread, true)
  assert.deepEqual([made, db.tables.import_jobs[1].status], [2, "queued"])
})
