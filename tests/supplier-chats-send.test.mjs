// Supplier Chats: a message that was sent says so and empties its form, a failed one stays on screen, and the same
// request for an order is never opened twice (31 Dec 2026). The real panel and the real route; the page's buttons and
// boxes, the database, Shopify and Slack are fake, nothing is posted.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"
import { mount } from "./helpers/ui.mjs"

stub("@/components/ui", ["Button", "Badge"])
stub("@/components/PillSelect", ["PillSelect"])
stub("@/components/motion", ["SlidingTabs", "PickLine", "UndoToast"])
stub("@/components/Section", ["FoldLine"])
stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/auth-role", ["getRole"])
stub("@/lib/coach-report", ["slackPaused", "setSlackPaused"])
stub("@/lib/slack-cases", ["getCaseById", "patchCase", "openCase", "loadHolidays", "saveHolidays", "scorecard", "isOrderKind", "SUPPLIER_NAME", "CLOSED", "STATUS_LABEL"])
stub("@/lib/slack-buttons", ["loadButtons", "saveButtons"])
stub("@/lib/slack-lists", ["stopOrder"])
stub("@/lib/usadrop-agreed", ["saveAgreed", "handleFromLink"])
stub("@/lib/case-sources", ["shopOrder", "adminUrl", "brand", "ADDRESS_CHECK_KEY"])
stub("@/lib/refund-cancel", ["cancelRefunded"])
stub("@/lib/case-more", ["announce", "addHoliday"])
stub("@/lib/case-run", ["pushAll"])
stub("@/lib/usadrop-switch", ["loadUsadropSwitch", "isUsadropOrderNo"])
stub("@/lib/price-slack", ["syncPriceSlack"])
stub("@/lib/qc-trigger", ["syncQcSlack"])

const CC = "Carter & Collins"
let db, posts, answer
const el = (type) => ({ children, ...p }) => ({ type, props: { ...p, children } })
beforeEach(() => {
  posts = []
  answer = () => ({ ok: true, case: { supplier: "usadrop", ts: null }, slack: { errors: [] }, paused: false })
  db = fakeDb({ slack_cases: [] })
  Object.assign(app, {
    Button: el("button"), Badge: el("span"), PillSelect: () => null, SlidingTabs: () => null, PickLine: () => null, UndoToast: ({ toast }) => (toast ? { type: "p", props: { toast: true, bad: !!toast.bad, children: toast.text } } : null),
    getServiceClient: () => db, getRole: async () => "owner", slackPaused: async () => false, brand: (s) => s, adminUrl: () => "",
    shopOrder: async (_s, n) => ({ id: 1, name: `#${n}`, line_items: [] }), loadUsadropSwitch: async () => ({}), isUsadropOrderNo: () => true, pushAll: async () => ({ errors: [] }),
    openCase: async (o) => { const c = { id: db.tables.slack_cases.length + 1, closed_at: null, ts: null, data: {}, ...o }; db.tables.slack_cases.push(c); return { case: c, created: true } },
  })
})

// ---- the page ----
const CASE = { id: 7, kind: "not_shipped", key: "k", supplier: "usadrop", store: CC, order_number: "1195", title: "Order #1195", fields: [], status: "waiting_cs", ts: "1.1", opened_at: "2026-12-30T10:00:00Z", reminders: 0, overdue: false, needs_look: false, closed_at: null, data: {}, history: [] }
const board = () => ({ role: "owner", paused: false, open: [structuredClone(CASE)], closed: [], scorecard: [], holidays: [], labels: {} })
let tick
async function page() {
  globalThis.setInterval = (f) => { tick = f; return 0 }
  globalThis.fetch = async (_u, init) => { if (init?.method !== "POST") return Response.json(board()); posts.push(JSON.parse(init.body)); return Response.json(answer()) }
  const ui = mount((await load("src/components/SupplierCasesPanel.tsx")).default)
  await ui.settle()
  return Object.assign(ui, { said: () => ui.all((e) => e.props.toast).map((e) => e.text) })
}

test("a cancel request: the page says where it went and empties the form, so a second click sends nothing new", async () => {
  const ui = await page()
  await ui.type("Order #", "1195")
  await ui.type("Reason", "wrong size")
  await ui.click("Send to supplier")
  assert.deepEqual([posts[0].order_number, posts[0].details, posts[0].request], ["1195", "wrong size", "Cancel"])
  assert.deepEqual(ui.said(), ["Saved, goes to USAdrop with the next Slack run: cancel #1195"])
  assert.deepEqual([ui.value("Order #"), ui.value("Reason")], ["", ""])
  await ui.click("Send to supplier")
  assert.equal(posts[1].order_number, undefined) // the server refuses this one
})

