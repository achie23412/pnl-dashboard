// ShipGoods check on COGS Invoices (owner, 30 Dec 2026: "this should be added to the dashboard cogs", "so its standard and shown
// automatic, should link to dashboard so synced fully"). All orders and amounts here are made up
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const DAY = 86400_000, iso = (t) => new Date(t).toISOString().slice(0, 10), ago = (n) => iso(Date.now() - n * DAY)
const world = { bills: [], orders: [], pay: [], quotes: [], balance: 0, country: {}, chats: [], fail: {}, asked: [], switch: {}, quoteSheet: [] }
fake("@/lib/gmc-health", { shopifyGql: async (_s, _q, v) => ({ nodes: v.ids.map((x) => { const id = x.split("/").pop(); return { legacyResourceId: id, shippingAddress: world.country[id] ? { countryCodeV2: world.country[id] } : null } }) }) })
fake("@/lib/slack-channels", { channelName: (t) => t, channelId: async () => null })
fake("@/lib/slack-history", { readSlackChats: async ({ names }) => ({ threads: {}, unread: 0, channels: names.map((n) => ({ name: n, id: "C1", messages: n === "supplier-payments" ? world.chats : [] })) }) })
fake("@/lib/usadrop-switch", { loadUsadropSwitch: async () => world.switch, isUsadropOrderNo: () => false })
fake("@/lib/quote-sheet", { fetchShipgoodsSheet: async () => world.quoteSheet, isOverQuote: () => false, isUnderQuote: () => false })
process.env.SHIPGOODS_TOKEN = "made-up"
globalThis.fetch = async (u) => {
  const x = new URL(String(u)), q = x.searchParams, p = x.pathname.split("/shop/")[1] || x.hostname
  world.asked.push(`${p} ${q.get("date_from") || q.get("updated_since") || ""} ${q.get("date_to") || ""}`.trim())
  const bad = typeof world.fail[p] === "function" ? await world.fail[p](q) : world.fail[p] // a status, or (query) => status
  if (bad) return new Response("{}", { status: bad, headers: bad === 429 ? { "retry-after": "15" } : {} })
  const page = (l) => { const n = Number(q.get("page") || 1), per = Number(q.get("per_page") || 100); return Response.json({ code: 0, data: { list: l.slice((n - 1) * per, n * per), pagination: { total: l.length, total_pages: Math.max(1, Math.ceil(l.length / per)) } } }) }
  if (p === "analytics/payments") return page(world.pay)
  if (p === "analytics/summary") return Response.json({ code: 0, data: { balance: { amount: world.balance, currency: "USD", symbol: "$" } } })
  if (p === "orders") return page(world.orders)
  if (p === "quotations") return page(world.quotes)
  if (p === "analytics/order-cost-items") return page(world.bills.filter((r) => r.ledger_date >= q.get("date_from") && r.ledger_date <= q.get("date_to")))
  throw new Error("not in this test: " + u)
}
const R = await import("../src/lib/shipgoods-check-rules.ts")
const { runShipgoodsCheck, shipgoodsView, shipgoodsMonth, readRanges, balanceOf } = await import("../src/lib/shipgoods-check.ts")

const LUME = 16918, WF = 18253, OLD = 17022, today = "2027-03-10"
let next = 9_000_000
const item = (v, n, u, p = "p1") => ({ p, v, t: `Frame ${v}`, n, u })
const bill = (o = {}) => { const items = o.items || [item("a", 1, 6), item("b", 1, 8)], n = items.reduce((t, i) => t + (i.u > 0 ? i.n : 0), 0), disc = o.disc ?? 2 * Math.max(0, n - 1); return { id: ++next, order: String(10_000_000_000_000 + next), shop: LUME, no: "20001", day: "2027-03-01", usd: Math.round((items.reduce((t, i) => t + i.n * i.u, 0) - disc) * 100) / 100, fee: 0, price: null, info: info({ a: 1, b: 1 }, 12), ...o, items, disc } }
const info = (sent, pt, more = {}) => ({ st: "shipped", pt, cur: "USD", trk: ["T1"], sent, ...more })
const noParcel = (st = "waiting_process") => ({ st, pt: 14, cur: "USD", trk: [], sent: null })
const kinds = (v) => v.found.map((f) => `${f.kind}:${f.claim ? "claim" : "ask"}:${f.usd}`)

