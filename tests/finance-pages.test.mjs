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
  whop_eur: { available: 0, pending: 0, reserve: 0, total: 0 }, whop_accounts: [], whop_uncovered: [], whop_balance: null, whop_error: null,
  paypal: { eur: { available: 0, withheld: 0, total: 0 } },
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

const hoursAgo = (h) => new Date(Date.now() - h * 3600_000).toISOString()
const check = (balance, h = 0.5) => ({ at: hoursAgo(h), paid: { balance } })
const balance = async (o) => {
  cashflow(o)
  const { SimpleBalance } = await load("src/components/cashflow/SimpleBalance.tsx")
  const page = await show("src/app/cashflow/page.tsx")
  const props = page.find((_p, t) => t === SimpleBalance)
  const view = open(SimpleBalance, props)
  const due = view.find((p) => p.title === "Open invoices: pay this week")
  return { page, props, row: props.autoDue.find((r) => r.label.startsWith("ShipGoods")), due: due.total, delayed: view.find((p) => p.title === "Open invoices: delayed").total, missing: view.find((p) => p.title === "Total balance").sub }
}

test("Cashflow: what we owe ShipGoods counts by itself, in euros at the same rate as USAdrop", async () => {
  const { row, due, missing } = await balance({ sg: check(-1441.63) })
  assert.equal(row.label, "ShipGoods: balance we owe")
  assert.equal(Math.round(row.eur * 100), 115330) // 1441.63 / 1.25
  assert.match(row.sub, /^\$1,441\.63 · read \d+ \w+ \d\d:\d\d$/)
  assert.equal(row.live, true)
  assert.equal(Math.round(due * 100), 125330) // + USAdrop $125 = €100
  assert.equal(missing, "Liquid + non-liquid − open invoices")
})

test("Cashflow: money of ours at ShipGoods is not a debt", async () => {
  const { row, due } = await balance({ sg: check(210.5) })
  assert.equal(row.eur, 0)
  assert.match(row.sub, /^nothing to pay, \$210\.50 of ours is still there · read /)
  assert.equal(due, 100)
})

test("Cashflow: a ShipGoods bill typed in by hand stays, and never counts on top of their own balance", async () => {
  const typed = [{ processor: "Invoice: Shipgoods", balance_eur: 900, as_of: TODAY }, { processor: "Delayed invoice: ship goods dec", balance_eur: 300, as_of: TODAY }, { processor: "Invoice: Agency", balance_eur: 50, as_of: TODAY }]
  const known = await balance({ sg: check(-125), typed })
  assert.deepEqual([known.due, known.delayed], [250, 0]) // USAdrop 100 + ShipGoods 100 + agency 50
  assert.deepEqual(known.props.notCounted, { "Invoice: Shipgoods": "not counted: ShipGoods' own balance is used", "Delayed invoice: ship goods dec": "not counted: ShipGoods' own balance is used" })
  assert.ok("Invoice: Shipgoods" in known.props.manual) // not deleted
  const unknown = await balance({ sg: check(null), typed })
  assert.deepEqual([unknown.due, unknown.delayed], [1050, 300]) // no balance: the typed bills count, as before
})

test("Cashflow: a ShipGoods balance that is not read or too old is named with its time, never counted as 0", async () => {
  const none = await balance({ sg: check(null) })
  assert.equal(none.row.eur, null)
  assert.match(none.missing, /^Missing: ShipGoods balance \(not read at \d+ \w+ \d\d:\d\d\) \(not in the total\)$/)
  const old = await balance({ sg: check(-1441.63, 25) })
  assert.equal(old.row.eur, null)
  assert.match(old.missing, /ShipGoods balance \(last read \d+ \w+ \d\d:\d\d\)/)
  const late = await balance({ sg: check(-125, 5) }) // some runs missed: still counted, with its time, but not called live
  assert.deepEqual([late.row.eur, late.row.live], [100, false])
  for (const sg of [Response.json({ error: "database busy" }, { status: 500 }), null]) {
    const gone = await balance({ sg })
    assert.equal(gone.row.eur, null)
    assert.match(gone.missing, /ShipGoods balance \(not read\)/)
  }
})

test("Cashflow: a reload that can't read ShipGoods keeps the balance that is on screen", async () => {
  const { page } = await balance({ sg: check(-125) })
  cashflow({ sg: Response.json({ error: "database busy" }, { status: 500 }) })
  await reload(); await page.settle()
  assert.equal(page.find((p) => p.autoDue).autoDue[1].eur, 100)
})

// ---- Profit & Loss: lost chargebacks

