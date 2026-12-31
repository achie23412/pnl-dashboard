// Out of stock at the supplier, by itself (src/lib/stock-auto.ts, stock-auto-rules.ts). Owner, 24 Dec 2026: turn off
// "continue selling" on exactly that colour or size, tell the supplier, ask later if it's back, a yes turns it on again.
// The real files run on a made-up shop, chat and database. Nothing goes over the network. Run: npm test
import { test, mock, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake as fakeModule, fakeDb } from "./fake-app.mjs"
// Everything else a stand-in's real file exports throws when it is used
const fake = (name, own) => {
  const src = readFileSync(new URL(`../src/lib/${name.slice(6)}.ts`, import.meta.url), "utf8")
  const names = Array.from(src.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm), (m) => m[1])
  fakeModule(name, { ...Object.fromEntries(names.map((n) => [n, () => { throw new Error(`${name} ${n} is not part of this flow`) }])), ...own })
}

const S = "Susan & Allen", C = "Carter & Collins", L = "LUMEGLASSES"
const DAY = 86400000
let shop, orders, slack, room, db, said, clicks
const sells = (v) => !v.tracked || v.policy === "CONTINUE" || v.qty > 0
const view = (p) => ({ id: `gid://shopify/Product/${p.id}`, title: p.title, handle: p.handle, status: p.status, options: [], variants: { nodes: p.variants.map((v) => ({
  id: v.id, title: v.title, availableForSale: p.status === "ACTIVE" && sells(v), inventoryPolicy: v.policy, inventoryItem: { tracked: v.tracked },
  selectedOptions: v.title.split(" / ").map((x, i) => ({ name: p.options[i], value: x })) })) } })
