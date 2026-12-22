// Which product catalog answers are saved for 15 minutes, and no advice without Google's spend (audit, 22 Dec 2026)
import { test } from "node:test"
import assert from "node:assert/strict"
import { CATALOG_PARTS, catalogNotComplete, noGoogleAdvice } from "../src/lib/catalog-save.ts"
import { buildAlerts, incompleteStores } from "../src/lib/product-alerts.ts"

test("Google spend, refunds or our own products not read: the answer is not saved", () => {
  for (const part of Object.values(CATALOG_PARTS)) assert.equal(catalogNotComplete({ errors: [`${part}: HTTP 500`], incomplete_sales: [] }), true, part)
  assert.equal(catalogNotComplete({ errors: [], incomplete_sales: [] }), false)
  assert.equal(catalogNotComplete({ errors: ["ShipGoods: timeout"], incomplete_sales: [] }), false) // named on the page, saved as before
})

test("no price advice for the Google stores without Google's spend, the fee settings or the USAdrop stores", () => {
  for (const part of [CATALOG_PARTS.spend, CATALOG_PARTS.fees, CATALOG_PARTS.usadrop]) assert.equal(noGoogleAdvice({ errors: [`${part}: HTTP 500`] }), true, part)
  assert.equal(noGoogleAdvice({ errors: [`${CATALOG_PARTS.refunds}: HTTP 500`, "ShipGoods: timeout"] }), false)
  assert.equal(noGoogleAdvice({}), false)
})

test("Shopify too busy: not saved; no access or no token: saved, it stays that way", () => {
  assert.equal(catalogNotComplete({ errors: ["Carter & Collins: Shopify orders HTTP 429"], incomplete_sales: ["Carter & Collins"] }), true)
  assert.equal(catalogNotComplete({ errors: ["Carter & Collins: Shopify orders HTTP 401"], incomplete_sales: ["Carter & Collins"] }), false)
  assert.equal(catalogNotComplete({ errors: ["Helen Downey: no Shopify token (X or client credentials)"], incomplete_sales: ["Helen Downey"] }), false)
})

test("60 days without Google's spend: no 'no spend in 60 days → draft'", () => {
  const STORE = "Carter & Collins"
  const stores = [{ store: STORE, revenue: 0, ad_spend: 0, roas: null, be_roas: null, product_level_spend: true, spend_threshold: 25, currency: "GBP" }]
  const input = { d30: [], d14: [], d7: [], prev7: [], stores, life: [], d60: [], d90: [], live: [{ store: STORE, id: 1, title: "Men's Wool Coat", publishedAt: new Date(Date.now() - 70 * 864e5).toISOString() }] }
  assert.match(buildAlerts(input)[0].id, /\|r3$/)
  const incomplete = incompleteStores([{ incomplete_sales: [] }, { incomplete_sales: [], errors: [`${CATALOG_PARTS.spend}: Windsor HTTP 500`] }], [STORE])
  assert.deepEqual(Array.from(incomplete), [STORE])
  assert.deepEqual(buildAlerts({ ...input, incomplete }), [])
})
