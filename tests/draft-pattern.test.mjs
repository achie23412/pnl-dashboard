// How the owner drafts, learned from his own drafts (owner, 1 Jan 2027: "learn from the data what we drafted and why and find
// that pattern so you can learn it to do this automatic keep learning"): what counts as his choice, how the limits are checked,
// the line in Product Actions, the panel, and the morning run. Made-up products. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { app, fakeDb, load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

const S = "Carter & Collins", W = "Walsh & Farley"
stub("@/lib/live", ["useLiveReload", "fireLive", "isChangeRequest"])
stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/windsor", ["freshDateTo", "fetchWindsor", "fetchShopifyRevenueAndRefunds", "fetchGoogleProductDaily", "fetchGoogleProductSpend", "fetchGoogleVariantRows", "forgetVariantDays", "fetchGoogleVariantDaily", "fetchShopifyOrderTotals", "fetchShopifyRevenue", "zonedToUtc", "dayIn", "shiftDay", "fetchMetaSpend", "fetchTikTokSpend", "fetchGoogleAdsSpend"])
stub("@/lib/store-sales-server", ["readShopifyOrders", "storeOrders", "syncStoreOrders", "storeUnits"])
stub("@/lib/shopify-sessions", ["getShopifyToken", "hasAnySessionsCredentials", "fetchShopifySessions"])
stub("@/lib/auth-role", ["getRole"])
Object.assign(app, { useLiveReload: () => null, fireLive() {}, isChangeRequest: () => false })
const P = await load("src/lib/draft-pattern.ts")
const A = await load("src/lib/product-alerts.ts")
const { FIRST_LIMITS, addDays, checkPattern, fitsPattern, liveOn, numbersOn, patternRule, sameLimits } = P

// ---- The numbers ----
const n = (o = {}) => ({ units30: 2, spend30: 60, spend14: 35, roas14: 1.2, roas7: 0, ...o })

test("a product fits when it sold, both ROAS are under the lines and the ad spend reaches both amounts", () => {
  const fits = (o) => fitsPattern(n(o), FIRST_LIMITS)
  assert.equal(fits(), true)
  assert.deepEqual([fits({ units30: 0 }), fits({ roas7: 1 }), fits({ roas14: 1.9 }), fits({ spend14: 19.99 }), fits({ spend30: 29.99 })], [false, false, false, false, false])
  assert.deepEqual([fits({ roas7: 0.99 }), fits({ roas14: 1.89 }), fits({ spend14: 20 }), fits({ spend30: 30 })], [true, true, true, true])
})

test("whole days before the day itself; sales without ad spend are no low ROAS", () => {
  const d = (day, spend, units, sales) => ({ day, spend, units, sales })
  const p = { store: S, id: "1", days: [d("2026-12-20", 500, 9, 900), d("2026-12-19", 10, 1, 30), d("2026-12-13", 10, 0, 0), d("2026-12-12", 20, 1, 10), d("2026-12-06", 5, 0, 0), d("2026-12-05", 40, 2, 100), d("2026-11-20", 1, 0, 0), d("2026-11-19", 300, 1, 50)] }
  assert.deepEqual(numbersOn(p, "2026-12-20"), { units30: 4, spend30: 86, spend14: 45, roas14: 40 / 45, roas7: 1.5 })
  assert.deepEqual(numbersOn(undefined, "2026-12-20"), { units30: 0, spend30: 0, spend14: 0, roas14: 0, roas7: 0 })
  assert.equal(numbersOn({ ...p, days: [d("2026-12-19", 0, 1, 30)] }, "2026-12-20").roas7, Infinity)
})

test("live on a day: the last change before it, else the first after it, else now", () => {
  const e = (at, kind) => ({ store: S, id: "1", at: `${at}T10:00:00Z`, kind, own: false })
  assert.equal(liveOn([], true, "2026-12-20"), true)
  assert.equal(liveOn([], false, "2026-12-20"), false)
  assert.equal(liveOn([e("2026-12-25", "draft")], false, "2026-12-20"), true) // drafted later, so still live then
  assert.equal(liveOn([e("2026-12-25", "live")], true, "2026-12-20"), false)
  assert.equal(liveOn([e("2026-12-18", "live"), e("2026-12-10", "draft")], false, "2026-12-20"), true)
  assert.equal(liveOn([e("2026-12-10", "live"), e("2026-12-18", "draft")], true, "2026-12-20"), false)
  assert.equal(liveOn([e("2026-12-20", "draft")], false, "2026-12-20"), true) // the day itself: still live in the morning
})

