// Backup exchange rates are said on the page and never saved (owner, 2 Jan 2027: "go fix all"). A refund logged or imported
// while the ECB rates can't be read keeps its euro amount open, and the next refund import fills it in. Real files, fake
// Shopify, rates and database; every order is made up. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake, fakeDb } from "./fake-app.mjs"

const SA = "Susan & Allen", WF = "Walsh & Farley"
const DAY = "2026-12-30", OLD = "2026-12-01"
let rates, order, shop, asked, db, role
fake("@/lib/auth-role", { getRole: async () => role })
fake("@/lib/case-run", { casesNow: async () => null })
fake("@/lib/store-credit", { makeCode: async () => null, setCode: async () => null })
fake("@/lib/refund-link", { findOrder: async () => order })
fake("@/lib/whop", { whopAccounts: () => [] })
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "test" })
globalThis.fetch = async (u, init) => {
  if (String(u).includes("frankfurter")) { asked.push(String(u)); return rates ? Response.json({ rates }) : new Response("busy", { status: 503 }) }
  const q = JSON.parse(init?.body || "{}").query || ""
  if (/disputes/.test(q)) return Response.json({ data: { order: { disputes: [] } } })
  const nodes = shop[new URL(String(u)).hostname] || []
  return Response.json({ data: { shop: { ianaTimezone: "UTC" }, orders: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } })
}
const { eurToSave, FALLBACK_RATES, BACKUP_RATES_TEXT } = await import("../src/lib/currency.ts")
const { importShopifyRefunds, fillOpenEuros } = await import("../src/lib/refund-import.ts")
const { refundEur } = await import("../src/lib/cs-log.ts")
const { SHOPIFY_STORES } = await import("../src/lib/constants.ts")
const route = await import("../src/app/api/cs-log/route.ts")

const REAL = { [OLD]: { USD: 1.25, GBP: 0.8, AUD: 1.6 }, [DAY]: { USD: 1.2, GBP: 0.85, AUD: 1.7 } }
beforeEach(() => {
  rates = null; shop = {}; asked = []; role = "cs"
  order = { id: "9", name: "#51042", total: 120, currency: "USD", email: "test@example.test", items: [{ title: "Coat", qty: 1, price: 120 }] }
  db = fakeDb({ cs_refunds: [], cs_store_credits: [], cs_refund_history: [] })
  db.defaults = { cs_refunds: () => ({ id: db.tables.cs_refunds.length + 1 }) }
})
const rows = () => db.tables.cs_refunds
const send = async (method, q, b) => {
  const r = await route[method](new Request(`http://x/api/cs-log?kind=refund${q}`, { method, body: JSON.stringify(b) }))
  return { status: r.status, ...(await r.json()) }
}
const log = (o = {}) => send("POST", "", { store: SA, order_number: "51042", refund_date: DAY, refund_type: "partial", reason: "size_too_small", reason_note: "Coat M is too small at the chest, photo in the ticket", amount: "60", currency: "USD", items: [], ...o })
const saved = (o = {}) => { db.tables.cs_refunds = [{ id: 5, store: SA, order_number: "#51042", shopify_order_id: "9", refund_date: DAY, amount: 60, currency: "USD", amount_eur: 50, order_total: 120, refund_type: "partial", reason: "size_too_small", reason_note: "Too small at the chest", approval_status: "not_needed", threat: false, ...o }] }
const edit = async (b) => {
  const r = await send("PATCH", "&id=5", { action: "edit", by: "Test", ...b })
  assert.equal(r.status, 200, r.error)
  return rows()[0]
}

test("a saved euro amount: the real rate of the day, else not known; euros need no rate; an unknown currency is never euros", () => {
  const ecb = { dates: [OLD, DAY], byDate: REAL, fallback: false }
  assert.equal(eurToSave(60, "USD", DAY, ecb), 50)
  assert.equal(eurToSave(60, "USD", "2027-01-02", ecb), 50) // weekend or holiday: the last rate before it
  assert.equal(eurToSave(60, "USD", DAY, FALLBACK_RATES), null)
  assert.equal(eurToSave(60, "EUR", DAY, FALLBACK_RATES), 60)
  assert.equal(eurToSave(60, "AUD", DAY, { ...ecb, byDate: { ...REAL, [DAY]: { USD: 1.2, GBP: 0.85 } } }), null) // that day has no AUD rate
  assert.equal(eurToSave(60, "CHF", DAY, ecb), null)
})

test("no rate when a refund is logged: it is saved as always, only the euro amount stays open", async () => {
  const r = await log()
  assert.equal(r.status, 200)
  assert.equal(rows()[0].amount, 60)
  assert.equal(rows()[0].currency, "USD")
  assert.equal(rows()[0].amount_eur, null)
  assert.equal(rows()[0].approval_status, "not_needed")
  rates = REAL
  assert.equal((await log({ extra_refund: true })).row.amount_eur, 50)
})

test("no rate: a threat is still flagged, and a higher amount after approval still asks again", async () => {
  await log({ threat: true })
  assert.equal(rows()[0].approval_status, "flagged")
  saved({ approval_status: "approved", threat: true })
  assert.equal((await edit({ amount: 70, threat: true })).approval_status, "flagged")
})