const local = (n) => { const d = new Date(Date.now() - n * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
const YESTERDAY = local(1) // the page opens on yesterday, for the Google stores
const PL = "src/app/profit-loss/page.tsx"
const dispute = (o) => ({ store: SA, type: "CHARGEBACK", status: "LOST", amount: 50, currency: "USD", initiated_at: day(20), finalized_on: YESTERDAY, order_id: "gid://shopify/Order/91", ...o })
const profit = (disputes, stores = [{ store: SA, source: "payments", error: null }]) => {
  tables = {
    daily_revenue: [{ date: local(10), store: SA, revenue: 100, orders: 1 }, { date: YESTERDAY, store: SA, revenue: 1250, orders: 9 }],
    daily_spend: [{ date: YESTERDAY, store: SA, spend: 300 }],
    daily_cogs: [{ date: local(10), store: SA, cogs: 10 }, { date: YESTERDAY, store: SA, cogs: 250 }],
    refunds: [{ date: YESTERDAY, store: SA, order_id: "91", amount: 12.5, status: "refunded" }],
  }
  answer = (u) => (u.pathname === "/api/disputes" ? (disputes instanceof Promise ? disputes : Response.json(Array.isArray(disputes) ? { disputes, stores } : disputes)) : u.pathname === "/api/usadrop-cogs" ? Response.json({ orders: [] }) : null)
}
const text = (page) => page.all((p, t) => t === "div").map((p) => textOf(p.children))
const line = (page, label) => text(page).find((x) => x.startsWith(label) && x.length < label.length + 20)
const heads = (page) => page.all((p, t) => t === "th").map((p) => textOf(p.children))
const big = (page) => page.all((p, t) => t === "div" && /text-\[44px\]/.test(p.className || "")).map((p) => textOf(p.children))[0]

test("Profit & Loss: a lost chargeback gets its own line under the profit, and the profit itself stays the same", async () => {
  profit([])
  const calm = await show(PL)
  assert.equal(text(calm).some((x) => /Profit after those|not read/.test(x)), false)
  assert.equal(heads(calm).includes("Lost chargebacks"), false)
  const same = big(calm)
  assert.match(same, /^€\d/)

  profit([dispute({})])
  const page = await show(PL)
  assert.equal(line(page, "Lost chargebacks"), "Lost chargebacks−€30.00") // $50 = €40, of which €10 was already refunded
  const shown = Number(line(page, "Profit after those").replace(/[^\d.]/g, ""))
  const profitCell = page.all((p, t) => t === "td" && /font-semibold/.test(p.className || "")).map((p) => textOf(p.children))[0]
  assert.equal(shown, Math.round((Number(profitCell.replace(/[^\d.]/g, "")) - 30) * 100) / 100)
  assert.equal(big(page), same)
  if (YESTERDAY >= "2027-09-01") return // the year overview runs to Aug 2027
  const h = heads(page)
  assert.equal(h.filter((x) => x === "Lost chargebacks").length, 1) // the year overview only
  assert.deepEqual(h.slice(h.indexOf("Lost chargebacks") - 1, h.indexOf("Lost chargebacks") + 3), ["Profit", "Lost chargebacks", "Profit after those", "ROAS"])
})

test("Profit & Loss: disputes that can't be read are said, not shown as 0, and a later reload puts it right", async () => {
  profit({ error: "our saved dispute decisions could not be read" })
  const page = await show(PL)
  assert.ok(text(page).includes("Lost chargebacks: not read"))
  assert.equal(line(page, "Profit after those"), undefined)
  assert.equal(heads(page).includes("Lost chargebacks"), false)
  profit([dispute({})])
  await reload(); await page.settle()
  assert.equal(line(page, "Lost chargebacks"), "Lost chargebacks−€30.00")
  asked = []
  await reload(); await page.settle()
  assert.equal(asked.includes("/api/disputes"), false) // at most every 30 minutes
})

test("Profit & Loss: refunds of those orders that can't be read = not read, never a guess", async () => {
  profit([dispute({})])
  const real = answer
  let first = true
  answer = (u) => { if (u.pathname === "/api/disputes" && first) { first = false; tables.refunds = "database busy" } return real(u) }
  const page = await show(PL)
  assert.ok(text(page).includes("Lost chargebacks: not read"))
})

test("Profit & Loss shows its own numbers while the disputes are still being read", async () => {
  let done
  profit(new Promise((r) => { done = r }))
  const page = await show(PL)
  assert.match(big(page), /^€\d/)
  assert.equal(text(page).some((x) => /Lost chargebacks: not read/.test(x)), false)
  done(Response.json({ disputes: [dispute({})], stores: [] }))
  await page.settle()
  assert.equal(line(page, "Lost chargebacks"), "Lost chargebacks−€30.00")
})

test("Profit & Loss, Daily Report and the guides say which bills are not in the profit", async () => {
  const { readFileSync } = await import("node:fs")
  const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")
  const said = "Team, apps, agency and other bills are not included: see Real Results."
  for (const [f, n] of [["app/profit-loss/page.tsx", 1], ["app/daily-report/page.tsx", 1], ["lib/page-guides.ts", 3]]) assert.equal(src(f).split(said).length - 1, n, f)
  assert.doesNotMatch(src("lib/page-guides.ts"), /after every cost/)
})