// ---- His drafts against what he kept ----
const TODAY = "2027-01-01"
// A product with the same ad spend every day for 40 days and one sale `ago` days back
const flat = (id, perDay, ago, sale, store = S) => ({ store, id: String(id), days: Array.from({ length: 40 }, (_, i) => { const day = addDays(TODAY, -i - 1); return { day, spend: perDay, units: i + 1 === ago ? 1 : 0, sales: i + 1 === ago ? sale : 0 } }) })
const ev = (id, day, kind = "draft", own = true, store = S) => ({ store, id: String(id), at: `${day}T09:00:00Z`, kind, own })
const check = (o) => checkPattern({ products: [], events: [], liveNow: new Set(), today: TODAY, since: "2026-11-15", limits: FIRST_LIMITS, ...o })
const keys = (...ids) => new Set(ids.map((i) => `${S}|${i}`))

test("only his own drafts of products that sold count; what he left live that day in that store is 'kept'", () => {
  const products = [flat(1, 2, 20, 50), flat(2, 2, 20, 50), flat(3, 2, 3, 200), flat(4, 2, 99, 0), flat(5, 2, 20, 50, W), flat(6, 2, 20, 50), flat(7, 0.5, 20, 50)]
  const events = [ev(1, "2026-12-30"), ev(4, "2026-12-30"), ev(7, "2026-12-30"), ev(6, "2026-12-29", "draft", false)]
  const c = check({ products, events, liveNow: new Set([...keys(2, 3), `${W}|5`]) })
  // 4 never sold and 7 had €15 in 30 days: nothing to judge. 6 was an approved advice line. 5 is in a store he didn't look at
  assert.deepEqual([c.drafted, c.found, c.kept, c.from, c.to], [1, 1, 1, "2026-12-30", "2026-12-30"])
  assert.equal(c.next, null)
  // Drafted later by anyone: he didn't keep it
  const later = check({ products, events: [...events, ev(2, "2026-12-31", "draft", false)], liveNow: keys(3) })
  assert.deepEqual([later.found, later.kept], [1, 0])
  // Already a draft that day: not kept either
  assert.equal(check({ products, events: [...events, ev(2, "2026-12-20", "draft", false)], liveNow: keys(3) }).kept, 0)
  assert.equal(check({ products, events: [ev(6, "2026-12-29", "draft", false)], liveNow: keys(1, 2, 3) }), null) // no draft of his own
  assert.equal(check({ products, events: [ev(1, "2026-11-14")], liveNow: keys(2) }), null) // longer ago than it learns from
})

test("more than 50 own drafts in one store on one day is a clean-up, not a choice per product", () => {
  const many = (k) => ({ products: Array.from({ length: k }, (_, i) => flat(i + 1, 2, 20, 50)), events: Array.from({ length: k }, (_, i) => ev(i + 1, "2026-12-30")) })
  assert.equal(check(many(50)).drafted, 50)
  assert.equal(check(many(51)), null)
})

test("the week after: products that fit and stayed live, counted once from the first day", () => {
  const sold = { ...flat(2, 2, 99, 0) } // fits from 9 Dec (the first logged change), sells again on 12 Dec
  sold.days = sold.days.map((d) => (d.day === "2026-12-01" ? { ...d, units: 1, sales: 20 } : d.day === "2026-12-12" ? { ...d, units: 1, sales: 60 } : d))
  const none = flat(3, 2, 31, 20) // its sale was on 1 Dec
  const little = { ...sold, id: "4", days: sold.days.map((d) => (d.day === "2026-12-12" ? { ...d, sales: 20 } : d)) } // sold, but at ROAS 1.43
  const gone = { ...none, id: "5" }, events = [ev(9, "2026-12-09"), ev(5, "2026-12-14", "draft", false), ev(1, "2026-12-24")]
  const c = check({ products: [flat(1, 2, 20, 50), sold, none, little, gone], events, liveNow: keys(2, 3, 4) })
  assert.deepEqual(c.after, { products: 3, none: 1, back: 1 }) // 1 (fits from 20 Dec) and 5 were drafted within the week
})

