// The last leftovers of the second check (audit, 22 Dec 2026): the coach picture keeps trying while the exchange rates
// can't be read, a store's product list is saved before the old one goes, unread counts are named, and a failure is said
// in words. Real server code, fake database. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const world = { build: null, posted: [], metrics: null }
class NotReadyError extends Error { constructor(m) { super(m); this.name = "NotReadyError" } }
const png = () => new Response("png")
fake("@/lib/coach-report", {
  amsDate: () => "2026-12-22", buildCoachReport: (...a) => world.build(...a), COACH_STORES: ["Walsh & Farley"], HUB_KEY: "Main Hub", PNL_KEY: "Profit & Loss",
  messageText: () => "", postImage: async (name) => { world.posted.push(name) }, slackConfigured: () => ({ token: true, channel: true }),
})
fake("@/lib/coach-hub", { buildHub: async () => ({}) })
fake("@/lib/coach-report-image", { renderStoreImage: png, renderHubImage: png, renderPnlImage: png })
fake("@/lib/commslayer", { commslayerTokens: () => [] })
fake("@/lib/cron-health", { cronLogged: (_job, run) => run, recordRun: async () => {} })
fake("@/lib/draft-pattern-server", { learnPattern: async () => ({}) })
fake("@/lib/feed-watch", { productStatusMap: async () => ({}) })
fake("@/lib/gmc-health", { feedRoomToday: async () => ({}) })
fake("@/lib/google-product-metrics", { googleProductMetrics: () => world.metrics() })
delete process.env.SLACK_BOT_TOKEN // only Kevin's picture in this test
const { sendNextPart } = await import("../src/lib/coach-report-send.ts")
const { ingestScan } = await import("../src/lib/opportunity-ingest.ts")
const { reasonOf } = await import("../src/lib/reason-of.ts")

test("rates that can't be read for 6 runs don't cost the picture of the day", async () => {
  fakeDb({}); world.posted = []
  world.build = async () => { throw new NotReadyError("ECB rates not read") }
  for (let i = 1; i <= 6; i++) assert.equal((await sendNextPart(i)).error, "ECB rates not read")
  world.build = async () => ({ reportDate: "2026-12-22", stores: [] })
  assert.deepEqual(await sendNextPart(7), { sent: "Profit & Loss" })
  assert.deepEqual(await sendNextPart(8), { done: true })
  assert.equal(world.posted.length, 1)
})

test("another failure still stops after 3 tries, and is never called done", async () => {
  fakeDb({}); world.posted = []
  world.build = async () => { throw new Error("Slack upload: HTTP 500") }
  for (let i = 1; i <= 3; i++) assert.equal((await sendNextPart(i)).failed, "Profit & Loss")
  assert.match((await sendNextPart(4)).error, /Not sent today: Profit & Loss \(Slack upload: HTTP 500\)/)
  assert.equal(world.posted.length, 0)
})

const product = (i) => ({ id: i, handle: `h${i}`, title: `New ${i}`, product_type: null })
const oldRow = (i) => ({ id: i, store: "Walsh & Farley", shopify_product_id: String(i), title: `Old ${i}`, scanned_at: "2026-12-20T00:00:00.000Z" })
test("a store's product list that stops halfway loses nothing", async () => {
  const db = fakeDb({ own_products: Array.from({ length: 1200 }, (_, i) => oldRow(i)) })
  let saves = 0
  db.fail = (t, action) => (t === "own_products" && action === "upsert" && ++saves === 2 ? "statement timeout" : null)
  await assert.rejects(ingestScan(db, { own: [{ store: "Walsh & Farley", products: Array.from({ length: 1200 }, (_, i) => product(i)) }] }), /statement timeout/)
  assert.equal(db.tables.own_products.length, 1200)
  // The oldest row is still the old one, so the next round reads this store again
  assert.equal(db.tables.own_products.map((r) => r.scanned_at).sort()[0], "2026-12-20T00:00:00.000Z")
})
test("a full read replaces the list, also what the store no longer has", async () => {
  const db = fakeDb({ own_products: [oldRow(1), oldRow(2), { ...oldRow(9), store: "Carter & Collins" }] })
  await ingestScan(db, { own: [{ store: "Walsh & Farley", products: [product(2), product(3)] }] })
  assert.deepEqual(db.tables.own_products.map((r) => `${r.store[0]} ${r.title}`).sort(), ["C Old 9", "W New 2", "W New 3"])
})

test("Workflows counts complaints past 1,000 and names a read that failed", async () => {
  const { GET } = await import("../src/app/api/workflows/route.ts")
  const db = fakeDb({ cs_tickets: Array.from({ length: 1002 }, (_, i) => ({ id: i + 1, complaint: true })) })
  let pages = 0
  db.fail = (t) => { if (t === "cs_tickets") pages++; return null }
  assert.deepEqual((await (await GET()).json()).unread, [])
  assert.ok(pages >= 2, `${pages} page(s) read`)
  db.fail = (t) => (t === "cs_tickets" ? "timeout" : null)
  assert.deepEqual((await (await GET()).json()).unread, ["complaints"])
})

test("a failure is said in words", async () => {
  assert.equal(reasonOf({ message: "permission denied", code: "42501" }), "permission denied")
  assert.equal(reasonOf(new Error("busy")), "busy")
  assert.equal(reasonOf({}), "unknown error")
  const { GET } = await import("../src/app/api/drafting-products/route.ts")
  world.metrics = async () => { throw { message: "Windsor HTTP 503" } }
  const r = await GET()
  assert.equal(r.status, 500)
  assert.match((await r.json()).error, /Google's numbers per product were not read: Windsor HTTP 503/)
})
