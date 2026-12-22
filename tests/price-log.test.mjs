// A price change on GMC Health stops the product's Price Ladder, also when the ladder was saved under the product's old
// name, and says so when that or the price list can't be saved. The change itself is in Shopify, so it is never "failed"
// (audit, 22 Dec 2026). Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

const STORE = "Carter & Collins"
const run = async (fail) => {
  testEnv()
  globalThis.__cache?.clear()
  const shop = { price: "39.95" }
  const world = fakeWorld({
    fail,
    tables: {
      gmc_settings: [{ store: STORE, feed_products: 100, feed_change_pct: 15, max_drafts_per_day: 50 }],
      feed_changes: [{ id: 1, store: STORE, product_id: "77", kind: "title", status: "applied", title: "Wool Coat", old_value: "Old Coat", planned_for: "2026-12-01" }],
      feed_snapshot: [{ store: STORE, product_id: "77", title: "Wool Coat" }, { store: STORE, product_id: "88", title: "Other Coat" }],
      price_ladders: [
        { id: 5, store: STORE, product_name: "Old Coat", status: "active" },
        { id: 6, store: STORE, product_name: "Other Coat", status: "active" },
        { id: 7, store: "Susan & Allen", product_name: "Wool Coat", status: "active" },
      ],
      price_changes: [],
    },
    hosts: {
      "myshopify.com": (url, body) => {
        const variant = { id: "gid://shopify/ProductVariant/1", price: shop.price, compareAtPrice: null }
        if (!url.pathname.endsWith("graphql.json")) return json({ product: { id: 77, title: "Wool Coat", status: "active", variants: [{ id: 1, price: shop.price }], options: [] }, products: [] })
        if (/productVariantsBulkUpdate/.test(body.query)) { shop.price = body.variables.variants[0].price; return json({ data: { productVariantsBulkUpdate: { userErrors: [] } } }) }
        return json({ data: { product: { variants: { nodes: [variant], pageInfo: { hasNextPage: false, endCursor: null } } } } })
      },
    },
  })
  const { requestChanges } = await load("lib/gmc-health.ts")
  const [result] = await requestChanges([{ store: STORE, product_id: "77", title: "Wool Coat navy M", kind: "price", new_value: "44.95", reason: "test" }], "owner")
  const ladder = (id) => world.tables.price_ladders.find((l) => l.id === id).status
  return { result, shop, tables: world.tables, ladder, row: world.tables.feed_changes.find((r) => r.kind === "price") }
}

test("the ladder saved under the old name stops; other products and stores keep theirs", async () => {
  const { result, shop, tables, ladder } = await run()
  assert.equal(shop.price, "44.95")
  assert.equal(result.status, "applied")
  assert.equal(result.error, undefined)
  assert.equal(ladder(5), "cancelled")
  assert.deepEqual([ladder(6), ladder(7)], ["active", "active"])
  assert.equal(tables.price_changes.length, 1)
})

test("a ladder that can't be read or stopped is named, and the change still counts as applied", async () => {
  for (const method of ["GET", "PATCH"]) {
    const { result, shop, row } = await run((t, m) => (t === "price_ladders" && m === method ? "database busy" : null))
    assert.equal(shop.price, "44.95")
    assert.equal(result.status, "applied", method)
    assert.match(result.error, /^Wool Coat: Price changed, but .*Price Ladder of this product may still run.*database busy/, method)
    assert.equal(row.status, "applied")
    assert.match(row.error, /^Read back from Shopify: description is empty · Price changed, but .*may still run/) // both problems stay
  }
})

test("a price change that isn't saved in the list is named, and the ladder still stops", async () => {
  const { result, ladder } = await run((t, m) => (t === "price_changes" && m === "POST" ? "database busy" : null))
  assert.equal(result.status, "applied")
  assert.match(result.error, /isn't saved in the price changes list \(database busy\)/)
  assert.equal(ladder(5), "cancelled")
})

test("a ladder step in Today's list carries its product id", async () => {
  const { ladderAlerts } = await load("lib/product-alerts.ts")
  const step = { id: 5, store: STORE, product_name: "Old Coat", current_price: 39.95, next_price: 44.95, is_last: false, can_advance: true, advance_reason: "7 days", status: "active" }
  assert.deepEqual(ladderAlerts([{ ...step, product_id: "77" }, step], () => "£").map((a) => a.product_ids), [["77"], []])
})
