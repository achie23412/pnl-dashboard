// What to exclude in Google Ads: never a size, only a whole colour with €40+ ad spend and no sale (coach Kevin, 31 Dec 2026:
// "Alleen als ze bijvoorbeeld 40€ spend hebben zonder sale. Dus alleen de variant uitzetten"; owner: "no sizes only variant
// colors sometimes"), and its line in Product Actions. Made-up products only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { excludeList, wastedColours, wasteProducts } from "../src/lib/scaling-marks.ts"
import { actionOf, alertState, batchNeeded, batchPlaces, excludeAlerts, onePerProduct, planToday } from "../src/lib/product-alerts.ts"
import { variantUnitsOf } from "../src/lib/store-sales.ts"

const S = "Walsh & Farley"
const ID = (p, v) => `shopify_IE_${p}_${v}`

// ---- the rule ----
// Product 7: khaki = 1, 2, 3 · green = 4, 5
const COLOURS = { 1: "Khaki", 2: "Khaki", 3: "Khaki", 4: "Green", 5: "Green" }
const size = (v, spend, over = {}) => ({ itemId: ID(7, v), productId: "7", title: "Google title / S", spend30: spend, clicks30: 10, conv30: 0, value30: 0, spend7: 2, spend14: 3, spendLast3: 1, shopifyUnits30: 6, reason: "", ...over })
const rows = (khaki = [25, 20.5], green = [{ conv30: 1, value30: 40 }]) => [...khaki.map((n, i) => size(i + 1, n)), ...green.map((o, i) => size(4 + i, 60, o))]
const wasted = (r, sold = {}, colours = COLOURS) => wastedColours(r, "Trousers", colours, sold)

test("a colour with €40 over all its sizes and no sale is excluded whole, also the size without ad spend", () => {
  const [c, ...more] = wasted(rows(), { 4: 3 })
  assert.equal(more.length, 0)
  assert.deepEqual([c.colour, c.title, c.items], ["Khaki", "Trousers", [ID(7, 1), ID(7, 2), ID(7, 3)]])
  assert.deepEqual([c.spend30, c.clicks30, c.cpc30, c.conv30, c.roas30, c.spend7, c.roas7, c.shopifyUnits30], [45.5, 20, 2.275, 0, 0, 4, 0, 6])
  assert.equal(c.itemId, ID(7, 1)) // the size with the most spend: its photo is shown
})

test("not under €40, exactly €40 is", () => {
  assert.equal(wasted(rows([20, 19.99])).length, 0)
  assert.equal(wasted(rows([20, 20])).length, 1)
  assert.equal(wasted(rows([13.33, 13.33, 13.34])).length, 1) // euro cents add up exactly
})

test("one sale in any size spares the whole colour: at Google, or in Shopify also of a size without ads", () => {
  assert.equal(wasted([...rows([45]), size(2, 1, { conv30: 0.5 })]).length, 0)
  assert.equal(wasted(rows(), { 3: 1 }).length, 0)
  assert.equal(wasted(rows([80]), {}).length, 1) // one size took it all: still the colour, never the size
})

test("no colour can be said: one colour only, no colour option, or a sale of an unknown variant", () => {
  assert.equal(wasted(rows([80], []), {}, { 1: "Khaki", 2: "Khaki" }).length, 0) // the whole product: the draft rules
  assert.equal(wasted(rows(), {}, { ...COLOURS, 4: "", 5: "" }).length, 0)
  assert.equal(wasted(rows(), { "": 1 }).length, 0)
  assert.equal(wasted(rows(), { 99: 1 }).length, 0) // a variant that was deleted
  assert.equal(wasted(rows(), { 99: 0 }).length, 1)
})

test("two colours without a sale are both on the list", () => {
  assert.deepEqual(wasted(rows([41], [{}])).map((c) => c.colour), ["Khaki", "Green"])
})

test("only products where a colour can reach €40 are read in Shopify", () => {
  const other = { ...size(1, 39), itemId: ID(8, 1), productId: "8" }
  assert.deepEqual(wasteProducts([...rows(), other], null), ["7"])
  assert.deepEqual(wasteProducts(rows(), { 7: { 1: 1 } }), []) // what is left without a sale is €20.50
  assert.deepEqual(wasteProducts(rows([25, 20.5], []), { 7: { 3: 1 } }), ["7"])
})

