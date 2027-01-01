// Approve and apply (src/lib/apply-items.ts) run for real, with a fake Shopify: what is checked before a price, a copy or a
// ladder step reaches the store (audit, 22 Dec 2026). `did` = everything that reached Shopify, in order. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/gmc-health", ["shopify", "requestChanges", "feedRoom", "logFeedChange", "isGoogleStore", "amsterdamDay"])
stub("@/lib/issue-fix-apply", ["takeOffline", "switchOff"])
stub("@/lib/product-apply", ["findProductIds", "setPriceLogged", "applyLadderStep"])
stub("@/lib/product-match-server", ["copyMadeOn", "laddersOf", "priceMoves", "weekAgo"])
stub("@/lib/product-duplicate", ["createBestsellerDuplicate"])
stub("@/lib/listing-workflow", ["publishInShopify", "liveState"])
stub("@/lib/product-settings", ["publishEverywhere"])
stub("@/lib/variant-images", ["gql"])
stub("@/lib/size-chart", ["relabelChart"])
stub("@/lib/source-sizes", ["checkSource", "productSources"])
stub("@/lib/size-todo", ["sizeTodoFor"])
stub("@/lib/draft-finish", ["fixDraftType", "priceBeforeLive", "pricedText"])

const STORE = "Carter & Collins"
const ago = (days) => new Date(Date.now() - days * 86400000).toISOString()
const move = (to, days) => ({ from: "feed", store: STORE, name: "Test Coat", ids: ["11"], at: ago(days), old_value: "49.95", new_value: to })
let did, saved, db
beforeEach(() => {
  did = []; saved = []; db = fakeDb({})
  Object.assign(app, {
    getServiceClient: () => db, isGoogleStore: () => true, amsterdamDay: () => "2026-12-22", feedRoom: async () => ({ ok: true }), logFeedChange: async () => {},
    findProductIds: async () => ["11"], shopify: async () => ({ product: { variants: [{ price: "59.95" }] } }),
    setPriceLogged: async (_s, _id, _old, price) => { did.push(`price ${price}`); return "" }, applyLadderStep: async (l) => { did.push(`step of ${l.id}`); return { ok: true, msg: "stepped" } },
    copyMadeOn: async () => null, laddersOf: async () => [], priceMoves: async () => [], weekAgo: () => ago(7),
    createBestsellerDuplicate: async (_s, _n, price) => { did.push(`copy ${price}`); return { title: "Test Coat Copy", url: "https://admin.test/products/99", gid: "gid://shopify/Product/99", aiPhotos: 0, aiNote: "copy made, but not saved in the list (timeout): don't approve it again", aiBy: "" } },
    publishInShopify: async () => { did.push("live") }, liveState: async () => ({ status: "ACTIVE", channels: ["Online Store"] }),
  })
  globalThis.fetch = async (_u, init) => { saved.push(JSON.parse(init.body)); return Response.json({ success: true }) }
})
const apply = async (item) => (await load("src/lib/apply-items.ts")).applyOne({ origin: "https://dash.test", auth: {} }, { id: "x", store: STORE, product: "Test Coat", product_ids: ["11"], ...item })
const price = { kind: "price", old_price: 49.95, new_price: 54.95, rule_id: "competitor_price" }

