// The coach's draft rule "7 and 14 days both red = draft" (owner, 31 Dec 2026: "2 reds 7day and 14 day is draft read the
// slack channel what my coach said about it"): the rule itself, one line per product, Back live, the two pages that show it
// and the hourly warm-up. Made-up products. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { app, load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

const S = "Carter & Collins", LUME = "LUMEGLASSES"
stub("@/lib/live", ["useLiveReload", "fireLive", "isChangeRequest"])
Object.assign(app, { useLiveReload: () => null, fireLive() {}, isChangeRequest: () => false })
const { buildAlerts, onePerProduct, productStatuses, incompleteStores, batchNeeded, batchTier, planToday, alertState, alertDoneKey, markedDone, priceAlerts, excludeAlerts, productTypeAlerts, chartLabelAlerts, actionOf, RED_RULE, WAIT_RULES } = await load("src/lib/product-alerts.ts")

const NOW = "2026-12-31T10:00:00Z"
const stores = [{ store: S, revenue: 0, ad_spend: 0, roas: null, be_roas: null, product_level_spend: true, spend_threshold: 26, currency: "GBP" }]
const wp = (spend, units, rev, o = {}) => ({ product_name: "Men's Wool Coat", store: S, units_sold: units, sales_revenue: rev, ad_spend: spend, ad_clicks: 90, roas: spend > 0 ? rev / spend : null, be_roas: null, cogs_usd: null, product_ids: ["1"], ...o })
const win = (from, p) => ({ from, to: "2026-12-30", read_at: "2026-12-31T09:20:00Z", products: p ? [p] : [] })
// One product: its last 7 and 14 whole days, the 7 days with today, and 30 days. Sold well before that, so no SOP hard rule
// The 7 and the 14 days both have the store's £26 (€30) in ad spend, as the rule asks since 1 Jan 2027
const set = { r7: wp(27.2, 0, 0), r14: wp(40, 1, 25), today7: wp(28.1, 0, 0), d30: wp(60, 2, 90), life: wp(200, 9, 500) }
const input = (o = {}, extra = {}) => {
  const x = { ...set, ...o }
  return { d30: [x.d30], d14: [x.r14 || wp(0, 0, 0)], d7: x.today7 ? [x.today7] : [], prev7: [wp(30, 1, 25)], stores, life: [x.life], red7: win("2026-12-24", x.r7), red14: win("2026-12-17", x.r14), now: NOW, ...extra }
}
const run = (o, extra) => buildAlerts(input(o, extra))
const codes = (list) => list.map((a) => a.id.split("|").pop())
const well = { d30: wp(60, 4, 190) } // ROAS 3.17 over 30 days

test("7 and 14 whole days red, 30-day ROAS under 1.9: a normal draft, with every number and where it is from", () => {
  const [a, ...more] = run()
  assert.equal(more.length, 0) // no "don't draft it" (r8) next to it
  assert.deepEqual([codes([a])[0], a.rule, a.severity, a.optional, actionOf(a), a.fix], ["r14", "Coach rule: 7 and 14 days red", "warning", undefined, "draft", "Draft the product."])
  assert.deepEqual(a.why, [
    "Red = ROAS under 1 on ad spend, with £26.00 (€30) or more ad spend in both periods (your rule, 1 Jan 2027). Kevin, 22 Dec 2026, on products with 7 and 14 days red: \"Maar ik zou ze draften\".",
    "Last 7 days (24 Dec to 30 Dec): £27.20 ad spend, 0 sold, ROAS 0.00x. With today in it: ROAS 0.00x",
    "Last 14 days (17 Dec to 30 Dec): £40.00 ad spend, 1 sold, ROAS 0.63x",
    "Last 30 days, with today: £60.00 ad spend, 2 sold, ROAS 1.50x",
  ])
  assert.equal(a.source, "Shopify orders and Google ad spend, whole days, 24 Dec to 30 Dec and 17 Dec to 30 Dec, read 31 Dec, 10:20.")
  assert.ok(batchNeeded(a) && batchTier(a) === 5) // "other drafts": in the batch by itself, once there is room
  const room = { [S]: { left: 5, used: 0, limit: 5, draftsLeft: 50, pct: 15 } }
  assert.equal(planToday([a], room).get(a.id), "today")
  assert.equal(productStatuses(input(), [a]).get(`${S}|Men's Wool Coat`).verdict, "draft")
})