test("units per variant come from the saved orders; a line without a variant is kept apart", () => {
  const copy = { detail: true, variants: [["S / Khaki", "1"], ["S / Green", "4"]], products: [["Trousers", "7"], ["Shirt", "8"]],
    orders: [[3, "2026-12-20", [[0, 2, 40, 0], [1, 1, 20, -1]]], [2, "2026-12-10", [[0, 1, 40, 1], [0, 1, 40, -1]]], [1, "2026-11-30", [[0, 5, 40, 0]]]] }
  assert.deepEqual(variantUnitsOf(copy, ["7"], "2026-12-01", "2026-12-31"), { 7: { 1: 2, 4: 1, "": 1 } })
  assert.deepEqual(variantUnitsOf(copy, ["9"], "2026-12-01", "2026-12-31"), { 9: {} })
  assert.equal(variantUnitsOf({ ...copy, detail: false }, ["7"], "2026-12-01", "2026-12-31"), null) // not known, never 0
})

// ---- the line in Product Actions ----
const khaki = { name: "Khaki", ids: [ID(7, 1), ID(7, 2), ID(7, 3)], spend: 45.2, clicks: 47 }
const entry = (over = {}) => ({ store: S, product_id: "7", title: "Trousers", colours: [khaki], limit: 40, from: "2026-12-01", to: "2026-12-30", read_at: "2026-12-31T10:20:00Z", ...over })
const sold = (p, units, roas, over = {}) => ({ store: S, product_name: `Shirt ${p}`, product_ids: [String(p)], units_sold: units, sales_revenue: 0, ad_spend: 20, roas, be_roas: null, cogs_usd: null, ...over })
const one = (e, d30 = []) => excludeAlerts([e], d30, [{ store: S, currency: "EUR" }], { from: "2026-12-02", to: "2026-12-31" })[0]

test("one line per product with the colour's name, ticked along with the batch, and no place in the 15%", () => {
  const a = one(entry(), [sold(7, 6, 1.1)])
  assert.equal(actionOf(a), "exclude")
  assert.equal(a.product, "Shirt 7")
  assert.equal(a.label, "Exclude Khaki · €45 on 47 clicks, 0 sales")
  assert.deepEqual(a.apply, { kind: "exclude", rule: "Coach rule: colour without a sale", item_ids: khaki.ids })
  assert.equal(batchNeeded(a), true)
  const full = { [S]: { left: 0, used: 49, limit: 49, draftsLeft: 50, pct: 15 } }
  assert.equal(planToday([a], full).get(a.id), "today")
  assert.deepEqual(batchPlaces([a], 5, 0, () => false), { fixes: 0, launches: 0, free: 5 })
  const two = one(entry({ colours: [khaki, { name: "Blue", ids: [ID(7, 4)], spend: 41, clicks: 1 }] }))
  assert.equal(two.label, "Exclude 2 colours · €86 on 48 clicks, 0 sales")
  assert.deepEqual(two.apply.item_ids, [...khaki.ids, ID(7, 4)])
})

