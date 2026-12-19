// Shoe numbers in the store's own country (owner, 19 Dec 2026: "make sure the conversion size is always right").
import { test } from "node:test"
import assert from "node:assert/strict"
import { numberSizes, renamedRow, sameSize, isShoe } from "../src/lib/shoe-size.ts"
import { sizeTodoFor } from "../src/lib/size-todo.ts"
import { sizeTodoAlerts, batchNeeded, batchTier, onePerProduct, planToday } from "../src/lib/product-alerts.ts"

const HD = "Helen Downey", CC = "Carter & Collins", SA = "Susan & Allen", WF = "Walsh & Farley"
const opt = (...values) => [{ name: "Colour", values: ["Black"] }, { name: "Size", values }]
const to = (...a) => { const r = numberSizes(...a); return r && (r.unsure ? "unsure" : r.to.join(",")) }

test("women's UK numbers become AU + 2, US - 2 in a UK store, men's their own steps", () => {
  assert.equal(to(HD, "Women's Penny Loafers", opt("3", "4", "5.5"), { currency: "GBP" }), "AU 5,AU 6,AU 7.5")
  assert.equal(to(CC, "Women's Ankle Boots", opt("5", "6"), { currency: "USD" }), "UK 3,UK 4")
  assert.equal(to(SA, "Women's Ankle Boots", opt("5", "6"), { currency: "GBP" }), "US 7,US 8")
  assert.equal(to(HD, "Men's Suede Loafers", opt("6", "7"), { currency: "GBP" }), "AU 6,AU 7")
  assert.equal(to(HD, "Men's Suede Loafers", opt("7", "8"), { currency: "USD" }), "AU 6,AU 7")
  assert.equal(to(SA, "Men's Suede Loafers", opt("7", "8"), { currency: "AUD" }), "US 8,US 9")
})
test("the size, the option name and the shop's own chart win over the currency", () => {
  assert.equal(to(CC, "Women's Boots", opt("US 5", "US 6"), { currency: "GBP" }), "UK 3,UK 4")
  assert.equal(to(HD, "Men's Oxfords", [{ name: "Size (US)", values: ["7", "8"] }], { currency: "GBP" }), "AU 6,AU 7")
  const tables = [{ rows: [["UK", "EU", "Foot length"], ["3", "36", "22.5"], ["4", "37", "23"], ["5", "38", "24"]] }]
  assert.equal(to(CC, "Women's Heels", opt("3", "4", "5"), { currency: "USD", tables }), "UK 3,UK 4,UK 5")
  assert.equal(to(WF, "Men's Sneakers", opt("39 (5)", "40 (6)"), { currency: "GBP" }), "UK 5 / EU 39,UK 6 / EU 40")
  assert.equal(to(SA, "Men's Boots", opt("6UK / 8US / 39EU"), {}), "US 8")
})
test("only EU numbers say EU, right labels stay, letters and waists are left alone", () => {
  assert.equal(to(HD, "Women's Flats", opt("36", "37"), { currency: "EUR" }), "EU 36,EU 37")
  assert.equal(to(CC, "Men's Sneakers", opt("UK 5 / EU 38", "UK 6 / EU 39")), null)
  assert.equal(to(CC, "Women's Jumper", opt("S", "M")), null)
  assert.equal(to(SA, "Men's Jeans", opt("30", "32", "34"), { currency: "GBP" }), null)
  assert.equal(to(SA, "Women's Satin Dress", opt("8", "10", "12"), { currency: "GBP" }), "US 4,US 6,US 8")
})
test("country or gender not known = unsure, never a guess", () => {
  assert.equal(to(CC, "Men's Boots", opt("6", "7"), { currency: "EUR" }), "unsure")
  assert.equal(to(CC, "Derby Shoes", opt("6", "7"), { currency: "USD" }), "unsure")
  assert.equal(to(CC, "Derby Shoes", opt("6", "7"), { currency: "USD", about: "Men's Shoes" }), "UK 5,UK 6")
  assert.equal(to(CC, "Aria Classic", opt("5", "6", "7", "8"), { currency: "USD" }), "unsure")
})
test("low-top trainers are shoes, dress shoes too, a shirt dress is not", () => {
  assert.ok(isShoe("Men's Low Top Trainers – Lace Up")); assert.ok(isShoe("Men's Dress Shoes – Cap Toe"))
  assert.ok(!isShoe("Women's Shirt Dress – Belt and Flats Look"))
})
test("chart rows follow the size they were measured for", () => {
  const map = { "AU 3": "AU 5", "AU 5": "AU 7", 5: "UK 3" }
  assert.equal(renamedRow("AU 3", map), "AU 5"); assert.equal(renamedRow("AU 5", map), "AU 7"); assert.equal(renamedRow("5 (UK 3)", map), "UK 3")
  assert.equal(renamedRow("AU 9", map), undefined)
  assert.equal(sameSize(WF, "UK 5", ["UK 5 / EU 38", "UK 6 / EU 39"]), "UK 5 / EU 38"); assert.equal(sameSize(CC, "UK 5", ["5", "6"]), undefined)
})
test("checked list: offered only while the live sizes are the checked ones, then closes", () => {
  const o = opt("AU 3", "AU 4", "AU 5")
  const t = sizeTodoFor(HD, 16321557299503, o)
  assert.deepEqual(t.to, ["AU 5", "AU 6", "AU 7"]); assert.equal(t.optional, false)
  assert.equal(sizeTodoFor(HD, 16321557299503, opt(...t.to)), null)
  const r = sizeTodoFor(SA, 11459601727830, opt("2XS", "XS", "S", "M", "L"))
  assert.deepEqual(r.to, ["S", "M", "L"]); assert.equal(r.optional, false)
  assert.equal(sizeTodoFor(SA, 11459601727830, opt("S", "M", "L")), null)
  assert.equal(sizeTodoFor(CC, 11506142871879, opt("XS", "S", "M", "L")).optional, true)
})
test("Product Actions: wrong numbers go first, one-store sizes never go in the batch by themselves", () => {
  const li = (store, id, o) => ({ id, store, title: `p${id}`, adminUrl: "", issues: [], sizeTodo: sizeTodoFor(store, id, o) })
  const [wrong, sure, one] = sizeTodoAlerts([li(HD, 16321557299503, opt("AU 3", "AU 4", "AU 5")), li(HD, 16322311389487, opt("S", "M", "3XL")), li(CC, 11506142871879, opt("XS", "S", "M", "L"))])
  assert.ok(batchNeeded(wrong) && batchNeeded(sure) && !batchNeeded(one))
  assert.ok(batchTier(wrong) < batchTier(sure)); assert.equal(batchTier(one), 9)
  const raise = { id: `price-up|${HD}|x`, store: HD, product: wrong.product, product_ids: wrong.product_ids, severity: "warning", rule: "", issue: "", why: [], fix: "", caveat: null, apply: { kind: "price" } }
  assert.equal(onePerProduct([raise, wrong]).keep[0].id, wrong.id)
  assert.equal(planToday([wrong], { [HD]: { left: 5, used: 0, limit: 5, draftsLeft: 5, pct: 15 } }).get(wrong.id), "today")
})