test("every part of it is needed: both windows red on ad spend, €30+ in 30 days, and still red with today in it", () => {
  assert.deepEqual(codes(run({ r7: wp(27.2, 1, 40) })), ["r8"]) // 7 days earn it back
  assert.deepEqual(codes(run({ r14: wp(40, 2, 41) })), ["r8"]) // 14 days do
  assert.deepEqual(codes(run({ r14: wp(40, 1, 40) })), ["r8"]) // exactly 1.00 is not red
  assert.deepEqual(codes(run({ r7: wp(0, 0, 0) })), ["r8"]) // no ad spend is not red
  assert.deepEqual(codes(run({ r7: null })), ["r8"]) // nor is a product Google didn't show
  assert.deepEqual(codes(run({ today7: wp(28.1, 1, 45) })), ["r8"]) // a sale today stops it
  assert.deepEqual(codes(run({ today7: null })), ["r8"])
  assert.deepEqual(codes(run({ d30: wp(25.99, 1, 30) })), []) // under the store's threshold of £26
  assert.deepEqual(codes(run({ d30: wp(26, 1, 30) })), ["r14"])
})

// Owner, 1 Jan 2027, on a draft with $5.97 in 7 days and one with $2.59: "these only when 30+ spend both days 7 days and 14
// days red otherwise not enough data yet"
test("under €30 ad spend in the 7 or the 14 days: not enough data yet, so no draft, and the line says so", () => {
  for (const o of [{ r7: wp(25.99, 0, 0) }, { r7: wp(2.59, 0, 0), r14: wp(5.06, 0, 0) }, { r7: wp(26, 0, 0), r14: wp(25.99, 0, 0) }]) {
    const list = run(o)
    assert.deepEqual([codes(list), list.map(actionOf).includes("draft")], [["r8"], false])
    assert.match(list[0].why.join("\n"), /7 and 14 days are red, but that is not enough data yet to draft it: £[\d.]+ ad spend in 7 days and £[\d.]+ in 14 days\. Both need £26\.00 \(€30\)\.$/)
  }
  assert.deepEqual(codes(run({ r7: wp(26, 0, 0), r14: wp(26, 0, 0) })), ["r14"]) // exactly €30 counts
  // No "not enough data" on a product that isn't red, or that is drafted
  assert.doesNotMatch(run({ r7: wp(5, 1, 40) })[0].why.join(" "), /not enough data/)
  assert.doesNotMatch(run()[0].why.join(" "), /not enough data/)
  // The owner's choice at 30-day ROAS 1.9+ needs it too, and a price change under 7 days ago doesn't turn it into a "wait" line
  assert.deepEqual(codes(run({ ...well, r7: wp(25.99, 0, 0) })), [])
  const priceChanges = [{ store: S, product_id: "1", at: "2026-12-27T09:00:00Z", kind: "price", old_value: "59.95", new_value: "64.95" }]
  assert.deepEqual(codes(run({ r7: wp(25.99, 0, 0) }, { priceChanges })), ["r8"])
  // Sold before, nothing in 30 days: a check again, with the same reason
  const [check] = run({ r7: wp(6, 0, 0), r14: wp(22, 0, 0), d30: wp(60, 0, 0, { ad_clicks: 400 }) })
  assert.deepEqual([check.id.split("|").pop(), actionOf(check)], ["r10", "watch"])
  assert.match(check.why.join(" "), /not enough data yet to draft it: £6\.00 ad spend in 7 days and £22\.00 in 14 days/)
  // SOP hard rules don't wait for it
  assert.deepEqual(codes(run({ r7: wp(5, 0, 0), r14: wp(10, 0, 0), life: wp(90, 2, 80) })), ["r12"])
})

