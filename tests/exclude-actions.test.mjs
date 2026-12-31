// The Exclude list of Google Ads Scaling in Product Actions (owner, 31 Dec 2026: "these all should be automatically be pushed
// to product actions if they are under the sop rules"). Made-up products only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { excludeList } from "../src/lib/scaling-marks.ts"
import { actionOf, alertState, batchNeeded, batchPlaces, batchTier, excludeAlerts, onePerProduct, planToday, sizeOutAlerts } from "../src/lib/product-alerts.ts"

const S = "Walsh & Farley"
const ID = (p, v) => `shopify_IE_${p}_${v}`
const entry = (p, vs, over = {}) => ({ store: S, product_id: String(p), title: "Google title", from: "2026-12-01", to: "2026-12-30", read_at: "2026-12-31T10:20:00Z", limits: { spend: 23.59, cpc: 1.42, cpcSpend: 4.72, roas: 1.8, profit: 2.5 },
  items: vs.map((v) => ({ id: ID(p, v), name: `Size ${v}`, spend: 6.2, clicks: 2, sales: 0, value: 0, rule: "cpc" })), ...over })
const sold = (p, units, roas, over = {}) => ({ store: S, product_name: `Shirt ${p}`, product_ids: [String(p)], units_sold: units, sales_revenue: 0, ad_spend: 20, roas, be_roas: null, cogs_usd: null, ...over })
const one = (e, d30 = []) => excludeAlerts([e], d30, [{ store: S, currency: "EUR" }], { from: "2026-12-02", to: "2026-12-31" })[0]

test("a product under the SOP is ticked along with the batch and takes no place in the 15%", () => {
  const a = one(entry(7, [1, 2]), [sold(7, 3, 1.4)])
  assert.equal(actionOf(a), "exclude")
  assert.equal(a.product, "Shirt 7")
  assert.equal(a.label, "Exclude 2 sizes · €12 on 4 clicks, 0 sales")
  assert.match(a.issue, /^2 sizes waste ad spend: €12\.40 on 4 clicks, 0 sales$/)
  assert.deepEqual(a.apply, { kind: "exclude", rule: "Google Ads SOP 5", item_ids: [ID(7, 1), ID(7, 2)] })
  assert.equal(batchNeeded(a), true)
  const full = { [S]: { left: 0, used: 49, limit: 49, draftsLeft: 50, pct: 15 } }
  assert.equal(planToday([a], full).get(a.id), "today")
  assert.deepEqual(batchPlaces([a], 5, 0, () => false), { fixes: 0, launches: 0, free: 5 })
})

test("the whole product sells at the target ROAS: in the list under Optional, never by itself", () => {
  const at = (units, roas) => one(entry(7, [1]), [sold(7, units, roas)])
  assert.equal(at(13, 2.5).optional, true)
  assert.equal(batchNeeded(at(13, 2.5)), false)
  assert.match(at(13, 3.1).caveat, /earns 3\.10x, and the SOP spares it from 2\.5/)
  assert.equal(at(13, 2.49).optional, undefined)
  assert.equal(at(0, 3).optional, undefined) // no sale is no proof
  assert.match(one(entry(7, [1]), [sold(7, 4, null, { sales_revenue: 60 })]).caveat, /earns 3\.00x/) // €60 on €20
})

