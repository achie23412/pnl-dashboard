// The old Helen Downey parts let go of Maeve & Shelby (owner, 27 Dec 2026: "uncouple the old Helen Downey parts"): the 234
// swapped-out products don't count, an unlinked Merchant Center leaves nothing behind, and drafts that are done already
// stop waiting. Made-up data only, nothing goes over the network. Run: npm test
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const HD = "Helen Downey", SA = "Susan & Allen"
let shop, feeds, onFeed, status, asked
fake("@/lib/auth-role", { getRole: async () => "owner" })
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "x" })
fake("@/lib/shopify-direct", { gql: async (domain, _t, query, vars) => { asked.push({ domain, query, vars }); return shop(domain, vars) } })
fake("@/lib/merchant-api", {
  listProducts: async (id) => { await onFeed?.(); return feeds[id] || [] }, listPriceInsights: async () => [],
  shopifyIds: (offer) => ({ productId: offer.split("_")[2], variantId: offer.split("_")[3] }), productTitle: (p) => p.title,
  merchantConfigured: () => true, serviceAccountEmail: () => "x", registerGcp: async () => {},
})
const { OLD_RANGE, oldOff } = await import("../src/lib/old-range.ts")
const { forget } = await import("../src/lib/memo.ts")
const g = await import("../src/lib/gmc-health.ts")
const summary = await import("../src/app/api/store-summary/route.ts")
const health = await import("../src/app/api/gmc-health/route.ts")

const settings = (store, merchant_id, feed_products) => ({ store, merchant_id, feed_products, feed_items: 900, max_cog_pct: 30, feed_change_pct: 15, max_drafts_per_day: 50, last_sync_at: "2026-12-27T10:00:00Z", last_sync_error: null })
const issue = (store, pid, v, code) => ({ store, offer_id: `shopify_AU_${pid}_${v}`, issue_code: code, product_id: pid, variant_id: String(v), title: `Dress ${pid}, Red / M`, description: code, severity: "DISAPPROVED", contexts: ["SHOPPING_ADS"], first_seen: "2026-12-11", last_seen: "2026-12-27", resolved_on: null })
const snap = (store, id, st) => ({ store, product_id: id, status: st })
const post = async (body) => { const r = await health.POST(new Request("http://x/api/gmc-health", { method: "POST", body: JSON.stringify(body) })); return { code: r.status, body: await r.json() } }
let db

beforeEach(() => {
  for (const k of ["gmc-", "store-summary"]) forget(k)
  asked = []; onFeed = null; feeds = {}; status = {}
  // 66 kept + 2 new live, one old product back live, one old product deleted, the rest of the old ones draft
  shop = (domain, vars) => domain.startsWith("0cy1u0")
    ? { all: { count: 301 }, live: { count: 69 }, old: vars.old?.map((_, i) => (i === 0 ? { status: "ACTIVE" } : i === 1 ? null : { status: i === 2 ? "ARCHIVED" : "DRAFT" })) }
    : { all: { count: 100 }, live: { count: 90 } }
  globalThis.fetch = async (u) => {
    const ids = new URL(u).searchParams.get("ids")?.split(",") || []
    return Response.json({ products: ids.filter((id) => status[id]).map((id) => ({ id: Number(id), status: status[id] })) })
  }
  db = fakeDb({
    gmc_settings: [settings(HD, "111", 300), settings(SA, "222", 385)],
    gmc_issues: [
      ...Array.from({ length: 1300 }, (_, i) => issue(HD, String(9000 + (i % 260)), i, "misrepresentation")),
      ...Array.from({ length: 1300 }, (_, i) => issue(HD, String(9000 + (i % 260)), i, "url_does_not_match_homepage")),
      issue(SA, "7001", 1, "image_link_internal_error"),
    ],
    gmc_price_insights: [{ store: HD, offer_id: "a" }, { store: SA, offer_id: "b" }],
    feed_snapshot: [snap(HD, "1", "active"), snap(HD, "2", "active"), snap(HD, "3", "unlisted"), snap(HD, "4", "draft"), snap(HD, "5", "archived"), snap(SA, "6", "active")],
    feed_changes: [], sync_status: [],
  })
})

test("the old range is the 234 products of 27 December, each once", () => {
  assert.deepEqual(Object.keys(OLD_RANGE), [HD])
  assert.equal(OLD_RANGE[HD].length, 234)
  assert.equal(new Set(OLD_RANGE[HD]).size, 234)
  assert.ok(OLD_RANGE[HD].every((id) => /^163\d{11}$/.test(id)))
})