fake("@/lib/variant-images", { gql: async (store, q, v) => {
  const ps = shop[store] || {}
  if (shop.down === store) throw new Error("Shopify 503")
  if (/productVariantsBulkUpdate/.test(q)) {
    clicks.push(...v.v.map((x) => `${store} ${x.id} ${x.inventoryPolicy} ${x.inventoryItem.tracked}`))
    const p = ps[v.pid.split("/").pop()]
    for (const x of v.v) Object.assign(p.variants.find((y) => y.id === x.id), { policy: x.inventoryPolicy, tracked: x.inventoryItem.tracked })
    shop.blind = shop.blindAfter || 0
    if (shop.noAnswer) throw new Error("Shopify timeout")
    return { productVariantsBulkUpdate: { userErrors: [] } }
  }
  if (/productUpdate/.test(q)) throw new Error("the product itself must never change")
  // The stock numbers (31 Dec 2026): shop.mayStock = the app has the permission write_inventory
  const own = (id) => Object.values(ps).flatMap((p) => p.variants).find((x) => x.id === id)
  if (/inventoryLevels|inventorySetQuantities/.test(q) && !shop.mayStock) throw new Error('Shopify 200: [{"message":"Access denied for inventoryLevels field. Required access: `read_inventory` access scope."}]')
  if (/inventorySetQuantities/.test(q)) { for (const x of v.input.quantities) own(x.inventoryItemId).qty = x.quantity; return { inventorySetQuantities: { userErrors: [] } } }
  if (/inventoryLevels/.test(q)) return { nodes: v.ids.map((id) => ({ id, inventoryItem: { id, inventoryLevels: { nodes: [{ location: { id: "loc" }, quantities: [{ quantity: own(id).qty }] }] } } })) }
  if (/inventoryQuantity/.test(q)) return { nodes: v.ids.map((id) => ({ id, inventoryQuantity: own(id).qty })) }
  if (/products\(first/.test(q)) return { products: { nodes: Object.values(ps).map((p) => ({ id: `gid://shopify/Product/${p.id}`, title: p.title, status: p.status })) } }
  if (shop.blind) { shop.blind--; throw new Error("Shopify throttled") }
  const p = ps[v.id.split("/").pop()]
  return { product: p ? view(p) : null }
} })
fake("@/lib/gmc-health", {
  feedRoom: async (store) => (store === L || room[store] !== false ? { ok: true } : { ok: false, error: `${store}: today's feed changes reached the 20% maximum` }),
  logFeedChange: async (c) => { if (c.store !== L) db.tables.feed_changes.push({ id: db.tables.feed_changes.length + 1, status: "applied", applied_at: new Date().toISOString(), ...c }) },
  shopify: async () => ({}), shopifyGql: async () => ({}), isGoogleStore: (s) => s !== L, amsterdamDay: () => new Date().toISOString().slice(0, 10),
})
fake("@/lib/case-sources", { shopOrder: async (store, n) => orders[`${store}|${n}`] || null })
fake("@/lib/usadrop-switch", { loadUsadropSwitch: async () => ({ [S]: { order: 51037 }, [C]: { order: 1064 } }), hasSwitched: (sw, s) => !!sw[s] })
fake("@/lib/slack-products", { saidInSlack: async () => said, slackStamp: async () => String(Date.now()) })
fake("@/lib/slack-channels", { channelId: async (n) => n, TOPICS: [], channelName: (t) => t })
fake("@/lib/coach-report", { slackPaused: async () => slack.paused, slackApi: async (m, b) => {
  if (m === "chat.postMessage") { const ts = `${Math.floor(Date.now() / 1000)}.${String(++slack.n).padStart(6, "0")}`; slack.out.push({ ...b, ts }); return { ts } }
  if (m === "chat.update") { slack.out.push({ ...b, edit: true }); return {} }
  if (m === "conversations.replies") return { messages: [{ ts: b.ts, bot_id: "B", reactions: slack.reactions }, ...slack.replies.filter((r) => r.thread === b.ts && (!b.oldest || Number(r.ts) > Number(b.oldest)))] }
  if (m === "auth.test") return { team_id: "T1" }
  if (m === "users.info") return { user: { team_id: "T1", name: b.user === "SUP" ? "Test-USAdrop" : "Test team" } }
  throw new Error(`unexpected Slack call ${m}`)
} })
const R = await import("../src/lib/stock-auto-rules.ts")
const { autoStock } = await import("../src/lib/stock-auto.ts")
const { readThread, onThreadEvent, tickDeadlines, openCases, getCaseById, syncToSlack, patchCase } = await import("../src/lib/slack-cases.ts")
const { supplierStock, saidAt } = await import("../src/lib/supplier-stock.ts")
const { switchOn } = await import("../src/lib/issue-fix-apply.ts")
const { stockAlerts } = await import("../src/lib/product-alerts.ts")
const { rememberOff, offByIssue } = await import("../src/lib/stock-memory.ts")
const { isStockChange } = await import("../src/lib/backcheck-rules.ts")

const COAT = "Women's Test Trench Coat – Belted"
const product = (id, colours = ["Dark Green", "Black"], sizes = ["S", "M"], more = {}) => ({ id, title: COAT, handle: "test-trench-coat", status: "ACTIVE", options: colours.length ? ["Color", "Size"] : ["Size"],
  variants: (colours.length ? colours : [""]).flatMap((c) => sizes.map((s) => ({ id: `v${id}-${c}-${s}`, title: c ? `${c} / ${s}` : s, policy: "CONTINUE", tracked: false, qty: 0 }))), ...more })
const issue = (at, more = {}) => ({ id: 14, store: S, product_id: "111", variant: "Dark Green / M", problem: "Out of stock", details: "This product is out of stock in this color. Would it be okay to ship it in a different color?", messages: [], created_at: at, supplier: "USAdrop", product_fixes: null, ...more })
const at = (t) => mock.timers.setTime(typeof t === "number" ? t : Date.parse(t))
const T0 = "2026-12-24T09:00:00.000Z" // a Thursday
mock.timers.enable({ apis: ["Date"], now: Date.parse(T0) })
beforeEach(() => {
  at(T0)
  shop = { [S]: { 111: product("111") }, [C]: {}, [L]: {} }; orders = {}; room = {}; said = []; clicks = []
  slack = { paused: false, out: [], replies: [], n: 0 }
  db = fakeDb({ slack_cases: [], feed_changes: [], sync_status: [], supplier_issues: [issue("2026-12-22T08:00:00.000Z")], todos: [] })
  let id = 0
  db.defaults = { slack_cases: () => ({ id: ++id, channel: null, ts: null, reminders: 0, last_reminder_at: null, supplier_replied_at: null, overdue: false, needs_look: false, closed_at: null, opened_at: new Date().toISOString(), updated_at: new Date().toISOString() }) }
})
// One 15-minute run: the threads, the deadlines, the shop, then Slack (the order of case-run.ts)
async function run() {
  for (const c of await openCases()) if (c.ts) await readThread(c)
  for (const c of await openCases()) await tickDeadlines(c, [])
  at(Date.now() + 5 * 60_000) // a yes waits 3 minutes for a second message
  const r = await autoStock({ paused: slack.paused, until: Date.now() + 1e9 })
  for (const c of [...db.tables.slack_cases]) await syncToSlack(await getCaseById(c.id))
  return r
}
const cases = () => db.tables.slack_cases.filter((c) => c.kind === "stock")
const on = (store, id) => shop[store][id].variants.filter(sells).map((v) => v.title)
const posts = () => slack.out.splice(0).map((m) => `${m.edit ? "edit " : m.thread_ts ? "thread " : "new "}${m.text}`)
const reply = (text, user = "SUP", c = cases()[0]) => slack.replies.push({ thread: c.ts, ts: `${Math.floor(Date.now() / 1000)}.${String(500000 + ++slack.n)}`, user, text })

test("the whole way: off, told in Slack, asked after 7 days, yes = on sale again", async () => {
  const r = await run()
  assert.deepEqual(r.errors, [])
  assert.deepEqual(on(S, 111), ["Black / S", "Black / M"]) // only Dark Green, in every size
  assert.deepEqual(clicks, [`${S} v111-Dark Green-S DENY true`, `${S} v111-Dark Green-M DENY true`])
  assert.deepEqual(posts(), ["new " + [
    `*OUT OF STOCK* · ${COAT}`, "Turned off: Dark Green (all sizes)", "Store: Susan & Allen", "Product: https://susanandallen.com/products/test-trench-coat", "Product ID: 111",
    "Status: off in our store. We ask you again on 31 Dec. Back in stock earlier? Please tell us in this thread.", "<@U0BHKJW287N> <@U0B8786K4L8>"].join("\n")])
  assert.deepEqual(db.tables.feed_changes.map((f) => [f.kind, f.old_value, f.new_value, f.reason]), [["settings", "on sale", "sold out: Dark Green / S, Dark Green / M", "Supplier out of stock: Dark Green"]])
  // Nothing more happens until the day in the message
  at("2026-12-24T09:15:00Z"); await run()
  at("2026-12-30T09:00:00Z"); await run()
  assert.deepEqual([posts(), clicks.length, cases().length], [[], 2, 1])
  at("2026-12-31T02:00:00Z")
  assert.equal((await run()).asked.length, 1)
  assert.deepEqual(posts().map((p) => p.split("\n").filter((l) => /^thread|^Status/.test(l)).join()), ["Status: off in our store. Is it back in stock?", "thread Is Dark Green back in stock? Please answer yes or no."])
  reply("Yes, it's back in stock")
  at("2026-12-31T06:00:00Z"); await run()
  assert.deepEqual(on(S, 111).length, 4)
  assert.deepEqual(clicks.slice(2), [`${S} v111-Dark Green-S CONTINUE false`, `${S} v111-Dark Green-M CONTINUE false`]) // Track quantity as it was
  assert.deepEqual(posts().map((p) => p.split("\n").filter((l) => /^thread|^Status/.test(l)).join()), ["Status: on sale again in our store", "thread Thank you. Dark Green is on sale again in our store."])
  assert.equal(cases()[0].status, "resolved")
  // The old "out of stock" is used up: it never turns off again because of it
  for (const t of ["2026-12-31T06:15:00Z", "2027-01-02T09:00:00Z"]) { at(t); await run() }
  assert.deepEqual([on(S, 111).length, clicks.length, cases().length, posts()], [4, 4, 1, []])
  assert.deepEqual((await supplierStock(true)).items, [])
})

test("no = asked again a week later, and later again; gone = never asked again", async () => {
  await run(); at("2026-12-31T02:00:00Z"); await run(); slack.out = []
  reply("No, still out of stock"); at("2026-12-31T03:00:00Z"); await run()
  assert.match(posts().join(), /Status: off in our store\. We ask you again on 7 Jan\./)
  at("2027-01-07T02:00:00Z"); await run()
  assert.match(posts().join(), /Is Dark Green back in stock\?/)
  reply("This color is discontinued"); at("2027-01-07T04:00:00Z"); await run()
  assert.match(posts().join(), /Status: not coming back, stays off in our store/)
  at("2027-01-20T04:00:00Z"); await run()
  assert.deepEqual([posts(), on(S, 111)], [[], ["Black / S", "Black / M"]])
  // Weeks later it is back after all: the closed message still counts
  reply("Good news, dark green is back in stock"); await onThreadEvent(cases()[0].channel, cases()[0].ts); await run()
  assert.equal(on(S, 111).length, 4)
})

test("no answer: one reminder after 48 hours, then on Keano's list; an unclear answer goes to Keano, nothing changes", async () => {
  await run(); at("2026-12-31T02:00:00Z"); await run(); slack.out = []
  at("2027-01-05T02:00:00Z"); await run()
  const [reminder] = posts().filter((p) => p.startsWith("thread"))
  assert.match(reminder, /Is it back in stock\? Please answer yes or no\./)
  at("2027-01-08T09:00:00Z"); await run()
  assert.deepEqual([posts().filter((p) => p.startsWith("thread")), cases()[0].overdue], [[], true])
  reply("yes, but only size M"); await run()
  assert.deepEqual([cases()[0].needs_look, cases()[0].overdue, on(S, 111).length], [true, false, 2])
  // A thanks after it doesn't take it off the list
  at("2027-01-08T10:00:00Z"); reply("ok thanks"); await run()
  assert.equal(cases()[0].needs_look, true)
})

test("a bare yes only counts as the answer to our question", async () => {
  await run()
  at("2026-12-24T10:00:00Z"); reply("yes"); await run()
  assert.deepEqual([on(S, 111).length, cases()[0].needs_look], [2, true])
  at("2026-12-24T11:00:00Z"); reply("ok noted"); await run()
  // Back earlier, in their own words, without our question
  at("2026-12-26T11:00:00Z"); reply("Dark green is available again"); await run()
  assert.equal(on(S, 111).length, 4)
})
test("a yes after our own later message in the thread is read by a person", async () => {
  await run(); at("2026-12-31T02:00:00Z"); await run()
  at("2026-12-31T03:00:00Z"); reply("Can you also send the new size chart?", "TEAM")
  at("2026-12-31T04:00:00Z"); reply("yes"); await run()
  assert.deepEqual([on(S, 111).length, cases()[0].needs_look], [2, true])
})

test("back on, then \"sorry, still out of stock\": off again and asked again later", async () => {
  await run(); at("2026-12-31T02:00:00Z"); await run(); reply("yes"); at("2026-12-31T03:00:00Z"); await run()
  assert.equal(on(S, 111).length, 4)
  at("2026-12-31T04:00:00Z"); slack.out = []
  reply("Sorry, it is still out of stock"); await onThreadEvent(cases()[0].channel, cases()[0].ts); await run()
  assert.deepEqual(on(S, 111), ["Black / S", "Black / M"])
  assert.match(posts().join(), /We ask you again on 7 Jan/)
  assert.deepEqual([cases().length, cases()[0].status, cases()[0].closed_at], [1, "checking", null])
})

test("one size: only that variant; the rest of the colour stays on sale", async () => {
  db.tables.supplier_issues = [issue("2026-12-22T08:00:00.000Z", { details: "out of stock" })]
  await run()
  assert.deepEqual(on(S, 111), ["Dark Green / S", "Black / S", "Black / M"])
  assert.match(posts()[0], /Turned off: Dark Green \/ M\n/)
})
test("a product with one colour: every size off, the product stays live", async () => {
  shop[S][111] = product("111", [], ["S", "M"])
  db.tables.supplier_issues = [issue("2026-12-22T08:00:00.000Z", { variant: "M" })]
  await run()
  assert.deepEqual([on(S, 111), shop[S][111].status], [[], "ACTIVE"])
  assert.match(posts()[0], /Turned off: the whole product\n/)
  at("2026-12-31T02:00:00Z"); await run()
  assert.match(posts().join(), /Is this product back in stock\?/)
  reply("yes"); await run()
  assert.equal(on(S, 111).length, 2)
})

test("the same product in another store of this supplier goes along, in one message; Lumé has another supplier", async () => {
  shop[C][222] = product("222"); shop[L][333] = product("333")
  await run()
  assert.deepEqual([on(S, 111).length, on(C, 222).length, on(L, 333).length], [2, 2, 4])
  const p = posts()
  assert.equal(p.filter((x) => x.startsWith("new")).length, 1)
  assert.match(p[0], /Store: Susan & Allen, Carter & Collins\nProduct: https:\/\/susanandallen\.com\S+\nhttps:\/\/carterandcollins\.com\S+\nProduct ID: 111, 222/)
  at("2026-12-31T02:00:00Z"); await run(); reply("Yes"); await run()
  assert.deepEqual([on(S, 111).length, on(C, 222).length], [4, 4])
})
test("what the old supplier can't ship doesn't turn anything off", async () => {
  db.tables.supplier_issues = [issue("2026-12-22T08:00:00.000Z", { supplier: "ShipGoods" })]
  await run()
  assert.deepEqual([on(S, 111).length, posts()], [4, []])
})

test("no feed room: nothing changes and nobody is told; it goes the next day", async () => {
  room[S] = false
  const r = await run()
  assert.deepEqual([on(S, 111).length, posts(), cases().length, r.waiting.length], [4, [], 0, 1])
  assert.match((await supplierStock(true)).items[0].auto, /couldn't go by itself yet: .*20% maximum/)
  room = {}; at("2026-12-25T01:10:00Z"); await run()
  assert.equal(on(S, 111).length, 2)
  // And back on waits for room too
  at("2027-01-01T02:00:00Z"); await run(); reply("yes"); room[S] = false; await run()
  assert.deepEqual([on(S, 111).length, cases()[0].status, cases()[0].needs_look], [2, "checking", false])
  room = {}; await run()
  assert.deepEqual([on(S, 111).length, cases()[0].status], [4, "resolved"])
})
test("Shopify keeps selling it (stock counted): put back as it was, tried again after a day", async () => {
  for (const v of shop[S][111].variants) v.qty = 5
  await run()
  assert.deepEqual([on(S, 111).length, cases().length, db.tables.feed_changes.length], [4, 0, 0])
  assert.deepEqual(shop[S][111].variants.map((v) => `${v.policy} ${v.tracked}`), Array(4).fill("CONTINUE false"))
  const n = clicks.length; at("2026-12-24T09:15:00Z"); await run()
  assert.equal(clicks.length, n)
  // Product Actions says what Shopify said and what is needed
  assert.equal((await supplierStock(true)).items[0].auto, "It couldn't go by itself yet: Shopify has 5 in stock for Dark Green / S, Dark Green / M (a number left from the import) and our app may not change stock yet: it needs the permission write_inventory in this store. Put back as it was.")
  // With the permission the next day's try works: only this colour goes to 0, and a yes puts it on sale again
  shop.mayStock = true; at("2026-12-25T09:15:00Z"); await run()
  assert.deepEqual([on(S, 111), shop[S][111].variants.map((v) => v.qty), cases().length, db.tables.feed_changes.length], [["Black / S", "Black / M"], [0, 0, 5, 5], 1, 1])
  at("2027-01-04T02:00:00Z"); await run(); reply("yes"); await run()
  assert.equal(on(S, 111).length, 4)
})

test("said more than 14 days ago: not by itself, it stays on Product Actions with the reason", async () => {
  db.tables.supplier_issues = [issue("2026-12-05T08:00:00.000Z")]
  await run()
  assert.equal(on(S, 111).length, 4)
  const [i] = (await supplierStock(true)).items
  assert.match(i.auto, /more than 14 days ago/)
  const [a] = stockAlerts([i])
  assert.deepEqual([a.label, a.apply.stock.value], ["Turn off Dark Green", "Dark Green"])
  assert.match(a.fix, /more than 14 days ago.*tick it/)
  assert.doesNotMatch(JSON.stringify(a), /draft/i)
})
test("a draft is left alone; when it goes live again it still turns off", async () => {
  shop[S][111].status = "DRAFT"; await run()
  assert.deepEqual([clicks, cases()], [[], []])
  shop[S][111].status = "ACTIVE"; await run()
  assert.equal(on(S, 111).length, 2)
})

test("put back on sale by hand: the old message doesn't turn it off again, and nobody is asked", async () => {
  await run(); slack.out = []
  for (const v of shop[S][111].variants) Object.assign(v, { policy: "CONTINUE", tracked: false })
  at("2026-12-26T09:00:00Z"); await run()
  assert.equal(on(S, 111).length, 4)
  at("2026-12-31T02:00:00Z"); await run()
  const p = posts()
  assert.deepEqual([p.length, cases()[0].status], [1, "resolved"])
  assert.match(p[0], /Status: on sale again in our store/)
  // A new message from the supplier does count
  at("2027-01-04T02:00:00Z"); db.tables.supplier_issues.push(issue("2027-01-04T01:00:00.000Z", { id: 40 })); await run()
  assert.deepEqual([on(S, 111).length, cases().length], [2, 2])
})

test("turned off earlier without a message (approved by Keano): the supplier is told and asked, once", async () => {
  db.tables.supplier_issues = []
  for (const v of shop[S][111].variants.slice(0, 2)) Object.assign(v, { policy: "DENY", tracked: true })
  const row = (id, reason, value = "Dark Green / S, Dark Green / M") => ({ id, store: S, product_id: "111", title: COAT, status: "applied", kind: "draft", new_value: `sold out: ${value}`, reason, applied_at: "2026-12-21T12:00:00.000Z" })
  db.tables.feed_changes = [row(1, "Supplier out of stock: Dark Green"), row(2, "Drafting SOP size check: €31 ad spend, ROAS 0.4", "Black / S")]
  await run(); at("2026-12-24T09:15:00Z"); await run()
  const p = posts()
  assert.equal(p.length, 1)
  assert.match(p[0], /Turned off: Dark Green \(all sizes\)[\s\S]*We ask you again on 28 Dec/)
  at("2026-12-28T02:00:00Z"); await run(); reply("yes"); await run()
  assert.equal(on(S, 111).length, 4)
  // Issue #27: one variant, approved on USAdrop Issues
  Object.assign(shop[S][111].variants[3], { policy: "DENY", tracked: true })
  db.tables.feed_changes.push({ ...row(3, "USAdrop issue #27: no supplier, approved by Keano", "Black / M"), applied_at: "2026-12-28T03:00:00.000Z" })
  slack.out = []; at("2026-12-28T04:00:00Z"); await run()
  assert.match(posts()[0], /Turned off: Black \/ M\n/)
})
test("the run stopped between Shopify and the message: the next run sends it, also when Slack is paused in between", async () => {
  db.fail = (t, a) => (t === "slack_cases" && a === "insert" ? "timeout" : null)
  const r = await run()
  assert.deepEqual([on(S, 111).length, cases().length, r.errors.length], [2, 0, 1])
  db.fail = () => null; slack.paused = true; at("2026-12-24T09:15:00Z"); await run()
  assert.deepEqual([cases().length, posts()], [1, []])
  // Paused past the day in the message: the day moves on before it is posted
  at("2027-01-04T09:00:00Z"); await run(); slack.paused = false; at("2027-01-04T09:15:00Z"); await run(); await run()
  assert.match(posts()[0], /We ask you again on 11 Jan/)
})
test("what can't be read changes nothing", async () => {
  for (const table of ["slack_cases", "feed_changes", "sync_status"]) {
    db.fail = (t, a) => (t === table && a === "select" ? "timeout" : null)
    await assert.rejects(autoStock({ paused: false, until: Date.now() + 1e9 }), /couldn't be read/)
    assert.deepEqual(clicks, [], table)
  }
})
test("deleted in Shopify, or not live when the supplier says yes", async () => {
  await run(); at("2026-12-31T02:00:00Z"); await run(); slack.out = []
  shop[S][111].status = "DRAFT"; reply("yes"); await run()
  assert.deepEqual([shop[S][111].status, shop[S][111].variants.every((v) => v.policy === "CONTINUE")], ["DRAFT", true])
  assert.match(posts().join(), /Status: back in stock/)
  assert.equal(slack.out.length, 0)
  delete shop[S][111]
  assert.deepEqual((await switchOn(S, "111", [{ id: "v111-Dark Green-S" }], "x", "x")).why, "gone")
})

test("a named order in the order chat; and \"it's back\" there stops it", async () => {
  db.tables.supplier_issues = []
  const history = [{ at: "2026-12-23T08:00:00.000Z", by: "USAdrop", text: "USAdrop: this color is out of stock" }]
  db.tables.slack_cases = [{ id: 900, kind: "not_shipped", key: "x", supplier: "usadrop", store: S, order_number: "#51080", title: "Order", fields: [{ k: "Problem", v: "out of stock" }, { k: "Product", v: `1x ${COAT} (Dark Green / M)` }], status: "waiting_cs", data: {}, history, closed_at: null, ts: null, updated_at: T0, opened_at: "2026-12-22T08:00:00.000Z" }]
  orders[`${S}|51080`] = { name: "#51080", line_items: [{ title: COAT, variant_title: "Dark Green / M", product_id: 111 }] }
  history.push({ at: "2026-12-23T12:00:00.000Z", by: "USAdrop", text: "USAdrop: it is back in stock now" })
  await autoStock({ paused: true, until: Date.now() + 1e9 })
  assert.equal(on(S, 111).length, 4)
  db.tables.slack_cases[0].history = history.slice(0, 1)
  await autoStock({ paused: true, until: Date.now() + 1e9 })
  assert.equal(on(S, 111).length, 2)
  assert.equal(saidAt(history, "x"), null)
})

test("Keano's buttons: back in stock without a thank you, still out = later", async () => {
  await run(); at("2026-12-31T02:00:00Z"); await run(); slack.out = []
  await patchCase(cases()[0], R.stillOutPatch(new Date().toISOString(), false)); await run()
  assert.match(posts().join(), /We ask you again on 7 Jan/)
  await patchCase(cases()[0], R.backPatch(new Date().toISOString(), "Keano")); await run()
  assert.equal(on(S, 111).length, 4)
  assert.match(posts().join(), /thread Dark Green is on sale again in our store\./)
})

// ---- What the reviewers found (24 Dec 2026) ----
const asked = async () => { await run(); at("2026-12-31T02:00:00Z"); await run(); slack.out = [] }
test("an answer in two messages waits for Keano, whichever comes first; his click does it", async () => {
  for (const two of [["Yes", "only size M"], ["only size M", "Yes"]]) {
    shop[S][111] = product("111"); db.tables.slack_cases = []; db.tables.feed_changes = []; db.tables.sync_status = []; slack.replies = []; at(T0)
    await asked()
    for (const t of two) { reply(t); at(Date.now() + 20_000) }
    await run(); await run()
    assert.deepEqual([on(S, 111).length, cases()[0].needs_look, cases()[0].closed_at], [2, true, null], two.join())
    await patchCase(cases()[0], { ...R.backPatch(new Date().toISOString(), "Keano"), needs_look: false }); await run()
    assert.equal(on(S, 111).length, 4)
  }
  // After it went on: open again under Needs us, and nothing is said twice when Keano confirms it
  slack.out = []; at(Date.now() + 60_000); reply("only size M"); await onThreadEvent(cases()[0].channel, cases()[0].ts)
  assert.deepEqual([cases()[0].status, cases()[0].needs_look, cases()[0].closed_at], ["checking", true, null])
  await patchCase(cases()[0], { ...R.backPatch(new Date().toISOString(), "Keano"), needs_look: false }); await run()
  assert.deepEqual([cases()[0].status, posts().filter((p) => p.startsWith("thread"))], ["resolved", []])
})
test("on sale again: \"we'll tell you if it's out of stock again\" changes nothing", async () => {
  await asked(); reply("yes"); await run()
  at(Date.now() + 7200_000); reply("ok, will let you know if it's out of stock again"); await onThreadEvent(cases()[0].channel, cases()[0].ts); await run()
  assert.deepEqual([on(S, 111).length, cases()[0].status], [4, "resolved"])
})
test("Shopify did it but can't be read, or doesn't answer at all: still told in Slack, counted once", async () => {
  shop.blindAfter = 3; await run()
  assert.deepEqual([on(S, 111).length, cases().length, db.tables.feed_changes.length], [2, 1, 1])
  // No answer, but the read-back shows it went through
  shop[S][111] = product("111"); shop.blindAfter = 0; shop.noAnswer = true; db.tables.slack_cases = []; db.tables.feed_changes = []; db.tables.sync_status = []; await run()
  assert.deepEqual([on(S, 111).length, cases().length, db.tables.feed_changes.length], [2, 1, 1])
  // No answer and nothing to read: the next run sees it is off and tells the supplier
  shop[S][111] = product("111"); shop.blindAfter = 3; db.tables.slack_cases = []; db.tables.feed_changes = []; db.tables.sync_status = []; slack.out = []; await run()
  assert.equal(cases().length, 0)
  Object.assign(shop, { noAnswer: false, blindAfter: 0, blind: 0 }); await run(); await run()
  assert.deepEqual([on(S, 111).length, cases().length, posts().length], [2, 1, 1])
  assert.deepEqual(db.tables.sync_status.map((r) => r.key), ["stock-auto"])
})
test("Lumé (no feed changes): approved on Product Actions or a run that stopped halfway, its supplier is told too", async () => {
  shop[L][333] = product("333"); db.tables.supplier_issues = []
  for (const v of shop[L][333].variants.slice(0, 2)) Object.assign(v, { policy: "DENY", tracked: true })
  await rememberOff({ store: L, product_id: "333", title: COAT, handle: "test-trench-coat", value: "Dark Green", colour: true, variants: shop[L][333].variants.slice(0, 2).map((v) => ({ id: v.id, title: v.title, tracked: false })), at: new Date().toISOString() })
  await run(); await run()
  assert.deepEqual([cases().length, cases()[0].supplier, posts().length], [1, "shipgoods", 1])
  // Written down, but Shopify never changed: nothing to tell
  await rememberOff({ store: S, product_id: "111", title: COAT, handle: "x", value: "Black", colour: true, variants: [{ id: "v111-Black-S", title: "Black / S" }], at: new Date().toISOString() })
  await run()
  assert.deepEqual([cases().length, db.tables.sync_status.map((r) => r.key)], [1, ["stock-auto"]])
})
test("sizes renumbered since the order: never one size on an old name, a colour still goes", async () => {
  db.tables.supplier_issues = []
  const p = shop[S][111] = product("111", ["Black"], ["AU 5", "AU 7"]) // it was "AU 3, AU 5" when they ordered "AU 5"
  said = [{ store: S, product_id: "111", variant: "Black / AU 5", variant_id: p.variants[1].id, words: "out of stock", source: "order 1", at: "2026-12-23T09:00:00.000Z" }]
  await run()
  assert.equal(on(S, 111).length, 2)
  said[0].words = "this color is out of stock"; await run()
  assert.equal(on(S, 111).length, 0)
  // Renamed without a clash: the id says which one
  shop[S][111] = product("111", ["Black"], ["US 7", "US 8"]); db.tables.slack_cases = []; db.tables.feed_changes = []; db.tables.sync_status = []
  said = [{ store: S, product_id: "111", variant: "Black / 38", variant_id: "v111-Black-US 8", words: "out of stock", source: "order 2", at: "2026-12-23T09:00:00.000Z" }]
  await run()
  assert.deepEqual(on(S, 111), ["Black / US 7"])
})
test("a draft of the same product in another store goes off when it goes live, not after the supplier's yes", async () => {
  shop[C][222] = product("222", undefined, undefined, { status: "DRAFT" })
  await run(); await run()
  assert.deepEqual([on(S, 111).length, clicks.length], [2, 2])
  shop[C][222].status = "ACTIVE"; await run()
  assert.equal(on(C, 222).length, 2)
  shop[C][222] = product("222", undefined, undefined, { status: "DRAFT" }); db.tables.slack_cases = []; db.tables.feed_changes = []; db.tables.sync_status = []; shop[S][111] = product("111")
  at(T0); await asked(); reply("yes"); await run()
  shop[C][222].status = "ACTIVE"; await run()
  assert.deepEqual([on(S, 111).length, on(C, 222).length], [4, 4])
})
test("two stores, one put back by hand: the yes still turns the other one on", async () => {
  shop[C][222] = product("222"); await run()
  for (const v of shop[S][111].variants) Object.assign(v, { policy: "CONTINUE", tracked: false })
  at("2026-12-31T02:00:00Z"); await run(); reply("Yes, it's back in stock"); await run()
  assert.deepEqual([on(S, 111).length, on(C, 222).length, cases()[0].status], [4, 4, "resolved"])
})
test("an old issue with a new \"out of stock\" message counts from that message", async () => {
  db.tables.supplier_issues = [issue("2026-12-01T08:00:00.000Z", { details: "the photo is wrong", messages: [{ by: "USAdrop", text: "this color is out of stock now", at: "2026-12-23T08:00:00.000Z" }] })]
  await run()
  assert.equal(on(S, 111).length, 2)
})
test("one order, two cases: the supplier's own words of both count, whichever comes first", async () => {
  db.tables.supplier_issues = []
  orders[`${S}|51080`] = { name: "#51080", line_items: [{ title: COAT, variant_title: "Dark Green / M", product_id: 111 }] }
  const c = (id, kind, history, opened_at) => ({ id, kind, key: `${id}`, supplier: "usadrop", store: S, order_number: "#51080", title: "Order", fields: [{ k: "Problem", v: "out of stock" }], status: "waiting_cs", data: {}, history, closed_at: null, ts: null, updated_at: T0, opened_at })
  db.tables.slack_cases = [c(900, "not_shipped", [], "2026-12-05T08:00:00.000Z"), c(901, "order_quote", [{ at: "2026-12-23T08:00:00.000Z", by: "USAdrop", text: "this color is out of stock" }], "2026-12-20T08:00:00.000Z")]
  await autoStock({ paused: true, until: Date.now() + 1e9 })
  assert.deepEqual(on(S, 111), ["Black / S", "Black / M"])
})
test("out of stock again, said after their yes but before we turned it on: it ends up off", async () => {
  await asked(); room[S] = false; reply("yes"); await run()
  at("2026-12-31T04:00:00Z"); db.tables.supplier_issues.push(issue("2026-12-31T04:00:00.000Z", { id: 41 })); await run()
  room = {}; at("2026-12-31T05:00:00Z"); await run(); await run()
  assert.deepEqual(on(S, 111), ["Black / S", "Black / M"])
})
test("an old unread reply doesn't stop the reminder of the next question", async () => {
  await run(); at("2026-12-24T10:00:00Z"); reply("yes"); await run()
  assert.equal(cases()[0].needs_look, true)
  at("2026-12-31T02:00:00Z"); await run(); slack.out = []
  assert.equal(cases()[0].needs_look, false)
  at("2027-01-05T02:00:00Z"); await run()
  assert.equal(posts().filter((p) => p.startsWith("thread")).length, 1)
})
test("closed by Keano while a yes waits: it stays off; closed while a \"still out\" waits: it still goes off", async () => {
  await asked(); room[S] = false; reply("yes"); await run()
  await patchCase(cases()[0], { status: "resolved", note: "closed, stays off in our store", data: { back_at: null, ask_at: null } }) // what the Close button saves
  room = {}; at("2027-01-01T05:00:00Z"); await run(); await run()
  assert.deepEqual([on(S, 111).length, cases()[0].status], [2, "resolved"])
  reply("dark green is back in stock"); await onThreadEvent(cases()[0].channel, cases()[0].ts); await run()
  assert.equal(on(S, 111).length, 4)
  at("2027-01-01T09:00:00Z"); reply("sorry, still out of stock"); await onThreadEvent(cases()[0].channel, cases()[0].ts)
  await patchCase(cases()[0], { status: "resolved", note: "closed, stays off in our store", data: { back_at: null, ask_at: null } }); await run()
  assert.deepEqual([on(S, 111).length, cases()[0].status, cases()[0].data.off_again_at], [2, "resolved", null])
})
test("USAdrop Issues: Keano's own decision counts, several variants or \"all\" are read, and the row says it's done", async () => {
  const one = async (more, rows = {}) => {
    shop[S][111] = product("111"); Object.assign(db.tables, { slack_cases: [], feed_changes: [], sync_status: [], supplier_issues: [issue("2026-12-22T08:00:00.000Z", more)] }, rows); await run()
    return on(S, 111).join(", ")
  }
  const ALL = "Dark Green / S, Dark Green / M, Black / S, Black / M"
  assert.equal(await one({ product_fixes: { pause: { status: "rejected", at: T0 } } }), ALL)
  assert.equal(await one({ decision: "approved" }), ALL) // the supplier ships an alternative for this product
  assert.equal(await one({ decision: "approved", order_number: "#51040" }), "Black / S, Black / M") // only for that order
  // He took one variant offline; the supplier said "the entire style": the rest is his choice, so it stays on sale
  const words = "the entire style is out of stock", pause = { pause: { status: "approved", at: T0, scope: "variants", applied: { at: T0, what: "x" } } }
  assert.equal(await one({ details: words, variant: "Dark Green / M" }), "")
  assert.equal(await one({ details: words, variant: "Dark Green / M", product_fixes: pause }), "Dark Green / S, Black / S, Black / M")
  assert.equal(await one({ details: "", variant: "Dark Green / S, Black / M" }), "Dark Green / M, Black / S")
  assert.deepEqual(await offByIssue(db.tables.supplier_issues), { 14: cases()[0].data.offs[0].off_at })
  assert.equal(await one({ details: "", variant: "all" }), "")
  assert.deepEqual(await offByIssue([{ ...issue(T0), variant: "Blue / S" }, { ...issue(T0), problem: "Different style" }, issue(T0)]), { 14: cases()[0].data.offs[0].off_at })
})
test("another fix of that product isn't \"applied\" because a colour went off today", () => {
  assert.ok(isStockChange({ kind: "settings", reason: R.offReason("Blue") }) && isStockChange({ kind: "settings", reason: R.onReason("Blue") }))
  assert.ok(!isStockChange({ kind: "price", reason: R.offReason("Blue") }) && !isStockChange({ kind: "settings", reason: "Product type: Coat" }))
})

test("the supplier's answer is read in full, never guessed", () => {
  const A = (list, value, asked, want) => { for (const t of list) assert.equal(R.stockAnswer(t, value, asked), want, `${JSON.stringify(t)} (${value}, asked ${asked})`) }
  const D = "Dark Green"
  A(["Yes", "yes thanks", "It's back in stock now", "Dark green is in stock again", "Restocked", "yes we have stock now", "Yes – it’s available now", "yes 👍", "no problem, it's back in stock"], D, true, "yes")
  A(["No", "not yet", "still out of stock", "No, it will be back in stock next week", "sold out", "It isn't available yet", "no, factory needs 2 weeks", "unfortunately still not available", "Sorry it's out of stock, we will tell you when it is back"], D, true, "no")
  A(["will be available soon", "it will be back in stock next week"], D, true, "later")
  A(["This color is discontinued", "no longer available", "Factory stopped producing this", "we don't make this color anymore"], D, true, "gone")
  A(["ok, let me check", "we will check with the factory", "not sure, let me check"], D, true, "ack")
  A(["yes, only black", "green is back in stock", "light green is back in stock", "yes, 5 pcs left", "Yes, but size M is not available", "Black is out of stock, dark green is back", "yes?", "yes https://detail.1688.com/x", "", "👍", "M is back in stock", "Yes, still out of stock", "yes but the price is 20 now"], D, true, null)
  // In stock and "we will ship it" is a yes; "not out of stock" is never a no; another colour or size is never ours
  A(["Yes, it's back in stock. We will ship the order tomorrow", "It is in stock now, will ship soon", "available now, we can ship tomorrow", "Yes :white_check_mark:"], D, true, "yes")
  A(["It's not out of stock now", "no longer out of stock", "Not discontinued, still in production", "Yes in stock, will send black instead", "in stock, only 3 left", ":white_check_mark:"], D, true, null)
  for (const asked of [true, false]) A(["Black is out of stock too", "Black color is discontinued", "Size M is out of stock, others can ship", "Black will be back next week", "The fabric is out of stock"], D, asked, null)
  A(["ok, will let you know if it's out of stock again"], D, true, "ack")
  A(["It's back in stock", "Dark Green is available again"], D, false, "yes")
  A(["yes", "no"], D, false, null)
  A(["ok", "noted", "👍"], D, false, "ack")
  A(["burgundy is back in stock", "size M is back in stock"], "Burgundy / M (10-12)", false, "yes")
  A(["size L is back in stock"], "Burgundy / M (10-12)", false, null)
})
test("asked on a working day, never on their holiday", () => {
  assert.equal(R.nextAsk("2026-12-19T10:00:00Z", "2026-12-24T10:00:00Z"), "2026-12-28T01:00:00.000Z") // the 26th is a Saturday
  assert.equal(R.nextAsk("2026-12-24T10:00:00Z", "2026-12-24T10:00:00Z", [{ from: "2026-12-30", to: "2027-01-03" }]), "2027-01-04T01:00:00.000Z")
})

test("an emoji on the out-of-stock message is no yes or no: we still ask after 7 days", async () => {
  await run(); posts(); slack.reactions = [{ name: "eyes", count: 1, users: ["SUP"] }]
  at("2026-12-24T09:15:00Z"); await run()
  assert.equal(cases()[0].data.emoji, undefined)
  at("2026-12-31T02:00:00Z"); assert.equal((await run()).asked.length, 1)
})
