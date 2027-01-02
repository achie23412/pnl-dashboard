// Live products that are not in Google (owner, 2 Jan 2027: "go fix all"): counted at the Merchant Center sync, saved per
// store, in the answer of /api/gmc-health. The real sync and route; the database, Shopify and Google are fake.
// Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"
import { feedGap, cantCompare, gapLine } from "../src/lib/feed-gap.ts"

const WF = "Walsh & Farley", CC = "Carter & Collins"
const DAY = 86_400_000
const ago = (days) => new Date(Date.now() - days * DAY).toISOString()
const KEY = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } }).privateKey

// ---- the rule
const live = (id, days) => ({ id, title: id, url: null, since: days == null ? null : ago(days) })
test("missing = live and no variant in Google; longest live first; 3 days exactly isn't longer than 3 days", () => {
  const at = new Date().toISOString()
  const exact = { id: "x", title: "x", url: null, since: new Date(Date.parse(at) - 3 * DAY).toISOString() }
  const g = feedGap(WF, [live("in", 30), live("new", 0.5), live("old", 20.5), exact], new Set(["in", "gone-from-shopify"]), at)
  assert.deepEqual([g.live, g.in_feed, g.missing, g.missing_3d, g.read_at], [4, 1, 3, 1, at])
  assert.deepEqual(g.items.map((i) => [i.id, i.days_live]), [["old", 20], ["x", 3], ["new", 0]])
  const all = feedGap(WF, [live("in", 30)], new Set(["in"]), at)
  assert.deepEqual([all.missing, all.missing_3d, all.items], [0, 0, []])
})

test("not known how long they are live = missing_3d null, never 0; one that is surely longer still counts", () => {
  const at = new Date().toISOString()
  assert.equal(feedGap(WF, [live("a", null)], new Set(), at).missing_3d, null)
  assert.equal(feedGap(WF, [live("a", null), live("b", 1)], new Set(), at).missing_3d, null)
  const g = feedGap(WF, [live("a", null), live("b", 9.5)], new Set(), at)
  assert.deepEqual([g.missing, g.missing_3d, g.items.map((i) => i.days_live)], [2, 1, [9, null]])
})

test("half a list is never compared", () => {
  const ok = { google: { products: 300, before: 300, offers: 9000, other: 0, cut: false }, live: 430, known: 430 }
  const why = (g, rest = {}) => cantCompare({ ...ok, ...rest, google: { ...ok.google, ...g } })
  assert.equal(why({}), null)
  assert.match(why({ cut: true }), /more products than were read/)
  assert.match(why({ other: 451 }), /451 of 9000 .* no Shopify number/)
  assert.equal(why({ other: 450 }), null) // 1 in 20
  assert.match(why({ products: 149 }), /only 149 products, 300 the time before/)
  assert.equal(why({ products: 150 }), null)
  assert.match(why({ products: 0, before: null }), /only 0 products/)
  assert.equal(why({ products: 0, before: 0 }), null) // empty twice = really empty
  assert.match(why({}, { live: 386 }), /only 386 of 430 live products/)
  assert.equal(why({}, { live: 387 }), null)
  assert.match(why({}, { known: null }), /not checked yet/)
})

