// GMC Health sends the rejected variants packed; unpacked they must be the same rows
import { test } from "node:test"
import assert from "node:assert/strict"
import { packIssues, unpackIssues } from "../src/lib/gmc-issues.ts"

const row = (n, x = {}) => ({
  store: "Helen Downey", offer_id: `shopify_AU_1150615712${n % 300}_4400${n}`, issue_code: "policy_violation", product_id: `1150615712${n % 300}`, variant_id: `4400${n}`,
  title: `Women's Wool Coat ${n % 300}, Navy / ${n % 8}`, first_seen: "2026-12-10", description: "Misrepresentation", attribute: null, countries: ["AU"], resolution: "Fix your store and request a review.",
  detail: "x".repeat(150), documentation: "https://support.google.com/merchants/answer/1", fix: "y".repeat(120), account: true, counterfeit: false, stats: { spend: n % 300, units: 1, revenue_eur: 10 }, ...x,
})

test("packed and unpacked: the same rows in the same order, with their own texts", () => {
  const rows = [row(1), row(2), row(301), row(3, { store: "Carter & Collins", issue_code: "landing_page_error", description: "Product page not available", account: false, stats: null }), row(4, { product_id: null, variant_id: null, title: null, stats: null }), row(5, { countries: ["AU", "NZ"] })]
  assert.deepEqual(unpackIssues(packIssues(rows)), rows)
  assert.deepEqual(unpackIssues(null), [])
})

test("9,000 rows of one problem stay small", () => {
  const rows = Array.from({ length: 9000 }, (_, i) => row(i))
  assert.ok(JSON.stringify(packIssues(rows)).length < 0.3 * JSON.stringify(rows).length)
})