test("two products with one name (listed again): the old one's few unsold euros don't make the good one red", () => {
  const two = (a, b) => [a, { ...b, product_ids: ["2"] }]
  const good7 = wp(28, 1, 45), good14 = wp(30, 2, 90), old = wp(2, 0, 0)
  const x = (o = {}) => input({}, { d30: [wp(60, 3, 100, { product_ids: ["1", "2"] })], d14: two(good14, old), d7: two(good7, old), red7: { ...win("2026-12-24"), products: two(good7, old) }, red14: { ...win("2026-12-17"), products: two(good14, old) }, ...o })
  assert.deepEqual(codes(buildAlerts(x())), ["r8"])
  // Each of the three periods counts both, whichever comes last in the list
  const red = two(wp(28, 0, 0), old)
  for (const good of ["d7", "red7", "red14"]) for (const flip of [false, true]) {
    const rows = flip ? two(good7, old).reverse() : two(good7, old)
    const all = { d7: red, red7: { ...win("2026-12-24"), products: red }, red14: { ...win("2026-12-17"), products: red } }
    assert.deepEqual(codes(buildAlerts(x({ ...all, [good]: good === "d7" ? rows : { ...all[good], products: rows } }))), ["r8"], good)
  }
  // Really red together: a draft, with the ad spend of both in its numbers
  const [a] = buildAlerts(x({ d7: red, red7: { ...win("2026-12-24"), products: red }, red14: { ...win("2026-12-17"), products: two(wp(30, 1, 20), old) } }))
  assert.match(a.why.join("\n"), /Last 7 days \(24 Dec to 30 Dec\): £30\.00 ad spend, 0 sold, ROAS 0\.00x.*\nLast 14 days \(17 Dec to 30 Dec\): £32\.00 ad spend, 1 sold, ROAS 0\.63x/)
  // Another store's product never counts
  const other = { ...wp(500, 0, 0), store: "Walsh & Farley" }
  assert.deepEqual(codes(run({}, { red7: { ...win("2026-12-24"), products: [wp(28, 1, 45), other] } })), ["r8"])
})

test("refunds are never taken off ROAS: refunded sales still count as sales", () => {
  assert.deepEqual(codes(run({ r7: wp(27.2, 1, 40, { refunds: 40 }) })), ["r8"])
})

test("a window that didn't load: the rule doesn't run, and that store gets no advice", () => {
  for (const extra of [{ red7: null }, { red14: null }, { red7: undefined, red14: undefined }]) assert.deepEqual(codes(run({}, extra)), ["r8"])
  const ok = { errors: [], incomplete_sales: [] }
  assert.deepEqual(Array.from(incompleteStores([ok, ok, null], [S])), [S])
  assert.deepEqual(run({}, { incomplete: new Set([S]) }), [])
})

test("a store without ad spend per product (Lumé): nothing changes", () => {
  const l = (w) => ({ ...w, store: LUME, ad_spend: null, roas: null })
  const x = input()
  const lume = { ...x, stores: [{ ...stores[0], store: LUME, product_level_spend: false }], d30: [l(set.d30)], d14: [l(set.r14)], d7: [l(set.today7)], life: [l(set.life)], red7: { ...x.red7, products: [l(set.r7)] }, red14: { ...x.red14, products: [l(set.r14)] } }
  assert.deepEqual(buildAlerts(lume), [])
})

