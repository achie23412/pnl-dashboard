// Supplier Chats: lower prices are one line under the customer orders, and the number on "Overdue at supplier" is the
// number the To-do list shows (owner, 2 Jan 2027: "go fix all"). The real panel and the real to-do route on the same
// made-up cases; the database and the other pages are fake, nothing is posted.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"
import { mount } from "./helpers/ui.mjs"

stub("@/components/ui", ["Button", "Badge"])
stub("@/components/PillSelect", ["PillSelect"])
stub("@/components/motion", ["SlidingTabs", "PickLine", "UndoToast", "Chevron", "Fold"])
stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/slack-channels", ["checkChannels", "channelId"])
// loadLeft and freshOverview are only in the branch feat/slack-and-insights, so this test also runs after that merge
stub("@/lib/slack-asks", ["loadAsks", "loadLeft"])
stub("@/lib/ask-list", ["freshOverview"])
stub("@/lib/cost-week", ["loadCostWeek"])
stub("@/lib/refund-cancel", ["refundsToCancel"])
// The route's "wait at most … s" timers would keep the test open after its answer
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => { const t = later(f, ms, ...a); if (ms > 5000) t.unref(); return t }

const KINDS = ["not_shipped", "order_quote", "stuck", "address", "change", "qc", "bad_item", "sizing", "quote", "credits", "stock"]
const CC = "Carter & Collins"
let cases, paused, tabs, pick
const make = (kind, o = {}) => ({ id: cases.length + 1, kind, key: `k${cases.length}`, supplier: "usadrop", store: CC, order_number: null, title: `${kind} ${cases.length + 1}`, fields: [], status: "waiting_supplier", channel: null, ts: "1.1", opened_at: "2026-12-10T10:00:00Z", supplier_replied_at: null, reminders: 1, overdue: false, needs_look: false, closed_at: null, data: {}, history: [], ...o })
const add = (kind, o) => { const c = make(kind, o); cases.push(c); return c }
beforeEach(() => {
  cases = []
  paused = false
  Object.assign(app, {
    Button: ({ children, ...p }) => ({ type: "button", props: { ...p, children } }), Badge: (p) => ({ type: "b", props: p }), PillSelect: () => null, PickLine: () => null, UndoToast: () => null,
    Chevron: () => null, Fold: ({ open, children }) => (open ? children : null),
    SlidingTabs: (p) => { tabs = Object.fromEntries(p.tabs.map((t) => [t.value, t.count])); pick = p.onChange; return null },
    getServiceClient: () => { const db = fakeDb({ slack_cases: cases }); return { from: (t) => { const q = db.from(t); q.or = () => q; q.like = () => q; return q } } },
    checkChannels: async () => null, loadAsks: async () => [], loadLeft: async () => null, freshOverview: async () => null, loadCostWeek: async () => ({}), refundsToCancel: async () => ({ orders: [], unread: [] }),
  })
})
async function page(tab) {
  globalThis.setInterval = () => 0
  globalThis.fetch = async () => Response.json({ role: "owner", paused, open: structuredClone(cases), closed: [], scorecard: [], holidays: [], labels: {} })
  const ui = mount((await load("src/components/SupplierCasesPanel.tsx")).default)
  await ui.settle()
  if (tab) { pick(tab); await ui.settle() }
  // The line itself is a button: its words are in a span inside it
  return Object.assign(ui, { rows: () => ui.all((e) => /^px-6 py-3\.5/.test(String(e.props.className || ""))).map((e) => e.text.match(/^\w+ \d+/)?.[0]), line: () => ui.all((e) => e.type === "button" && /lower price/.test(e.text))[0] })
}
const todos = async () => {
  globalThis.fetch = async () => new Response("", { status: 500 })
  const { GET } = await load("src/app/api/todos/issues/route.ts")
  return (await (await GET(new Request("https://dash.test/api/todos/issues?fresh=1"))).json()).auto.filter((t) => t.source === "Supplier chats: overdue")
}

