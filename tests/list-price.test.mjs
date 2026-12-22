// The shop's price from a product's sales: before discount (audit, 22 Dec 2026). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { soldListPrice } from "../src/lib/list-price.ts"

test("a product sold with a discount code keeps its shop price", () => {
  assert.equal(soldListPrice({ units_sold: 4, sales_revenue: 319.84, list_revenue: 399.8 }), 99.95) // 20% off
  assert.equal(soldListPrice({ units_sold: 3, sales_revenue: 299.85 }), 99.95) // no discount given
  assert.equal(soldListPrice({ units_sold: 1, sales_revenue: 0, list_revenue: 59.95 }), 59.95) // 100% off
  assert.equal(soldListPrice({ units_sold: 0, sales_revenue: 0 }), null) // no sales: no price, never 0
})

test("no page or rule works out a price from the sales after discount", () => {
  const src = new URL("../src/", import.meta.url)
  const found = readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && /sales_revenue\s*\/\s*\w+\.units_sold/.test(readFileSync(new URL(f, src), "utf8")))
  // The catalog's own line is the old COGS estimate: switched off since 12 Dec 2026, and about what customers paid
  assert.deepEqual(found, ["app/api/product-catalog/route.ts"])
})