test("a right bill is right: everything in the parcel, the $2 off is there", () => {
  assert.deepEqual(R.judge(bill(), 0, today), { state: "ok", found: [], why: undefined })
})
test("billed for an item that isn't in the parcel: a claim only when their own order got smaller too", () => {
  const b = bill({ info: info({ a: 1 }, 6) }), v = R.judge(b, 0, today)
  assert.deepEqual(kinds(v), ["partial:claim:6"]) // billed 12, one item of 6 without a discount should be 6
  assert.match(v.found[0].text, /Billed 2 items, sent 1\. Not in the parcel \(T1\): 1 x Frame b\./)
  const rest = R.judge(bill({ info: info({ a: 1 }, 14) }), 0, today)
  assert.deepEqual([rest.state, rest.why], ["wait", "Part of the order sent so far"])
  assert.equal(R.judge(b, 6, today).state, "ok", "paid back = done")
  assert.equal(R.judge(bill({ info: info({ a: 1, c: 1 }, 6) }), 0, today).state, "ok", "swapped for another item is not missing")
})
test("an order total in euros is compared in euros", () => {
  assert.deepEqual(kinds(R.judge(bill({ shop: WF, no: "1001", info: info({ a: 1 }, 5.4, { cur: "EUR" }) }), 0, today)), ["partial:claim:6"])
  assert.equal(R.judge(bill({ shop: WF, no: "1001", info: info({ a: 1 }, 12.6, { cur: "EUR" }) }), 0, today).state, "wait")
  const cheap = { shop: WF, no: "1001", items: [item("a", 1, 6), item("b", 1, 1)] } // the whole order is 6.30 in euros, close to the 6 dollars of the first item
  assert.equal(R.judge(bill({ ...cheap, info: info({ a: 1 }, 6.3, { cur: "EUR" }) }), 0, today).state, "ok", "one dollar item with $2 off: nothing too much")
  assert.equal(R.judge(bill({ ...cheap, disc: 0, info: info({ a: 1 }, 6.3, { cur: "EUR" }) }), 0, today).found.some((f) => f.kind === "partial"), false)
})
test("no parcel: waits 30 days, then it is a claim; an open address case keeps it waiting; cancelled is asked first", () => {
  const b = bill({ day: "2027-02-20", info: noParcel() })
  assert.deepEqual([R.judge(b, 0, today).state, R.judge(b, 0, today).why], ["wait", "Not sent yet"])
  assert.equal(R.judge(b, 0, "2027-03-21").state, "wait", "29 days")
  assert.deepEqual(kinds(R.judge(b, 0, "2027-03-22")), ["unsent:claim:12"])
  assert.equal(R.judge(b, 0, "2027-03-22", true).why, "Waiting for a customer address")
  assert.equal(R.judge({ ...b, info: noParcel("address_error") }, 0, today).why, "Waiting for a customer address")
  assert.deepEqual(kinds(R.judge({ ...b, info: noParcel("cancelled") }, 0, today)), ["cancelled:ask:12"])
  assert.equal(R.judge({ ...b, info: noParcel("cancelled") }, 12, today).state, "ok")
})
test("the $2 off per extra item: a claim in our own stores, a question in an old store, and no mistake with a minus discount", () => {
  assert.deepEqual(kinds(R.judge(bill({ disc: 0 }), 0, today)), ["discount:claim:2"])
  assert.deepEqual(kinds(R.judge(bill({ disc: 0, shop: OLD, price: undefined }), 0, today)), ["discount:ask:2"])
  assert.equal(R.judge(bill({ disc: -3 }), 0, today).state, "ok")
  assert.equal(R.judge(bill({ items: [item("a", 1, 6), item("case", 1, 0)], info: info({ a: 1 }, 6) }), 0, today).state, "ok", "a free case is no extra item")
})
test("their price list: above it before the bill is a claim, lowered after the bill is a question, the same product only", () => {
  const b = bill({ items: [item("a", 2, 6, "p1")], info: info({ a: 2 }, 12) })
  const list = (day, usd, p = "p1") => (i, c) => (c === "Ireland" && i.p === p ? { usd, day } : null)
  assert.equal(R.priceCheck(b, "Ireland", list("2027-02-01", 6)), null)
  assert.deepEqual([R.priceCheck(b, "Ireland", list("2027-02-01", 5)).kind, R.priceCheck(b, "Ireland", list("2027-02-01", 5)).over], ["price", 2])
  assert.equal(R.priceCheck(b, "Ireland", list("2027-03-05", 5)).kind, "lowered")
  assert.equal(R.priceCheck(b, "Ireland", list("2027-03-01", 5)).kind, "lowered", "the same day isn't proof")
  assert.equal(R.priceCheck(b, "Ireland", list("2027-02-01", 5, "p2")), null, "the same variant number under another product")
  assert.equal(R.priceCheck(b, "France", list("2027-02-01", 5)), null)
  assert.deepEqual(kinds(R.judge({ ...b, price: { kind: "price", over: 2, text: "" } }, 0, today)), ["price:claim:2"])
  assert.equal(R.judge({ ...b, price: undefined }, 0, today).why, "Price not checked yet")
})
test("order numbers as we know them, and the store of a charge without an order", () => {
  assert.deepEqual([R.fullNumber(LUME, "20652"), R.fullNumber(LUME, "500002"), R.fullNumber(18255, "1014"), R.fullNumber(18132, "1008"), R.fullNumber(WF, "1079")], ["120652", "500002", "51014", "21008", "1079"])
  assert.equal(R.noteStore("#17236 #18557 charge for resend"), "LUMEGLASSES")
  assert.equal(R.noteStore("#1023 charge for resend"), null)
  assert.equal(R.noteStore("resend"), null)
})
test("the euros they ask for, however they write it; other messages give nothing", () => {
  const n = R.euroAsked
  assert.equal(n("Hello friend, The Current Balance is - \u20ac *1,333.60*. Can you arrange payment today?"), 1333.6)
  assert.equal(n("The Current Balance is - \u20ac 3508. Can you arrange payment today?"), 3508)
  assert.equal(n("balance 1.498,50 euro please"), 1498.5)
  assert.equal(n("payment of \u20ac1,498 today"), 1498)
  assert.equal(n("The parcel costs \u20ac12"), null)
  assert.equal(n("Balance looks good"), null)
})
test("the orders in our claim message, each with the last store named before it", () => {
  const t = "we checked all bills. 3 orders were billed too much.\nLum\u00e9: #120001 $6.00, #120002 $4.00Carter &amp; Collins: #1024 $25.41\nWalsh &amp; Farley #1079 and #1062: $1.89 each"
  assert.deepEqual(R.ordersAsked(t), ["LUMEGLASSES|120001", "LUMEGLASSES|120002", "Carter & Collins|1024", "Walsh & Farley|1079", "Walsh & Farley|1062"])
  assert.deepEqual(R.ordersAsked("Lum\u00e9 #120001 when will it ship?"), [])
})