test("a reply: sent, and its box is empty", async () => {
  answer = () => ({ ok: true, case: { ...CASE }, slack: { errors: [] }, paused: false })
  const ui = await page()
  await ui.type("Message to the supplier", "Any news?")
  await ui.click("Send")
  assert.deepEqual([ui.said(), ui.value("Message to the supplier")], [["Sent to USAdrop: message, order #1195"], ""])
})

test("a send that failed keeps the text and its error, also after the 30-second reload", async () => {
  answer = () => ({ error: "Order #1195 not found in Carter & Collins" })
  const ui = await page()
  await ui.type("Order #", "1195")
  await ui.click("Send to supplier")
  tick()
  await ui.settle()
  assert.equal(ui.value("Order #"), "1195")
  assert.equal(ui.all((e) => e.type === "div" && e.text === "Order #1195 not found in Carter & Collins").length, 1)
})

test("what is typed while the first one is still being sent stays", async () => {
  const ui = await page()
  await ui.type("Order #", "1195")
  let go
  const slow = new Promise((r) => { go = r })
  const real = globalThis.fetch
  globalThis.fetch = async (u, init) => { if (init?.method === "POST") await slow; return real(u, init) }
  await ui.click("Send to supplier")
  await ui.type("Order #", "1200")
  go()
  await ui.settle()
  assert.equal(ui.value("Order #"), "1200")
})

test("'Sent' only when it is really in Slack", async () => {
  const { sentText } = await load("src/lib/supplier-sent.ts")
  const inSlack = { title: "Order #1195 (C&C)", ts: "1.1" }
  const t = (a) => sentText("cancel #1195", "USAdrop", a)
  assert.equal(t({ case: inSlack, slack: { errors: ["Order #7 (W&F): channel_not_found"] } }), "Sent to USAdrop: cancel #1195") // another case's error
  assert.equal(t({ case: { data: { thread: { ts: "1" } } } }), "Sent to USAdrop: cancel #1195")
  const next = "Saved, goes to USAdrop with the next Slack run: cancel #1195"
  assert.deepEqual([t({ case: inSlack, slack: { errors: ["Order #1195 (C&C): no_text"] } }), t({ case: inSlack, slack: { error: "timeout" } }), t({ case: { ts: null } }), t({})], [next, next, next, next])
  assert.equal(t({ case: inSlack, paused: true }), "Saved, goes to USAdrop when Slack posting is on: cancel #1195")
  assert.equal(t({ case: { kind: "cost", ts: null } }), "Saved, not in Slack yet: cancel #1195")
  assert.equal(t({ existing: true, case: inSlack }), "Not sent again, already open at USAdrop: cancel #1195")
})

// ---- the server ----
const send = async (b) => {

  const { POST } = await load("src/app/api/cases/route.ts")
  return (await POST(new Request("https://dash.test/api/cases", { method: "POST", body: JSON.stringify({ action: "change", store: CC, order_number: "1195", ...b }) }))).json()
}
const cases = () => db.tables.slack_cases

test("the same cancel twice is one case; another order gets its own", async () => {
  const a = await send({ request: "Cancel" }), b = await send({ request: "Cancel", details: "customer asked again" })
  assert.deepEqual([cases().length, a.existing, b.existing, b.case.id], [1, undefined, true, a.case.id])
  await send({ request: "Cancel", order_number: "1200" })
  assert.equal(cases().length, 2)
})

test("a teammate's cancel in Slack (saved as #1195) counts too; a closed one or one nobody was told about doesn't", async () => {
  const old = (o) => ({ id: 1, kind: "change", store: CC, order_number: "#1195", fields: [{ k: "Request", v: "Cancel" }], closed_at: null, ts: null, data: { dashboard_only: true, thread: { ts: "1" } }, ...o })
  db.tables.slack_cases = [old()]
  assert.equal((await send({ request: "Cancel" })).existing, true)
  for (const o of [{ closed_at: "2026-12-30T10:00:00Z" }, { data: { dashboard_only: true } }, { store: "Walsh & Farley" }]) {
    db.tables.slack_cases = [old(o)]
    assert.equal((await send({ request: "Cancel" })).existing, undefined, JSON.stringify(o))
  }
})

test("a second, different change is a real request; the same change isn't", async () => {
  await send({ request: "Change", details: "size M instead of L" })
  assert.equal((await send({ request: "Change", details: " Size M instead of L" })).existing, true)
  assert.equal((await send({ request: "Change", details: "colour black" })).existing, undefined)
  assert.equal((await send({ request: "Cancel" })).existing, undefined) // a change that is open isn't a cancel
  assert.equal(cases().length, 3)
})

test("the open requests can't be read: an error, nothing is sent", async () => {
  db.fail = (q) => (q.table === "slack_cases" && q.op === "select" ? "timeout" : null)
  assert.match((await send({ request: "Cancel" })).error, /Couldn't check if this was asked already: timeout/)
  assert.equal(cases().length, 0)
})
