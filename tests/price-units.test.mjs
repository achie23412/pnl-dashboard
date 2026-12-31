// The weekly price list counts what sold in 30 days. When USAdrop's orders can't be read it must say so: half the numbers
// would put the wrong products on the list (31 Dec 2026). Made-up data. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"
let ud
fake("@/lib/shipgoods-store", { readStoredShipgoods: async () => [{ store_name: "Lumé", items: [{ title: "Semi", quantity: 3, product_cost: 18 }] }] })
fake("@/lib/shipgoods", { fetchOrderCostItems: async () => [], mapStoreName: () => "LUMEGLASSES" })
fake("@/lib/usadrop-cogs", { usadropProductUnits: async () => ud() })
fake("@/lib/usadrop-switch", { loadUsadropSwitch: async () => ({}), hasSwitched: () => true })
fake("@/lib/qc-trigger", { productInfo: async () => null, NOT_A_PRODUCT: /shipping protection/i })
fake("@/lib/usadrop-agreed", { saveAgreed: async () => null, handleFromLink: () => null })
fake("@/lib/links-1688", { linkIfTooHigh: async () => null })
fake("@/lib/slack-cases", Object.fromEntries(["openCase", "patchCase", "getCase", "openCases", "syncToSlack", "withProductId", "SUPPLIER_NAME"].map((k) => [k, () => null])))
fakeDb({})
const { priceUnits } = await import("../src/lib/price-slack.ts")
test("units: strict says it when USAdrop or one of its stores can't be read; without it the rest still counts", async () => {
  ud = async () => { throw new Error("down") }
  await assert.rejects(priceUnits(true), /down/)
  assert.deepEqual((await priceUnits()).map((u) => [u.title, u.qty]), [["Semi", 3]])
  ud = async () => ({ products: [], failed: ["Susan & Allen"] })
  await assert.rejects(priceUnits(true), /not read for Susan & Allen/)
  ud = async () => ({ products: [{ store: "Susan & Allen", title: "Test Coat", product_id: "1", qty: 5, cogs_usd: 100, quoted_qty: 5 }], failed: [] })
  assert.deepEqual((await priceUnits(true)).map((u) => [u.title, u.qty]), [["Semi", 3], ["Test Coat", 5]])
})
