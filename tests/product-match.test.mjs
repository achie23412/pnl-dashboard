// Which price changes, ladders and copies belong to which product (src/lib/product-match.ts). Run: npm test
// Audit, 22 Dec 2026: after a rename the 7-day wait, the running ladder and the copy already made were not seen any more.
import { test } from "node:test"
import assert from "node:assert/strict"
import { allIds, alreadySaved, copyAddsMargin, inFeedLog, inList, lastMove, liveOf, nameIndex, priceWait, sameProduct, samePrices } from "../src/lib/product-match.ts"

const S = "Test Store"
const now = Date.parse("2026-12-22T09:00:00Z")
const who = (name, ids = [], store = S) => ({ store, name, ids })
const move = (o) => ({ from: "feed", store: S, name: "Linen Dress", ids: ["11"], at: "2026-12-19T10:00:00Z", old_value: "49.95", new_value: "54.95", ...o })

test("the product id decides, also when the name changed", () => {
  assert.equal(sameProduct(who("Linen Dress", ["11"]), who("Women's Midi Dress – Linen", ["11"])), true)
  assert.equal(sameProduct(who("Linen Dress", ["11"]), who("Linen Dress", ["12"])), false)
  assert.equal(sameProduct(who("Linen Dress", ["11"]), who("Linen Dress", ["11"], "Other Store")), false)
})

test("without an id the name counts, but two products with the same first words stay two", () => {
  assert.equal(sameProduct(who("Linen Dress"), who("linen dress", ["11"])), true)
  assert.equal(sameProduct(who("Chelsea Boots"), who("Chelsea Boots – Suede")), true) // got a GMC SEO tail
  assert.equal(sameProduct(who("Chelsea Boots – Suede"), who("Chelsea Boots – Leather")), false)
  assert.equal(sameProduct(who(""), who("")), false)
})

test("the ids behind an old name come from the feed log, those of today from the snapshot", () => {
  const idsOf = nameIndex([{ store: S, name: "Linen Dress", id: 11 }, { store: S, name: null, id: 9 }], [{ store: S, name: "Linen  dress", id: "12" }])
  assert.deepEqual(idsOf(S, "Linen Dress"), { logged: ["11"], now: ["12"] })
  assert.deepEqual(allIds(idsOf(S, "Linen Dress")), ["11", "12"])
  assert.deepEqual(idsOf("Other Store", "Linen Dress"), { logged: [], now: [] })
})

test("a price changed 3 days ago under the old name still waits 7 days", () => {
  const p = who("Women's Midi Dress – Linen", ["11"])
  assert.deepEqual(priceWait([move()], p, 59.95, now), { state: "wait", at: "2026-12-19T10:00:00Z" })
  assert.deepEqual(priceWait([move({ at: "2026-12-15T08:59:00Z" })], p, 59.95, now), { state: "free" }) // 7 days over
  assert.deepEqual(priceWait([], p, 59.95, now), { state: "free" }) // a new store, nothing changed yet
  assert.deepEqual(priceWait([move({ ids: ["12"] })], p, 59.95, now), { state: "free" }) // another product
})

test("a fix that keeps the price is no price change; the newest real one counts", () => {
  const p = who("Linen Dress", ["11"])
  const fix = move({ at: "2026-12-21T10:00:00Z", old_value: "54.95,54.95", new_value: "54.95" })
  assert.equal(priceWait([fix], p, 59.95, now).state, "free")
  assert.equal(lastMove([fix, move({ at: "2026-12-17T10:00:00Z" }), move()], p).at, "2026-12-19T10:00:00Z")
})

test("finishing the same change again is allowed, and it isn't saved twice", () => {
  const p = who("Linen Dress", ["11"])
  assert.equal(priceWait([move({ new_value: "54.95,54.95" })], p, 54.95, now).state, "repeat")
  assert.equal(alreadySaved([move()], p, 54.95), false) // in Shopify, but not saved with its ladder yet
  assert.equal(alreadySaved([move(), move({ from: "prices" })], p, 54.95), true)
  assert.equal(alreadySaved([move({ from: "prices" })], p, 59.95), false)
})

test("prices compare as a set, also when the log cut the list off", () => {
  assert.equal(samePrices("59.95", "59.95,59.95"), true)
  assert.equal(samePrices("59.95", "59.95,59.95,64.95"), false)
  assert.equal(samePrices(null, "59.95"), false)
  const long = Array(120).fill("59.95").join(",")
  assert.equal(samePrices(long.slice(0, 500), "59.95"), true)
})

// ACTIONS-14: an evening change here, another one in Shopify the next morning
test("a second price in Shopify the next morning is a new change; the same price or the same day is not", () => {
  const log = [{ product_id: "11", kind: "price", new_value: "59.95", day: "2026-12-21" }]
  const found = (new_value, kind = "price", product_id = "11") => ({ product_id, kind, new_value })
  assert.equal(inFeedLog(found("64.95,64.95"), log, "2026-12-22"), false)
  assert.equal(inFeedLog(found("59.95,59.95"), log, "2026-12-22"), true) // our own change, found by the hourly check
  assert.equal(inFeedLog(found("64.95"), log, "2026-12-21"), true) // same feed day: the product counts once
  assert.equal(inFeedLog(found("59.95", "price", "12"), log, "2026-12-22"), false)
  assert.equal(inFeedLog(found("New name", "title"), [{ product_id: "11", kind: "title", new_value: "Name", day: "2026-12-21" }], "2026-12-22"), true) // other kinds as before
})

test("the live product is found by its id after a rename, by name when the id isn't sure", () => {
  const live = new Map([["womens midi dress", { id: "11", price: 54.95 }], ["linen dress", { id: "12", price: 20 }]])
  assert.equal(liveOf(live, ["11"], "Linen Dress").price, 54.95)
  assert.equal(liveOf(live, ["11", "12"], "Linen Dress").price, 20)
  assert.equal(liveOf(live, [], "Linen Dress").price, 20)
  assert.equal(liveOf(undefined, ["11"], "Linen Dress"), undefined)
})

// ACTIONS-7: 5 sales at 49.95, raised to 69.95 yesterday: a copy at 69.95 adds nothing
test("a bestseller copy must cost clearly more than the original does today", () => {
  assert.equal(copyAddsMargin(69.95, 69.95), false)
  assert.equal(copyAddsMargin(72.95, 69.95), false)
  assert.equal(copyAddsMargin(79.95, 69.95), true)
})

test("names with commas, brackets and quotes stay one value in a filter", () => {
  assert.equal(inList(['Dress, red (long)', 'The "It" Bag']), '("Dress, red (long)","The \\"It\\" Bag")')
})
