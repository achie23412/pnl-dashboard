// "Read Slack and reprice" on Product Actions (src/lib/slack-products.ts, supplier-stock-words.ts). Owner, 23 Dec 2026:
// "read slack channels to see if we need to change products". Made-up orders and products, fake Slack; it must never post.
// Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const W = "Walsh & Farley", C = "Carter & Collins", S = "Susan & Allen"
const calls = [], costs = []
const slack = { history: {}, replies: {}, limited: false }
const shop = { orders: {}, products: {}, down: false }
fake("@/lib/coach-report", { slackApi: async (m, b) => {
  calls.push(m)
  if (m === "conversations.history") return { messages: slack.history[b.channel] || [] }
  if (m === "conversations.replies") { if (slack.limited) throw new Error("Slack conversations.replies: ratelimited"); return { messages: slack.replies[b.ts] || [] } }
  throw new Error(`not a read: ${m}`)
} })
fake("@/lib/slack-channels", { TOPICS: ["open-orders", "sizing"], channelId: async (n) => n, channelName: (t, s) => (s === "usadrop" ? `usadrop-${t}` : t) })
fake("@/lib/slack-cases", { knowPeople: async () => ({ learned: 0 }), sideOf: (u) => (u === "SUP" ? "supplier" : "team"), SUPPLIER_NAME: { usadrop: "USAdrop", shipgoods: "ShipGoods" } })
fake("@/lib/slack-channel-read", { isPersonMsg: (m) => !m.bot_id && !!m.user, STORE_WORDS: { [W]: /walsh/, [C]: /carter/, [S]: /susan/, "Helen Downey": /helen/, LUMEGLASSES: /lum/ } })
fake("@/lib/case-sources", { shopOrder: async (store, n) => { if (shop.down) throw new Error("Shopify 503"); return shop.orders[`${store}|${n}`] || null } })
fake("@/lib/usadrop-switch", { loadUsadropSwitch: async () => ({ [W]: { order: 1133 }, [C]: { order: 1064 }, [S]: { order: 51037 } }), hasSwitched: (sw, s) => !!sw[s] })
fake("@/lib/slack-costs", { saveSlackCosts: async (l) => { costs.push(...l); return l.length } })
fake("@/lib/variant-images", { gql: async (_s, _q, v) => ({ product: shop.products[v.id.split("/").pop()] || null }) })
const { readSlackProducts, slackChecks, hideCheck, saidInSlack } = await import("../src/lib/slack-products.ts")
const { itemFor } = await import("../src/lib/supplier-stock.ts")
const { namedGone, backInStock, ownProductIn, variantIn } = await import("../src/lib/supplier-stock-words.ts")

const product = (id, title, colours, sizes, status = "ACTIVE") => ({ id: `gid://shopify/Product/${id}`, title, status, variants: { nodes: colours.flatMap((c) => sizes.map((s) => ({ id: `${c}${s}`, title: `${c} / ${s}`, availableForSale: true, selectedOptions: [{ name: "Color", value: c }, { name: "Size", value: s }] }))) } })
const now = Math.floor(Date.now() / 1000)
const m = (ago, text, more = {}) => ({ ts: `${now - ago}.000100`, user: "SUP", text, ...more })
const TITLE = "Women's Test Wool Blend Coat – Belted"
const setup = () => {
  const db = fakeDb({ sync_status: [], own_products: [
    { id: 1, store: W, shopify_product_id: "1111111111111", title: TITLE, handle: "test-wool-coat" },
    { id: 2, store: S, shopify_product_id: "2222222222222", title: "Men's Test Burnished Retro Sneakers", handle: "test-sneakers" },
  ] })
  Object.assign(slack, { history: {}, replies: {}, limited: false })
  Object.assign(shop, { down: false, orders: { [`${W}|1200`]: { name: "#1200", line_items: [{ title: TITLE, variant_title: "Grey / M", product_id: 1111111111111 }] } },
    products: { 1111111111111: product("1111111111111", TITLE, ["Grey", "Black"], ["S", "M"]), 2222222222222: product("2222222222222", "Men's Test Burnished Retro Sneakers", ["Blue", "Brown"], ["US 9", "US 10"]) } })
  calls.length = 0; costs.length = 0
  return db
}