// ---- Learning: he starts to draft earlier than the limits say ----
// 6 days with 4 own drafts each at 14-day ROAS 2.0, and good sellers he keeps
const moved = () => {
  const products = [], events = [], live = []
  let id = 1
  for (let d = 0; d < 6; d++) for (let i = 0; i < 4; i++) {
    const day = addDays("2026-12-20", d), sale = addDays(day, -10)
    products.push({ store: S, id: String(id), days: Array.from({ length: 30 }, (_, k) => { const x = addDays(day, -k - 1); return { day: x, spend: 3, units: x === sale ? 1 : 0, sales: x === sale ? 84 : 0 } }) })
    events.push(ev(id++, day))
  }
  for (let i = 0; i < 10; i++) { products.push({ ...flat(900 + i, 3, 0, 0), days: flat(0, 3, 0, 0).days.map((d) => ({ ...d, units: 1, sales: 12 })) }); live.push(900 + i) }
  return { products, events, liveNow: keys(...live) }
}

test("other limits are only offered when they fit his drafts clearly better, on enough drafts and days", () => {
  const c = check(moved())
  assert.deepEqual([c.drafted, c.found, c.kept, c.unseen], [24, 0, 0, 24])
  assert.deepEqual([c.next.limits, c.next.found, c.next.kept], [{ ...FIRST_LIMITS, roas14: 2.2 }, 24, 0]) // only the one line that has to move
  assert.equal(check({ ...moved(), limits: c.next.limits }).next, null) // in use: nothing more to ask
  const few = moved(); few.events = few.events.slice(0, 19)
  assert.equal(check(few).next, null)
  const days = moved(); days.events = days.events.map((e, i) => (i >= 16 ? { ...e, at: `2026-12-${20 + (i % 4)}T09:00:00Z` } : e))
  assert.equal(check(days).next, null) // 4 days
})

test("the words name the limits and the counts", () => {
  assert.equal(P.limitText(FIRST_LIMITS), "ROAS under 1 over 7 days and under 1.9 over 14 days, on €20 or more ad spend in those 14 days and €30 or more in 30 days, with at least 1 sale in 30 days")
  const c = { from: "2026-12-12", to: "2026-12-31", drafted: 34, found: 30, kept: 1, unseen: 27, after: { products: 17, none: 12, back: 5 }, next: null }
  const r = patternRule({ limits: FIRST_LIMITS, check: c, checked_at: null })
  assert.deepEqual(r.seen, ["30 of the 34 products you drafted yourself (12 Dec to 31 Dec) had numbers like this. You kept 1 other that had them too", "Of 17 that fit and stayed live for another 7 days, 12 sold nothing and 5 came back to ROAS 1.9 or more"])
  assert.deepEqual(patternRule({ limits: FIRST_LIMITS, check: null, checked_at: null }).seen, [])
  assert.equal(r.fits(n()), true)
})

