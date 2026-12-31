// Insights counts refunds like Product Performance: Shopify's own, on the day of the order (owner, 31 Dec 2026: "it should
// be the exact same as what is in adgain"). The real server step and the real page with made-up orders. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { app, load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

stub("next/cache", ["unstable_cache", "revalidateTag"])
stub("@/lib/store-sales-server", ["storeOrders"])
stub("@/lib/shopify-sessions", ["getShopifyToken"])
stub("@/lib/windsor", ["fetchGoogleVariantRows"])
stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/live", ["useLiveReload", "fireLive", "isChangeRequest"])
const WF = "Walsh & Farley"
Object.assign(app, { unstable_cache: (f) => f, getShopifyToken: async () => "fake", fetchGoogleVariantRows: async () => [], useLiveReload: () => null, fireLive() {}, isChangeRequest: () => false })
globalThis.setInterval = () => 0
const { mergeOrders } = await load("src/lib/store-sales.ts")
const line = (id, title, product_id, price) => ({ id, title, product_id, variant_id: product_id ? product_id * 10 : null, variant_title: "M", quantity: 1, price: String(price) })
const back = (id, amount, lines) => ({ id, refund_line_items: lines.map(([line_item_id, subtotal]) => ({ line_item_id, quantity: 1, subtotal, total_tax: 0 })), transactions: [{ kind: "refund", status: "success", amount: String(amount), currency: "EUR" }] })
const order = (id, day, line_items, refunds = []) => ({ id, created_at: `${day}T10:00:00Z`, cancelled_at: null, currency: "EUR", total_price: "500.00", line_items, refunds })
const copy = mergeOrders(null, [
  order(1, "2026-12-05", [line(11, "Coat", 5, 50), line(12, "Scarf", 7, 25)], [back(1, 15, [])]), // money only: over both
  order(2, "2026-12-06", [line(21, "Coat", 5, 50)], [back(2, 50, [[21, 50]])]),
  order(3, "2026-11-20", [line(31, "Coat", 5, 50)], [back(3, 50, [[31, 50]])]), // an order from before the period
  order(4, "2026-12-07", [line(41, "Gone Hat", null, 20)], [back(4, 20, [[41, 20]])]), // no product id any more
], { from: "2026-08-01", synced: "2026-12-31T12:00:00Z" })
const { storeInsights } = await load("src/lib/insights-server.ts")

test("refunds per product come from the order copy, on the day of the order; a copy without them says so", async () => {
  app.storeOrders = async () => copy
  const r = await storeInsights(WF, "2026-12-01", "2026-12-31")
  assert.deepEqual([r.refunds, r.errors], [{ 5: 60, 7: 5, "t:Gone Hat": 20 }, []])
  app.storeOrders = async () => ({ ...copy, paid: false })
  const old = await storeInsights(WF, "2026-12-01", "2026-12-31")
  assert.deepEqual([old.refunds, old.errors], [null, ["Refunds from Shopify come with the next hourly Shopify read"]])
})

globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { search: "", hash: "" }, matchMedia: () => ({ matches: false }) }
globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" }
const sold = (product_name, id, o = {}) => ({ store: WF, product_name, product_ids: id ? [id] : [], units_sold: 2, sales_revenue: 100, ad_spend: 20, ad_clicks: 30, roas: 5, be_roas: 1.9, ...o })
const shown = async (refunds) => {
  globalThis.fetch = async (url) => Response.json(String(url).startsWith("/api/insights")
    ? { sizes: true, variants: [], errors: [], refunds }
    : { products: [sold("Coat", "5", { refunds: 999 }), sold("Scarf", "7"), sold("Gone Hat", null)], stores: [{ store: WF, spend_threshold: 30 }] })
  const { default: Page } = await load("src/app/insights/page.tsx")
  const page = open(Page)
  await page.settle()
  return textOf(page.all((p) => Array.isArray(p.stats))[0].stats.filter((s) => s.label === "Refunds").map((s) => `${s.value} ${s.sub || ""}`)).trim()
}

test("the page shows those refunds, not the refund log's; not read is never 0", async () => {
  assert.equal(await shown({ 5: 60, 7: 5, "t:Gone Hat": 20 }), "\u20ac85")
  assert.equal(await shown(null), "\u2014 Not read from Shopify")
})
