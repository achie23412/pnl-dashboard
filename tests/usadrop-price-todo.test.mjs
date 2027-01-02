// "Add the USAdrop price for 20 products" (owner, 2 Jan 2027: "go fix all"): products instead of sizes, no orders that have
// their real cost already, and nothing to type for what USAdrop quotes by itself.
import test from "node:test"
import assert from "node:assert/strict"
import { buildIssueTodos } from "../src/lib/issue-todos.ts"

const WF = "Walsh & Farley"
const sold = (product_id, variant, x = {}) => ({ store: WF, product_id, handle: `p${product_id}`, title: `Coat ${product_id}`, variant, qty: 1, ...x })
const todos = (missing, toQuote) => buildIssueTodos({ usadrop: { sheet: null, missing }, toQuote })

test("a product in three sizes is one product, and a live one waits for USAdrop: nothing to type", () => {
  const list = todos([sold("1", "S"), sold("1", "M"), sold("1", "L"), sold("2", "S"), sold("3", "S")], [`${WF}|1`, `${WF}|2`, `${WF}|9`])
  assert.deepEqual(list.map((t) => [t.title, t.href, t.priority]), [
    ["Waiting for USAdrop's price for 2 products", "/quotations", "normal"],
    ["Add the USAdrop price for 1 product", "/product-actions?tab=numbers", "normal"],
  ])
  assert.match(list[0].why, /: Coat 1, Coat 2\.$/)
  assert.match(list[0].fix, /^Nothing to type/)
  assert.match(list[1].why, /Not on sale now, or USAdrop said no.*: Coat 3\.$/)
  assert.match(list[1].fix, /enter it as the product's USAdrop price/)
})

test("the same product id in another store is another product; a deleted product goes by its name", () => {
  const list = todos([sold("1", "S"), sold(null, "S", { handle: "", title: "Gone" }), sold(null, "M", { handle: "", title: "Gone" })], ["Carter & Collins|1"])
  assert.deepEqual(list.map((t) => t.title), ["Add the USAdrop price for 2 products"])
})

test("USAdrop's list not known: the line stays and doesn't say why the product isn't on it", () => {
  for (const unknown of [null, undefined]) {
    const list = todos([sold("1", "S")], unknown)
    assert.deepEqual(list.map((t) => t.title), ["Add the USAdrop price for 1 product"])
    assert.doesNotMatch(list[0].why, /Not on sale/)
  }
  assert.deepEqual(todos([], [`${WF}|1`]), [])
})
