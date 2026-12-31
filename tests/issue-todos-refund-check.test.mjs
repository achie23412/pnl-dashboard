// The to-do list and a refund that was just done in Shopify (31 Dec 2026): the check in Shopify runs next to the other
// reads instead of before them, and the refund still never shows as a to-do. The real route and the real refund check;
// the database, Shopify and the other pages are fake.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/shopify-sessions", ["getShopifyToken"])
stub("@/lib/slack-channels", ["checkChannels"])
stub("@/lib/slack-asks", ["loadAsks"])
stub("@/lib/cost-week", ["loadCostWeek"])
stub("@/lib/refund-cancel", ["refundsToCancel"])
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const today = new Date().toISOString()
// The route's "wait at most … s" timers would keep the test open after its answer
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 5000) t.unref(); return t }
let events, shopify
const start = () => {
  events = []
  const db = fakeDb({ cs_refunds: [{ id: 1, store: "Walsh & Farley", order_number: "1133", shopify_order_id: "900001", amount: 40, currency: "EUR", amount_eur: 40, approval_status: "flagged", shopify_status: "not_refunded", threat: false, refund_confirmed_by: null, refund_confirmed_at: null, shopify_checked_at: null, refund_date: today.slice(0, 10), created_at: today }] })
  // The test database can't read .or() and .like(): here they'd let every row through
  Object.assign(app, {
    getServiceClient: () => ({ from: (t) => { const q = db.from(t); q.or = () => q; q.like = () => q; return q } }),
    getShopifyToken: async () => "fake", checkChannels: async () => null, loadAsks: async () => [], loadCostWeek: async () => ({ current: null, previous: null }), refundsToCancel: async () => ({ orders: [], unread: [] }),
  })
  globalThis.fetch = async (u) => {
    if (!String(u).includes("myshopify.com")) { events.push("page"); return new Response("", { status: 500 }) }
    events.push("shopify asked")
    await wait(30)
    const a = shopify()
    events.push("shopify answered")
    return a
  }
}
beforeEach(start)
const m = (n) => ({ shopMoney: { amount: String(n) }, presentmentMoney: { amount: String(n) } })
const order = (refunded) => Response.json({ data: { order: { totalRefundedSet: m(refunded), totalPriceSet: m(80), refunds: refunded ? [{ createdAt: today, totalRefundedSet: m(refunded) }] : [], transactions: [] } } })
const { GET } = await load("src/app/api/todos/issues/route.ts")
const refundTodos = async () => (await (await GET(new Request("https://dash.test/api/todos/issues?fresh=1"))).json()).auto.filter((t) => String(t.href).startsWith("/refunds"))

test("not refunded in Shopify: the to-do is there", async () => {
  shopify = () => order(0)
  assert.equal((await refundTodos()).length, 1)
})

test("refunded in Shopify a minute ago: no to-do, and the pages were read meanwhile", async () => {
  shopify = () => order(40)
  assert.deepEqual(await refundTodos(), [])
  assert.ok(events.indexOf("page") >= 0 && events.indexOf("page") < events.indexOf("shopify answered"), events.join(", "))
})

test("Shopify is busy with the other reads: asked again, so the refund still doesn't show", async () => {
  for (const busy of [() => Response.json({ errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] }), () => new Response("busy", { status: 429 })]) {
    start()
    let n = 0
    shopify = () => (n++ ? order(40) : busy())
    assert.deepEqual(await refundTodos(), [])
    assert.equal(n, 2)
  }
})