test("an edit without a rate never keeps the euro amount of the old refund amount", async () => {
  saved()
  const r = await edit({ amount: 30 })
  assert.equal(r.amount, 30)
  assert.equal(r.amount_eur, null)
  saved()
  assert.equal((await edit({ percentage: 40 })).amount_eur, 50) // the amount didn't change, so neither did the euros
  rates = REAL; saved()
  assert.equal((await edit({ amount: 30 })).amount_eur, 25)
})

const refund = (id, amount, day) => ({ legacyResourceId: id, createdAt: `${day}T12:00:00Z`, note: "goodwill", totalRefundedSet: { shopMoney: { amount: String(amount) } }, refundLineItems: { nodes: [] } })
const shopOrder = (id, currency, refunds) => ({ legacyResourceId: id, name: `#${id}`, email: null, test: false, cancelledAt: null, displayFulfillmentStatus: "FULFILLED", totalPriceSet: { shopMoney: { amount: "120", currencyCode: currency } }, refunds })
const recent = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10)

test("the import without a rate takes the refunds in, and the next import fills in only the euro amount", async () => {
  shop = { [SHOPIFY_STORES[SA].domain]: [shopOrder("7001", "USD", [refund("1", 60, recent)])], [SHOPIFY_STORES[WF].domain]: [shopOrder("7002", "EUR", [refund("2", 40, recent)])] }
  const first = await importShopifyRefunds()
  assert.deepEqual([first.imported, first.euros_filled, first.failed], [2, 0, []])
  const of = (store) => rows().find((r) => r.store === store)
  assert.equal(of(SA).amount_eur, null)
  assert.equal(of(WF).amount_eur, 40) // euros need no rate
  const before = structuredClone(of(SA))
  rates = { [recent]: { USD: 1.2, GBP: 0.85, AUD: 1.7 } }
  const next = await importShopifyRefunds()
  assert.deepEqual([next.imported, next.euros_filled, next.failed], [0, 1, []])
  assert.deepEqual(of(SA), { ...before, amount_eur: 50 })
  assert.equal((await importShopifyRefunds()).euros_filled, 0)
})

test("filling in: each refund at the rate of its own day, a known amount is never touched", async () => {
  db.tables.cs_refunds = [
    { id: 1, amount: 50, currency: "USD", refund_date: OLD, amount_eur: null },
    { id: 2, amount: 60, currency: "USD", refund_date: DAY, amount_eur: null },
    { id: 3, amount: 60, currency: "USD", refund_date: DAY, amount_eur: 54.05 },
  ]
  assert.equal(await fillOpenEuros(), 0) // still no rate: still open
  assert.equal(rows()[0].amount_eur, null)
  rates = REAL
  assert.equal(await fillOpenEuros(), 2)
  assert.deepEqual(rows().map((r) => r.amount_eur), [40, 50, 54.05])
  rows().push({ id: 4, amount: 60, currency: "CHF", refund_date: DAY, amount_eur: null }) // no rate for it here: stays open
  asked = []
  assert.equal(await fillOpenEuros(), 0)
  assert.deepEqual(asked, []) // nothing to fill in: the rates aren't asked
  rows().push({ id: 5, amount: 60, currency: "USD", refund_date: "2025-01-02", amount_eur: null }, { id: 6, amount: 60, currency: "USD", refund_date: DAY, amount_eur: null })
  assert.equal(await fillOpenEuros(), 1)
  assert.match(asked[0], /2026-12-23\.\.2026-12-30/) // the old one waits for the next run, with its own rates
  assert.equal(rows().find((r) => r.id === 5).amount_eur, null)
})

test("open amounts that can't be read or saved are named, and the import itself goes on", async () => {
  rates = REAL
  shop = { [SHOPIFY_STORES[SA].domain]: [shopOrder("7001", "USD", [refund("1", 60, recent)])] }
  saved({ amount_eur: null, shopify_order_id: "1", order_number: "#1" })
  db.fail = (_t, action) => (action === "update" ? "database busy" : null)
  const r = await importShopifyRefunds()
  assert.deepEqual([r.imported, r.euros_filled, r.failed], [1, 0, ["open euro amounts: database busy"]])
})

test("an open amount is never €0", () => {
  assert.equal(refundEur({ amount: 60, currency: "USD", amount_eur: null }), null)
  assert.equal(refundEur({ amount: 60, currency: "USD", amount_eur: 50 }), 50)
  assert.equal(refundEur({ amount: 60, currency: "EUR", amount_eur: null }), 60)
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")
  assert.doesNotMatch(src("app/refunds/page.tsx"), /Number\(r\.amount_eur\) \|\| 0/)
  for (const f of ["app/refunds/page.tsx", "components/RefundDetail.tsx"]) assert.match(src(f), /amount_eur == null \? [`(]*(\$\{)?[ (]*\$?\{?EUR_OPEN/, f)
})

test("backup rates are said with the same words on Profit & Loss, Cashflow, Refund Report and the Refunds table", () => {
  assert.match(BACKUP_RATES_TEXT, /^Could not get today's ECB exchange rates\. We use backup rates \(€1 = \$1\.11 \/ £0\.835 \/ A\$1\.70\)/)
  for (const f of ["app/profit-loss/page.tsx", "app/cashflow/page.tsx", "app/refund-report/page.tsx", "components/RefundStoreTable.tsx"])
    assert.match(readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8"), /<Notice tone="warning">\{BACKUP_RATES_TEXT\}<\/Notice>/, f)
})