test("a price goes to Shopify and is saved, unless it changed in the last 7 days or that can't be read", async () => {
  assert.equal((await apply(price)).ok, true)
  assert.deepEqual([did, saved.length, saved[0].price_live], [["price 54.95"], 1, true])
  did = []; saved = []
  app.priceMoves = async () => [move("52.95", 2)]
  assert.match((await apply(price)).msg, /waits 7 days/)
  app.priceMoves = async () => { throw new Error("timeout") }
  assert.match((await apply(price)).msg, /couldn't be read \(timeout\)/)
  assert.deepEqual([did, saved], [[], []])
})

test("no wait for an urgent price, a product without sales, or finishing the same change", async () => {
  app.priceMoves = async () => [move("52.95", 2)]
  assert.equal((await apply({ ...price, urgent: true })).ok, true)
  assert.equal((await apply({ ...price, no_sales: true })).ok, true)
  app.priceMoves = async () => [move("54.95", 2)]
  assert.equal((await apply(price)).ok, true)
  assert.deepEqual([did.length, saved[2].repeat], [3, true])
})

test("a bestseller copy: never a second one, never at about the original's price, never unchecked", async () => {
  const copy = { kind: "duplicate", new_price: 79.95 }
  app.copyMadeOn = async () => ago(3)
  assert.match((await apply(copy)).msg, /a copy of this product already exists/)
  app.copyMadeOn = async () => { throw new Error("timeout") }
  assert.match((await apply(copy)).msg, /couldn't check if a copy exists/)
  app.copyMadeOn = async () => null
  assert.match((await apply({ ...copy, new_price: 61.95 })).msg, /adds nothing/)
  assert.deepEqual(did, [])
  assert.equal((await apply(copy)).ok, true)
  assert.deepEqual(did, ["copy 79.95", "live"])
})

test("a copy that was made but can't be put live still shows the note that came with it", async () => {
  app.publishInShopify = async () => { throw new Error("HTTP 429") }
  const r = await apply({ kind: "duplicate", new_price: 79.95 })
  assert.equal(r.ok, false)
  assert.match(r.msg, /Draft made but NOT live: HTTP 429/)
  assert.match(r.msg, /don't approve it again/)
})

test("a ladder step is made once: not again when the 07:45 run did it, not when the next step changed", async () => {
  const ladder = (current_step) => ({ id: 7, store: STORE, product_name: "Test Coat", steps: [49.95, 54.95, 59.95], current_step, status: "active" })
  const step = { kind: "ladder", ladder_id: 7, new_price: 54.95 }
  db = fakeDb({ price_ladders: [ladder(1)] })
  assert.match((await apply(step)).msg, /Already done/)
  db = fakeDb({ price_ladders: [ladder(0)] })
  assert.match((await apply({ ...step, new_price: 52.95 })).msg, /next step changed/)
  assert.deepEqual(did, [])
  assert.equal((await apply(step)).ok, true)
  assert.deepEqual(did, ["step of 7"])
})

// Owner, 23 Dec 2026 ("1 not applied: Not live in Shopify (status: draft)"): a product off the store already is done, and
// one of two Shopify numbers that was off already doesn't make the draft of the live one "failed"
test("draft: already off in Shopify counts as done, a real failure still fails", async () => {
  const draft = async (...r) => { app.requestChanges = async () => r; return apply({ kind: "draft", rule: "Drafting SOP rule 4", product_ids: r.map((x) => x.product_id) }) }
  const off = { product_id: "11", status: "already", error: "Already a draft in Shopify" }
  assert.deepEqual(await draft(off), { id: "x", ok: true, status: "applied", msg: "Already a draft in Shopify" })
  assert.equal((await draft(off, { product_id: "12", status: "applied" })).msg, "Set to draft")
  assert.equal((await draft(off, { product_id: "12", status: "queued", planned_for: "2026-12-24" })).msg, "Feed room used: queued for 2026-12-24")
  assert.equal((await draft(off, { product_id: "12", status: "failed", error: "Shopify 503" })).ok, false)
})

test("a copy going live: the price is checked while it is a draft; not readable = stays a draft (24 Dec 2026)", async () => {
  Object.assign(app, { fixDraftType: async () => null, pricedText: (p) => `price ${p.from} → ${p.to}`, priceBeforeLive: async () => { did.push("price check"); return { from: 49.95, to: 64.95, pct: 30, usd: 20 } }, shopifyGql: async () => ({}) })
  app.requestChanges = async () => { did.push("live"); return [{ status: "applied" }] }
  const mod = await load("src/lib/apply-items.ts")
  const go = (item) => mod.applyOne({ origin: "https://dash.test", auth: {} }, { id: "x", store: STORE, product: "Test Coat", product_ids: ["11"], ...item })
  const sizesOk = () => { app.gql = async () => ({ product: { status: "DRAFT", title: "Test Coat", options: [], variants: { nodes: [] } } }); app.checkSource = async () => ({ ok: true }); app.productSources = async () => new Map(); app.sizeTodoFor = async () => null; app.relabelChart = async () => "" }
  sizesOk()
  app.liveState = async () => (did.includes("live") ? { status: "ACTIVE", channels: ["Online Store"] } : { status: "DRAFT", channels: [] })
  const r = await go({ kind: "republish", dup_live: true })
  assert.deepEqual([r.ok, did], [true, ["price check", "live"]], r.msg)
  assert.match(r.msg, /^Price 49\.95 → 64\.95.*live on Online Store/)
  // Any other draft is the owner's own (1 Jan 2027): nothing is touched, also from a page that was still open from before
  did = []; saved = []
  const own = await go({ kind: "republish", old_price: 49.95, new_price: 64.95 })
  assert.deepEqual([own.ok, did, saved], [false, [], []])
  assert.match(own.msg, /^Left as a draft/)
  did = []
  app.priceBeforeLive = async () => { throw new Error("USAdrop's price couldn't be read") }
  app.liveState = async () => ({ status: "DRAFT", channels: [] })
  const bad = await go({ kind: "republish", dup_live: true })
  assert.deepEqual([bad.ok, did], [false, []], bad.msg)
  assert.match(bad.msg, /Not put live: USAdrop's price couldn't be read/)
})

// 31 Dec 2026: asked with the original's id, an original that already changed today let its copy through on a full day
test("a bestseller copy needs its own free place in the day's 15%, also when the original already changed today", async () => {
  const changed = { 11: 1 } // the only place of today went to the original
  app.feedRoom = async (_s, id, kind, cap) => (changed[id] || Object.keys(changed).length < 1 ? { ok: true } : { ok: false, error: `feed target is used (${kind}, ${cap})` })
  const r = await apply({ kind: "duplicate", new_price: 79.95 })
  assert.deepEqual([r.ok, r.msg, did], [false, "feed target is used (publish, target)", []])
})

// A fake product whose sizes can be renamed and put in order. fail: which call goes wrong after the rename
const sizesInShopify = (names, fail) => {
  let sizes = names.map((name, i) => ({ id: `v${i}`, name }))
  app.gql = async (_s, q, v) => {
    if (q.includes("productOptionUpdate")) {
      sizes = sizes.map((x) => ({ ...x, name: v.v.find((u) => u.id === x.id)?.name || x.name })); did.push("renamed")
      return { productOptionUpdate: { userErrors: [] } }
    }
    if (q.includes("productOptionsReorder")) {
      if (fail === "order") return { productOptionsReorder: { userErrors: [{ message: "try later" }], product: null } }
      if (fail === "throws") throw new Error("Shopify 503")
      if (fail !== "read-back") sizes = v.o[0].values.map((x) => sizes.find((s) => s.name === x.name))
      return { productOptionsReorder: { userErrors: [], product: null } }
    }
    if (q.includes("variants(")) return { product: { variants: { nodes: [] } } }
    return { product: { options: [{ id: "o1", name: "Size", optionValues: sizes }] } }
  }
}
test("renamed sizes count toward the 15% once, also when the order or the read-back fails after it", async () => {
  const rename = { kind: "sizes", size_map: { XXL: "2XL" } }
  const run = async (fail, names = ["XXL", "M", "S"], item = rename) => {
    const logged = []
    app.relabelChart = async () => []
    app.logFeedChange = async (c) => { logged.push(`${c.kind}: ${c.old_value} → ${c.new_value}`) }
    sizesInShopify(names, fail)
    const r = await apply(item).catch((e) => ({ ok: false, msg: `threw ${e.message}` }))
    return [r.ok, logged]
  }
  assert.deepEqual(await run(""), [true, ["title: XXL, M, S → S, M, 2XL"]])
  // The new names are live, in Shopify's own order: that is what is counted (and what the back-check compares)
  for (const fail of ["order", "throws", "read-back"]) assert.deepEqual(await run(fail), [false, ["title: XXL, M, S → 2XL, M, S"]], fail)
  // Only the order was wrong and that failed: nothing changed, nothing counted
  assert.deepEqual(await run("order", ["M", "S"]), [false, []])
})

test("Kevin's own drafts wait 7 days after a price change, also from a page that was open before it (31 Dec 2026)", async () => {
  app.requestChanges = async (l) => { did.push(...l.map((x) => `draft ${x.product_id}: ${x.reason}`)); return l.map((x) => ({ ...x, status: "applied" })) }
  const change = (days, o = {}) => ({ id: days, store: STORE, product_id: "11", kind: "price", status: "applied", old_value: "49.95", new_value: "54.95", created_at: ago(days), ...o })
  for (const rule of ["Coach rule: 7 and 14 days red", "Season over (Kevin)"]) {
    db.tables.feed_changes = [change(2)]
    const r = await apply({ kind: "draft", rule })
    assert.deepEqual([r.ok, did], [false, []])
    assert.match(r.msg, /^Not drafted: its price changed on .*\. This kind of draft waits 7 days after a price change/)
  }
  // Longer ago, or the same price again (a size fix) = drafted
  db.tables.feed_changes = [change(8), change(1, { new_value: "49.95" })]
  assert.equal((await apply({ kind: "draft", rule: "Coach rule: 7 and 14 days red" })).ok, true)
  assert.deepEqual(did, ["draft 11: Product Actions: Coach rule: 7 and 14 days red"])
  // A hard rule of the SOP doesn't wait
  db.tables.feed_changes = [change(2)]
  assert.equal((await apply({ kind: "draft", rule: "Drafting SOP rule 1" })).ok, true)
})