test("the order: SOP rules 1, 4 and 5 first, then the season, then this one", () => {
  assert.deepEqual(codes(run({ d30: wp(60, 0, 0), life: wp(60, 0, 0) })), ["r1"])
  assert.deepEqual(codes(run({ life: wp(90, 2, 80) })), ["r12"])
  assert.deepEqual(codes(run({ r14: wp(40, 0, 0), d30: wp(60, 1, 50, { ad_clicks: 40 }) })), ["r5"])
  const season = () => ({ category: "Coats & Jackets", status: "off_season", growth: -0.5 })
  assert.deepEqual(codes(run({}, { season })), ["r13"])
  // Sold before, nothing in 30 days: both red too, so a draft and no longer "check it yourself"
  assert.deepEqual(codes(run({ r14: wp(40, 0, 0), d30: wp(60, 0, 0, { ad_clicks: 400 }) })), ["r14"])
})

test("it waits 7 days after a price change, and when the price changes couldn't be read", () => {
  const priceChanges = [{ store: S, product_id: "1", at: "2026-12-27T09:00:00Z", kind: "price", old_value: "59.95", new_value: "64.95" }]
  const [held, ...more] = run({}, { priceChanges })
  assert.equal(more.length, 0)
  assert.deepEqual([codes([held])[0], actionOf(held), held.issue], ["wait", "watch", "7 and 14 days red, but its price changed on 27 Dec"])
  assert.match(held.why.join(" "), /14 days \(17 Dec to 30 Dec\): £40\.00 ad spend.*until 3 Jan/)
  assert.deepEqual(codes(run({}, { priceChanges, now: "2027-01-03T10:00:00Z" })), ["r14"])
  assert.deepEqual(codes(run({}, { priceChangesUnread: true })), ["wait"])
  assert.ok(WAIT_RULES.has(RED_RULE) && WAIT_RULES.has("Season over (Kevin)")) // what the apply step checks again
  // The owner's choice at 1.9+ isn't offered during the price test either
  assert.deepEqual(codes(run(well, { priceChanges })), [])
})

test("30-day ROAS 1.9 or higher: the same line, but the owner decides", () => {
  const [a] = run(well)
  assert.deepEqual([codes([a])[0], a.rule, a.optional, actionOf(a), a.label], ["r14", RED_RULE, true, "draft", "Draft: 7 and 14 days red, 30 days 3.17x"])
  assert.match(a.why[0], /But its 30 days are 3\.17x, and Kevin, 9 Dec 2026: "Roas 1\.9\+ niet draften"\. So you decide\.$/)
  assert.ok(a.why.some((w) => w.startsWith("Last 14 days (17 Dec to 30 Dec)")) && a.source)
  assert.equal(batchNeeded(a), false) // never ticked by itself, never a place in the 15%
  assert.equal(productStatuses(input(well), [a]).get(`${S}|Men's Wool Coat`).verdict, "review")
  const reds = (rev) => run({ d30: wp(60, 2, rev) }).find((y) => /r14$/.test(y.id))
  assert.equal(reds(113.9).optional, undefined) // 1.898
  assert.equal(reds(114).optional, true) // 1.90
})

test("the owner's choice hides no other fix of the product, and only a real draft hides it", () => {
  const [a] = run(well)
  const sign = () => "£", p = { product_name: a.product, store: S, product_ids: ["1"] }
  const raise = priceAlerts([{ ...p, current_price: 49.95, suggested_price: 54.95, change_pct: 10, rule: "COGS", rule_id: "cogs_target", reason: "COGS is 36%", priority: "normal", cooldown_until: null, metrics: { roas: 3.2, be_roas: 1.6, units_sold: 4, ad_spend: 60, margin_pct: 50 } }], sign)
  const type = productTypeAlerts([{ id: 1, store: S, title: a.product, adminUrl: "#", issues: [], typeFix: { from: "", to: "Coat" } }])
  const chart = chartLabelAlerts([{ store: S, productId: "1", title: a.product, status: "ACTIVE", from: ["S"], to: ["S (UK 8/10)"] }])
  const excl = excludeAlerts([{ store: S, product_id: "1", title: a.product, from: "2026-12-01", to: "2026-12-30", read_at: NOW, limit: 40, colours: [{ name: "Navy", ids: ["shopify_UK_1_2"], spend: 44, clicks: 20 }] }], [set.d30], stores, { from: "2026-12-02", to: "2026-12-31" })
  for (const fix of [raise, type, chart, excl]) for (const list of [[a, ...fix], [...fix, a]]) assert.deepEqual(onePerProduct(list).keep, list)
  // the normal one does what every draft does
  const [real] = run()
  for (const fix of [raise, type, chart, excl]) assert.deepEqual(onePerProduct([...fix, real]).keep, [real])
  const r2 = { ...real, id: `${S}|${a.product}|r2` }
  assert.deepEqual(onePerProduct([a, r2]).keep, [r2])
})