// ---- The line in Product Actions ----
const NOW = "2026-12-31T10:00:00Z"
const stores = [{ store: S, revenue: 0, ad_spend: 0, roas: null, be_roas: null, product_level_spend: true, spend_threshold: 27, currency: "GBP" }] // £0.90 per €
const wp = (spend, units, rev, o = {}) => ({ product_name: "Men's Wool Coat", store: S, units_sold: units, sales_revenue: rev, ad_spend: spend, ad_clicks: 90, roas: spend > 0 ? rev / spend : null, be_roas: null, cogs_usd: null, product_ids: ["1"], ...o })
const win = (from, p) => ({ from, to: "2026-12-30", read_at: "2026-12-31T09:20:00Z", products: p ? [p] : [] })
const set = { r7: wp(10, 0, 0), r14: wp(30, 1, 40), today7: wp(11, 0, 0), d30: wp(50, 3, 150), life: wp(200, 9, 500) }
const pattern = patternRule({ limits: FIRST_LIMITS, check: null, checked_at: null })
const input = (o = {}, extra = {}) => { const x = { ...set, ...o }; return { d30: [x.d30], d14: [x.r14], d7: [x.today7], prev7: [wp(30, 1, 25)], stores, life: [x.life], red7: win("2026-12-24", x.r7), red14: win("2026-12-17", x.r14), now: NOW, pattern, ...extra } }
const run = (o, extra) => A.buildAlerts(input(o, extra))
const codes = (list) => list.map((a) => a.id.split("|").pop())

test("the line: an offer with every number, never ticked by itself and never a verdict", () => {
  const [a, ...more] = run()
  assert.equal(more.length, 0)
  assert.deepEqual([codes([a])[0], a.rule, a.label, a.optional, A.actionOf(a), a.severity], ["r15", "Fits how you draft", "Fits how you draft", true, "draft", "info"])
  assert.equal(a.issue, "ROAS 0.00x over 7 days and 1.33x over 14 days, 30 days 3.00x")
  assert.deepEqual(a.why.slice(1), ["Last 7 days (24 Dec to 30 Dec): £10.00 ad spend, 0 sold, ROAS 0.00x. With today in it: ROAS 0.00x", "Last 14 days (17 Dec to 30 Dec): £30.00 ad spend, 1 sold, ROAS 1.33x", "Last 30 days, with today: £50.00 ad spend, 3 sold, ROAS 3.00x"])
  assert.match(a.source, /^Shopify orders and Google ad spend, whole days, 24 Dec to 30 Dec and 17 Dec to 30 Dec, read 31 Dec, 10:20\.$/)
  assert.equal(a.caveat, "Not ticked by itself: a sure draft is 7 and 14 days red on £27.00 (€30) or more ad spend in both (your rule, 1 Jan 2027).")
  assert.equal(A.batchNeeded(a), false)
  assert.equal(A.productStatuses(input(), [a]).get(`${S}|Men's Wool Coat`).verdict, "review")
  assert.deepEqual(run({}, { pattern: null }), []) // not read = no such line
})

test("the limits are in €, in the store's own currency, and a sale today takes it off", () => {
  assert.deepEqual(codes(run({ r14: wp(18, 1, 20) })), ["r15"]) // £18 = €20
  assert.deepEqual(codes(run({ r14: wp(17.99, 1, 20) })), [])
  assert.deepEqual(codes(run({ d30: wp(27, 3, 90) })), ["r15"]) // £27 = €30
  assert.deepEqual(codes(run({ d30: wp(26.99, 3, 90) })), [])
  assert.deepEqual(codes(run({ today7: wp(11, 1, 50) })), [])
  assert.deepEqual(codes(run({ r7: wp(10, 1, 10) })), []) // 7 days at 1.00
  assert.deepEqual(codes(run({ r7: null, today7: wp(0, 0, 0) })), ["r15"]) // Google stopped showing it
  assert.deepEqual(codes(run({ r7: null, today7: wp(0, 1, 50) })), []) // sold without ads
  assert.deepEqual(codes(run({}, { red7: null })), [])
  assert.deepEqual(codes(run({}, { incomplete: new Set([S]) })), [])
})

