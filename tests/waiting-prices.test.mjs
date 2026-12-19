// "Waiting" under a store's batch: price fixes still in their 7-day wait (owner, 19 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { priceAlerts, waitingPrices } from "../src/lib/product-alerts.ts"

const now = Date.now()
const at = (days) => new Date(now + days * 86400000).toISOString()
const tip = (name, cooldown_until, extra = {}) => ({
  product_name: name, store: "Walsh & Farley", product_ids: ["1"], current_price: 71.45, suggested_price: 77.89, change_pct: 9, rule: "COGS above 32%: steps to 28-32%",
  rule_id: "cogs_target", reason: "COGS is 49.7%", priority: "high", cooldown_until, metrics: { roas: 2, be_roas: 1.8, units_sold: 3, ad_spend: 10, margin_pct: 40 }, ...extra,
})
test("a price fix is either to apply or waiting, never both and never hidden", () => {
  const list = [tip("Later", at(3)), tip("Sooner", at(1)), tip("Ready", at(-1)), tip("New", null)]
  assert.deepEqual(waitingPrices(list, () => "€").map((w) => w.product), ["Sooner", "Later"])
  assert.deepEqual(priceAlerts(list, () => "€").map((a) => a.product), ["Ready", "New"])
  assert.equal(waitingPrices(list, () => "€")[0].change, "€71.45 → €77.89")
})
test("a product that loses money on every sale skips the wait", () => {
  const list = [tip("Loss", at(3), { metrics: { roas: 1, be_roas: 3, units_sold: 3, ad_spend: 10, margin_pct: 5 } })]
  assert.equal(waitingPrices(list, () => "€").length, 0)
  assert.equal(priceAlerts(list, () => "€").length, 1)
})