test("next to a 'keep an eye on it' line of the same product only the choice is shown, on both pages", () => {
  const o = { d30: wp(60, 3, 126), r14: wp(40, 0, 0) } // ROAS 2.10, no sale in 14 days: SOP rule 10 says "check it"
  const list = run(o)
  assert.deepEqual(codes(list), ["r10", "r14"])
  assert.deepEqual(codes(onePerProduct(list).keep), ["r14"])
  assert.equal(productStatuses(input(o), list).get(`${S}|Men's Wool Coat`).rule.startsWith(RED_RULE), true)
  // ROAS falls 30 → 14 → 7 days: rule 9's raise stays, and All products names that one
  const falls = run({ d30: wp(60, 3, 126) })
  assert.deepEqual(codes(onePerProduct(falls).keep), ["r9", "r14"])
  assert.match(productStatuses(input({ d30: wp(60, 3, 126) }), falls).get(`${S}|Men's Wool Coat`).rule, /^SOP rule 9/)
})

test("SOP rules 2 and 3 don't repeat a draft, but they do come next to the owner's choice", () => {
  const old = { live: [{ store: S, id: 1, title: "Men's Wool Coat", publishedAt: "2026-05-01T00:00:00Z" }], d60: [set.d30], d90: [wp(70, 1, 190)] }
  assert.deepEqual(codes(run({}, old)), ["r14"])
  assert.deepEqual(codes(run(well, old)).sort(), ["r14", "r2"])
})

test("'Mark done' on the owner's choice doesn't hide the real draft later", () => {
  const [choice] = run(well), [real] = run()
  assert.equal(choice.id, real.id)
  const done = new Set([alertDoneKey(choice)])
  assert.ok(markedDone(choice, done))
  assert.equal(markedDone(real, done), false)
  assert.equal(alertState(real, new Set(), { [`${S}|1`]: { status: "draft", since: null } }).state, "done")
})

// ---- The pages: which periods they ask for, and what they show. One product per kind, the same answer in both lists
globalThis.setInterval = () => 0
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 100) t.unref(); return t }
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, confirm: () => true, alert: (m) => assert.fail(m), location: { search: "", hash: "" }, matchMedia: () => ({ matches: false }) }
globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" }
const ago = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const row = (id, name, spend, units, rev) => wp(spend, units, rev, { product_name: name, product_ids: [String(id)] })
const both = (a, b) => [row(1, "Red Coat", ...a), row(2, "Good Coat", ...b)]
const none = [0, 0, 0]
const catalogs = () => ({
  [`${ago(29)} ${ago(0)}`]: both([60, 2, 90], [60, 4, 190]), [`${ago(13)} ${ago(0)}`]: both([41, 1, 25], [41, 1, 25]), [`${ago(6)} ${ago(0)}`]: both([28, 0, 0], [28, 0, 0]),
  [`${ago(13)} ${ago(7)}`]: both([26, 1, 25], [26, 1, 25]), [`${ago(7)} ${ago(1)}`]: both([27, 0, 0], [27, 0, 0]), [`${ago(14)} ${ago(1)}`]: both([40, 1, 25], [40, 1, 25]),
})
let asked = [], broken = null, sent = [], changed = [], log = [], sellers = []
globalThis.fetch = async (url, init) => {
  const u = new URL(String(url), "https://dash.test")
  if (init?.method === "POST" && u.pathname.endsWith("/job")) { sent.push(JSON.parse(init.body)); return Response.json({ ok: true, total: 1 }) }
  if (u.pathname === "/api/product-actions/changes") return Response.json({ rows: log })
  if (u.pathname === "/api/product-actions/run") return Response.json({ runs: [], changed: { [S]: changed }, drafts: {} })
  if (u.pathname !== "/api/product-catalog") return Response.json({})
  const k = `${u.searchParams.get("from")} ${u.searchParams.get("to")}`
  asked.push(k)
  if (k === broken) return Response.json({ error: "timeout" }, { status: 500 })
  return Response.json({ products: [...(catalogs()[k] || both([200, 9, 500], [200, 9, 700])), ...sellers], stores, errors: [], incomplete_sales: [], generated_at: "2026-12-31T09:20:00Z" })
}
const { AlertsTab } = await load("src/components/product-actions/AlertsTab.tsx")
const { RulesTab } = await load("src/components/product-actions/RulesTab.tsx")
const show = async (Tab) => { asked = []; const page = open(Tab); await page.settle(); return page }
const pick = (page, name) => page.all((p) => p.label === `Select "${name}"`)[0]
const button = (page, text) => page.all((p) => p.onClick && textOf(p.children).startsWith(text))[0]