// Rows as ShipGoods sends them
const row = (id, day, no, amount, o = {}) => ({ id, row_type: "order_charge", ledger_date: day, bill_date: day, shop_admin_id: LUME, order_id: 5_000_000_000_000 + id, order_id_in_shop: no, amount: -amount, discount: 0, items: [{ product_id: "p1", variant_id: "a", title: "Frame", variant_title: "Black", quantity: 1, unit_cost: amount }], ...o })
const back = (id, day, of, amount) => ({ ...row(id, day, of.order_id_in_shop, 0), row_type: "refund", order_id: of.order_id, shop_admin_id: of.shop_admin_id, amount, items: [] })
const parcelOf = (r) => ({ order_id: r.order_id, status: "shipped", currency: "USD", amounts: { product_total: -r.amount }, trackings: [{ tracking_number: `T${r.id}`, items: r.items.map((i) => ({ variant_id: i.variant_id, quantity: i.quantity })) }] })
const ledgerOf = (rows, paid = {}) => { const m = { ...paid }; for (const r of rows) m[r.ledger_date] = Math.round(((m[r.ledger_date] || 0) + r.amount) * 100) / 100; return m }

test("every dollar adds up: bills, resend charge, money back, payments and what is still owed", () => {
  const a = row(9100001, "2027-02-01", "20001", 10), b = row(9100002, "2027-02-02", "20002", 20), x = { ...row(9100003, "2027-02-02", null, 7.21), row_type: "admin_deduction", shop_admin_id: 0, order_id: "0", items: [], note: "#20001 charge for resend" }
  const rows = [a, b, x, back(9100004, "2027-02-03", b, 5)], ledger = ledgerOf(rows, { "2027-02-03": 25 }), s = R.emptyState(), bills = {}
  R.addRows(s, bills, rows, Object.keys(ledger), ledger); s.balance = -7.21; s.at = "2027-02-04T10:00:00Z"
  const v = R.buildView(s, [], {}, "2027-02-04")
  assert.deepEqual([v.paid.orders, v.paid.extras.usd, v.paid.back.usd, v.paid.total, v.paid.paidIn, v.paid.paidN, v.paid.owed], [{ n: 2, usd: 30 }, 7.21, 5, 32.21, 25, 1, 7.21])
  assert.deepEqual(v.warnings, [])
  assert.deepEqual(R.buildView({ ...s, balance: -9 }, [], {}, "2027-02-04").warnings, ["These bills say you owe $7.21, ShipGoods' balance says $9.00. The next run reads it again."])
  assert.deepEqual(v.ask.map((g) => [g.key, g.usd]), [["resend", 7.21]])
  assert.equal(v.ask[0].lines[0].order, "120001")
})
test("reading a day again: a late bill is added, a bill that is gone leaves, one that was right stays right", () => {
  const a = row(9200001, "2027-02-01", "20001", 10), b = row(9200002, "2027-02-01", "20002", 20), s = R.emptyState(), bills = {}
  R.addRows(s, bills, [a, b], ["2027-02-01"], ledgerOf([a, b])); delete s.open[a.id] // a was proven right
  const late = row(9200003, "2027-02-01", "20003", 5)
  R.addRows(s, bills, [a, late], ["2027-02-01"], ledgerOf([a, late]))
  assert.deepEqual(Object.keys(bills), ["9200001", "9200003"]); assert.deepEqual(Object.keys(s.open), ["9200003"])
  assert.deepEqual(s.days["2027-02-01"], { net: -15, s: { [LUME]: [2, 15, 0] } })
  R.addRows(s, bills, [{ ...a, amount: -12 }, late], ["2027-02-01"], ledgerOf([{ ...a, amount: -12 }, late]))
  assert.ok(s.open["9200001"], "a changed amount is checked again")
  R.addRows(s, bills, [{ ...a, amount: -12 }, late], ["2027-02-01"], ledgerOf([{ ...a, amount: -12 }, late]))
  assert.deepEqual(Object.keys(s.open), ["9200001", "9200003"], "what still waits keeps waiting when its day is read again")
  R.addRows(s, bills, [row(9200050, "2027-01-15", "20050", 7)], ["2027-02-05"], {})
  assert.equal(bills["9200050"], undefined, "a bill of a day we didn't ask for")
  const twin = { ...row(9200009, "2027-02-02", "20001", 10), order_id: a.order_id }
  R.addRows(s, bills, [twin], ["2027-02-02"], ledgerOf([twin]))
  assert.equal(s.open["9200009"].twice, true)
})
test("an item that stands on an order twice with one tracking number is one parcel", () => {
  const t = (n, q) => ({ tracking_number: n, items: [{ variant_id: "a", quantity: q }] })
  assert.deepEqual(R.orderInfo({ status: "shipped", currency: "USD", amounts: { product_total: 6 }, trackings: [t("T1", 1), t("T1", 1)] }).sent, { a: 1 })
  assert.deepEqual(R.orderInfo({ status: "shipped", currency: "USD", amounts: { product_total: 6 }, trackings: [t("T1", 1), t("T2", 1)] }).sent, { a: 2 })
  assert.equal(R.orderInfo({ status: "new", currency: "", amounts: null, trackings: [] }).sent, null)
})
const claimState = () => {
  const s = R.emptyState(), b = bill({ info: info({ a: 1 }, 6), day: "2027-02-01" })
  s.open[b.id] = b; s.days = { "2027-02-01": { net: -12, s: { [LUME]: [1, 12, 0] } } }; s.asked["LUMEGLASSES|120001"] = { day: "2027-02-05", url: "https://slack.test/1", said: null }
  return s
}
test("money on the balance for exactly our claim closes it and is no payment of ours; another amount stays a payment", () => {
  const s = claimState(); s.days["2027-02-08"] = { net: 6, s: {} }
  assert.equal(R.buildView(s, [], {}, today).claimUsd, 6)
  assert.equal(R.buildView(s, [], {}, today).claim[0].lines[0].note.label, "Asked, no answer yet")
  R.matchCredits(s, today)
  const v = R.buildView(s, [], {}, today)
  assert.deepEqual([v.claimUsd, v.paid.credit, v.paid.paidIn, v.paid.payments[0].kind], [0, 6, 0, "credit"])
  const other = claimState(); other.days["2027-02-08"] = { net: 100, s: {} }; R.matchCredits(other, today)
  assert.deepEqual([other.credits.length, R.buildView(other, [], {}, today).claimUsd], [0, 6])
  const early = claimState(); early.days["2027-02-03"] = { net: 6, s: {} }; R.matchCredits(early, today)
  assert.equal(early.credits.length, 0, "money from before we asked")
  const never = claimState(); never.asked = {}; never.days["2027-02-08"] = { net: 6, s: {} }; R.matchCredits(never, today)
  assert.equal(never.credits.length, 0, "we never asked")
})
test("the euro rate: their request in Slack belongs to the money that came in within 5 days, else it is not known", () => {
  const s = R.emptyState(); s.days = { "2027-02-10": { net: 104, s: {} }, "2027-02-20": { net: 50, s: {} } }; s.euro = [{ day: "2027-02-08", eur: 100 }]; s.rates = { "2027-02-10": 1.08, "2027-02-20": 1.08 }
  const v = R.buildView(s, [], {}, today)
  assert.deepEqual(v.euro, { n: 1, lost: 4, unknown: 1 })
  assert.equal(R.buildView({ ...s, days: { "2027-02-15": { net: 104, s: {} } }, rates: { "2027-02-15": 1.08 } }, [], {}, today).euro.n, 0, "7 days later")
  assert.equal(R.buildView({ ...s, days: { "2027-02-10": { net: 104, s: {} }, "2027-02-11": { net: 104, s: {} } }, rates: { "2027-02-10": 1.08, "2027-02-11": 1.08 } }, [], {}, today).euro.n, 1, "one request is one payment")
  assert.deepEqual(R.buildView({ ...s, rates: {} }, [], {}, today).euro, { n: 0, lost: 0, unknown: 2 }, "no official rate = not known")
  assert.equal(R.buildView({ ...s, euro: [{ day: "2027-02-08", eur: 60 }] }, [], {}, today).euro.n, 0, "an amount that doesn't fit")
})
test("a refunded order that is asked back in Slack stands there, not in the claim too", () => {
  const s = claimState(); s.slack = [{ store: "LUMEGLASSES", order: "120001", asked: 12, back: 0, state: "refused", label: "They said no", said: "no", url: null, askedAt: "2027-02-06T00:00:00Z", what: "" }]
  const v = R.buildView(s, [], {}, today)
  assert.deepEqual([v.claimN, v.slackUsd, v.slack[0].key], [0, 12, "slack-refused"])
})
test("Profit & Loss against the bills: the same, a day off, or the quote price", () => {
  const s = R.emptyState(); s.days = { "2027-03-01": { net: -12, s: { [LUME]: [1, 12, 0], [WF]: [1, 20, 0] } }, "2027-03-02": { net: 2, s: { [LUME]: [0, 0, 2] } } }
  const pl = [{ date: "2027-03-01", store: "LUMEGLASSES", cogs: 12 }, { date: "2027-03-02", store: "LUMEGLASSES", cogs: -2 }, { date: "2027-03-01", store: "Walsh & Farley", cogs: 22 }]
  const rows = (x) => R.plRows(x, pl, { "Walsh & Farley": { date: "2027-03-02" } }, today).map((r) => [r.store, r.pl, r.bills, r.tone, r.to])
  assert.deepEqual(rows(s), [["LUMEGLASSES", 10, 10, "green", "2027-03-09"], ["Walsh & Farley", 22, 20, "amber", "2027-03-01"]])
  assert.equal(rows({ ...s, plOk: { "2027-03-01|Walsh & Farley": 22 } })[1][3], "grey")
  assert.equal(rows({ ...s, plOk: { "2027-03-01|Walsh & Farley": 21 } })[1][3], "amber")
  s.days["2027-03-03"] = { net: -5, s: { [LUME]: [1, 5, 0] } }
  assert.deepEqual(R.plRows(s, pl, {}, today)[0].days, [{ day: "2027-03-03", pl: 0, bills: 5, diff: -5 }], "a day that is missing in the P&L")
})

