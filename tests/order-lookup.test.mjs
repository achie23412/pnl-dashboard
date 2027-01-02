// Find an order: the first line says what was sent, with the tracking number, its link, the carrier and the ship date
// (owner, 2 Jan 2027: "go fix all"). The real page part, the real route and the real Shopify readers; Shopify's answers,
// the database and the login are made up.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"
import { mount } from "./helpers/ui.mjs"

stub("@/components/ui", ["Button"])
stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/auth-role", ["getRole"])
stub("@/lib/shopify-sessions", ["getShopifyToken"])
stub("@/lib/usadrop-switch", ["loadUsadropSwitch"])
stub("@/lib/slack-channels", ["channelId"])
stub("@/lib/slack-cases", ["KIND", "statusText"])

const CC = "Carter & Collins"
let rest, gql, role, asked
beforeEach(() => {
  rest = null; gql = null; role = "cs"; asked = []
  Object.assign(app, {
    Button: ({ children, ...p }) => ({ type: "button", props: { ...p, children } }),
    getServiceClient: () => { const db = fakeDb({ slack_cases: [], supplier_issues: [] }); return { from: (t) => { const q = db.from(t); q.or = () => q; return q } } },
    getRole: async () => role, getShopifyToken: async (domain) => domain, loadUsadropSwitch: async () => ({}), channelId: async () => "C1",
  })
  globalThis.window = { location: { search: "" }, addEventListener() {}, removeEventListener() {} }
})
const order = (o = {}) => ({ id: 9, name: "#1195", created_at: "2026-12-10T10:00:00Z", total_price: "50", currency: "GBP", email: "test@example.test", line_items: [], fulfillment_status: null, cancelled_at: null, fulfillments: [], ...o })
const sent = (numbers, o = {}) => ({ status: "success", created_at: "2026-12-12T10:00:00Z", tracking_company: "Royal Mail", tracking_numbers: numbers, tracking_urls: numbers.map((n) => `https://track.test/${n}`), ...o })
const shopify = async (url, init) => {
  const u = new URL(url)
  asked.push(init?.body ? JSON.parse(init.body).query : u.searchParams.get("fields"))
  const mine = u.hostname === (await domainOf(CC))
  if (init?.body) return Response.json({ data: { orders: { nodes: mine ? gql : [] } } })
  return Response.json({ orders: mine && rest ? [rest] : [] })
}
const domainOf = async (store) => (await load("src/lib/constants.ts")).SHOPIFY_STORES[store].domain
const lookup = async (q) => { globalThis.fetch = shopify; const { GET } = await load("src/app/api/order-lookup/route.ts"); const r = new Request(`https://dash.test/api/order-lookup?q=${encodeURIComponent(q)}`); r.nextUrl = new URL(r.url); return GET(r) }
// Types the order number on the page, which asks the real route; the first line = the order, its customer and what was sent
async function firstLine(o, q = "1195") {
  rest = o
  const ui = mount((await load("src/components/OrderLookup.tsx")).OrderLookup)
  const answer = await lookup(q)
  globalThis.fetch = async () => answer
  await ui.type("#1197", q)
  await ui.click("Find")
  const line = ui.all((e) => /items-baseline/.test(String(e.props.className || "")))[0]
  return { text: line.text.replace(/^.*test@example\.test/, "").replace(/Open in Shopify$/, ""), links: ui.all((e) => e.type === "a" && !/shopify|slack/.test(e.props.href)).map((e) => [e.text, e.props.href]) }
}

test("shipped: the date, the carrier and the number with its link, for the customer service login", async () => {
  assert.deepEqual(await firstLine(order({ fulfillment_status: "fulfilled", fulfillments: [sent(["AB123"])] })), { text: "shipped · 12 Dec, Royal Mail AB123", links: [["AB123", "https://track.test/AB123"]] })
})

test("only a part is sent: 'partly shipped', and it still counts as sent for refunds and cancels", async () => {
  const o = order({ fulfillment_status: "partial", fulfillments: [sent(["AB123"])] })
  assert.equal((await firstLine(o)).text, "partly shipped · 12 Dec, Royal Mail AB123")
  globalThis.fetch = shopify
  const { findOrder } = await load("src/lib/refund-link.ts")
  const is = async (status) => { rest = order({ fulfillment_status: status }); const f = await findOrder(CC, "1195"); return [f.fulfilled, f.partly] }
  assert.deepEqual([await is("fulfilled"), await is("partial"), await is(null), await is("restocked")], [[true, false], [true, true], [false, false], [false, false]])
})

test("more parcels: all of them, oldest first, each number once; an undone shipment isn't one", async () => {
  const late = sent(["YT9"], { created_at: "2026-12-14T10:00:00Z", tracking_company: "Other" })
  const undone = ["cancelled", "error", "failure"].map((status) => sent([`X-${status}`], { status }))
  const line = await firstLine(order({ fulfillment_status: "fulfilled", fulfillments: [late, ...undone, sent(["AB123", "AB124"]), sent(["AB123"])] }))
  assert.equal(line.text, "shipped · 12 Dec, Royal Mail AB123 · 12 Dec, Royal Mail AB124 · 14 Dec, YT9")
  assert.deepEqual(line.links.map((l) => l[0]), ["AB123", "AB124", "YT9"])
})

test("no tracking yet is said, for an order that isn't shipped and for a parcel without a number", async () => {
  assert.equal((await firstLine(order())).text, "not shipped · no tracking number yet")
  assert.equal((await firstLine(order({ fulfillment_status: "fulfilled", fulfillments: [sent([])] }))).text, "shipped · 12 Dec, no tracking number yet")
  assert.equal((await firstLine(order({ fulfillment_status: "fulfilled", fulfillments: undefined }))).text, "shipped · no tracking number yet")
  assert.equal((await firstLine(order({ cancelled_at: "2026-12-11T10:00:00Z" }))).text, "cancelled")
})

test("a link only when it is surely this parcel's, and only a web address", async () => {
  const two = await firstLine(order({ fulfillment_status: "fulfilled", fulfillments: [sent(["AB1", "AB2"], { tracking_urls: ["https://track.test/AB2"] })] }))
  assert.deepEqual([two.text, two.links], ["shipped · 12 Dec, Royal Mail AB1 · 12 Dec, Royal Mail AB2", []])
  assert.deepEqual((await firstLine(order({ fulfillment_status: "fulfilled", fulfillments: [sent(["AB1"], { tracking_urls: ["javascript:alert(1)"] })] }))).links, [])
})

test("found by email: the same line", async () => {
  gql = [{ id: "gid://shopify/Order/9", name: "#1195", createdAt: "2026-12-10T10:00:00Z", email: "test@example.test", cancelledAt: null, displayFulfillmentStatus: "PARTIALLY_FULFILLED", customer: null, lineItems: { nodes: [] },
    fulfillments: [{ status: "SUCCESS", createdAt: "2026-12-12T10:00:00Z", trackingInfo: [{ number: "AB123", company: "Royal Mail", url: "https://track.test/AB123" }] }, { status: "CANCELLED", createdAt: "2026-12-11T10:00:00Z", trackingInfo: [{ number: "X1", company: null, url: null }] }] }]
  assert.deepEqual(await firstLine(null, "test@example.test"), { text: "partly shipped · 12 Dec, Royal Mail AB123", links: [["AB123", "https://track.test/AB123"]] })
})

test("somebody without the login for it gets nothing, and Shopify isn't asked", async () => {
  role = "supplier"
  assert.equal((await lookup("1195")).status, 403)
  assert.deepEqual(asked, [])
})
