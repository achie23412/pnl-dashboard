// The Refunds page: net loss = the refund + the COG that still needs to be recovered (owner, 24 Dec 2026). Real files; the
// database, the exchange rate and Shopify are fake. $1.25 = €1, so $25 = €20. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const SA = "Susan & Allen", L = "LUMEGLASSES"
const today = new Date().toISOString().slice(0, 10)
fake("@/lib/gmc-health", { shopifyGql: async () => ({ nodes: [] }), shopify: async () => ({ orders: [] }) })
fake("@/lib/seventeen-track", { carrierTracks: async () => ({ tracks: new Map(), errors: [], registered: 0 }), has17track: () => true })
const fx = async () => ({ USD: 1.25, GBP: 1, AUD: 1 })
fake("@/lib/currency", { STORE_CURRENCY: {}, COGS_CURRENCY: "USD", AD_SPEND_CURRENCY: {}, fetchLatestEurRates: fx, fetchLatestEurRatesStrict: fx, fetchEurRates: fx, rateUsed: () => 1, toEur: (n) => n })
const ud = []
fake("@/lib/usadrop-cogs", { usadropOnlyOrders: async () => ({ orders: ud }), usadropOrderCosts: async () => null, fetchUsadropQuotes: async () => null, usadropQuoteForHandle: async () => null })
const { refundLosses } = await import("../src/lib/refund-loss.ts")

const log = (id, x = {}) => ({ id, store: L, refund_date: today, order_number: `#${id}`, shopify_order_id: String(id), refund_type: "full", reason: "x", amount: 40, amount_eur: 40, currency: "EUR", approval_status: "approved", items: [], ...x })
const bill = (id, amount) => ({ id: `${id}${amount}`, order_id: String(id), amount, items: [{ title: "Test Coat", quantity: 1, product_cost: Math.abs(amount) }], store_name: "x", bill_date: today })
const state = (id, s, x = {}) => [`${L}|${id}`, { sig: "", order: `#${id}`, s, at: "", ...x }]

test("what is counted, and what the page says about it", async () => {
  ud.push({ store: SA, order: "#51124", shopify_id: "9", cogs_usd: 50, unquoted: 0, items: [{ product_id: "1", title: "Sneakers", qty: 1, cost_usd: 50 }] })
  fakeDb({
    cs_refunds: [log(1), log(2), log(3), log(4, { refund_type: "partial" }), log(5, { refund_type: "partial" }), log(6), log(7), log(8), log(9, { store: SA, order_number: "#51124" })],
    shipgoods_orders: [1, 2, 3, 4, 5, 6, 7].map((i) => bill(i, -25)),
    slack_cases: [
      { id: 50, kind: "change", store: SA, order_number: "51124", status: "waiting_supplier", closed_at: null, opened_at: "2026-12-24T19:32:00Z", fields: [{ k: "Supplier confirmed", v: "-" }], data: { cog: true } },
      { id: 60, kind: "credits", key: "shipgoods|2026-W52", closed_at: null, data: { items: [{ key: `cancel:${L}:1`, order: `${L}|1` }, { key: `cogpart:${L}:4:1`, order: `${L}|4` }] } },
    ],
    sync_status: [{ key: "refund-cog", result: { orders: Object.fromEntries([
      state(1, "claim", { full: true, billed: 25, back: 0, left: 25 }), state(2, "back", { full: true, billed: 25, back: 25, left: 0 }), state(3, "kept"), state(4, "claim", { full: false, billed: 25, back: 0, left: 10 }),
      state(6, "claim", { full: true, billed: 12.5, back: 0, left: 12.5 }), state(8, "claim", { full: true, billed: 5, back: 0, left: 5 }),
    ]) } }],
  })
  const r = await refundLosses()
  const row = (i) => [r[i].cog_left_eur, r[i].net_loss_eur, r[i].cog_text]
  assert.deepEqual(row(1), [20, 60, "asked in Slack, Supplier credits week 52"])
  assert.deepEqual(row(2), [0, 40, "COG paid back ($25.00)"]) // our saved copy doesn't have it yet
  assert.equal(r[2].recovered_usd, 25)
  assert.deepEqual(row(3), [0, 40, "the customer keeps the item, no COG to recover"]) // "full" in the log, Shopify says money only
  assert.deepEqual(row(4), [8, 48, "asked in Slack, Supplier credits week 52"]) // only the refunded product
  assert.deepEqual(row(5), [0, 40, "only part of the money back, no COG to recover"])
  assert.equal(r[6].cog_left_eur, 10) // their bill as it is now, not our saved copy
  assert.deepEqual(row(7), [20, 60, "asked in Slack by itself at the next check"])
  assert.equal(r[8].cog_left_eur, 4) // only on their live bill
  assert.deepEqual(row(9), [40, 80, "asked in Slack on 24 Dec, no answer yet"])
})