// ── The standing check (owner, 19 Dec 2026: "make it so this never goes wrong again")
import { checkNumbers } from "../src/lib/shoe-size.ts"
const src = (values, currency, extra = {}) => ({ options: [{ name: "Size", values }], currency, ...extra })
const chk = (store, title, live, source) => checkNumbers(store, title, opt(...live), source)

test("a label that looks right is still caught: AU in front of the source's UK numbers", () => {
  const r = chk(HD, "Women's Penny Loafers", ["AU 3", "AU 4", "AU 5"], src(["3", "4", "5"], "GBP"))
  assert.equal(r.v, "wrong"); assert.equal(r.foreign, false)
  assert.deepEqual(r.map, { "AU 3": "AU 5", "AU 4": "AU 6", "AU 5": "AU 7" })
  assert.equal(chk(HD, "Women's Penny Loafers", ["AU 5", "AU 6", "AU 7"], src(["3", "4", "5"], "GBP")).v, "ok")
})
test("converted the wrong way: the whole list off by the same amount", () => {
  const r = chk(HD, "Men's Suede Look Loafers", ["AU 5", "AU 6", "AU 7"], src(["6", "7", "8"], "GBP"))
  assert.deepEqual(r.map, { "AU 5": "AU 6", "AU 6": "AU 7", "AU 7": "AU 8" })
  assert.equal(chk(HD, "Men's Sneakers", ["AU 6", "AU 7"], src(["6", "7"], "USD")).map["AU 6"], "AU 5")
})
test("fewer sizes than the source is fine, a size it can't place is a question, never a guess", () => {
  assert.equal(chk(SA, "Women's Ankle Boots", ["US 7", "US 8"], src(["4", "5", "6"], "GBP")).v, "ok")
  assert.equal(chk(CC, "Men's Boots", ["UK 6", "UK 9.5"], src(["7", "8", "9"], "USD")).v, "unsure")
  assert.equal(chk(CC, "Men's Boots", ["6", "7"], src(["6", "7"], "EUR")).v, "unsure")
  assert.equal(chk(CC, "Men's Boots", ["6", "7"], null).v, "unsure")
})
test("another country's true label is foreign, EU-only sources prove nothing, letters and waists are left alone", () => {
  const r = chk(CC, "Women's Side Zip Ankle Boots", ["US 5", "US 6"], src(["US 5", "US 6"], "USD"))
  assert.equal(r.v, "wrong"); assert.equal(r.foreign, true); assert.equal(r.map["US 5"], "UK 3")
  assert.equal(chk(HD, "Women's Flats", ["AU 5", "AU 6"], src(["36", "37"], "EUR")).v, "unproven")
  assert.equal(chk(WF, "Men's Trainers", ["UK 5 / EU 38", "UK 6 / EU 39"], src(["5", "6"], "GBP")).v, "ok")
  assert.equal(chk(HD, "Women's Wrap Dress", ["S", "M"], src(["S", "M"], "GBP")), null)
  assert.equal(chk(SA, "Men's Jeans", ["30", "32"], src(["30", "32"], "GBP")), null)
})
test("unisex shoes are never converted, also when the source's tags say women", () => {
  assert.equal(to(WF, "Unisex Snow Boots", opt("US 5", "US 6"), { about: "Women's Boots" }), "unsure")
  assert.equal(chk(WF, "Unisex Snow Boots", ["US 5", "US 6"], src(["US 5", "US 6"], "USD", { about: "women" })).v, "unsure")
  // A label of another country that isn't what the source says is wrong, not just foreign
  const r = chk(CC, "Women's Boots", ["US 5", "US 6"], src(["5", "6"], "GBP"))
  assert.equal(r.v, "wrong"); assert.equal(r.foreign, false); assert.equal(r.map["US 5"], "UK 5")
})
test("unisex at the source, women's here: UK numbers convert, US numbers don't", () => {
  const t = ["Women's Double Buckle Sandals", "Unisex Double Strap Sandals"]
  const r = chk(HD, t, ["AU 3", "AU 4"], src(["3", "4"], "GBP"))
  assert.equal(r.v, "wrong"); assert.deepEqual(r.map, { "AU 3": "AU 5", "AU 4": "AU 6" })
  assert.equal(chk(HD, t, ["AU 5", "AU 6"], src(["3", "4"], "GBP")).v, "ok")
  assert.equal(chk(HD, t, ["AU 5", "AU 6"], src(["5", "6"], "USD")).v, "unsure")
  assert.equal(chk(HD, ["Unisex Sandals"], ["AU 5", "AU 6"], src(["3", "4"], "GBP")).v, "unsure")
})
test("a question shows in the list but is never ticked or applied by itself", () => {
  const li = { id: 1, store: CC, title: "Men's Boots", adminUrl: "", issues: [], sizeTodo: { kind: "ask", from: ["6", "7"], why: "x", optional: true } }
  const [a] = sizeTodoAlerts([li])
  assert.equal(a.apply, undefined); assert.equal(batchNeeded(a), false); assert.match(a.issue, /^Check shoe sizes: 6 to 7/)
})