test("the live sizes of 2 January: 66 overdue = 17 cases and one line with 49 lower prices", async () => {
  for (let i = 0; i < 40; i++) add("cost", { overdue: true })
  for (let i = 0; i < 9; i++) add("price", { overdue: true })
  for (let i = 0; i < 10; i++) add("change", { overdue: true })
  for (let i = 0; i < 4; i++) add("credits", { overdue: true, needs_look: i > 0 })
  for (let i = 0; i < 2; i++) add("order_quote", { overdue: true })
  add("stock", { overdue: true })
  const ui = await page("overdue")
  assert.deepEqual([tabs.overdue, ui.rows().length], [17, 17])
  assert.ok(ui.rows().every((r) => !/^(cost|price)/.test(r)))
  assert.equal(ui.line().text, "49 lower prices · the best sellers go on Monday's list")
  assert.equal((await todos()).length, 17)
})

test("a click opens them, with their own buttons, and they come after the orders", async () => {
  add("cost", { overdue: true })
  add("change", { overdue: true })
  const ui = await page("overdue")
  assert.deepEqual(ui.rows(), ["change 2"])
  ui.line().props.onClick()
  await ui.settle()
  assert.deepEqual(ui.rows(), ["change 2", "cost 1"])
  assert.ok(ui.all((e) => e.type === "button" && e.text === "Keep").length)
})

test("every kind that can be overdue is on the tab and on the To-do list, the same number", async () => {
  for (const k of KINDS) add(k, { overdue: true })
  await page()
  assert.equal(tabs.overdue, KINDS.length)
  assert.equal((await todos()).length, KINDS.length)
  const { KIND } = await load("src/lib/slack-cases.ts")
  assert.deepEqual(Object.keys(KIND).filter((k) => KIND[k].overdueAfterHours).sort(), [...KINDS].sort()) // a new kind has to be in this test too
})

test("their answer is being checked: not overdue on the to-do list, so not on the tab either, but still to be found", async () => {
  add("change", { overdue: true, status: "checking" })
  await page()
  assert.deepEqual([tabs.overdue, tabs.supplier, (await todos()).length], [0, 1, 0])
})

test("Waiting has its own line; an answer that needs us stays in Needs us, as a normal case", async () => {
  add("price")
  add("question")
  add("cost", { status: "waiting_keano" })
  add("price", { needs_look: true })
  const ui = await page("supplier")
  assert.deepEqual([tabs.us, tabs.overdue, tabs.supplier], [2, 0, 1])
  assert.deepEqual([ui.rows(), ui.line().text.slice(0, 13)], [["question 2"], "1 lower price"])
  const us = await page("us")
  assert.deepEqual([us.rows(), us.line()], [["cost 3", "price 4"], undefined])
})

test("no case is on no tab: what isn't in a tab's number is in its lower prices line", async () => {
  for (const kind of ["change", "price", "cost", "stock"]) for (const status of ["waiting_supplier", "waiting_cs", "waiting_keano", "waiting_customer", "checking"]) for (const overdue of [true, false]) for (const needs_look of [true, false]) add(kind, { status, overdue, needs_look })
  const seen = new Set()
  for (const t of ["us", "overdue", "supplier"]) {
    const ui = await page(t)
    if (ui.line()) { ui.line().props.onClick(); await ui.settle() }
    ui.rows().forEach((r) => seen.add(r))
  }
  assert.equal(seen.size, cases.length)
})

test("only lower prices on the tab: the line, not 'Nothing here'; Slack paused: no list on Monday is promised", async () => {
  add("cost", { overdue: true })
  paused = true
  const ui = await page("overdue")
  assert.equal(tabs.overdue, 0)
  assert.doesNotMatch(ui.text(), /Nothing here/)
  assert.equal(ui.line().text, "1 lower price · the weekly list waits until Slack posting is on")
  cases = []
  assert.match((await page("overdue")).text(), /Nothing here/)
})
