// "Take size offline" really takes the size offline, also when Shopify still has a stock number of 999 from the first
// import (31 Dec 2026: "Shopify still sells ... after the change (stock at a location?)", 127 live products of W&F).
// The real issue-fix-apply.ts on a Shopify in memory that sells the way Shopify does. Nothing goes over the network.
// Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const W = "Walsh & Farley", PID = "111", A = "gid://shopify/Location/1", B = "gid://shopify/Location/2"
let shop, logged
// stock = the number at every location; Shopify only looks at it when it counts ("Track quantity") and may not oversell
const above = (v) => Object.values(v.stock).some((n) => n > 0)
const sells = (v) => !v.tracked || v.policy === "CONTINUE" || above(v)
const denied = (field, scope) => new Error(`Shopify 200: [{"message":"Access denied for ${field} field. Required access: \`${scope}\` access scope.","extensions":{"code":"ACCESS_DENIED"}}]`)
const find = (id) => shop.variants.find((v) => v.id === id)
fake("@/lib/variant-images", { fetchSourceJson: async () => null, linkVariantImages: async () => null, importedProducts: async () => [], sourcePhotoByKey: () => null, gql: async (_s, q, v) => {
  if (/productVariantsBulkUpdate/.test(q)) {
    shop.log.push(...v.v.map((x) => `${find(x.id).title} ${x.inventoryPolicy} ${x.inventoryItem.tracked}`))
    if (shop.lockAfter != null && shop.lockAfter-- <= 0) throw new Error("Shopify 503")
    const own = v.v.some((x) => x.inventoryPolicy !== "DENY")
    if (own && shop.backFails > 0) { shop.backFails--; throw new Error("Shopify 502") }
    if (!(own && shop.deaf === "settings")) for (const x of v.v) Object.assign(find(x.id), { policy: x.inventoryPolicy, tracked: x.inventoryItem.tracked })
    shop.blind = shop.blindAfter; shop.lag = shop.slow
    if (shop.mute) { shop.mute--; throw new Error("The operation was aborted due to timeout") }
    return { productVariantsBulkUpdate: { userErrors: [] } }
  }
  if (/inventorySetQuantities/.test(q)) {
    assert.match(q, /@idempotent\(key: \$idempotencyKey\)/)
    shop.tries++
    if (!shop.mayWrite) throw denied("inventorySetQuantities", "write_inventory")
    assert.deepEqual([v.input.name, v.input.reason], ["available", "correction"])
    shop.keys.push(v.idempotencyKey)
    shop.sets.push(...v.input.quantities.map((x) => `${find(x.inventoryItemId.replace("item-", "")).title} @${x.locationId.slice(-1)} ${x.changeFromQuantity} -> ${x.quantity}`))
    if (shop.sale) { shop.sale(); shop.sale = null }
    if (shop.refuse && !v.input.quantities.some((x) => x.quantity > 0)) return { inventorySetQuantities: { userErrors: [{ message: shop.refuse }] } }
    if (shop.refuseBack && v.input.quantities.some((x) => x.quantity > 0)) return { inventorySetQuantities: { userErrors: [{ message: shop.refuseBack }] } }
    if (v.input.quantities.some((x) => x.quantity > 0)) {
      if (shop.backFails > 0) { shop.backFails--; throw new Error("Shopify 502") }
      if (shop.deaf === "stock") return { inventorySetQuantities: { userErrors: [] } }
    }
    const at = (x) => find(x.inventoryItemId.replace("item-", "")).stock
    if (v.input.quantities.some((x) => at(x)[x.locationId] !== x.changeFromQuantity)) return { inventorySetQuantities: { userErrors: [{ message: "The changeFromQuantity argument no longer matches the persisted quantity." }] } }
    for (const x of v.input.quantities) at(x)[x.locationId] = x.quantity
    if (shop.noAnswer) { shop.noAnswer = false; throw new Error("The operation was aborted due to timeout") }
    return { inventorySetQuantities: { userErrors: [] } }
  }
  if (/inventoryLevels/.test(q)) {
    shop.stockReads++
    if (!shop.mayRead) throw denied("inventoryLevels", "read_inventory")
    if (shop.stockDown) throw new Error("Shopify 200: [{\"message\":\"Throttled\"}]")
    return { nodes: v.ids.map((id) => ({ id, inventoryItem: { id: `item-${id}`, inventoryLevels: { nodes: Object.entries(find(id).stock).map(([l, n]) => ({ location: { id: l }, quantities: [{ quantity: n }] })) } } })) }
  }
  if (/inventoryQuantity/.test(q)) return { nodes: v.ids.map((id) => ({ id, inventoryQuantity: shop.noTotal ? null : Object.values(find(id).stock).reduce((a, b) => a + b, 0) })) }
  if (/productUpdate\(/.test(q)) { shop.status = v.product.status; return { productUpdate: { userErrors: [] } } }
  assert.match(q, /availableForSale/)
  assert.doesNotMatch(q, /inventoryLevels|inventoryQuantity/) // the normal read never asks for stock: a store may not allow it
  shop.reads++
  if (shop.blind > 0) { shop.blind--; throw new Error("Shopify throttled") }
  const late = shop.lag > 0; if (late) shop.lag--
  return { product: { id: `gid://shopify/Product/${PID}`, title: "Test Coat", handle: "test-coat", status: shop.status, options: [], variants: { nodes: shop.variants.map((x) => ({
    id: x.id, title: x.title, availableForSale: shop.status === "ACTIVE" && (late || shop.stubborn === true || shop.stubborn === x.title || sells(x)), inventoryPolicy: x.policy, inventoryItem: { tracked: x.tracked },
    selectedOptions: x.title.split(" / ").map((o, i) => ({ name: ["Color", "Size"][i], value: o })) })) } } }
} })
fake("@/lib/gmc-health", { feedRoom: async () => ({ ok: true }), logFeedChange: async (c) => { logged.push(c) }, shopifyGql: async () => ({}), shopify: async () => ({}), isGoogleStore: () => true })
process.env.ANTHROPIC_API_KEY = "test-only"
fakeDb({ sync_status: [] })
const { takeOffline, switchOff, switchOn, applyFix, undoFix } = await import("../src/lib/issue-fix-apply.ts")

const variant = (title, stock = 999, more = {}) => ({ id: title.replace(/\W+/g, "-"), title, policy: "CONTINUE", tracked: false, stock: { [A]: stock }, ...more })
const setup = (vs, more = {}) => { shop = { status: "ACTIVE", variants: vs, mayRead: true, mayWrite: true, log: [], sets: [], keys: [], tries: 0, reads: 0, stockReads: 0, slow: 0, lag: 0, blind: 0, blindAfter: 0, ...more }; logged = [] }
const coat = (more) => setup([variant("Green / S"), variant("Green / M"), variant("Black / M")], more)
beforeEach(() => coat())
const M = (v) => v.title === "Green / M"
const take = () => takeOffline(W, PID, M, "Drafting SOP: test", "Keano")
const off = () => switchOff(W, PID, M, "Supplier out of stock: test", "test")
const issue = (more = {}) => ({ id: 14, store: W, product_id: PID, variant: "Green / M", problem: "Out of stock", details: null, messages: [], product_fixes: null, ...more })
const fix = (key = "pause") => applyFix(issue(), key, { status: "approved", at: "x", scope: "variants" })
const state = () => shop.variants.map((v) => `${v.title} ${v.policy} ${v.tracked} ${Object.values(v.stock).join("+")}`)
const onSale = () => shop.variants.filter(sells).map((v) => v.title)
const PERMISSION = "Shopify has 999 in stock for Green / M (a number left from the import) and our app may not change stock yet: it needs the permission write_inventory in this store. Put back as it was."

test("999 left from the import: the number goes to 0 and the size is really sold out, for all three ways", async () => {
  for (const [run, text] of [[take, (r) => r.what], [off, (r) => r.changed], [fix, (r) => r.applied.what]]) {
    coat()
    const said = text(await run())
    assert.deepEqual(said, run === off ? [{ id: "Green-M", title: "Green / M", tracked: false }] : "Sold out in Shopify (read back): Green / M")
    assert.deepEqual(state(), ["Green / S CONTINUE false 999", "Green / M DENY true 0", "Black / M CONTINUE false 999"])
    assert.deepEqual([shop.sets, logged.length, logged[0].new_value], [["Green / M @1 999 -> 0"], 1, "sold out: Green / M"])
  }
})

test("every location above 0 goes to 0, the others stay; every change has its own key", async () => {
  setup([variant("Green / M", 999, { stock: { [A]: 999, [B]: 4, "gid://shopify/Location/3": 0, "gid://shopify/Location/4": -2 } }), variant("Black / M")])
  assert.equal((await take()).ok, true)
  assert.deepEqual(shop.sets, ["Green / M @1 999 -> 0", "Green / M @2 4 -> 0"])
  assert.deepEqual(state()[0], "Green / M DENY true 0+0+0+-2")
  // More variants than fit in one read
  setup([...Array.from({ length: 35 }, (_, i) => variant(`Green / ${i + 1}`)), variant("Black / M")])
  const r = await takeOffline(W, PID, (v) => v.title.startsWith("Green"), "test", "Keano")
  assert.deepEqual([r.ok, onSale(), shop.stockReads, shop.sets.length], [true, ["Black / M"], 4, 35])
  // Put back and set again is another change for Shopify, with another key
  coat({ stubborn: true }); await take()
  assert.ok(shop.keys.length > 1 && new Set(shop.keys).size === shop.keys.length && shop.keys.every((k) => k.length >= 32))
})

test("no permission to change stock: put back as it was, and the text says which permission", async () => {
  for (const mayRead of [true, false]) for (const run of [take, off, fix]) {
    coat({ mayWrite: false, mayRead })
    const r = await run()
    assert.equal(r.error, PERMISSION)
    if (run === off) assert.deepEqual([r.ok, r.why], [false, "stuck"]) // stuck = the automatic run waits a day
    assert.deepEqual(state(), ["Green / S CONTINUE false 999", "Green / M CONTINUE false 999", "Black / M CONTINUE false 999"])
    assert.deepEqual([shop.sets, logged], [[], []])
    assert.deepEqual([shop.reads, shop.tries], [3, mayRead ? 1 : 0]) // told at once: waiting doesn't give the app a permission
  }
})

test("the numbers per size; a size that was already counted isn't called a number from the import", async () => {
  setup([variant("Green / M", 999), variant("Green / L", 999), variant("Green / S", 5, { tracked: true }), variant("Black / M")], { mayWrite: false })
  const r = await takeOffline(W, PID, (v) => v.title.startsWith("Green"), "test", "Keano")
  assert.equal(r.error, "Shopify has 999 in stock for Green / M, Green / L and 5 in stock for Green / S and our app may not change stock yet: it needs the permission write_inventory in this store. Put back as it was.")
  assert.deepEqual(state().slice(0, 3), ["Green / M CONTINUE false 999", "Green / L CONTINUE false 999", "Green / S CONTINUE true 5"])
})

test("no stock number: works as before, stock is never read, also in a store where the app may not", async () => {
  for (const run of [take, off, fix]) {
    setup([variant("Green / M", 0), variant("Black / M", 0)], { mayRead: false, mayWrite: false })
    const r = await run()
    assert.deepEqual([!!r.error, state()[0], shop.stockReads, shop.sets, shop.reads], [false, "Green / M DENY true 0", 0, [], 2])
  }
})

test("Shopify is slow (0 in stock): read again up to 3 times, no stock change; still selling = put back", async () => {
  for (const mayRead of [true, false]) {
    setup([variant("Green / M", 0), variant("Black / M", 0)], { slow: 3, mayRead })
    assert.equal((await take()).ok, true)
    assert.deepEqual([shop.reads, shop.sets, state()[0]], [5, [], "Green / M DENY true 0"]) // before, after, and 3 more
    setup([variant("Green / M", -1), variant("Black / M", 0)], { stubborn: true, mayRead })
    const r = await off()
    assert.deepEqual([r.why, r.error], ["stuck", "Shopify still sells Green / M after the change, with nothing in stock. Put back as it was."])
    assert.deepEqual([shop.reads, shop.sets, state()[0], logged], [6, [], "Green / M CONTINUE false -1", []]) // the last one = put back, read back
  }
})

test("a sale changed the number meanwhile: read again, then to 0", async () => {
  coat(); shop.sale = () => { find("Green-M").stock[A] = 998 }
  assert.equal((await take()).ok, true)
  assert.deepEqual(shop.sets, ["Green / M @1 999 -> 0", "Green / M @1 998 -> 0"])
  assert.deepEqual(onSale(), ["Green / S", "Black / M"])
})

test("Shopify refuses 0, or keeps selling at 0: its own words, and the number is 999 again", async () => {
  coat({ refuse: "The specified inventory item is not stocked at the location." })
  assert.equal((await take()).error, "Shopify has 999 in stock for Green / M (a number left from the import) and didn't let us set it to 0: The specified inventory item is not stocked at the location. Put back as it was.")
  assert.deepEqual([state()[1], logged], ["Green / M CONTINUE false 999", []])
  coat({ stubborn: true })
  assert.equal((await fix()).error, "Shopify still sells Green / M after the change, also after we set its stock number from 999 to 0. Put back as it was.")
  assert.deepEqual([state()[1], shop.sets, logged], ["Green / M CONTINUE false 999", ["Green / M @1 999 -> 0", "Green / M @1 0 -> 999"], []])
})

test("no answer on the stock change: the read-back decides", async () => {
  coat({ noAnswer: true })
  assert.equal((await take()).ok, true)
  assert.deepEqual([onSale(), shop.sets.length], [["Green / S", "Black / M"], 1])
  coat({ noAnswer: true, stubborn: true }) // done after all, so it wasn't refused
  assert.equal((await take()).error, "Shopify still sells Green / M after the change, also after we set its stock number from 999 to 0. Put back as it was.")
  assert.equal(state()[1], "Green / M CONTINUE false 999")
  // Stock can't be read at all: nothing is guessed
  coat({ stockDown: true })
  assert.equal((await take()).error, "Shopify still sells Green / M after the change and its stock couldn't be read: Throttled. Put back as it was.")
  assert.equal(state()[1], "Green / M CONTINUE false 999")
})

test("putting it back fails: that is said too, never quiet", async () => {
  coat({ mayWrite: false, lockAfter: 1 })
  const r = await take()
  assert.match(r.error, /^Shopify has 999 in stock for Green \/ M .*write_inventory in this store\. Putting it back failed too \("Continue selling" and "Track quantity": Shopify 503\)\. Check Green \/ M in Shopify by hand\.$/)
  coat({ stubborn: true, refuseBack: "Not now" })
  assert.match((await take()).error, /Putting it back failed too \(stock number, it was 999: Not now\)\. Check Green \/ M in Shopify by hand\.$/)
  assert.equal(state()[1], "Green / M CONTINUE false 0") // on sale again all the same
})

test("Shopify took it but can't be read: read again; never read = not called sold out", async () => {
  coat({ blindAfter: 4 })
  assert.deepEqual([(await take()).ok, onSale()], [true, ["Green / S", "Black / M"]])
  coat({ blindAfter: 99 })
  const r = await take()
  assert.match(r.error, /^Shopify couldn't be read after the change \(Shopify throttled\), so it isn't sure that Green \/ M is sold out\. Put back as it was \(Shopify took it, not read back\)\.$/)
  assert.deepEqual([state()[1], logged], ["Green / M CONTINUE false 999", []])
  // The automatic switch counts it as done, as it did before (the supplier is told); not when we know it can't be
  coat({ blindAfter: 99 })
  assert.deepEqual([(await off()).ok, state()[1], logged.length], [true, "Green / M DENY true 0", 1])
  coat({ blindAfter: 99, mayWrite: false })
  assert.deepEqual([(await off()).why, state()[1], logged], ["stuck", "Green / M CONTINUE false 999", []])
})

test("Undo and back on sale: it sells again, also when its counted stock went to 0", async () => {
  // Counted and "don't sell when out of stock" of its own: with 0 in stock that would stay sold out
  setup([variant("Green / S"), variant("Green / M", 5, { policy: "DENY", tracked: true }), variant("Green / L", 0, { policy: "DENY" }), variant("Black / M")])
  const named = issue({ variant: "Green / M, Green / L" })
  const r = await applyFix(named, "pause", { status: "approved", at: "x", scope: "variants" })
  assert.deepEqual(r.applied?.undo.variants.map((v) => `${v.title} ${v.policy} ${v.tracked}`), ["Green / M CONTINUE true", "Green / L DENY false"])
  assert.deepEqual(onSale(), ["Green / S", "Black / M"])
  assert.equal((await undoFix(named, { status: "approved", at: "x", applied: r.applied })).ok, true)
  assert.deepEqual(onSale(), ["Green / S", "Green / M", "Green / L", "Black / M"])
  // 999 from the import: its own settings back are enough
  coat(); const x = await fix("remove-size:M")
  assert.deepEqual(x.applied.undo.variants.map((v) => `${v.title} ${v.policy} ${v.tracked}`), ["Green / M CONTINUE false", "Black / M CONTINUE false"])
  assert.equal((await undoFix(issue(), { status: "approved", at: "x", applied: x.applied })).ok, true)
  assert.equal(onSale().length, 3)
  // Supplier: back in stock
  coat(); const o = await off()
  assert.equal((await switchOn(W, PID, o.changed, "back in stock", "test")).ok, true)
  assert.equal(onSale().length, 3)
})

test("no answer on the first change and nothing to read either: it can have been done, so it goes on or goes back", async () => {
  // Readable again a moment later: it was done, so it is sold out (and logged)
  for (const run of [take, fix]) {
    coat({ mute: 1, blindAfter: 3 })
    assert.equal((await run()).error, undefined)
    assert.deepEqual([state()[1], logged.length], ["Green / M DENY true 0", 1])
  }
  // Never readable: not left off without a word
  coat({ mute: 1, blindAfter: 99 })
  assert.match((await take()).error, /^Shopify couldn't be read after the change \(Shopify throttled\), so it isn't sure that Green \/ M is sold out\. Put back as it was/)
  assert.deepEqual([state()[1], logged], ["Green / M CONTINUE false 999", []])
  // Shopify said no and nothing changed: its own words, nothing to put back
  coat({ lockAfter: 0 })
  assert.equal((await take()).error, "Shopify 503")
  assert.deepEqual([shop.log, shop.stockReads, state()[1]], [["Green / M DENY true"], 0, "Green / M CONTINUE false 999"])
})

test("two sizes, one without a stock number keeps selling: it isn't called set to 0", async () => {
  setup([variant("Green / M", 999), variant("Green / L", 0), variant("Black / M")], { stubborn: "Green / L" })
  const r = await takeOffline(W, PID, (v) => v.title.startsWith("Green"), "test", "Keano")
  assert.equal(r.error, "Shopify still sells Green / L after the change, with nothing in stock. Put back as it was.")
  assert.deepEqual(state().slice(0, 2), ["Green / M CONTINUE false 999", "Green / L CONTINUE false 0"])
})

test("put back: every location its own number, tried again when Shopify fails once, and read back", async () => {
  const two = () => [variant("Green / M", 999, { stock: { [A]: 999, [B]: 4 } }), variant("Black / M")]
  setup(two(), { stubborn: true })
  assert.match((await take()).error, /from 1003 to 0\. Put back as it was\.$/)
  assert.equal(state()[0], "Green / M CONTINUE false 999+4")
  // The stock change fails twice and the settings go at once; then the stock goes at once and the settings fail twice
  for (const more of [{ backFails: 2 }, { backFails: 2, mayWrite: false }]) {
    setup(two(), { stubborn: true, ...more })
    assert.match((await take()).error, /Put back as it was\.$/)
    assert.equal(state()[0], "Green / M CONTINUE false 999+4")
  }
  // Shopify says yes and doesn't do it: never "put back"
  coat({ stubborn: true, deaf: "stock" })
  assert.match((await take()).error, /Putting it back failed too \(stock number, it was 999: Shopify still shows 0\)\. Check Green \/ M in Shopify by hand\.$/)
  coat({ stubborn: true, deaf: "settings" })
  assert.match((await take()).error, /Putting it back failed too \("Continue selling" and "Track quantity": Shopify still shows the changed setting\)\. Check/)
})

test("the app may not see any stock number: said as it is, not as 0", async () => {
  coat({ mayRead: false, noTotal: true })
  assert.equal((await take()).error, "Shopify still sells Green / M after the change and our app may not read stock yet: it needs the permission write_inventory in this store. Put back as it was.")
  assert.deepEqual([shop.reads, state()[1]], [3, "Green / M CONTINUE false 999"]) // told at once
})

test("the automatic switch: not done when it was read as still selling, or when the number can't go to 0", async () => {
  for (const more of [{ blindAfter: 4, stubborn: true }, { blindAfter: 99, mayWrite: false, mayRead: false }, { blindAfter: 99, refuse: "Not now" }]) {
    coat(more)
    assert.deepEqual([(await off()).why, state()[1], logged], ["stuck", "Green / M CONTINUE false 999", []])
  }
})
