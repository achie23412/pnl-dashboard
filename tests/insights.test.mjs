// Insights (our own Adgain Insights, owner 21 Dec 2026): Google per size / colour next to Shopify's sales of that size,
// and the Drafting SOP's size check (€30+ spend, ROAS under 0.7 since live).
import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeOrders, variantSalesOf, salesOf } from "../src/lib/store-sales.ts"
import { joinVariants, variantFromGoogleTitle, sizeOut } from "../src/lib/insights.ts"

const FROM = "2026-08-01"
const line = (title, product_id, variant_id, variant_title, quantity, price) => ({ title, product_id, variant_id, variant_title, quantity, price })
const order = (id, created_at, line_items, cancelled_at = null) => ({ id, created_at, cancelled_at, line_items })

test("sales per size come from the same saved copy, cancelled orders left out", () => {
  const copy = mergeOrders(null, [
    order(1, "2026-12-01T10:00:00Z", [line("Coat", 5, 51, "M / Black", 1, "49.95"), line("Coat", 5, 52, "L / Black", 2, "49.95")]),
    order(2, "2026-12-02T10:00:00Z", [line("Coat", 5, 51, "M / Black", 1, "44.95")]),
    order(3, "2026-12-02T11:00:00Z", [line("Coat", 5, 52, "L / Black", 5, "49.95")], "2026-12-02T12:00:00Z"),
  ], { from: FROM, synced: "2026-12-03T00:00:00Z" })
  const v = variantSalesOf(copy, "2026-12-01", "2026-12-02")
  assert.deepEqual(v.get("51"), { qty: 2, revenue: 94.9, productId: "5", title: "Coat", variant: "M / Black" })
  assert.deepEqual(v.get("52"), { qty: 2, revenue: 99.9, productId: "5", title: "Coat", variant: "L / Black" })
  // the product totals are what they were before sizes were kept
  assert.equal(salesOf(copy, "2026-12-01", "2026-12-02").get("Coat").qty, 4)
})

test("a copy made before sizes were kept gives no sizes until its next full read (never half the sizes)", () => {
  const old = { v: 1, from: FROM, synced: "2026-12-01T00:00:00Z", full: "2026-12-01T00:00:00Z", products: [["Coat", "5"]], orders: [[1, "2026-11-30", [[0, 1, 49.95]]]] }
  const next = mergeOrders(old, [order(2, "2026-12-01T10:00:00Z", [line("Coat", 5, 51, "M", 1, "49.95")])], { from: FROM, synced: "2026-12-02T00:00:00Z" })
  assert.equal(variantSalesOf(next, FROM, "2026-12-02"), null)
  const full = mergeOrders(null, [order(1, "2026-11-30T10:00:00Z", [line("Coat", 5, 51, "M", 1, "49.95")]), order(2, "2026-12-01T10:00:00Z", [line("Coat", 5, 51, "M", 1, "49.95")])], { from: FROM, synced: "2026-12-02T00:00:00Z" })
  assert.equal(variantSalesOf(full, FROM, "2026-12-02").get("51").qty, 2)
})

test("Google's title gives the size when Shopify has no sale of it", () => {
  assert.equal(variantFromGoogleTitle("Men's Coat / M / Black", "Men's Coat"), "M / Black")
  assert.equal(variantFromGoogleTitle("Men's Coat / XL", ""), "XL")
})

test("Google and Shopify join per size; spend in the store's currency, the SOP's €30 in EUR", () => {
  const google = [
    { productId: "5", variantId: "51", title: "Coat / M", spend: 40, clicks: 80, conversions: 1, conversionValue: 49.95 },
    { productId: "5", variantId: "53", title: "Coat / S", spend: 12, clicks: 20, conversions: 0, conversionValue: 0 },
  ]
  const shop = new Map([["51", { qty: 1, revenue: 25, productId: "5", title: "Coat", variant: "M" }], ["52", { qty: 2, revenue: 99.9, productId: "5", title: "Coat", variant: "L" }]])
  const rows = joinVariants(google, shop, 1.1)
  const m = rows.find((r) => r.variant_id === "51")
  assert.equal(m.spend, 44)
  assert.equal(m.spend_eur, 40)
  assert.equal(m.roas, 0.57)
  assert.equal(m.google_roas, 1.25)
  assert.equal(sizeOut(m), true) // €40 spend, ROAS 0.57
  assert.equal(rows.find((r) => r.variant_id === "53").units, 0) // spend, no sale
  assert.equal(sizeOut(rows.find((r) => r.variant_id === "53")), false) // under €30
  assert.equal(rows.find((r) => r.variant_id === "52").spend, 0) // a sale without ad spend still shows
  // Shopify sizes not read yet: no units, sales or ROAS, and never a size check
  const none = joinVariants(google, null, 1)
  assert.equal(none[0].units, null)
  assert.equal(none[0].roas, null)
  assert.equal(sizeOut(none[0]), false)
})

test("Product Actions gets one 'Take size offline' per product, exactly those variants, applied only on Approve", async () => {
  const { sizeOutAlerts, actionOf } = await import("../src/lib/product-alerts.ts")
  const [a] = sizeOutAlerts([{ store: "Walsh & Farley", product_id: "5", title: "Coat", from: FROM, spend_min_eur: 30, roas_under: 0.7, all: false,
    variants: [{ id: "51", title: "M / Black", spend_eur: 40, roas: 0.57 }, { id: "53", title: "S / Black", spend_eur: 31, roas: 0 }] }])
  assert.equal(actionOf(a), "size_out")
  assert.equal(a.label, "Take 2 sizes offline")
  assert.deepEqual(a.apply.stock.variant_ids, ["51", "53"])
  assert.equal(a.apply.kind, "stock_offline")
  assert.equal(a.numbers.spend30, 71)
})
