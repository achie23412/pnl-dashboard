// Product Performance (our own Adgain Dashboard page, owner 22 Dec 2026): numbers per product over the period and the last
// 7 / 14 / 30 whole days, our break-even ROAS, filters, sorting and the CSV file.
import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeOrders } from "../src/lib/store-sales.ts"
import { breakEvenRoas } from "../src/lib/constants.ts"
import { ranges, buildRows, buildVariants, refundsBy, totals, passes, sorted, toCsv, cleanPreset, readyPresets, roas, roasTone, countryOf, COLS, COL, NO_FILTERS } from "../src/lib/performance.ts"

const R = ranges("2026-11-22", "2026-12-21", "2026-12-22")
const line = (title, product_id, variant_id, quantity, price, off) => ({ title, product_id, variant_id, variant_title: "M", quantity, price: String(price), ...(off ? { discount_allocations: [{ amount: String(off) }] } : {}) })
const order = (id, day, items, cancelled_at = null) => ({ id, created_at: `${day}T10:00:00Z`, cancelled_at, line_items: items })
const g = (productId, variantId, date, spend, clicks, impressions) => ({ productId, variantId, title: "Coat", country: "IE", date, spend, clicks, impressions, conversions: 0 })
const item = (id, title, o = {}) => ({ id, title, handle: `h-${id}`, status: "active", tags: ["m-coat"], type: "", image: null, variants: 3, price: 50, published: "2026-11-01", ...o })
const copy = mergeOrders(null, [
  order(1, "2026-11-25", [line("Coat", 5, 51, 2, 50)]),
  order(2, "2026-12-10", [line("Coat", 5, 52, 1, 50, 5)]),
  order(3, "2026-12-20", [line("Coat", 5, 51, 1, 50)]),
  order(4, "2026-12-22", [line("Coat", 5, 51, 1, 50)]), // today: not in any whole day
  order(5, "2026-12-20", [line("Coat", 5, 51, 9, 50)], "2026-12-20T12:00:00Z"), // cancelled
  order(6, "2026-12-01", [line("Gone Hat", null, null, 1, 20)]), // deleted in Shopify, no id any more
], { from: "2026-08-01", synced: "2026-12-22T12:00:00Z" })
const google = [g("5", "51", "2026-11-25", 40, 80, 8000), g("5", "52", "2026-12-10", 30, 60, 4000), g("5", "51", "2026-12-20", 20, 20, 1000), g("5", "51", "2026-12-22", 99, 99, 99), g("7", "71", "2026-12-20", 12, 10, 900)]
const be = (ratio) => { const b = breakEvenRoas(ratio, 0.06, 0.1); return Number.isFinite(b) ? b : null }
const build = (o = {}) => buildRows({ store: "W", google, copy, shop: [item("5", "Coat"), item("6", "Boots", { status: "draft" }), item("7", "Scarf"), item("8", "Old", { status: "archived" })], refunds: [], ranges: R, perEur: 1, cogsOf: (id) => (id === "7" ? null : 15), be, ...o })
const by = (rows, title) => rows.find((r) => r.title === title)

test("7, 14 and 30 days are whole days up to yesterday; the period is what was picked", () => {
  assert.deepEqual(R, { p: ["2026-11-22", "2026-12-21"], d7: ["2026-12-15", "2026-12-21"], d14: ["2026-12-08", "2026-12-21"], d30: ["2026-11-22", "2026-12-21"] })
})

test("cost, sales after discount and items per window; today and cancelled orders left out", () => {
  const c = by(build(), "Coat")
  assert.deepEqual(c.p, { cost: 90, clicks: 160, views: 13000, units: 4, sales: 195 })
  assert.deepEqual(c.d7, { cost: 20, clicks: 20, views: 1000, units: 1, sales: 50 })
  assert.deepEqual(c.d14, { cost: 50, clicks: 80, views: 5000, units: 2, sales: 95 })
  assert.deepEqual(c.d30, c.p)
  assert.deepEqual(c.countries, ["IE"])
})

test("spend is turned into the store's currency", () => {
  assert.equal(by(build({ perEur: 1.1 }), "Coat").d7.cost, 22)
})

test("refunds are their own number and never lower ROAS (owner)", () => {
  const refunds = [{ store: "W", amount: 60, items: [{ title: "Coat", qty: 1, price: 50, product_id: "5" }, { title: "Scarf", qty: 1, price: 25, product_id: "7" }] }, { store: "Other", amount: 99, items: [{ title: "Coat", qty: 1, price: 50, product_id: "5" }] }]
  const rows = build({ refunds })
  assert.equal(by(rows, "Coat").refunds, 40)
  assert.equal(by(rows, "Scarf").refunds, 20)
  assert.equal(roas(by(rows, "Coat").p), 195 / 90)
  assert.equal(refundsBy(refunds, "W", (id) => id).size, 2)
})

test("BER: the dashboard's own formula on what customers paid, on the price when nothing sold, none without a quote", () => {
  const rows = build()
  const c = by(rows, "Coat"), each = 195 / 4
  assert.equal(c.ber, Math.round(breakEvenRoas(15 / each, 0.06, 0.1) * 100) / 100)
  assert.equal(c.ber_from, "sales")
  assert.equal(by(rows, "Boots").ber, Math.round(breakEvenRoas(15 / 50, 0.06, 0.1) * 100) / 100)
  assert.equal(by(rows, "Boots").ber_from, "price")
  assert.equal(by(rows, "Scarf").ber, null)
  assert.equal(by(rows, "Scarf").cogs, null)
})