test("only what is off counts as old: live again or deleted doesn't", () => {
  assert.equal(oldOff([{ status: "DRAFT" }, { status: "ARCHIVED" }, { status: "ACTIVE" }, { status: "UNLISTED" }, null, {}]), 2)
  assert.equal(oldOff(undefined), 0)
})

test("the sidebar leaves the old products out of the store's count, the other stores stay as they are", async () => {
  status = Object.fromEntries(["7001", ...Array.from({ length: 260 }, (_, i) => String(9000 + i))].map((id) => [id, "active"]))
  const s = await (await summary.GET()).json()
  const row = (n) => s.perStore.find((r) => r.store === n)
  assert.equal(row(HD).products, 301 - 232) // 234 less the one that is live again and the deleted one
  assert.equal(row(SA).products, 100)
  assert.equal(s.products, 69 + 300)
  assert.equal(asked.find((a) => a.domain.startsWith("0cy1u0")).vars.old.length, 234)
  assert.equal(asked.find((a) => a.domain.startsWith("0cy1u0")).vars.old[0], `gid://shopify/Product/${OLD_RANGE[HD][0]}`)
  assert.ok(asked.filter((a) => !a.domain.startsWith("0cy1u0")).every((a) => !/nodes/.test(a.query)))
})

test("unlinking the Merchant Center closes all its rejections, also past 1,000 rows, and only of that store", async () => {
  status = Object.fromEntries(["7001", ...Array.from({ length: 260 }, (_, i) => String(9000 + i))].map((id) => [id, "active"]))
  assert.equal((await g.disapprovedProducts()).length, 261)
  assert.equal((await (await summary.GET()).json()).disapproved, 261) // kept 2 minutes: the unlink makes it fresh
  const r = await post({ action: "settings", store: HD, merchant_id: "" })
  assert.deepEqual(r, { code: 200, body: { ok: true, closed: 2600 } })
  assert.equal(db.tables.gmc_issues.length, 2601) // closed, not deleted
  assert.ok(db.tables.gmc_issues.filter((i) => i.store === HD).every((i) => i.resolved_on))
  assert.deepEqual((await g.disapprovedProducts()).map((p) => p.product_id), ["7001"])
  assert.deepEqual(db.tables.gmc_price_insights.map((p) => p.store), [SA])
  const hd = db.tables.gmc_settings.find((s) => s.store === HD)
  assert.deepEqual([hd.merchant_id, hd.feed_products, hd.feed_items, hd.last_sync_at], [null, null, null, null])
  assert.deepEqual([hd.max_cog_pct, hd.feed_change_pct, hd.max_drafts_per_day], [30, 15, 50])
  assert.equal(db.tables.gmc_settings.find((s) => s.store === SA).feed_products, 385)
  const s = await (await summary.GET()).json()
  assert.equal(s.disapproved, 1)
  assert.equal(s.live, 69 + 270 - 1)
  assert.equal(s.perStore.find((x) => x.store === HD).gmc, null)
  assert.equal(s.gmc, 385)
})

test("another account linked = the old account's rejections go too; the same ID saved again changes nothing", async () => {
  assert.deepEqual((await post({ action: "settings", store: HD, merchant_id: "111" })).body, { ok: true })
  assert.equal(db.tables.gmc_issues.filter((i) => i.store === HD && !i.resolved_on).length, 2600)
  assert.deepEqual((await post({ action: "settings", store: HD, max_cog_pct: 32 })).body, { ok: true })
  assert.equal(db.tables.gmc_issues.filter((i) => i.store === HD && !i.resolved_on).length, 2600)
  assert.equal((await post({ action: "settings", store: HD, merchant_id: "333-444" })).body.closed, 2600)
  assert.equal(db.tables.gmc_settings.find((s) => s.store === HD).merchant_id, "333444")
})

test("a clean-up that stopped halfway is said, and saving again finishes it", async () => {
  let n = 0
  db.fail = (t, a) => (t === "gmc_issues" && a === "update" && ++n === 4 ? "statement timeout" : null)
  assert.equal((await post({ action: "settings", store: HD, merchant_id: "" })).code, 500)
  assert.equal(db.tables.gmc_issues.filter((i) => i.store === HD && !i.resolved_on).length, 2000)
  db.fail = () => null
  forget("store-summary")
  assert.equal((await (await summary.GET()).json()).perStore.find((x) => x.store === HD).gmc, null) // the old feed isn't shown meanwhile
  assert.equal((await post({ action: "settings", store: HD, merchant_id: "" })).body.closed, 2000)
})