test("a real rule goes first; the product's own price fix stays next to it", () => {
  const red = { r7: wp(28, 0, 0), r14: wp(40, 1, 20), today7: wp(28, 0, 0) }
  assert.deepEqual(codes(run({ ...red, d30: wp(60, 2, 90) })), ["r14"])
  assert.deepEqual(codes(run({ ...red, d30: wp(60, 4, 190) })), ["r14"]) // the owner's choice at 30-day ROAS 1.9+: one offer, not two
  assert.deepEqual(codes(run({ life: wp(90, 2, 80) })), ["r12"])
  const low = run({ d30: wp(60, 2, 90) }) // sells under 1.9: Kevin's "change the price" line, and the offer
  assert.deepEqual(codes(low), ["r8", "r15"])
  assert.deepEqual(codes(A.onePerProduct(low).keep), ["r15"])
  assert.match(low[1].caveat, /Kevin's advice while it sells and its 30-day ROAS is under 1\.9: change the price first, don't draft\.$/) // it stands in for that line
  assert.doesNotMatch(run()[0].caveat, /Kevin/) // 30 days at 3.00
  const raise = A.priceAlerts([{ product_name: "Men's Wool Coat", store: S, product_ids: ["1"], current_price: 49.95, suggested_price: 54.95, change_pct: 10, rule: "COGS", rule_id: "cogs_target", reason: "COGS is 36%", priority: "normal", cooldown_until: null, metrics: { roas: 3, be_roas: 1.6, units_sold: 3, ad_spend: 50, margin_pct: 40 } }], () => "£")
  assert.deepEqual(A.onePerProduct([...raise, ...run()]).keep.length, 2)
})