test("the line on Product Launch: none when only new products are missing", () => {
  const g = (missing, missing_3d) => gapLine({ store: CC, live: 430, in_feed: 430 - missing, missing, missing_3d, items: [], read_at: "" })
  assert.deepEqual([g(0, 0), g(8, 0)], [null, null])
  assert.equal(g(130, 118).text, "130 of 430 live products are not in Google")
  assert.match(g(130, 118).tip, /^118 of them are live for longer than 3 days/)
  assert.match(g(1, 1).tip, /^All of them/)
  assert.match(g(5, null).tip, /isn't known/)
})

// ---- the sync and the route
let shop, google, world, calls
const offers = (...ids) => ids.flatMap((id) => [1, 2].map((v) => ({ offerId: `shopify_IE_${id}_${id}${v}`, productAttributes: { title: `Coat ${id}` } })))
const product = (id, days, o = {}) => ({ id, title: `Coat ${id}`, handle: `coat-${id}`, status: "active", published_at: ago(days), ...o })
beforeEach(() => {
  testEnv({ GOOGLE_MERCHANT_SA_JSON: JSON.stringify({ client_email: "a@b.test", private_key: KEY }) })
  globalThis.__cache?.clear()
  calls = []
  shop = [product(11, 40), product(12, 20), product(13, 1), product(14, 40), product(15, 40, { status: "draft" })]
  google = { pages: [offers(11), offers(15, 99)], fail: null }
  world = fakeWorld({
    keys: { sync_status: ["key"], gmc_issues: ["store", "offer_id", "issue_code"] },
    tables: {
      gmc_settings: [{ store: WF, merchant_id: "500", feed_products: 3, feed_change_pct: 15, max_drafts_per_day: 50, max_cog_pct: 30 }],
      feed_snapshot: shop.map((p) => ({ store: WF, product_id: String(p.id), title: p.title, status: p.status, status_changed_at: p.id === 14 ? ago(2) : null })),
      sync_status: [], gmc_issues: [], gmc_price_insights: [], feed_changes: [],
    },
    fail: (table, method) => world?.refuse?.(table, method) || null,
    hosts: {
      "oauth2.googleapis.com": () => json({ access_token: "t", expires_in: 3600 }),
      "merchantapi.googleapis.com": (url) => {
        if (google.fail) return json({ error: { message: google.fail } }, 403)
        if (!url.pathname.endsWith("/products")) return json({ results: [] })
        const at = Number(url.searchParams.get("pageToken") || 0)
        return json({ products: google.pages[at] || [], ...(at + 1 < google.pages.length ? { nextPageToken: String(at + 1) } : {}) })
      },
      "myshopify.com": (url) => {
        calls.push(url.pathname + url.search)
        if (shop === null) return json({ errors: "Forbidden" }, 403)
        const since = Number(url.searchParams.get("since_id") || 0), want = url.searchParams.get("status")
        return json({ products: shop.filter((p) => p.id > since && (!want || p.status === want)).slice(0, 250) })
      },
    },
  })
})
const sync = async () => { const g = await load("lib/gmc-health.ts"); return g.syncStore((await g.getSettings()).find((s) => s.store === WF)) }
const ask = async (q = "?part=feed-gap") => {
  const { GET } = await load("app/api/gmc-health/route.ts")
  const req = new Request(`https://dash.test/api/gmc-health${q}`); req.nextUrl = new URL(req.url)
  const r = await GET(req)
  return { status: r.status, ...(await r.json()) }
}
const saved = () => world.tables.sync_status.find((r) => r.key === `gmc-feed:${WF}`)

test("a sync saves which live products Google doesn't have; the page and the to-do get exactly the agreed fields", async () => {
  assert.deepEqual(await ask().then((r) => [r.feed_gap, r.unknown]), [null, [WF]]) // before the first sync: not known
  const r = await sync()
  assert.equal(r.not_in_google, 3)
  assert.ok(!("error" in r))
  const { feed_gap, unknown } = await ask()
  assert.deepEqual(unknown, [])
  const [g] = feed_gap
  assert.deepEqual(Object.keys(g).sort(), ["in_feed", "items", "live", "missing", "missing_3d", "read_at", "store"])
  // 11 is in Google with its variants; 15 is a draft; 99 isn't in Shopify. 14 was put live again 2 days ago
  assert.deepEqual([g.store, g.live, g.in_feed, g.missing, g.missing_3d], [WF, 4, 1, 3, 1])
  assert.deepEqual(g.items.map((i) => [i.id, i.days_live, i.url]), [["12", 20, "https://walshandfarley.com/products/coat-12"], ["14", 2, "https://walshandfarley.com/products/coat-14"], ["13", 1, "https://walshandfarley.com/products/coat-13"]])
  assert.deepEqual(Object.keys(g.items[0]).sort(), ["days_live", "id", "published_at", "title", "url"])
  assert.ok(Math.abs(Date.parse(g.read_at) - Date.now()) < 60_000)
  assert.deepEqual(saved().result.ids.sort(), ["11", "15", "99"]) // compact: numbers only
  assert.equal(calls.length, 1, "one short call for a store of this size")
  assert.match(calls[0], /status=active.*fields=id,title,handle,published_at/)
  assert.deepEqual((await ask("")).feed_gap, feed_gap) // the full answer the to-do is made from
  assert.equal(world.tables.gmc_settings[0].feed_products, 3) // the feed size, and so the daily limit, as before
})

test("everything in Google = an entry with 0 missing, not 'not known'", async () => {
  google.pages = [offers(11, 12, 13, 14)]
  await sync()
  const { feed_gap } = await ask()
  assert.deepEqual([feed_gap[0].missing, feed_gap[0].missing_3d, feed_gap[0].items], [0, 0, []])
})

test("Shopify or Google not read, or half of it: the last good answer stays, with its own time, and the sync goes on", async () => {
  await sync()
  const good = structuredClone(saved().result.gap)
  const same = async (what) => assert.deepEqual((await ask()).feed_gap, [good], what)
  const all = shop
  shop = null
  assert.match((await sync()).not_in_google, /^not compared: Shopify 403/)
  await same("Shopify refused")
  shop = all.slice(0, 2)
  assert.match((await sync()).not_in_google, /only 2 of 4 live products/)
  await same("Shopify gave half")
  shop = all
  google.pages = [offers(11)] // 1 product, 3 the time before
  assert.match((await sync()).not_in_google, /only 1 products, 3 the time before/)
  await same("Google gave half")
  assert.equal(await sync().then((r) => r.not_in_google), 3, "the same again an hour later = it is so")
  google.pages = [[...offers(11, 12, 13), { offerId: "SKU-1" }]]
  assert.match((await sync()).not_in_google, /1 of 7 products in Google have no Shopify number/)
  google.fail = "no access"
  const before = structuredClone(saved())
  await assert.rejects(sync(), /no access/)
  assert.deepEqual(saved(), before)
})

test("more pages in Google than are read: not compared, and the saved list isn't replaced by half a one", async () => {
  await sync()
  const before = structuredClone(saved())
  google.pages = Array.from({ length: 41 }, (_, i) => offers(1000 + i))
  assert.match((await sync()).not_in_google, /more products than were read/)
  assert.deepEqual(saved(), before)
})

test("another Merchant Center, or none: the old answer is not about this store any more", async () => {
  await sync()
  world.tables.gmc_settings[0].merchant_id = "600"
  assert.deepEqual(await ask().then((r) => [r.feed_gap, r.unknown]), [null, [WF]])
  await (await load("lib/gmc-health.ts")).clearMerchantData(WF)
  assert.equal(saved(), undefined)
  world.tables.gmc_settings[0].merchant_id = null
  assert.deepEqual(await ask().then((r) => [r.feed_gap, r.unknown]), [null, []])
})

test("the saved answer can't be read: an error for the page, null (not known) in the full answer", async () => {
  await sync()
  world.refuse = (table, method) => (table === "sync_status" && method === "GET" ? "busy" : null)
  const [part, full] = await Promise.all([ask(), ask("")])
  assert.deepEqual([part.status, part.error, full.status, full.feed_gap], [500, "busy", 200, null], full.error)
})