test("the supplier's own words: which colour or size is gone, exactly or nothing", () => {
  const o = [{ name: "Color", values: ["Grey", "Black", "Brown", "Blue"] }, { name: "Size", values: ["S", "M", "38", "39"] }]
  assert.deepEqual(namedGone("Hello friend, gray is out of stock, only black and brown are available", o), { option: "Color", value: "Grey", colour: true })
  assert.deepEqual(namedGone("Hello friend, Size 38 is out of stock, We switched to two factories", o), { option: "Size", value: "38", colour: false })
  assert.deepEqual(namedGone("This doesn't have an S size, can we send out an M size", o), { option: "Size", value: "S", colour: false })
  for (const t of ["it's out of stock", "navy blue is out of stock", "black and brown are out of stock", "out of stock", "size 40 is out of stock", "38 is out of stock", "the maximum size for this shoe is size 46"]) assert.equal(namedGone(t, o), null, t)
  assert.equal(backInStock("The grey one is back in stock"), true)
  assert.equal(backInStock("out of stock"), false)
  assert.equal(backInStock("not in stock now"), false)
})

test("our product in a message: Product ID, store link or full title", () => {
  const own = [{ store: W, id: "1111111111111", title: "Test Wool Coat Long", handle: "wool" }, { store: C, id: "3333333333333", title: "Test Wool Coat Long Belted", handle: "wool" }], d = { [W]: "walshandfarley.com", [C]: "carterandcollins.com" }
  const id = (t, s = null) => ownProductIn(t, own, d, s)?.id
  assert.equal(id("Product ID: 1111111111111"), "1111111111111")
  assert.equal(id("<https://carterandcollins.com/products/wool?variant=5|link>"), "3333333333333")
  assert.equal(id("*Test Wool Coat Long Belted* - Red / M"), "3333333333333") // the longest title
  assert.equal(id("Test Wool Coat Long"), "1111111111111")
  assert.equal(id("Test Wool Coat Long Belted", W), "1111111111111") // only that store's own title
  assert.equal(id("https://detail.1688.com/offer/106.html out of stock"), undefined)
  assert.equal(variantIn("Sneakers - Blue / US 10 out of stock", ["Blue / US 10", "Blue / US 1", "Brown / US 10"]), "Blue / US 10")
})

test("an order's grey one is gone: grey in every size, saved for Product Actions; read once, nothing posted", async () => {
  setup()
  const root = m(5000, "<@U1> #1200 when will this ship?", { user: "ANGEL", reply_count: 1 }), rep = m(4000, "Hello friend, gray is out of stock, only black and brown are available")
  slack.history["usadrop-open-orders"] = [{ ...root, latest_reply: rep.ts }]
  slack.replies[root.ts] = [root, rep]
  const r = await readSlackProducts()
  assert.deepEqual([r.stock, r.left, r.check, r.errors], [1, 0, [], []])
  const [s] = await saidInSlack("2020-01-01")
  const it = itemFor(shop.products[1111111111111], W, s)
  assert.deepEqual([it.scope, it.value, it.variants, it.all], ["colour", "Grey", ["Grey / S", "Grey / M"], false])
  calls.length = 0
  const again = await readSlackProducts()
  assert.deepEqual([again.messages, again.stock], [0, 0])
  assert.ok(!calls.includes("conversations.replies"))
  // A later "back in stock" in that thread takes it off again
  const back = m(100, "It is back in stock, we ship today")
  slack.history["usadrop-open-orders"] = [{ ...root, latest_reply: back.ts }]
  slack.replies[root.ts] = [root, rep, back]
  await readSlackProducts()
  assert.deepEqual(await saidInSlack("2020-01-01"), [])
  assert.ok(calls.every((c) => c.startsWith("conversations.")))
})

