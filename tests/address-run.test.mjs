// Address problems (24 Dec 2026), the parts around address-hold.test.mjs: the 15-minute run itself posts the hold, what
// counts as "the customer is emailed" in CommsLayer, and Angel's answer in a message of her own instead of in the thread.
// Real files; Slack, Shopify, CommsLayer and the database are made up, nothing goes over the network.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake as fakeModule, fakeDb } from "./fake-app.mjs"
// Every other step of the run does nothing here
const fake = (name, own = {}) => {
  const src = readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8")
  const names = Array.from(src.matchAll(/^export (?:async )?(?:function|const|class) (\w+)/gm), (m) => m[1])
  fakeModule(`@/lib/${name}`, { ...Object.fromEntries(names.map((n) => [n, async () => null])), ...own })
}
const S = "Susan & Allen"
const now = Date.now(), ago = (h) => new Date(now - h * 3_600_000).toISOString(), ts = (h) => `${Math.floor(now / 1000 - h * 3600)}.000100`
const slack = { out: [], history: [], n: 0 }
const shop = { order: null }
const cl = { convs: [], msgs: {} }
for (const n of ["refund-cancel", "refund-pnl", "case-more", "issue-size-chart", "case-costs", "usadrop-api", "price-slack", "qc-trigger", "slack-asks", "ai-read", "case-product-id", "stock-auto", "tracking-slack", "seventeen-track", "usadrop-agreed", "usadrop-invoice-prices",
  "usadrop-invoices", "usadrop-order-quotes", "usadrop-prices", "usadrop-quote-sheet", "usadrop-cogs", "shipgoods", "supplier-cancels"]) fake(n)
fake("cost-week", { isWeeklyCost: () => false })
fake("gmc-health", { shopify: async () => ({ orders: [shop.order] }) })
fake("address-slack", { shopifyAddressErrors: async (_sw, days) => ({ orders: [{ order_number: "51204", store: S, status: "address_error", problem: `checked ${days} days back`, created_at: ago(1) }], errors: [], stats: {} }) })
fake("usadrop-switch", { loadUsadropSwitch: async () => ({ [S]: { order: 51037 } }), isUsadropOrderNo: () => true, hasSwitched: () => true })
fake("slack-channels", { channelId: async (n) => n, TOPICS: ["address-errors", "open-orders"], channelName: (t, s) => (s === "usadrop" ? `usadrop-${t}` : t), supplierForOrder: () => "usadrop" })
fake("commslayer", { commslayerTokens: () => [{ name: "x", token: "x" }], conversationUrl: () => "https://x", clAll: async (_t, _p, q) => (q["filter[status]"] === "open" ? cl.convs : []), cl: async (_t, path) => ({ data: path === "/contacts/search" ? [{ id: 7 }] : cl.msgs[path.split("/")[2]] }) })
fake("coach-report", { slackPaused: async () => false, slackApi: async (m, b) => {
  if (m === "chat.postMessage") { const t = `${Math.floor(now / 1000)}.${String(++slack.n).padStart(6, "0")}`; slack.out.push(b); return { ts: t } }
  if (m === "chat.update") return {}
  if (m === "conversations.history") return { messages: slack.history.filter((x) => x.channel === b.channel) }
  if (m === "conversations.replies") return { messages: [{ ts: b.ts, bot_id: "B" }] }
  return {}
} })
const { runCasesQuick } = await import("../src/lib/case-run.ts")
const { addressCaseComms } = await import("../src/lib/dispute-comms.ts")
const { readSupplierChannels } = await import("../src/lib/slack-channel-read.ts")

const world = () => {
  slack.out = []; slack.history = []
  shop.order = { id: 9, name: "#51204", created_at: ago(1), financial_status: "paid", fulfillments: [], line_items: [{ id: 1, title: "Test Coat", quantity: 1 }], shipping_address: { name: "Test Person", address1: "1 Test Road", country: "United States" } }
  const db = fakeDb({ slack_cases: [], sync_status: [], todos: [] })
  let id = 0
  db.defaults = { slack_cases: () => ({ id: ++id, channel: null, ts: null, reminders: 0, last_reminder_at: null, supplier_replied_at: null, overdue: false, needs_look: false, closed_at: null, opened_at: ago(0), updated_at: ago(0) }) }
  return db
}

test("the 15-minute run finds the order and posts the hold in the same run, in USAdrop's address chat", async () => {
  world()
  const r = await runCasesQuick("http://x", true)
  assert.deepEqual([r.address, r.errors], [{ opened: 1 }, []])
  assert.deepEqual(slack.out.map((m) => m.channel), ["usadrop-address-errors"])
  assert.match(slack.out[0].text, /checked 3 days back[\s\S]*<@U0BHKJW287N> <@U0B8786K4L8> don't ship this order yet[\s\S]*<@U0CQCVDPWTW> please email the customer today/)
})

test("emailed about the address = yes; an answer about something else with the order number in it = no", async () => {
  const seen = async (content) => {
    cl.convs = [{ id: 3, contact_id: 7, subject: "Order 51204", last_activity_at: ago(1), account_id: 1, display_id: 1 }]
    cl.msgs = { 3: [{ message_type: "outgoing", private: false, created_at: ago(2), content }] }
    return !!(await addressCaseComms([{ id: 1, email: "test@example.com", order: "51204", since: ago(5) }])).found.get(1)?.emailed_at
  }
  assert.equal(await seen("Hi, can you send us your full address?"), true)
  assert.equal(await seen("We still need your house number to ship"), true)
  assert.equal(await seen("Your order 51204 is being prepared"), false)
})

test("Angel answers in a message of her own: the hold ends; a message about something else doesn't", async () => {
  const run = async (text) => {
    const db = world()
    await runCasesQuick("http://x", true)
    db.tables.sync_status = db.tables.sync_status.filter((r) => !/^claim:|channel/.test(r.key))
    slack.history = [{ channel: "usadrop-open-orders", ts: ts(0.1), user: "U0CQCVDPWTW", text }]
    await readSupplierChannels()
    return db.tables.slack_cases.find((c) => c.kind === "address").status
  }
  assert.equal(await run("51204 · Susan & Allen – new address: 12 Example Street, Testville 00001"), "waiting_supplier")
  assert.equal(await run("51204 address is right"), "waiting_supplier")
  assert.equal(await run("51204 please ship the blue one"), "waiting_cs")
  assert.equal(await run("#51204 and #51205 new address: 12 Example Street, Testville 00001"), "waiting_cs") // whose address is it?
})