// 16 of his 34 drafts were within 7 days of a price change, so it doesn't wait for one. It says so
test("a price change under 7 days ago is said on the line", () => {
  const priceChanges = [{ store: S, product_id: "1", at: "2026-12-27T09:00:00Z", kind: "price", old_value: "59.95", new_value: "64.95" }]
  assert.match(run({}, { priceChanges })[0].caveat, /Its price changed on 27 Dec, so that price is still being tested\.$/)
  assert.match(run({}, { priceChangesUnread: true })[0].caveat, /couldn't be read/)
  assert.equal(A.WAIT_RULES.has(A.PATTERN_RULE), false)
  assert.equal(A.alertState(run()[0], new Set([A.alertDoneKey(run()[0])]), {}).state, "done") // Mark done = he keeps it
})

// ---- Reading and saving ----
const server = await load("src/lib/draft-pattern-server.ts")
const day = (k) => addDays(new Date().toISOString().slice(0, 10), -k)
const world = (o = {}) => {
  const change = (id, k, x = {}) => ({ id: Number(id) * 100 + k, store: W, product_id: String(id), variant_id: null, kind: "draft", status: "applied", reason: "Changed in Shopify (found by the hourly check)", created_by: "Shopify (outside dashboard)", created_at: `${day(k)}T09:00:00Z`, applied_at: `${day(k)}T09:00:00Z`, ...x })
  const db = fakeDb({
    feed_changes: [change(1, 2), change(2, 3, { reason: "Product Actions: Fits how you draft", created_by: "Product Actions (approved)" }), change(3, 2, { reason: "Product Actions: Drafting SOP rule 1", created_by: "Product Actions (approved)" }),
      change(4, 2, { variant_id: "77" }), change(5, 2, { reason: "Supplier out of stock: Teal", created_by: "dashboard" }), change(6, 2, { status: "queued" }), ...(o.changes?.(change) || [])],
    feed_snapshot: ["4", "5", "6"].map((id) => ({ store: W, product_id: id, status: "active", status_changed_at: null })),
    sync_status: o.saved ? [{ key: "draft-pattern", result: o.saved }] : [],
  })
  app.getServiceClient = () => db
  app.getShopifyToken = async () => "t"
  app.fetchGoogleProductDaily = async (from, to) => ["1", "2", "3", "4", "5", "6"].flatMap((productId) => Array.from({ length: 35 }, (_, i) => ({ store: W, productId, title: "x", date: day(i + 1), spend: 2, clicks: 1 }))).filter((g) => g.date >= from && g.date <= to)
  app.storeOrders = async (store) => ({ v: 1, net: true, products: ["1", "2", "3", "4", "5", "6"].map((id) => ["x", id]), orders: store === W ? [[1, day(12), [0, 1, 2, 3, 4, 5].map((p) => [p, 1, 60, -1, 10])], [2, day(0), [[3, 9, 60]]]] : [] })
  return db
}
globalThis.fetch = async () => Response.json({ rates: { USD: 1.1, GBP: 0.9, AUD: 1.7 }, date: day(1), base: "EUR" })

test("his own drafts are the ones made in Shopify and the lines of this pattern he approved", async () => {
  const db = world(), google = app.fetchGoogleProductDaily, asked = []
  app.fetchGoogleProductDaily = (...a) => { asked.push(a); return google(...a) }
  const s = await server.learnPattern()
  assert.deepEqual(asked, [[day(59), day(1)]]) // whole days only, and never before the 60 days of orders Shopify gives
  // €60 minus €10 discount on €28 ad spend in 14 days = ROAS 1.79. Without the discount it would be 2.14 and not fit
  assert.deepEqual([s.check.drafted, s.check.found, s.check.kept], [2, 2, 3]) // 1 and 2; a size or a colour taken off, and a queued draft, left 4, 5 and 6 live
  assert.deepEqual(s.limits, FIRST_LIMITS)
  assert.deepEqual(db.tables.sync_status.map((r) => [r.key, r.result.check.drafted]), [["draft-pattern", 2]])
})

test("a part that can't be read: nothing is saved and the last good check stays", async () => {
  const saved = { limits: FIRST_LIMITS, check: { drafted: 34 }, checked_at: "2026-12-31T06:15:00Z" }
  for (const broken of [{ storeOrders: async () => { throw new Error("Shopify orders HTTP 429") } }, { fetchGoogleProductDaily: async () => [] }, { getShopifyToken: async () => null }]) {
    const db = world({ saved })
    Object.assign(app, broken)
    await assert.rejects(server.learnPattern())
    assert.deepEqual(db.tables.sync_status[0].result, saved)
  }
  const db = world({ saved })
  db.fail = (q) => (q.table === "sync_status" ? "timeout" : null)
  await assert.rejects(server.learnPattern()) // never the first limits instead of his own
})

test("new limits: only the ones he saw, only after his click; a no is remembered", async () => {
  const other = { ...FIRST_LIMITS, roas14: 2.2 }
  const saved = { limits: FIRST_LIMITS, check: { from: day(9), to: day(2), drafted: 30, found: 20, kept: 4, unseen: 19, after: null, next: { limits: other, found: 28, kept: 6 } }, checked_at: day(1) }
  let db = world({ saved })
  await assert.rejects(server.answerPattern(true, { ...other, roas7: 1.5 }), /not offered any more/)
  const yes = await server.answerPattern(true, other)
  assert.deepEqual([yes.limits, yes.check.found, yes.check.kept, yes.check.next, yes.history.length], [other, 28, 6, null, 1])
  assert.ok(sameLimits(db.tables.sync_status[0].result.limits, other))
  db = world({ saved })
  const no = await server.answerPattern(false, other)
  assert.deepEqual([no.limits, no.turned_down, no.check.next], [FIRST_LIMITS, other, null])
  await assert.rejects(server.answerPattern(true, other))
})

test("only the owner reads and answers it", async () => {
  const route = await load("src/app/api/product-actions/draft-pattern/route.ts")
  const get = (q = "") => route.GET({ nextUrl: new URL(`https://dash.test/x${q}`) })
  const post = (b) => route.POST({ json: async () => b })
  world()
  for (const role of ["coach", "cs", null]) { app.getRole = async () => role; assert.equal((await get()).status, 403); assert.equal((await post({ use: true, limits: FIRST_LIMITS })).status, 403) }
  app.getRole = async () => "owner"
  assert.deepEqual((await (await get()).json()).limits, FIRST_LIMITS)
  assert.equal((await (await get("?learn=1")).json()).check.drafted, 2)
  for (const b of [null, { use: "yes", limits: FIRST_LIMITS }, { use: true }, { use: true, limits: { ...FIRST_LIMITS, roas7: "1" } }]) assert.equal((await post(b)).status, 400)
  assert.equal((await post({ use: true, limits: FIRST_LIMITS })).status, 409) // nothing offered
})

// ---- The panel ----
const { DraftPatternPanel } = await load("src/components/product-actions/DraftPatternPanel.tsx")

test("the panel: folded, one line; asks about new limits; checks by itself when the morning run didn't", async () => {
  const c = { from: "2026-12-12", to: "2026-12-31", drafted: 34, found: 30, kept: 16, unseen: 27, after: { products: 17, none: 12, back: 5 }, next: null }
  const saved = { limits: FIRST_LIMITS, check: c, checked_at: new Date().toISOString() }
  const calls = []
  const other = { ...FIRST_LIMITS, roas14: 2.2 }
  globalThis.fetch = async (url, init) => { calls.push([String(url), init?.body ? JSON.parse(init.body) : null]); return Response.json({ ...saved, limits: other }) }
  let got = null
  const show = async (pattern, now = 8) => { const page = open(DraftPatternPanel, { pattern, now, onChange: (p) => { got = p } }); await page.settle(); return page }
  const fold = (page) => page.all((p) => p.title === "How you draft")[0]
  assert.equal(fold(await show(saved)).sub, "30 of your 34 own drafts fit · 8 fit now")
  assert.match(fold(await show(saved, 1)).sub, /· 1 fits now$/)
  assert.match(textOf(fold(await show(saved)).children), /27 of 34 found.*kept them live16.*17: 12 sold nothing, 5 back at ROAS 1\.9\+/)
  assert.deepEqual(calls, [])
  const page = await show({ ...saved, check: { ...c, next: { limits: other, found: 33, kept: 18 } } })
  await page.all((p) => textOf(p.children) === "Use the new limits")[0].onClick()
  assert.deepEqual([calls.pop(), got.limits], [["/api/product-actions/draft-pattern", { use: true, limits: other }], other])
  await page.all((p) => textOf(p.children) === "Keep the limits I have")[0].onClick()
  assert.deepEqual(calls.pop()[1], { use: false, limits: other })
  await show({ ...saved, checked_at: null, check: null })
  await show({ ...saved, checked_at: new Date(Date.now() - 31 * 3600_000).toISOString() })
  assert.deepEqual(calls.map((x) => x[0]), ["/api/product-actions/draft-pattern?learn=1", "/api/product-actions/draft-pattern?learn=1"])
  assert.equal(fold(await show(null)), undefined)
})

// ---- The page and the morning run ----
globalThis.setInterval = () => 0
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 100) t.unref(); return t }
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, confirm: () => true, alert: (m) => assert.fail(m), location: { search: "", hash: "" }, matchMedia: () => ({ matches: false }) }
globalThis.localStorage = globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} }
globalThis.document = { addEventListener() {}, removeEventListener() {}, visibilityState: "visible" }
let patternAnswer = null, jobs = []
const pageFetch = async (url, init) => {
  const u = new URL(String(url), "https://dash.test")
  if (init?.method === "POST" && u.pathname.endsWith("/job")) { jobs.push(JSON.parse(init.body)); return Response.json({ ok: true, total: 1 }) }
  if (u.pathname === "/api/product-actions/draft-pattern") return patternAnswer()
  if (u.pathname === "/api/product-actions/changes") return Response.json({ rows: [] })
  if (u.pathname !== "/api/product-catalog") return Response.json({})
  const days = Math.round((Date.parse(u.searchParams.get("to")) - Date.parse(u.searchParams.get("from"))) / 86400000) + 1
  const p = days > 31 ? set.life : days > 14 ? set.d30 : days > 7 ? set.r14 : set.r7
  return Response.json({ products: [p], stores, errors: [], incomplete_sales: [], generated_at: "2026-12-31T09:20:00Z" })
}
const { AlertsTab } = await load("src/components/product-actions/AlertsTab.tsx")
const { RulesTab } = await load("src/components/product-actions/RulesTab.tsx")
const show = async (Tab) => { globalThis.fetch = pageFetch; const page = open(Tab); await page.settle(); return page }
const pick = (page) => page.all((p) => p.label === `Select "Men's Wool Coat"`)[0]
const ok = () => Response.json({ limits: FIRST_LIMITS, check: { from: "2026-12-12", to: "2026-12-31", drafted: 34, found: 30, kept: 16, unseen: 27, after: null, next: null }, checked_at: new Date().toISOString() })

