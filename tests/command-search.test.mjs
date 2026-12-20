// The Cmd+K search: which pages, products and order come first, and where they open
import test from "node:test"
import assert from "node:assert/strict"
import { buildResults, orderNumberOf, pageScore, productEntries, productScore, productTarget, rankPages, rankProducts, wantsProducts } from "../src/lib/command-search.ts"

const pages = [
  { href: "/", label: "Home", section: "Home", words: "home overview pnl profit roas" },
  { href: "/todos", label: "To-do", section: "Home" },
  { href: "/product-actions", label: "Product Actions", section: "Front End", words: "drafting price suggestions roas" },
  { href: "/price-ladder", label: "Price Ladder", section: "Front End", words: "price ladder steps" },
  { href: "/refund-report", label: "Refund Report", section: "Finance" },
  { href: "/refunds", label: "Refunds", section: "Customer Service" },
  { href: "/price-deductions", label: "Price Deductions", section: "Customer Service" },
  { href: "/supplier-chats", label: "Supplier Chats", section: "Customer Service" },
]
const titles = (list) => list.map((p) => p.label)

test("order numbers: with or without #, 3 to 7 digits", () => {
  assert.equal(orderNumberOf("#1234"), "1234")
  assert.equal(orderNumberOf("1234"), "1234")
  assert.equal(orderNumberOf(" # 51037 "), "51037")
  assert.equal(orderNumberOf("12"), null)
  assert.equal(orderNumberOf("12345678"), null)
  assert.equal(orderNumberOf("1234 jacket"), null)
})

test("a page name finds that page first", () => {
  assert.deepEqual(titles(rankPages("refunds", pages)).slice(0, 2), ["Refunds", "Refund Report"])
  assert.equal(rankPages("price ladder", pages)[0].label, "Price Ladder")
  assert.equal(rankPages("Price-Ladder", pages)[0].label, "Price Ladder")
  assert.equal(rankPages("ladder", pages)[0].label, "Price Ladder")
  assert.equal(rankPages("todo", pages)[0].label, "To-do")
})

test("the start of a page name beats a search word", () => {
  // "price" starts Price Ladder and Price Deductions; Product Actions only has it as a search word
  assert.deepEqual(titles(rankPages("price", pages)), ["Price Ladder", "Price Deductions", "Product Actions"])
})

test("search words and sections find pages too", () => {
  assert.equal(rankPages("drafting", pages)[0].label, "Product Actions")
  assert.ok(titles(rankPages("customer service", pages)).includes("Supplier Chats"))
})

test("letters in order find a page", () => {
  const ladder = pages.find((p) => p.label === "Price Ladder")
  assert.equal(pageScore("prcldr", ladder), 5)
  assert.equal(pageScore("xyz", ladder), null)
})

test("no page for nonsense or an empty search", () => {
  assert.deepEqual(rankPages("zzzz", pages), [])
  assert.deepEqual(rankPages("   ", pages), [])
})

test("product words match the start of the product's words", () => {
  assert.equal(productScore("puff jack", "Puffer Jacket"), 2)
  assert.equal(productScore("puffer jacket", "Puffer Jacket"), 0)
  assert.equal(productScore("puffer", "Puffer Jacket"), 1)
  assert.equal(productScore("coat", "Wool Overcoat"), 3)
  assert.equal(productScore("lume", "Lumé Semi"), 1)
  assert.equal(productScore("jacket blue", "Puffer Jacket"), null)
})

const rows = [
  { product_name: "Puffer Jacket", store: "Walsh & Farley", product_ids: ["11"], ad_spend: 40, units_sold: 3 },
  { product_name: "Puffer Jacket", store: "Carter & Collins", product_ids: ["22"], ad_spend: 10, units_sold: 9 },
  { product_name: "Quilted Puffer Vest", store: "Susan & Allen", product_ids: ["33"], ad_spend: 5, units_sold: 1 },
  { product_name: "Semi", store: "LUMEGLASSES", product_ids: [], ad_spend: null, units_sold: 20 },
  { product_name: "Product 9876", store: "Walsh & Farley", product_ids: ["9876"], ad_spend: 12, units_sold: 0 },
  { product_name: "puffer jacket", store: "Walsh & Farley", product_ids: [], ad_spend: 2, units_sold: 1 },
]

test("catalog rows: one per product per store, no nameless rows", () => {
  const list = productEntries(rows)
  assert.equal(list.length, 4)
  const wf = list.find((p) => p.store === "Walsh & Farley")
  assert.deepEqual(wf, { store: "Walsh & Farley", name: "Puffer Jacket", id: "11", spend: 42, units: 4 })
  assert.equal(list.find((p) => p.name === "Semi").spend, null)
})

test("best match first, then the product that sold most", () => {
  const list = productEntries(rows)
  assert.deepEqual(rankProducts("puffer", list).map((p) => `${p.name} ${p.store}`), [
    "Puffer Jacket Carter & Collins",
    "Puffer Jacket Walsh & Farley",
    "Quilted Puffer Vest Susan & Allen",
  ])
})

test("Google products open ROAS trend with the name in its search box; Lumé opens Numbers", () => {
  const list = productEntries(rows)
  assert.deepEqual(productTarget(list[0]), { href: "/product-actions?tab=trend&q=Puffer+Jacket&store=Walsh+%26+Farley", where: "ROAS trend" })
  const back = new URLSearchParams(productTarget(list[0]).href.split("?")[1])
  assert.equal(back.get("q"), "Puffer Jacket")
  assert.equal(back.get("store"), "Walsh & Farley")
  assert.deepEqual(productTarget(list.find((p) => p.name === "Semi")), { href: "/product-actions?tab=numbers", where: "Numbers" })
})

test("an order number opens Find an order on Supplier Chats, and finds no products", () => {
  const groups = buildResults("#1234", pages, productEntries(rows), { orders: true, products: true })
  assert.equal(groups.length, 1)
  assert.equal(groups[0].kind, "order")
  assert.equal(groups[0].hits[0].href, "/supplier-chats?order=%231234")
  assert.equal(buildResults("1234", pages, [], { orders: true, products: true })[0].hits[0].title, "Order #1234")
})

test("logins without orders or products only get pages", () => {
  assert.deepEqual(buildResults("1234", pages, [], { orders: false, products: false }), [])
  const groups = buildResults("puffer", pages, productEntries(rows), { orders: true, products: false })
  assert.equal(groups.length, 0)
})

test("pages come before products; store names are shown the dashboard's way", () => {
  const list = productEntries([...rows, { product_name: "Price Tag Tee", store: "LUMEGLASSES", product_ids: [], ad_spend: null, units_sold: 2 }])
  const groups = buildResults("price", pages, list, { orders: true, products: true }, (s) => (s === "LUMEGLASSES" ? "Lumé" : s))
  assert.deepEqual(groups.map((g) => g.kind), ["page", "product"])
  assert.equal(groups[1].hits[0].hint, "Lumé")
  assert.equal(groups[1].hits[0].where, "Numbers")
})

test("products are loaded only for a real search", () => {
  assert.equal(wantsProducts("p"), false)
  assert.equal(wantsProducts("#1234"), false)
  assert.equal(wantsProducts("pu"), true)
})