test("every product shows; archived ones only with numbers; a deleted product keeps its sales", () => {
  const rows = build()
  assert.deepEqual(rows.map((r) => r.title), ["Coat", "Scarf", "Gone Hat", "Boots"])
  assert.equal(by(rows, "Gone Hat").status, "deleted")
  assert.equal(by(rows, "Gone Hat").p.sales, 20)
  // sold under its name without an id, while exactly one product has that name: it belongs to that product
  const same = build({ shop: [item("9", "gone hat")] })
  assert.equal(same.find((r) => r.id === "9").p.units, 1)
})

test("colours: green from BER, orange between 1 and BER, red under 1, grey when there is no BER", () => {
  assert.equal(roasTone(2, 2), "green"); assert.equal(roasTone(1.5, 2), "amber"); assert.equal(roasTone(0.9, 2), "red"); assert.equal(roasTone(0, 2), "red")
  assert.equal(roasTone(3, null), "grey"); assert.equal(roasTone(null, 2), "grey")
})

test("the number boxes: totals of the filtered products, BER over what has a USAdrop price", () => {
  const t = totals(build(), be)
  assert.equal(t.products, 4); assert.equal(t.cost, 102); assert.equal(t.units, 5); assert.equal(t.sales, 215)
  assert.equal(t.cpa, 102 / 5); assert.equal(t.roas, 215 / 102)
  assert.equal(t.ber, be((15 * 4) / 195)); assert.equal(t.ber_missing, 1) // the hat was sold and has no price
  assert.equal(totals([], be).roas, null)
})

test("filters: name, id, tag, status, country, BER and numbers; no number never matches", () => {
  const rows = build(), c = by(rows, "Coat"), s = by(rows, "Scarf")
  const f = (o) => ({ ...NO_FILTERS, ...o })
  assert.ok(passes(c, NO_FILTERS, "coa")); assert.ok(passes(c, NO_FILTERS, "M-COAT")); assert.ok(passes(c, NO_FILTERS, "5")); assert.ok(!passes(c, NO_FILTERS, "boots"))
  assert.ok(!passes(c, f({ status: "draft" }), "")); assert.ok(passes(c, f({ country: "IE" }), "")); assert.ok(!passes(by(rows, "Boots"), f({ country: "IE" }), ""))
  assert.ok(passes(c, f({ ber: "above" }), "")); assert.ok(!passes(c, f({ ber: "under" }), "")); assert.ok(passes(s, f({ ber: "none" }), "")); assert.ok(!passes(s, f({ ber: "under" }), ""))
  assert.ok(passes(c, f({ rules: [{ col: "cost", op: "min", value: 90 }] }), "")); assert.ok(!passes(c, f({ rules: [{ col: "cost", op: "max", value: 89 }] }), ""))
  assert.ok(!passes(by(rows, "Boots"), f({ rules: [{ col: "roas", op: "max", value: 5 }] }), "")) // no spend: no ROAS
})

test("the Drafting SOP's review list: 30-day spend from the threshold, 30-day ROAS 2.2 or less", () => {
  const [list] = readyPresets(30)
  assert.deepEqual(list.filters.rules, [{ col: "cost_d30", op: "min", value: 30 }, { col: "roas_d30", op: "max", value: 2.2 }])
  assert.deepEqual(build().filter((r) => passes(r, list.filters, "")).map((r) => r.title), ["Coat"]) // 2.17
})

test("sorting: products without the number always last", () => {
  const rows = build()
  assert.deepEqual(sorted(rows, "roas", true).map((r) => r.title).slice(0, 2), ["Coat", "Scarf"])
  assert.deepEqual(sorted(rows, "roas", false).map((r) => r.title).slice(0, 2), ["Scarf", "Coat"])
  assert.deepEqual(sorted(rows, "title", false).map((r) => r.title), ["Boots", "Coat", "Gone Hat", "Scarf"])
})

test("sizes add up to the product, sizes without numbers are listed too", () => {
  const v = buildVariants("5", google, copy, [{ id: "51", title: "M / Black", available: true }, { id: "53", title: "XL / Black", available: false }], R, 1)
  assert.deepEqual(v.map((x) => [x.title, x.p.cost, x.p.units, x.available]), [["M / Black", 60, 3, true], ["M", 30, 1, null], ["XL / Black", 0, 0, false]])
  const c = by(build(), "Coat")
  assert.equal(v.reduce((n, x) => n + x.p.sales, 0), c.p.sales)
  assert.equal(v.reduce((n, x) => n + x.d14.cost, 0), c.d14.cost)
})

test("CSV: the shown columns, quotes doubled, a name that starts like a formula is not run", () => {
  const rows = build({ shop: [item("5", '=HYPERLINK("x"), Coat')] })
  const [head, row] = toCsv(rows, [COL.title, COL.cost, COL.trend, COL.roas], "EUR").slice(1).split("\r\n")
  assert.equal(head, "Product ID,Product,Cost (EUR),ROAS")
  assert.equal(row, `5,"'=HYPERLINK(""x""), Coat",90,2.17`)
})

test("a saved preset is cleaned: unknown columns and texts don't get in", () => {
  assert.equal(cleanPreset({ name: " ", filters: {} }), null)
  assert.deepEqual(cleanPreset({ name: "Mine", filters: { status: "active", ber: "x", rules: [{ col: "cost", op: "min", value: "30" }, { col: "nope", op: "min", value: 1 }, { col: "cost", op: "drop", value: 1 }] } }),
    { name: "Mine", filters: { status: "active", country: "all", ber: "all", rules: [{ col: "cost", op: "min", value: 30 }] } })
})

test("column keys are unique; the country comes from the offer id", () => {
  assert.equal(new Set(COLS.map((c) => c.key)).size, COLS.length)
  assert.equal(countryOf("shopify_ie_15850046554438_57881529352518"), "IE"); assert.equal(countryOf("other"), "")
})