test("To do: the line is under Optional, 'Select all' leaves it, and a tick sends it with the pattern's name", async () => {
  patternAnswer = ok
  const page = await show(AlertsTab)
  const card = () => textOf(page.all((p) => p["aria-label"] === `${S}: today's batch`)[0].children)
  assert.match(card(), /Fits how you draft/)
  assert.equal(pick(page).on, false)
  assert.equal(page.all((p) => p.onClick && /^Select all [1-9]/.test(textOf(p.children))).length, 0) // nothing to select by itself
  assert.equal(page.all((p) => p.now === 1 && p.pattern)[0].pattern.check.found, 30) // the panel gets the count and the check
  page.all((p) => p["aria-expanded"] === false && textOf(p.children).startsWith("Men's Wool Coat"))[0].onClick()
  const opened = () => textOf(page.all((p) => /callout/.test(p.className || ""))[0].children)
  assert.match(opened(), /Last 14 days .*£30\.00 ad spend, 1 sold.*Check on Insights/)
  assert.doesNotMatch(opened(), /At stake|0 sales in 30 days/) // those numbers weren't read: nothing is said about them
  pick(page).onChange ? pick(page).onChange(true) : pick(page).onClick()
  assert.equal(pick(page).on, true)
  await page.all((p) => p.onClick && textOf(p.children).startsWith("Approve and apply 1"))[0].onClick()
  assert.deepEqual(jobs.map((j) => j.items.map((i) => [i.kind, i.rule, i.product_ids])), [[["draft", "Fits how you draft", ["1"]]]])
  const rules = await show(RulesTab)
  assert.match(textOf(rules.all((p) => p.className?.startsWith?.("cursor-pointer") && textOf(p.children).includes("Men's Wool Coat"))[0].children), /^Review/)
})

