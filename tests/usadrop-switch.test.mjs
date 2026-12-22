// A failed Store Settings read must never look like "no store is on USAdrop" (audit, 22 Dec 2026: it deleted 30 days of
// Google store costs). Real files, fake database.
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const sg = { rows: [] }
fake("@/lib/shipgoods", { fetchOrderCostItems: async () => sg.rows, fetchOrders: async () => [], fetchProducts: async () => [] })
fake("@/lib/quote-sheet", { fetchShipgoodsSheet: async () => [], isOverQuote: () => false, isUnderQuote: () => false, fetchQuotes: async () => [] })
const { loadUsadropSwitch, clearUsadropSwitchCache } = await import("../src/lib/usadrop-switch.ts")
const { fetchQuotedDailyCogs } = await import("../src/lib/quoted-cogs.ts")
const { addUsadropCogs, saveDailyCogs } = await import("../src/lib/pnl-refresh.ts")

const SETTINGS = [
  { store: "Walsh & Farley", usadrop_from_order: "#1133", usadrop_from_date: "2026-12-08" },
  { store: "Helen Downey", usadrop_from_order: "#1001", usadrop_from_date: "2026-12-01" },
  { store: "LUMEGLASSES", usadrop_from_order: null, usadrop_from_date: null },
]
const SAVED = [
  { date: "2026-12-20", store: "Walsh & Farley", cogs: 50 }, { date: "2026-12-20", store: "Susan & Allen", cogs: 60 },
  { date: "2026-12-20", store: "Helen Downey", cogs: 20 }, { date: "2026-12-20", store: "LUMEGLASSES", cogs: 30 },
]
const settingsDown = (t) => (t === "store_settings" ? { code: "57014", message: "canceling statement due to statement timeout" } : null)

test("a failed Store Settings read is an error, or the last good answer; never an empty list", async () => {
  clearUsadropSwitchCache()
  const db = fakeDb({ store_settings: SETTINGS })
  db.fail = settingsDown
  await assert.rejects(loadUsadropSwitch(), /Store Settings/)
  db.fail = () => null
  assert.deepEqual(Object.keys(await loadUsadropSwitch()), ["Walsh & Farley", "Helen Downey"]) // the failure wasn't kept
  db.fail = settingsDown
  assert.equal((await loadUsadropSwitch(true))["Walsh & Farley"].order, 1133)
})

test("a column that isn't there yet still means nothing switched", async () => {
  clearUsadropSwitchCache()
  fakeDb().fail = () => ({ code: "42703", message: "column store_settings.usadrop_from_order does not exist" })
  assert.deepEqual(await loadUsadropSwitch(), {})
})

test("Store Settings unreadable: the refresh deletes and saves no costs, and says so", async () => {
  clearUsadropSwitchCache()
  const db = fakeDb({ store_settings: SETTINGS, daily_cogs: structuredClone(SAVED) })
  db.fail = settingsDown
  await assert.rejects(fetchQuotedDailyCogs("2026-11-22", "2026-12-22"), /Store Settings/)
  const errors = [], cogs = [{ date: "2026-12-21", store: "LUMEGLASSES", cogs: 12 }]
  const failed = await addUsadropCogs(cogs, "2026-11-22", "2026-12-22", errors)
  for (const s of ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]) assert.ok(failed.has(s), s)
  await saveDailyCogs(cogs, true, "2026-11-22", "2026-12-22", errors, failed)
  assert.deepEqual(db.tables.daily_cogs, SAVED)
  assert.ok(errors.length >= 2)
})

test("a ShipGoods row billed before the window doesn't overwrite that day with a part of its cost", async () => {
  clearUsadropSwitchCache()
  fakeDb({ store_settings: SETTINGS })
  const row = (bill_date, ledger_date, amount) => ({ shop_admin_id: 16918, order_id: bill_date, bill_date, ledger_date, row_type: "order_charge", amount: -amount, items: [] })
  sg.rows = [row("2026-11-21", "2026-11-22", 10), row("2026-11-22", "2026-11-22", 7)]
  assert.deepEqual(await fetchQuotedDailyCogs("2026-11-22", "2026-12-22"), [{ date: "2026-11-22", store: "LUMEGLASSES", cogs: 7 }])
})
