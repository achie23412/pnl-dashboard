// Refunds, Refund Report, Cashflow and Profit & Loss, opened without a browser (owner, 2 Jan 2027: "go fix all").
// Every amount and order is made up, nothing leaves this computer. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { load, stub } from "./helpers/app.mjs"
import { open, textOf } from "./helpers/page.mjs"

stub("@/lib/live", ["useLiveReload"])
let reload
Object.assign(globalThis.__app, { useLiveReload: (fn) => { reload = fn } })
const SA = "Susan & Allen", WF = "Walsh & Farley"
const TODAY = new Date().toISOString().slice(0, 10)
const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const BACKUP = /^Could not get today's ECB exchange rates\. We use backup rates/
let kept, ecb, tables, answer, asked
globalThis.window = { location: { search: "" }, confirm: () => true, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} }
globalThis.confirm = () => true
globalThis.document = { visibilityState: "visible", getElementById: () => null, addEventListener() {}, removeEventListener() {} }
globalThis.localStorage = { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v }, removeItem: (k) => { delete kept[k] } }
globalThis.setInterval = () => 0
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url), "http://x")
  if (u.hostname === "api.frankfurter.dev") return ecb ? Response.json({ rates: { [day(40)]: ecb } }) : new Response("busy", { status: 503 })
  const own = answer(u)
  asked.push(u.pathname)
  if (own) return own
  if (u.pathname === "/api/db") {
    const q = JSON.parse(init.body), rows = tables[q.table]
    if (typeof rows === "string") return Response.json({ data: null, error: { message: rows } })
    const ok = (r) => q.filters.every(([op, c, v]) => (op === "eq" ? r[c] === v : op === "in" ? v.includes(r[c]) : op === "gte" ? r[c] >= v : r[c] <= v))
    return Response.json({ data: (rows || []).filter(ok), error: null })
  }
  return Response.json({ rows: [], byId: {}, last: { ran_at: new Date().toISOString() } })
}
beforeEach(() => { kept = {}; ecb = { USD: 1.25, GBP: 0.8, AUD: 1.6 }; tables = {}; answer = () => null; asked = [] })
const show = async (path) => { const page = open((await load(path)).default); await page.settle(); return page }
const notices = (page) => page.all((p) => p.tone === "warning" && p.children != null).map((p) => textOf(p.children))
const has = (page, text) => page.all((p) => textOf(p.children).includes(text)).length > 0

const refund = (o) => ({ store: SA, order_number: "#51042", shopify_order_id: "91", amount: 60, currency: "USD", amount_eur: 50, refund_date: day(2), created_at: `${day(2)}T10:00:00Z`, refund_type: "partial", reason: "size_too_small", reason_note: "Too small", approval_status: "not_needed", shopify_status: "refunded", threat: false, items: [], attachments: [], ...o })
const logged = (rows, byId = {}) => { answer = (u) => (u.pathname === "/api/cs-log" ? Response.json({ rows }) : u.pathname === "/api/refund-loss" ? Response.json({ byId }) : null) }
const tile = (page) => page.find((p) => p.stats).stats.find((s) => s.label === "Refunded (last 30 days)")

test("Refunds: a refund without a euro amount says so, in the list, in the total and by its reason; never €0", async () => {
  logged([refund({ id: 1 }), refund({ id: 2, order_number: "#51043", amount_eur: null })])
  const page = await show("src/app/refunds/page.tsx")
  assert.deepEqual([tile(page).value, tile(page).sub], ["€50.00", "2 refunds, 1 not known in € yet"])
  const cells = page.all((p, t) => t === "td" && textOf(p.children).startsWith("$60.00")).map((p) => textOf(p.children))
  assert.deepEqual(cells.sort(), ["$60.00not known in € yet", "$60.00€50.00"])
  page.find((p) => String(p.title || "").startsWith("Why customers got refunded")).right.props.onClick()
  assert.ok(page.all((p, t) => t === "td").map((p) => textOf(p.children)).includes("€50.001 not known in € yet"))
  assert.ok(page.all((p) => p.title && /couldn't be read when this refund was saved/.test(p.title)).length > 0)
  assert.equal(has(page, "NaN"), false)
})

test("Refunds: all euro amounts known = the page as it was", async () => {
  logged([refund({ id: 1 }), refund({ id: 2, store: WF, currency: "EUR", amount: 40, amount_eur: null })])
  const page = await show("src/app/refunds/page.tsx")
  assert.equal(tile(page).value, "€90.00") // euros need no rate
  assert.match(tile(page).sub, /^2 refunds · refund rate/)
  assert.equal(has(page, "not known in €"), false)
})

test("Refund Report says it when the amounts are on backup rates, and a reload keeps the real ones", async () => {
  ecb = null
  const page = await show("src/app/refund-report/page.tsx")
  assert.match(notices(page).join(), BACKUP)
  ecb = { USD: 1.25, GBP: 0.8, AUD: 1.6 }
  await reload(); await page.settle()
  assert.deepEqual(notices(page).filter((n) => BACKUP.test(n)), [])
  ecb = null
  await reload(); await page.settle()
  assert.deepEqual(notices(page).filter((n) => BACKUP.test(n)), []) // the last ECB rates are still on screen
})

const CASH = {
  totals: { balance_known: 1000 }, stores: [], days: [], payouts: [], processors: [], notes: [], unread_stores: [], backup_rates: false, excluded_orders: { count: 0, eur: 0 },
  whop_eur: null, whop_accounts: [], whop_uncovered: [], whop_balance: null, whop_error: null, paypal: null,
}
const cashflow = ({ cash = {}, sg, typed = [], usd = 125 } = {}) => {
  answer = (u) => ({
    "/api/cashflow": () => Response.json({ ...CASH, ...cash }),
    "/api/processor-balances": () => Response.json({ rows: [{ processor: "Bank: Test", balance_eur: 5000, as_of: TODAY }, ...typed] }),
    "/api/usadrop-invoices": () => Response.json({ open: [{ store: SA, estimate_usd: usd, unquoted: 0 }], orders: [], last_upload: null }),
    "/api/shipgoods-check": () => (sg instanceof Response ? sg.clone() : Response.json({ check: sg ?? null })),
  })[u.pathname]?.() ?? null
}

test("Cashflow on backup rates: said in one line and not kept for the next time", async () => {
  cashflow({ cash: { backup_rates: true } })
  let page = await show("src/app/cashflow/page.tsx")
  assert.equal(notices(page).filter((n) => BACKUP.test(n)).length, 1)
  assert.equal(kept["cashflow:v4"], undefined)

  cashflow()
  page = await show("src/app/cashflow/page.tsx")
  assert.deepEqual(notices(page).filter((n) => BACKUP.test(n)), [])
  assert.ok(kept["cashflow:v4"])

  ecb = null // the page's own rates (USAdrop is in dollars)
  page = await show("src/app/cashflow/page.tsx")
  assert.equal(notices(page).filter((n) => BACKUP.test(n)).length, 1)
  ecb = { USD: 1.25, GBP: 0.8, AUD: 1.6 }
  await reload(); await page.settle()
  assert.deepEqual(notices(page).filter((n) => BACKUP.test(n)), [])
})
