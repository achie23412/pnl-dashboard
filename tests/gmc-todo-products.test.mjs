// "Fix N products Google turned down" counts products, not their colours and sizes (owner, 2 Jan 2027: "go fix all")
import test from "node:test"
import assert from "node:assert/strict"
import { buildIssueTodos } from "../src/lib/issue-todos.ts"

const SA = "Susan & Allen"
// n products with 8 sizes each
const rows = (n, x = {}) => Array.from({ length: n * 8 }, (_, i) => ({ store: SA, offer_id: `o${i}`, product_id: `p${i % n}`, title: `Women's Coat ${i % n}, Navy / ${i % 8}`, issue_code: "image_link_broken", description: "x", account: false, ...x }))
const todo = (gmcIssues) => buildIssueTodos({ gmcIssues })

test("11 products in 88 colours and sizes are 11, each named once without colour and size", () => {
  const [t] = todo(rows(11))
  assert.equal(t.title, "Fix 11 products Google turned down")
  assert.equal(t.why, "Not shown on Google Shopping: Women's Coat 0, Women's Coat 1, Women's Coat 2 +8 more.")
  assert.match(todo(rows(1))[0].title, /^Fix 1 product Google/)
})

test("the name: commas and slashes in it stay, no title = the offer id, no product id = its own product", () => {
  const one = (title, x = {}) => todo([{ ...rows(1)[0], title, ...x }])[0].why.replace("Not shown on Google Shopping: ", "").replace(/\.$/, "")
  assert.equal(one("Men's Coat, Slim, Navy / XL"), "Men's Coat, Slim")
  assert.equal(one("Men's Coat, Slim"), "Men's Coat, Slim") // no size in it, so the last part may not be a colour
  assert.equal(one("Coat / XL"), "Coat")
  assert.equal(one("2 in 1 / 3 in 1 Coat, Navy / XL"), "2 in 1 / 3 in 1 Coat")
  assert.equal(one(null), "o0")
  assert.match(todo([{ ...rows(1)[0], product_id: null, offer_id: "a" }, { ...rows(1)[0], product_id: null, offer_id: "b" }])[0].title, /^Fix 2 products/)
})

test("account suspended: 50 products, or what GMC Health marks as account-wide; never 50 sizes", () => {
  const bad = { issue_code: "misrepresentation" }
  const suspended = (xs) => /suspended the Merchant Center account/.test(todo(xs)[0].title)
  assert.equal(suspended(rows(7, bad)), false) // 56 sizes
  assert.equal(suspended(rows(49, bad)), false)
  assert.equal(suspended(rows(50, bad)), true)
  assert.match(todo(rows(300, bad))[0].why, /^All 300 products/)
  assert.equal(suspended(rows(25, { ...bad, account: true })), true) // a small store: half its feed
  assert.equal(suspended(rows(60)), false) // not an account reason
  assert.equal(suspended([...rows(25, { ...bad, account: true }), ...rows(25).map((r) => ({ ...r, product_id: `q${r.product_id}` }))]), false)
})

test("live products that are not in Google: one line per store, only longer than 3 days, longest first", () => {
  const item = (n, days_live) => ({ id: `${n}`, title: `Coat ${n}`, url: null, published_at: null, days_live })
  const gap = (store, missing_3d, items, x = {}) => ({ store, live: 300, in_feed: 300 - items.length, missing: items.length, missing_3d, items, read_at: "2027-01-02T10:00:00Z", ...x })
  const t = (feedGap) => buildIssueTodos({ feedGap })
  const list = t([gap(SA, 2, [item(1, 1), item(2, 9), item(3, 20), item(4, null)]), gap("Walsh & Farley", 1, [item(5, 4)]), gap("Carter & Collins", 0, [item(6, 2)])])
  assert.deepEqual(list.map((x) => [x.store, x.title, x.href]), [[SA, "2 live products are not in Google", "/product-launch"], ["Walsh & Farley", "1 live product is not in Google", "/product-launch"]])
  assert.match(list[0].why, /: Coat 3, Coat 2\.$/)
  // Not known is never a to-do, and never "all in Google"
  for (const unknown of [null, undefined, [], [gap(SA, null, [item(1, null)])]]) assert.deepEqual(t(unknown), [])
  assert.ok(!/simprosys|plan\b/i.test(JSON.stringify(list)))
})