test("the exact why and where from: the rule, the numbers of each size, the whole product, the days and when they were read", () => {
  const a = one(entry(7, [1, 2], { items: [
    { id: ID(7, 1), name: "M / Navy", spend: 23.67, clicks: 20, sales: 1, value: 38.35, rule: "roas" },
    { id: ID(7, 2), name: null, spend: 11.13, clicks: 1, sales: 0, value: 0, rule: "cpc" }] }), [sold(7, 3, 1.5, { sales_revenue: 129.85, ad_spend: 86.57 })])
  assert.equal(a.label, "Exclude 2 sizes · €35 on 21 clicks, ROAS 1.10")
  assert.deepEqual(a.why, [
    "Google Ads SOP 5: €23.59 ($25) or more spent, and ROAS is under 1.8; or a click costs more than €1.42 ($1.50) after €4.72 ($5) spent, and ROAS is under 2.5.",
    "M / Navy: €23.67 on 20 clicks = €1.18 a click, 1 sale worth €38.35, ROAS 1.62",
    `${ID(7, 2)}: €11.13 on 1 click = €11.13 a click, 0 sales`,
    "Whole product: 3 sold in Shopify for €130 on €86.57 ad spend, ROAS 1.50 (the SOP spares it from 2.5)"])
  assert.equal(a.source, "Sizes: Google Ads of this store, 1 Dec to 30 Dec, read 31 Dec, 11:20. Whole product: Shopify orders and Google ad spend, 2 Dec to 31 Dec.")
  assert.equal(a.action.href, "/google-scaling")
  assert.match(one(entry(7, [1], { items: [{ id: ID(7, 1), name: "M", spend: 30, clicks: 40, sales: 0, value: 0, rule: "sales" }] }), [sold(7, 0, 0)]).why[0], /no sale in Shopify\.$/)
})