test("a product named without an order, and a cost", async () => {
  setup()
  slack.history["usadrop-sizing"] = [m(900, "## Susan &amp; Allen Men's Test Burnished Retro Sneakers - Blue / US 10 out of stock")]
  slack.history["usadrop-open-orders"] = [m(800, "#1200 The COG for this product is $52.90, and the selling price is $59.")]
  const r = await readSlackProducts()
  assert.deepEqual([r.stock, r.costs, r.check.length], [1, 1, 0])
  const [s] = await saidInSlack("2020-01-01")
  assert.deepEqual([s.store, s.product_id, s.variant], [S, "2222222222222", "Blue / US 10"])
  assert.deepEqual([costs[0].store, costs[0].product_id, costs[0].usd, costs[0].order], [W, "1111111111111", 52.9, "1200"])
})

test("not clear = check in Slack, never a guess; our own team's words don't count; Done takes it off", async () => {
  setup()
  slack.history["usadrop-open-orders"] = [
    m(900, "this item is out of stock"), // no product
    m(800, "<https://walshandfarley.com/products/test-wool-coat> out of stock"), // which colour?
    m(700, "#9999 out of stock"), // unknown order
    m(600, "#1200 is this out of stock?", { user: "ANGEL" }),
  ]
  const r = await readSlackProducts()
  assert.equal(r.stock, 0)
  assert.deepEqual(r.check.map((c) => c.why), ["which product isn't clear", "which colour or size isn't clear", "which product isn't clear"])
  assert.equal(r.check[1].text, `${TITLE}: out of stock`)
  assert.equal((await hideCheck(r.check[0].key)).length, 2)
  await readSlackProducts()
  assert.equal((await slackChecks()).check.length, 2)
})

test("the reply names another order that isn't found: the thread's order is not used for it", async () => {
  setup()
  const root = m(5000, "#1200 status?", { user: "ANGEL", reply_count: 1 }), rep = m(4000, "#9999 gray is out of stock")
  slack.history["usadrop-open-orders"] = [{ ...root, latest_reply: rep.ts }]
  slack.replies[root.ts] = [root, rep]
  const r = await readSlackProducts()
  assert.deepEqual([r.stock, r.check.length], [0, 1])
})

test("Shopify or Slack doesn't answer: said, and read again next time; an unreadable list is never 'nothing read yet'", async () => {
  const db = setup()
  slack.history["usadrop-open-orders"] = [m(900, "#1200 gray is out of stock")]
  shop.down = true
  const bad = await readSlackProducts()
  assert.deepEqual([bad.stock, bad.check.length], [0, 0])
  assert.match(bad.errors.join(), /Shopify 503/)
  shop.down = false
  assert.equal((await readSlackProducts()).stock, 1)
  const root = m(500, "#1200 ?", { user: "ANGEL", reply_count: 1, latest_reply: m(400, "").ts })
  slack.history["usadrop-open-orders"].push(root)
  slack.limited = true
  const r = await readSlackProducts()
  assert.deepEqual([r.left, r.wait], [1, 30])
  const before = structuredClone(db.tables.sync_status)
  db.fail = (t, a) => (t === "sync_status" && a === "select" ? "timeout" : null)
  await assert.rejects(readSlackProducts(), /timeout/)
  assert.deepEqual(db.tables.sync_status, before)
})

test("\"back in stock\" in the chat itself, while we wait for an answer on something out of stock: Keano looks", async () => {
  const wait = (more) => ({ id: 1, kind: "stock", channel: "usadrop-open-orders", ts: "1.1", supplier: "usadrop", closed_at: null, ...more })
  for (const [cases, why] of [[[wait()], 1], [[wait({ closed_at: "2026-12-20T08:00:00Z" })], 0], [[wait({ supplier: "shipgoods" })], 0], [[], 0]]) {
    const db = setup()
    db.tables.slack_cases = cases
    slack.history["usadrop-open-orders"] = [m(500, "Hello friend, it's back in stock now")]
    const r = await readSlackProducts()
    assert.equal(r.check.length, why)
    if (why) assert.match(r.check[0].why, /not under our message/)
  }
})