// ── The whole run, against made-up ShipGoods answers ──
const reset = (rows, tables = {}) => {
  Object.assign(world, { bills: rows, orders: rows.filter((r) => r.row_type === "order_charge").map(parcelOf), pay: Object.entries(ledgerOf(rows)).map(([date, amount]) => ({ date, amount })), quotes: [], country: {}, chats: [], fail: {}, asked: [], switch: {}, quoteSheet: [] })
  world.balance = Math.round(world.pay.reduce((t, p) => t + p.amount, 0) * 100) / 100
  return fakeDb({ daily_cogs: [], sync_status: [], slack_cases: [], own_products: [], ...tables })
}
const cogs = (db, store, day) => db.tables.daily_cogs.find((r) => r.store === store && String(r.date).slice(0, 10) === day)?.cogs
const settle = (rows) => { world.bills = rows; world.pay = Object.entries(ledgerOf(rows)).map(([date, amount]) => ({ date, amount })); world.balance = Math.round(world.pay.reduce((t, p) => t + p.amount, 0) * 100) / 100; world.orders = rows.filter((r) => r.row_type === "order_charge").map(parcelOf); world.asked = [] }

test("a run reads everything once, the next one only what moved; a bill that came in late is found and put in the P&L", async () => {
  const d = ago(50), a = row(9300001, d, "20001", 10), b = row(9300002, ago(4), "20002", 20)
  const db = reset([a, b], { daily_cogs: [{ id: 1, date: d, store: "LUMEGLASSES", cogs: 10 }, { id: 2, date: ago(4), store: "LUMEGLASSES", cogs: 1 }] })
  const first = await runShipgoodsCheck()
  assert.deepEqual([first.errors, first.todo, first.pl_fixed], [[], 0, []])
  assert.equal(cogs(db, "LUMEGLASSES", ago(4)), 1, "the last 30 days belong to the hourly refresh")
  world.asked = []
  await runShipgoodsCheck()
  assert.deepEqual(world.asked.filter((x) => x.startsWith("analytics/order-cost-items")), [])
  const late = row(9300003, d, "20003", 5)
  settle([a, b, late])
  const r = await runShipgoodsCheck()
  assert.deepEqual(r.pl_fixed, [`LUMEGLASSES ${d}: 10.00 to 15.00`]); assert.equal(cogs(db, "LUMEGLASSES", d), 15)
  const monday = iso(Date.parse(d) - ((new Date(Date.parse(d)).getUTCDay() + 6) % 7) * DAY)
  assert.equal(db.tables.sync_status.find((x) => x.key === `sg-cost-week:${monday}`).result.items.length, 2, "the saved week is right again for every page")
  assert.deepEqual((await shipgoodsMonth(d.slice(0, 7))).filter((o) => o.day === d).map((o) => o.order), ["120003", "120001"])
  const v = await shipgoodsView()
  assert.equal(v.paid.orders.n, 3); assert.equal(v.complete, true)
})
test("a Google store: only a missing bill is added to an old day, a quote that changed later changes nothing", async () => {
  const d = ago(50), a = { ...row(9400001, d, "1001", 20), shop_admin_id: WF }, b = { ...row(9400002, d, "1002", 30), shop_admin_id: WF }
  const db = reset([a, b], { daily_cogs: [{ id: 1, date: d, store: "Walsh & Farley", cogs: 57 }] })
  world.switch = { "Walsh & Farley": { date: ago(10) } }
  assert.deepEqual((await runShipgoodsCheck()).pl_fixed, []); assert.equal(cogs(db, "Walsh & Farley", d), 57)
  const two = reset([a, b], { daily_cogs: [{ id: 1, date: d, store: "Walsh & Farley", cogs: 20 }] })
  world.switch = { "Walsh & Farley": { date: ago(10) } }
  assert.deepEqual((await runShipgoodsCheck()).pl_fixed, [`Walsh & Farley ${d}: 20.00 to 50.00`]); assert.equal(cogs(two, "Walsh & Farley", d), 50)
  const after = reset([a, b], { daily_cogs: [{ id: 1, date: d, store: "Walsh & Farley", cogs: 20 }, { id: 2, date: ago(60), store: "Walsh & Farley", cogs: 0 }] })
  world.switch = { "Walsh & Farley": { date: ago(55) } }
  assert.deepEqual((await runShipgoodsCheck()).pl_fixed, []); assert.equal(cogs(after, "Walsh & Farley", d), 20, "after USAdrop took over it isn't touched")
})
test("a resend charge without a shop counts for the store of its order numbers in the P&L", async () => {
  const d = ago(50), a = row(9500001, d, "20001", 10), x = { ...row(9500002, d, null, 6.4), row_type: "admin_deduction", shop_admin_id: 0, order_id: "0", items: [], note: "#20001 charge for resend" }
  const db = reset([a, x], { daily_cogs: [{ id: 1, date: d, store: "LUMEGLASSES", cogs: 10 }] })
  await runShipgoodsCheck(); assert.equal(cogs(db, "LUMEGLASSES", d), 16.4)
})
test("ShipGoods doesn't answer: the saved check stays; only the orders fail: the rest goes on and the page says so", async () => {
  const a = row(9600001, ago(5), "20001", 10), db = reset([a])
  await runShipgoodsCheck()
  const saved = structuredClone(db.tables.sync_status.find((x) => x.key === "shipgoods-check").result)
  world.fail = { "analytics/payments": 500 }
  await assert.rejects(runShipgoodsCheck(), /payments: 500/)
  assert.deepEqual(db.tables.sync_status.find((x) => x.key === "shipgoods-check").result, saved)
  settle([a, row(9600002, ago(3), "20002", 20)]); world.fail = { orders: 500 }
  const r = await runShipgoodsCheck(); assert.match(r.errors[0], /orders couldn't be read/)
  const v = await shipgoodsView(); assert.equal(v.paid.orders.n, 2); assert.match(v.warnings.join(), /orders couldn't be read/); assert.equal(v.claimN, 0); assert.equal(v.wait.n, 1)
  world.fail = {}; await runShipgoodsCheck(); assert.deepEqual((await shipgoodsView()).warnings, [])
})
test("bills that couldn't be read are named, and the P&L isn't touched until all of them are in", async () => {
  const d = ago(50), a = row(9650001, d, "20001", 10), db = reset([a], { daily_cogs: [{ id: 1, date: d, store: "LUMEGLASSES", cogs: 3 }] })
  world.fail = { "analytics/order-cost-items": 500 }
  const r = await runShipgoodsCheck({ retryWaitMs: 1 }); assert.equal(r.todo, 1); assert.deepEqual(r.pl_fixed, []); assert.equal(cogs(db, "LUMEGLASSES", d), 3)
  assert.equal(r.errors.length, 1, "named once, not once per try"); assert.match(r.errors[0], /^The bills of .* couldn't be read/)
  assert.equal(world.asked.filter((x) => x.startsWith("analytics/order-cost-items")).length, 2, "read once more, not more often")
  const v = await shipgoodsView(); assert.equal(v.complete, false); assert.match(v.warnings[0], /^Still reading: the bills of 1 day aren't in yet/)
})

// ── Weeks that fail (31 Dec 2026) ──
const weeksOf = (n) => Array.from({ length: n }, (_, i) => row(9650100 + i, ago(20 + 7 * i), `2${i + 100}`, 10))
const state = (db) => db.tables.sync_status.find((x) => x.key === "shipgoods-check")?.result
test("a week that fails once is read again in the same run: no error, and the P&L is put right at once", async () => {
  const rows = weeksOf(4), d = ago(41), db = reset(rows, { daily_cogs: rows.map((r, i) => ({ id: i + 1, date: r.ledger_date, store: "LUMEGLASSES", cogs: r.ledger_date === d ? 3 : 10 })) })
  const seen = new Set(); let now = 0, most = 0
  world.fail = { "analytics/order-cost-items": async (q) => {
    const a = q.get("date_from"), again = seen.has(a); seen.add(a)
    if (again) { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 3)); now--; return 0 }
    return 500
  } }
  const r = await runShipgoodsCheck({ retryWaitMs: 1 })
  assert.deepEqual([r.errors, r.todo, r.read_days], [[], 0, 4]); assert.deepEqual(r.pl_fixed, [`LUMEGLASSES ${d}: 3.00 to 10.00`]); assert.equal(cogs(db, "LUMEGLASSES", d), 10)
  assert.equal(most, 1, "one week at a time")
})
test("no time for the pause: nothing is read again and the week is named", async () => {
  reset(weeksOf(1)); world.fail = { "analytics/order-cost-items": 500 }
  const t0 = Date.now(), r = await runShipgoodsCheck({ budgetMs: 150_000 })
  assert.ok(Date.now() - t0 < 10_000, "it didn't wait"); assert.equal(r.errors.length, 1); assert.equal(world.asked.filter((x) => x.startsWith("analytics/order-cost-items")).length, 1)
})
test("a run that is stopped after the bills keeps them; the check and its bills are saved in one write", async () => {
  const rows = weeksOf(3), db = reset(rows), bad = iso(Date.parse(rows[1].ledger_date)); let then = null
  world.fail = { "analytics/order-cost-items": (q) => (q.get("date_from") <= bad && q.get("date_to") >= bad ? 500 : 0), orders: () => { then ??= structuredClone(db.tables.sync_status); return 0 } }
  await runShipgoodsCheck({ retryWaitMs: 1 })
  const at = (k) => then.find((x) => x.key === k)?.result // what the database held when the orders were asked
  assert.deepEqual([Object.keys(at("shipgoods-check").days).length, at("shipgoods-check").todo, Object.keys(at("shipgoods-check-bills")).length], [2, 1, 2])
  for (const l of db.log.filter((l) => l.table === "sync_status" && JSON.stringify(l.values).includes("shipgoods-check-bills"))) assert.deepEqual(l.values.map((v) => v.key), ["shipgoods-check-bills", "shipgoods-check"])
})
test("the save halfway fails: no error, the save at the end counts", async () => {
  const db = reset(weeksOf(1)); let n = 0
  db.fail = (t, a) => (t === "sync_status" && a === "upsert" && world.asked.every((x) => !x.startsWith("orders")) && ++n > 1 ? "busy" : null)
  const r = await runShipgoodsCheck(); assert.ok(n > 1, "a save failed"); assert.deepEqual(r.errors, []); assert.equal(state(db).todo, 0)
})
for (const [name, how] of [["ShipGoods answers 429 all the time", () => 429], ["a week never gets an answer", () => new Promise(() => {})], ["every second answer is a 429", ((n) => () => (++n % 2 ? 429 : 0))(0)]])
  test(`the run stays inside its 270 seconds: ${name}`, async (t) => {
    const db = reset(weeksOf(8)), at = []; world.fail = { "analytics/order-cost-items": (q) => { at.push(Date.now()); return how(q) } }
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() })
    const t0 = Date.now(); let done = null
    runShipgoodsCheck().then((r) => { done = r }, (e) => { done = e })
    while (!done && Date.now() - t0 < 400_000) { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); if (!done) t.mock.timers.tick(1000) }
    assert.ok(done?.at, String(done)); assert.ok(Date.now() - t0 <= 270_000, `${(Date.now() - t0) / 1000} s`)
    assert.equal(state(db).todo, done.todo)
    if (!name.includes("all the time")) return
    assert.ok(done.errors.length === 8 && done.errors.every((e) => /429/.test(e)), "a week is only tried again when there is time for its answer")
    assert.ok(Math.max(...at.slice(1).map((x, i) => x - at[i])) >= 45_000, "one pause of 45 s before the second try")
    assert.ok(at.length > 16, "some weeks were tried again")
  })