test("without a Merchant Center the 15% / 20% rule goes by the store's live products", async () => {
  await post({ action: "settings", store: HD, merchant_id: "" })
  const s = (await g.getSettings()).find((x) => x.store === HD)
  assert.equal(s.feed_products, 3) // active and unlisted, not draft or archived
  forget("gmc-")
  db.tables.feed_snapshot = Array.from({ length: 300 }, (_, i) => snap(HD, String(i), "active"))
  const t = (await g.getSettings()).find((x) => x.store === HD)
  assert.deepEqual([g.dailyLimit(t), g.hardLimit(t)], [45, 60])
  assert.equal((await g.getSettings()).find((x) => x.store === SA).feed_products, 385) // Google's own number stays
  Object.assign(db.tables.gmc_settings.find((x) => x.store === HD), { merchant_id: "333", feed_products: 0 }) // new account, still empty
  assert.equal((await g.getSettings()).find((x) => x.store === HD).feed_products, 300)
  forget("gmc-")
  db.fail = (table) => (table === "feed_snapshot" ? "down" : null)
  assert.equal(g.dailyLimit((await g.getSettings()).find((x) => x.store === HD)), 0) // not readable = not known, no guess
})

test("a sync that was still reading the old account writes nothing after the unlink", async () => {
  feeds["111"] = [{ offerId: "shopify_AU_9000_1", title: "x", productStatus: { itemLevelIssues: [{ code: "misrepresentation", severity: "DISAPPROVED", reportingContext: "SHOPPING_ADS" }] } }]
  const before = (await g.getSettings()).find((x) => x.store === HD)
  onFeed = () => post({ action: "settings", store: HD, merchant_id: "" })
  assert.match((await g.syncStore(before)).skipped, /linked during the sync/)
  assert.equal(db.tables.gmc_issues.filter((i) => i.store === HD && !i.resolved_on).length, 0)
  assert.equal(db.tables.gmc_settings.find((s) => s.store === HD).feed_products, null)
})

test("a normal sync still closes what Google no longer reports and keeps since when", async () => {
  feeds["222"] = [{ offerId: "shopify_US_7001_1", title: "x", productStatus: { itemLevelIssues: [] } }]
  db.tables.gmc_issues.push(issue(SA, "7002", 2, "image_link_internal_error"))
  feeds["222"].push({ offerId: "shopify_AU_7002_2", title: "y", productStatus: { itemLevelIssues: [{ code: "image_link_internal_error", severity: "DISAPPROVED", reportingContext: "SHOPPING_ADS" }] } })
  const r = await g.syncStore((await g.getSettings()).find((x) => x.store === SA))
  assert.equal(r.resolved, 1)
  const by = (p) => db.tables.gmc_issues.find((i) => i.store === SA && i.product_id === p)
  assert.ok(by("7001").resolved_on)
  assert.equal(by("7002").resolved_on, null)
  assert.equal(by("7002").first_seen, "2026-12-11")
})

test("a waiting draft that is off in Shopify already stops waiting; live, unnamed and other changes stay", async () => {
  const row = (id, store, product_id, kind = "draft", st = "queued") => ({ id, store, product_id, kind, status: st, planned_for: "2026-12-28", error: null })
  db.tables.feed_changes = [...Array.from({ length: 230 }, (_, i) => row(i + 1, HD, String(100 + i))), row(501, HD, "900"), row(502, HD, "901"), row(503, HD, "902"), row(504, HD, "100", "price"), row(505, HD, "101", "draft", "applied"), row(506, SA, "903")]
  status = { ...Object.fromEntries(Array.from({ length: 230 }, (_, i) => [String(100 + i), "draft"])), 900: "active", 902: "archived", 903: "draft" }
  const r = await g.closeDoneDrafts()
  assert.deepEqual(r, { closed: 232, errors: [] })
  const by = (id) => db.tables.feed_changes.find((x) => x.id === id)
  assert.deepEqual([by(1).status, by(1).error], ["cancelled", "Already a draft in Shopify"])
  assert.deepEqual([by(503).status, by(503).error], ["cancelled", "Already archived in Shopify"])
  assert.deepEqual([501, 502, 504, 505, 506].map((i) => by(i).status), ["queued", "queued", "queued", "applied", "cancelled"])
})

test("one store Shopify can't be read for doesn't stop the others", async () => {
  db.tables.feed_changes = [{ id: 1, store: HD, product_id: "100", kind: "draft", status: "queued" }, { id: 2, store: SA, product_id: "200", kind: "draft", status: "queued" }]
  globalThis.fetch = async (u) => (String(u).includes("0cy1u0") ? Response.json({ errors: "no" }, { status: 403 }) : Response.json({ products: [{ id: 200, status: "draft" }] }))
  const r = await g.closeDoneDrafts()
  assert.equal(r.closed, 1)
  assert.match(r.errors[0], /^Helen Downey: Shopify 403/)
  assert.equal(db.tables.feed_changes[0].status, "queued")
})