test("To do: the red one is in the batch, the good one under Optional; the draft is sent with this rule's name", async () => {
  const page = await show(AlertsTab)
  button(page, "Select all 1").onClick()
  assert.equal(pick(page, "Red Coat").on, true)
  assert.equal(pick(page, "Good Coat").on, false)
  const card = textOf(page.all((p) => p["aria-label"] === `${S}: today's batch`)[0].children)
  assert.match(card, /Draft: 7 and 14 days red(?!,)/)
  assert.match(card, /Draft: 7 and 14 days red, 30 days 3\.17x/)
  page.all((p) => p["aria-expanded"] === false && textOf(p.children).startsWith("Red Coat"))[0].onClick()
  const opened = textOf(page.all((p) => /callout/.test(p.className || ""))[0].children)
  assert.match(opened, /Why: Red = ROAS under 1 on ad spend, with £26\.00 \(€30\) or more ad spend in both periods \(your rule, 1 Jan 2027\)\. Kevin, 22 Dec 2026/)
  assert.match(opened, /Numbers:Last 7 days \(.*£27\.00 ad spend, 0 sold, ROAS 0\.00x.*Last 14 days \(.*£40\.00 ad spend, 1 sold, ROAS 0\.63x.*Where from: Shopify orders and Google ad spend, whole days, .*read 31 Dec, 10:20/)
  await button(page, "Approve and apply 1").onClick()
  assert.deepEqual(sent.map((x) => [x.store, x.items.map((i) => [i.kind, i.product_ids, i.rule])]), [[S, [["draft", ["1"], RED_RULE]]]])
})

test("a size name changed today doesn't make a draft 'applied', a draft does", async () => {
  const row = (kind, id) => ({ product_id: id, title: null, kind, old_value: "a", new_value: "b", reason: "x", applied_at: new Date().toISOString() })
  changed = [row("title", "1"), row("title", "2")]
  const still = await show(AlertsTab)
  assert.ok(pick(still, "Red Coat") && pick(still, "Good Coat")) // both can still be ticked
  changed = [row("draft", "1"), row("draft", "2")]
  const gone = await show(AlertsTab)
  assert.equal(pick(gone, "Red Coat") || pick(gone, "Good Coat"), undefined)
  changed = []
})

// Owner, 1 Jan 2027: "back live i put manuall drafted since their 7 14 days roas is bad". Every draft is the owner's own click
test("a product the owner drafted never comes back as a fix, whatever the reason was and however well it sold", async () => {
  const reasons = ["Season over (Kevin)", "Coach rule", "Under 3 sales, ROAS too low", "Owner: under 3 sales in 30 days, ROAS under 1.9", "Drafting SOP rule 4", RED_RULE]
  sellers = reasons.map((_, i) => row(10 + i, `Sold Coat ${i}`, 20, 3, 150))
  log = reasons.map((r, i) => ({ at: "2026-12-21T12:44:00Z", store: S, product: `Sold Coat ${i}`, product_id: String(10 + i), kind: "draft", old_value: "active", new_value: "draft", reason: `Product Actions: ${r}`, by: "Product Actions (approved)" }))
  const page = await show(AlertsTab)
  assert.ok(pick(page, "Red Coat")) // the page did load its fixes
  const all = textOf(page.all((p) => p["aria-label"] === `${S}: today's batch`)[0].children)
  assert.doesNotMatch(all, /back live|live again|Sold Coat/i)
  assert.equal(page.all((p) => /^Select "Sold Coat/.test(p.label || "")).length, 0)
  log = []; sellers = []
})

test("All products gives the same answer: Draft and Review", async () => {
  const page = await show(RulesTab)
  const line = (name) => page.all((p) => p.className?.startsWith?.("cursor-pointer") && textOf(p.children).includes(name))[0]
  assert.match(textOf(line("Red Coat").children), /^Draft/)
  assert.match(textOf(line("Good Coat").children), /^Review/)
  line("Red Coat").onClick()
  assert.match(textOf(line("Red Coat").children), /Coach rule: 7 and 14 days red: ROAS 0\.00x over 7 days and 0\.63x over 14 days, 30 days 1\.50x/)
})

test("one of the two periods can't be read: no advice on either page, and both say so", async () => {
  for (const k of [`${ago(7)} ${ago(1)}`, `${ago(14)} ${ago(1)}`]) for (const Tab of [AlertsTab, RulesTab]) {
    broken = k
    const page = await show(Tab)
    assert.ok(asked.includes(k))
    assert.equal(pick(page, "Red Coat") || pick(page, "Good Coat"), undefined)
    assert.ok(page.all((p) => /Not all sales or ad spend of .* could be read just now/.test(textOf(p.children))).length, k)
  }
  broken = null
})

test("the hourly warm-up builds every period both pages open with", async () => {
  const names = { "@/lib/session": ["createSession", "SESSION_COOKIE"], "@/lib/shipgoods-store": ["syncShipgoods"], "@/lib/shipgoods": ["syncProductCatalog"], "@/lib/refund-control": ["checkRefunds"], "@/lib/refund-pnl": ["refreshRecentRefunds"], "@/lib/refund-link": ["linkAndMergeRefunds"], "@/lib/store-credit": ["checkUsedCredits"], "@/lib/cron-health": ["cronLogged"], "@/lib/claude-key": ["checkClaudeKey"], "@/lib/store-sales-server": ["syncStoreOrders"], "@/lib/links-1688": ["findNextLink"] }
  for (const [file, list] of Object.entries(names)) {
    stub(file, list)
    for (const n of list) app[n] = async () => ({})
  }
  app.cronLogged = (_name, f) => f
  process.env.CRON_SECRET = "test"
  const opened = new Set()
  for (const Tab of [AlertsTab, RulesTab]) { await show(Tab); for (const k of asked) opened.add(k) }
  const { GET } = await load("src/app/api/cron/warm/route.ts")
  const { NextRequest } = await import("next/server.js")
  asked = []
  await GET(new NextRequest("https://dash.test/api/cron/warm", { headers: { authorization: "Bearer test" } }))
  const warm = new Set(asked.map((k) => (k === "null null" ? `${ago(29)} ${ago(0)}` : k))) // no dates = the last 30 days
  assert.equal(opened.size, 9)
  assert.deepEqual(Array.from(opened).filter((k) => !warm.has(k)), [])
  // And the three the product check on Insights shows, so its 30 days are never older than its 7 (1 Jan 2027)
  assert.deepEqual([7, 14, 30].map((n) => `${ago(n)} ${ago(1)}`).filter((k) => !warm.has(k)), [])
})