test("a new bill above their price list becomes a claim, with the claim message from Slack next to it", async () => {
  const a = row(9700001, ago(5), "20001", 10), db = reset([a])
  world.country = { [a.order_id]: "IE" }; world.quotes = [{ shop_admin_id: LUME, product_id: "p1", variant_id: "a", country: "Ireland", price_usd: 8, updated_at: `${ago(20)}T00:00:00Z` }]
  world.chats = [{ ts: "1.1", at: `${ago(1)}T10:00:00Z`, side: "team", text: "Billed too much. Lum\u00e9: #120001 $2.00", files: [], replies: [{ side: "supplier", text: "ok we check", at: `${ago(1)}T11:00:00Z` }] }]
  assert.deepEqual((await runShipgoodsCheck()).errors, [])
  const v = await shipgoodsView(); assert.deepEqual([v.claimN, v.claimUsd, v.claim[0].lines[0].note.label, v.claim[0].lines[0].note.said], [1, 2, "They answered", "ok we check"])
  assert.ok(db.log.every((l) => l.table !== "slack_cases"), "it changes nothing in the Slack cases")
})
test("which days are read: whole weeks when a week is finished, else only the days that moved", () => {
  const now = Date.parse("2027-03-10T12:00:00Z")
  assert.deepEqual(readRanges(["2027-02-03", "2027-02-05", "2027-03-08", "2027-03-10"], now), [["2027-02-01", "2027-02-07"], ["2027-03-08", "2027-03-10"]])
  assert.deepEqual([balanceOf({ balance: { amount: -636.41 } }), balanceOf({ balance: 5 }), balanceOf(null), balanceOf({})], [-636.41, 5, null, null])
})