test("To do: the pattern not read = no such lines, and the page says why; no access says nothing", async () => {
  const said = (page) => page.all((p) => /How you draft: /.test(textOf(p.children))).length
  patternAnswer = () => Response.json({ error: "the saved pattern was not read: timeout" }, { status: 500 })
  const page = await show(AlertsTab)
  assert.equal(pick(page), undefined)
  assert.ok(said(page))
  patternAnswer = () => Response.json({ error: "Owner only" }, { status: 403 })
  const coach = await show(AlertsTab)
  assert.deepEqual([pick(coach), said(coach)], [undefined, 0])
})

test("the morning run checks the pattern next to the Drafting list, only for the scheduler, with its own line on Automations", async () => {
  const { CRON_JOBS } = await load("src/lib/cron-health.ts")
  assert.match(CRON_JOBS.find((j) => j.key === "draft-pattern").when, new RegExp(`^${CRON_JOBS.find((j) => j.key === "drafting-products").when}`))
  const route = await load("src/app/api/drafting-products/route.ts")
  process.env.CRON_SECRET = "s"
  const call = (auth, word = "s") => route.GET(new Request("https://dash.test/api/drafting-products", { headers: auth ? { authorization: `Bearer ${word}` } : {} }))
  const rates = async () => Response.json({ rates: { USD: 1.1, GBP: 0.9, AUD: 1.7 }, date: day(1), base: "EUR" })
  globalThis.fetch = rates
  const kept = (db) => db.tables.sync_status.find((r) => r.key === "draft-pattern")
  const line = (db) => db.tables.sync_status.find((r) => r.key === "cron:draft-pattern")
  let db = world()
  await call(false)
  assert.equal(kept(db), undefined) // opening the page doesn't start it
  delete process.env.CRON_SECRET
  await call(true, "undefined")
  assert.equal(kept(db), undefined) // no key set: nobody can start it
  process.env.CRON_SECRET = "s"
  db = world()
  await call(true)
  assert.equal(kept(db).result.check.drafted, 2)
  assert.equal(line(db).ok, true)
  db = world(); app.storeOrders = async () => { throw new Error("Shopify orders HTTP 429") }
  await call(true)
  assert.equal(kept(db), undefined)
  assert.deepEqual([line(db).ok, /429/.test(line(db).result.error)], [false, true])
})