test("only on data: a product whose own sales weren't read is never ticked by itself and says so", () => {
  for (const d30 of [[], [sold(8, 3, 1)], [sold(7, 3, null, { ad_spend: null })]]) {
    const a = one(entry(7, [1]), d30)
    assert.equal(a.optional, true)
    assert.equal(batchNeeded(a), false)
    assert.match(a.caveat, /couldn't be checked/)
  }
  assert.equal(one(entry(7, [1]), [sold(7, 0, null, { ad_spend: null })]).optional, undefined) // read, and nothing sold: the SOP counts
})

test("the same sizes in another order are the same line; one more size is a new one", () => {
  assert.equal(one(entry(7, [1, 2])).id, one(entry(7, [2, 1])).id)
  assert.notEqual(one(entry(7, [1, 2])).id, one(entry(7, [1, 2, 3])).id)
  const many = Array.from({ length: 12 }, (_, i) => 57881410000000 + i) // the done mark keeps 120 characters of it
  assert.notEqual(one(entry(15850042818886, many)).id.slice(0, 120), one(entry(15850042818886, [...many, 57881419999999])).id.slice(0, 120))
})

test("next to a price fix, but not next to a draft or the same sizes going offline", () => {
  const ex = one(entry(7, [1, 2]), [sold(7, 3, 1.4)])
  const raise = { id: `price-up|${S}|7`, store: S, product: "Shirt 7", product_ids: ["7"], issue: "Raise", why: [], apply: { kind: "price" } }
  const draft = { id: `${S}|Shirt 7|r1`, store: S, product: "Shirt 7", product_ids: ["7"], issue: "Spending with no sales", why: [] }
  const offline = (ids) => sizeOutAlerts([{ store: S, product_id: "7", title: "Shirt 7", from: "2026-08-01", spend_min_eur: 30, roas_under: 0.7, all: false, variants: ids.map((v) => ({ id: String(v), title: `Size ${v}`, spend_eur: 31, roas: 0 })) }])[0]
  const kept = (...l) => onePerProduct(l).keep.map(actionOf)
  assert.deepEqual(kept(raise, ex), ["raise", "exclude"])
  assert.deepEqual(kept(ex, raise), ["exclude", "raise"])
  assert.deepEqual(kept(draft, ex), ["draft"])
  assert.match(onePerProduct([draft, ex]).covered.get(ex.id), /^Draft covers this/)
  assert.deepEqual(kept(offline([1, 2]), ex), ["size_out"])
  assert.deepEqual(kept(offline([1]), ex), ["size_out", "exclude"]) // the other size still gets ads
  assert.equal(batchTier(ex) < batchTier(offline([1])), true)
})

test("drafted in Shopify = done by itself; marked done stays done", () => {
  const ex = one(entry(7, [1]), [sold(7, 3, 1.4)])
  assert.equal(alertState(ex, new Set(), { [`${S}|7`]: { status: "draft", since: null } }).state, "done")
  assert.equal(alertState(ex, new Set(), { [`${S}|7`]: { status: "active", since: null } }).state, "open")
})

const now = Date.parse("2026-12-31T12:00:00Z"), at = "2026-12-31T09:00:00Z"
const row = (p, v) => ({ itemId: ID(p, v), productId: String(p), title: "T", spend30: 6, clicks30: 2, conv30: 0, value30: 0, reason: "CPC €3.00 > $1.50 after €6.00, not profitable", variant: "M" })
const SAVED = { today: "2026-12-31", thresholds: { excludeSpend: 23.59, cpcMax: 1.42, cpcMinSpend: 4.72 } }
const store = (over = {}) => ({ store: S, today: "2026-12-31", main: { dayN: 5 }, exclude: [row(7, 1)], unmarked: [], ...over })
test("a test campaign and the first 4 days of the main one are left alone (SOP 2 and 3)", () => {
  const n = (over) => excludeList({ ...SAVED, stores: [store(over)] }, at, now).items.length
  assert.equal(n({}), 1)
  assert.equal(n({ main: { dayN: 4 } }), 0)
  assert.equal(n({ main: null }), 0)
})

test("what Google excludes already couldn't be read: that store waits and says so, the others don't", () => {
  const r = excludeList({ ...SAVED, stores: [store({ unmarked: ["Google Ads"] }), store({ store: "Carter & Collins", unmarked: ["Shopify"] })], googleUnread: ["Susan & Allen"] }, at, now)
  assert.deepEqual(r.items.map((x) => x.store), ["Carter & Collins"])
  assert.deepEqual(r.errors, ["Google Ads of Susan & Allen not read", `what ${S} excludes already not read`])
})

test("Google left a size in: that product says so, the other one is done", async () => {
  const { load } = await import("./helpers/app.mjs")
  const { excluder } = await load("src/lib/exclude-apply.ts")
  const it = (p, vs) => ({ id: `x${p}`, kind: "exclude", store: S, product_ids: [String(p)], item_ids: vs.map((v) => ID(p, v)) })
  const send = async (_store, ids) => ({ done: ids.filter((x) => x !== ID(7, 2)), left: [ID(7, 2)], campaigns: ["PMax"] })
  const run = excluder(send), all = [it(7, [1, 2]), it(8, [3])]
  assert.deepEqual(await run(all[0], all), { id: "x7", ok: false, status: "failed", msg: "1 of 2 not excluded when read back: check in Google Ads" })
  assert.deepEqual(await run(all[1], all), { id: "x8", ok: true, status: "applied", msg: "1 size excluded in Google Ads" })
  const down = excluder(async () => { throw new Error("Google's daily limit") })
  assert.deepEqual([(await down(all[0], all)).msg, (await down(all[1], all)).ok], ["Google's daily limit", false])
})

test("each size keeps Google's numbers, its rule and the days they are from", () => {
  const roas = { ...row(7, 2), reason: "€23.67 spent, ROAS 1.62 < 1.8" }, none = { ...row(7, 3), reason: "€30.00 spent, 0 Shopify sales in 30 days" }
  const [e] = excludeList({ ...SAVED, stores: [store({ exclude: [row(7, 1), roas, none] })] }, at, now).items
  assert.deepEqual(e.items.map((x) => x.rule), ["cpc", "roas", "sales"])
  assert.deepEqual(e.items[0], { id: ID(7, 1), name: "M", spend: 6, clicks: 2, sales: 0, value: 0, rule: "cpc" })
  assert.deepEqual([e.from, e.to, e.read_at, e.limits], ["2026-12-01", "2026-12-30", at, { spend: 23.59, cpc: 1.42, cpcSpend: 4.72, roas: 1.8, profit: 2.5 }])
})
