// The product a Draft line of Product Actions links to, on top of Insights (owner, 31 Dec 2026: "the draft make it link to
// the insights page that i can see it also to check"). Made-up product.
import test from "node:test"
import assert from "node:assert/strict"
import { app, load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

stub("@/lib/live", ["useLiveReload", "fireLive", "isChangeRequest"])
Object.assign(app, { useLiveReload: () => null, fireLive() {}, isChangeRequest: () => false })
globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { search: "", hash: "" }, matchMedia: () => ({ matches: false }) }
const S = "Walsh & Farley"
const ago = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const asked = []
let sales = { 7: 30, 14: 40, 30: 300 }, extra = {}
const variant = (id, spend, units, conversions = 0, product = "5") => ({ product_id: product, variant_id: id, spend, spend_eur: spend, clicks: 10, conversions, units, sales: units == null ? null : units * 40 })
globalThis.fetch = async (url) => {
  const u = new URL(String(url), "https://dash.test"), q = u.searchParams
  asked.push(u.pathname + u.search)
  if (u.pathname === "/api/product-catalog") {
    const days = Math.round((Date.parse(q.get("to")) - Date.parse(q.get("from"))) / 86400000) + 1
    const row = (over) => ({ store: S, product_name: "Coat", product_ids: ["5"], units_sold: 1, sales_revenue: sales[days] / 2, ad_spend: days * 2, ad_clicks: days, roas: 1, be_roas: 1.6, cogs_usd: 9, ...over })
    return Response.json({ products: [row(), row(), row({ store: "Carter & Collins", ad_spend: 999 }), row({ product_ids: ["6"], ad_spend: 999 })], errors: [], incomplete_sales: [], stores: [{ store: S, spend_threshold: 28 }, { store: "Carter & Collins", spend_threshold: 5 }], ...extra })
  }
  if (q.get("view") === "names") return Response.json({ names: {}, colours: { 1: "Khaki", 2: "Khaki", 3: "Green" } })
  return Response.json({ variants: [variant("1", 30, 0), variant("2", 15, 0), variant("3", 20, 2, 1), variant("9", 99, 9, 9, "6")] })
}
const { ProductCheck } = await load("src/components/insights/ProductCheck.tsx")
const show = async () => { const page = open(ProductCheck, { store: S, productId: "5", onClose() {} }); await page.settle(); return page }

test("7, 14 and 30 whole days up to yesterday, only this product of this store, both listings together", async () => {
  const page = await show(), text = textOf(page.all((p) => p.className === "w-full text-[12.5px]")[0].children)
  assert.deepEqual(asked.filter((a) => a.includes("catalog")).map((a) => new URL(a, "https://x.test").searchParams).map((q) => [q.get("from"), q.get("to")]), [7, 14, 30].map((n) => [ago(n), ago(1)]))
  assert.match(text, /Last 7 days.*€28\.00142€30\.001\.07/)
  assert.match(text, /Last 14 days.*€56\.00282€40\.000\.71/)
  assert.match(text, /Last 30 days.*€120\.00602€300\.002\.50/)
})

test("red over 7 and 14 days says so; ROAS 1.9 or more over 30 days leaves it to the owner", async () => {
  const all = async () => textOf(page.all((p) => /pb-2/.test(p.className || "")).map((p) => p.children))
  let page = await show()
  assert.equal(await all(), "") // 7 days is just above 1
  sales = { 7: 20, 14: 40, 30: 300 }
  page = await show()
  assert.match(await all(), /7 and 14 days red.*but over 30 days ROAS is 1\.9 or more, so you decide/)
  sales = { 7: 20, 14: 40, 30: 100 }
  page = await show()
  assert.match(await all(), /7 and 14 days red.*draft rule\./)
  // Owner, 1 Jan 2027: under €30 in the 7 or the 14 days = not enough data yet, never "the draft rule"
  extra = { stores: [{ store: S, spend_threshold: 28.01 }] }
  page = await show()
  assert.equal(await all(), "Not enough data yet Both red, but a draft needs €28.01 (€30) or more ad spend in the 7 days and in the 14 days.")
  extra = { stores: [] } // the minimum wasn't read: no verdict
  page = await show()
  assert.equal(await all(), "")
  extra = { incomplete_sales: [S] } // half the sales: no verdict
  page = await show()
  assert.equal(await all(), "")
  extra = {}
})

test("per colour, never per size, with Google's and Shopify's sales", async () => {
  const text = textOf((await show()).all((p) => p.className === "w-full text-[12.5px]")[1].children)
  assert.match(text, /Khaki€45\.002000€0\.000\.00Green€20\.001012€80\.004\.00/)
  assert.doesNotMatch(text, /€99/)
})
