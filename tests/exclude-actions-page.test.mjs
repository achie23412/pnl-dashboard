// Product Actions with the Exclude list in it (owner, 31 Dec 2026): what the page shows, ticks and sends. Made-up products.
import test from "node:test"
import assert from "node:assert/strict"
import { app, load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

const S = "Walsh & Farley"
stub("@/lib/live", ["useLiveReload", "fireLive", "isChangeRequest"])
Object.assign(app, { useLiveReload: () => null, fireLive() {}, isChangeRequest: () => false })
// The page's own 30-second timer never runs here, or the test would stay open
globalThis.setInterval = () => 0
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 100) t.unref(); return t }
const sent = [], asked = []
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, confirm: (m) => (asked.push(m), true), alert: (m) => assert.fail(m), location: { search: "", hash: "" }, matchMedia: () => ({ matches: false }) }
globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" }
const product = (id, units, roas) => ({ store: S, product_name: `Shirt ${id}`, product_ids: [String(id)], units_sold: units, sales_revenue: roas * 10, ad_spend: 10, ad_clicks: 30, roas, be_roas: 1.5, cogs_usd: 10 })
const list = (id) => ({ store: S, product_id: String(id), title: `Shirt ${id}`, from: "2026-12-01", to: "2026-12-30", read_at: "2026-12-31T10:20:00Z", limit: 40,
  colours: [{ name: "Navy", ids: [`shopify_IE_${id}_${id}1`, `shopify_IE_${id}_${id}2`], spend: 46.4, clicks: 20 }] })
let excl = { items: [list(7), list(8)], errors: [] }, catalog = [product(7, 1, 1.2), product(8, 5, 3)]
globalThis.fetch = async (url, init) => {
  const u = String(url)
  if (init?.method === "POST" && u.includes("/job")) { sent.push(JSON.parse(init.body)); return Response.json({ ok: true, total: 1 }) }
  if (u.includes("list=exclude")) return Response.json(excl)
  if (u.includes("/api/product-catalog")) return Response.json({ products: catalog, stores: [{ store: S, currency: "EUR", spend_threshold: 30, product_level_spend: true }], errors: [], incomplete_sales: [] })
  if (u.includes("/api/product-actions/run")) return Response.json({ runs: [], changed: { [S]: [{ product_id: "7", title: "Shirt 7", kind: "price", old_value: "39.95", new_value: "44.95", reason: "Price", applied_at: new Date().toISOString(), by: null }] }, drafts: { [S]: [{ product_id: "9", title: "Shirt 9", kind: "exclude", old_value: null, new_value: null, reason: "1 size excluded in Google Ads", applied_at: new Date().toISOString(), by: null }] } })
  return Response.json({})
}
const { AlertsTab } = await load("src/components/product-actions/AlertsTab.tsx")
const pick = (page, id) => page.find((p) => p.label === `Select "Shirt ${id}"`)
const button = (page, text) => page.all((p, t) => p.onClick && textOf(p.children).startsWith(text))

// Shirt 7 also got a new price today: that doesn't stop its ads, so the line stays
test("ticked along with the store's batch; sent with every Item ID of the colour", async () => {
  const page = open(AlertsTab)
  await page.settle()
  assert.equal(pick(page, 7).title, "Select to exclude in Google Ads")
  button(page, "Select all 2")[0].onClick() // also the product that sells well: that colour didn't
  assert.deepEqual([pick(page, 7).on, pick(page, 8).on], [true, true])
  const whole = textOf(page.all((p) => p["aria-label"] === `${S}: today's batch`)[0].children)
  assert.match(whole, /2 to do \(0 feed \+ 2 excludes\)/)
  assert.match(whole, /Excluded from ads/) // Shirt 9, applied today
  assert.match(whole, /Exclude Navy · €46 on 20 clicks, 0 sales/)
  page.all((p, t) => p["aria-expanded"] === false && textOf(p.children).startsWith("Shirt 7"))[0].onClick()
  const opened = textOf(page.all((p) => /callout/.test(p.className || ""))[0].children)
  assert.match(opened, /Why: Coach Kevin, 31 Dec 2026: no sizes, only a whole colour, from about €40 ad spend without a sale/)
  assert.match(opened, /Numbers:Navy \(all 2 sizes\): €46\.40 on 20 clicks = €2\.32 a click, 0 sales at Google and 0 sold in ShopifyWhole product: 1 sold/)
  assert.match(opened, /Where from: Colour: Google Ads of this store, 1 Dec to 30 Dec, read 31 Dec, 11:20/)
  assert.doesNotMatch(opened, /Check on Insights/) // only on a Draft line
  const d = (back) => new Date(`${new Date(Date.now() - back * 86400000).toISOString().slice(0, 10)}T12:00:00Z`).toLocaleString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
  assert.ok(opened.includes(`Whole product: Shopify orders and Google ad spend, ${d(29)} to ${d(0)}.`))
  pick(page, 8).onChange(false)
  await button(page, "Approve and apply 1")[0].onClick()
  assert.deepEqual(sent.map((x) => [x.store, x.items.map((i) => [i.kind, i.product_ids, i.item_ids])]), [[S, [["exclude", ["7"], ["shopify_IE_7_71", "shopify_IE_7_72"]]]]])
  assert.match(asked[0], /1 product with a colour excluded in Google Ads \(stays for sale\)/)
})

// The coach's "7 and 14 days red" line of a third product (owner, 31 Dec 2026: "the draft make it link to the insights page")
test("a Draft line links to that product on Insights, in the list and under All fixes", async () => {
  catalog = [product(7, 1, 1.2), product(8, 5, 3), { ...product(5, 1, 0.4), ad_spend: 60, sales_revenue: 24 }]
  const page = open(AlertsTab)
  await page.settle()
  page.all((p) => p["aria-expanded"] === false && textOf(p.children).startsWith("Shirt 5")).forEach((p) => p.onClick())
  const links = page.all((p) => /Check on Insights/.test(textOf(p.children)) && p.href)
  assert.deepEqual(links.map((p) => [p.href, p.target]), Array(2).fill(["/insights?store=Walsh%20%26%20Farley&product=5", "_blank"]))
})

test("the list couldn't be read: the page says so and the rest still loads", async () => {
  catalog = [product(7, 1, 1.2), product(8, 5, 3)]
  excl = { items: [], errors: ["the numbers are from 2026-12-29, waiting for new ones"] }
  const page = open(AlertsTab)
  await page.settle()
  assert.equal(page.all((p) => /^Select "Shirt/.test(p.label || "")).length, 0)
  assert.ok(page.all((p) => /Exclude list \(Google Ads\): the numbers are from 2026-12-29/.test(textOf(p.children))).length)
})