test("the exact why and where from: Kevin's rule, the colour's numbers, the whole product, the days and when they were read", () => {
  const a = one(entry(), [sold(7, 6, 1.5, { sales_revenue: 129.85, ad_spend: 86.57 })])
  assert.deepEqual(a.why, [
    "Coach Kevin, 31 Dec 2026: no sizes, only a whole colour, from about €40 ad spend without a sale.",
    "Khaki (all 3 sizes): €45.20 on 47 clicks = €0.96 a click, 0 sales at Google and 0 sold in Shopify",
    "Whole product: 6 sold in Shopify for €130 on €86.57 ad spend, ROAS 1.50"])
  assert.equal(a.source, "Colour: Google Ads of this store, 1 Dec to 30 Dec, read 31 Dec, 11:20, and the Shopify orders of those days. Whole product: Shopify orders and Google ad spend, 2 Dec to 31 Dec.")
  assert.match(one(entry()).why[2], /weren't found/)
})

test("the same colours in another order are the same line; one more colour is a new one", () => {
  const blue = { ...khaki, name: "Blue" }
  assert.equal(one(entry({ colours: [khaki, blue] })).id, one(entry({ colours: [blue, khaki] })).id)
  assert.notEqual(one(entry()).id, one(entry({ colours: [khaki, blue] })).id)
})

test("next to a price fix, but not next to a draft of the product", () => {
  const ex = one(entry(), [sold(7, 3, 1.4)])
  const raise = { id: `price-up|${S}|7`, store: S, product: "Shirt 7", product_ids: ["7"], issue: "Raise", why: [], apply: { kind: "price" } }
  const draft = { id: `${S}|Shirt 7|r1`, store: S, product: "Shirt 7", product_ids: ["7"], issue: "Spending with no sales", why: [] }
  const kept = (...l) => onePerProduct(l).keep.map(actionOf)
  assert.deepEqual(kept(raise, ex), ["raise", "exclude"])
  assert.deepEqual(kept(ex, raise), ["exclude", "raise"])
  assert.deepEqual(kept(draft, ex), ["draft"])
  assert.match(onePerProduct([draft, ex]).covered.get(ex.id), /^Draft covers this/)
})

test("drafted in Shopify = done by itself", () => {
  const ex = one(entry(), [sold(7, 3, 1.4)])
  assert.equal(alertState(ex, new Set(), { [`${S}|7`]: { status: "draft", since: null } }).state, "done")
  assert.equal(alertState(ex, new Set(), { [`${S}|7`]: { status: "active", since: null } }).state, "open")
})

// ---- from the saved numbers ----
const now = Date.parse("2026-12-31T12:00:00Z"), at = "2026-12-31T09:00:00Z"
const row = (p, colour, over = {}) => ({ itemId: ID(p, 1), productId: String(p), title: "Trousers", colour, items: [ID(p, 1), ID(p, 2)], spend30: 45, clicks30: 20, conv30: 0, value30: 0, reason: "", ...over })
const store = (over = {}) => ({ store: S, today: "2026-12-31", main: { dayN: 5 }, exclude: [row(7, "Khaki")], unmarked: [], ...over })
const list = (stores, over = {}) => excludeList({ today: "2026-12-31", stores, ...over }, at, now)

test("the colours of one product come together, with their numbers and the days they are from", () => {
  const r = list([store({ exclude: [row(7, "Khaki"), row(8, "Red"), row(7, "Blue", { spend30: 41 })] })])
  assert.deepEqual(r.items.map((x) => [x.product_id, x.colours.map((c) => c.name)]), [["7", ["Khaki", "Blue"]], ["8", ["Red"]]])
  assert.deepEqual(r.items[0].colours[1], { name: "Blue", ids: [ID(7, 1), ID(7, 2)], spend: 41, clicks: 20 })
  assert.deepEqual([r.items[0].from, r.items[0].to, r.items[0].read_at, r.items[0].limit], ["2026-12-01", "2026-12-30", at, 40])
})

test("a test campaign and the first 4 days of the main one are left alone (SOP 2 and 3)", () => {
  const n = (over) => list([store(over)]).items.length
  assert.equal(n({}), 1)
  assert.equal(n({ main: { dayN: 4 } }), 0)
  assert.equal(n({ main: null }), 0)
})

test("what couldn't be read is said: Google, Shopify's sales, or what is excluded already", () => {
  const r = list([store({ unmarked: ["Google Ads"] }), store({ store: "Carter & Collins", unmarked: ["Shopify"] })], { googleUnread: ["Susan & Allen"], salesUnread: ["Helen Downey"] })
  assert.deepEqual(r.items.map((x) => x.store), ["Carter & Collins"])
  assert.deepEqual(r.errors, ["Google Ads of Susan & Allen not read", "Shopify sales of Helen Downey not read", `what ${S} excludes already not read`])
})

test("Google left a size in: that product says so, the other one is done", async () => {
  const { load } = await import("./helpers/app.mjs")
  const { excluder } = await load("src/lib/exclude-apply.ts")
  const it = (p, vs) => ({ id: `x${p}`, kind: "exclude", store: S, product_ids: [String(p)], item_ids: vs.map((v) => ID(p, v)) })
  const send = async (_store, ids) => ({ done: ids.filter((x) => x !== ID(7, 2)), left: [ID(7, 2)], campaigns: ["PMax"] })
  const run = excluder(send), all = [it(7, [1, 2]), it(8, [3])]
  assert.deepEqual(await run(all[0], all), { id: "x7", ok: false, status: "failed", msg: "1 of 2 not excluded when read back: check in Google Ads" })
  assert.deepEqual(await run(all[1], all), { id: "x8", ok: true, status: "applied", msg: "Excluded in Google Ads (1 size)" })
  const down = excluder(async () => { throw new Error("Google's daily limit") })
  assert.deepEqual([(await down(all[0], all)).msg, (await down(all[1], all)).ok], ["Google's daily limit", false])
})
