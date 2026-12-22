// The supplier says in Slack that it cancelled an order, and the mark can't be saved: the message is read again next run
// instead of closing the case and losing the mark. Fake Slack and database, nothing is posted. (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const nothing = async () => null
const slack = { messages: [], patched: [], marked: [], down: false }
fake("@/lib/coach-report", { slackApi: async (m) => (m === "conversations.history" ? { messages: slack.messages } : {}), slackPaused: async () => true })
fake("@/lib/slack-channels", { channelId: async (n) => { if (n !== "usadrop-order-status") throw new Error("not there"); return "C1" } })
fake("@/lib/slack-cases", {
  patchCase: async (c, p) => { slack.patched.push([c.id, p.status]) }, openCase: nothing, openCases: async () => [], updateCase: nothing, applyReplyTo: () => null, parseWords: () => ({}), parseReply: () => ({}),
  isInternal: () => false, sideOf: () => "supplier", knowPeople: async () => ({ learned: 0 }), SUPPLIER_NAME: { usadrop: "USAdrop", shipgoods: "ShipGoods" }, channelNameFor: (t, s) => `${s}-${t}`, NEW_SLACK_MESSAGES: false,
})
fake("@/lib/supplier-cancels", { markSupplierCancelled: async (r) => { if (slack.down) throw new Error("busy"); slack.marked.push(r.order); return true } })
fake("@/lib/case-sources", { shopOrder: nothing })
fake("@/lib/slack-costs", { saveSlackCosts: nothing, loadSlackCosts: async () => [] })
fake("@/lib/refund-link", { findOrder: nothing })
const { readSupplierChannels } = await import("../src/lib/slack-channel-read.ts")

test("a cancel that couldn't be saved is read again: the case stays open until the order is marked", async () => {
  const db = fakeDb({ sync_status: [], slack_cases: [{ id: 5, kind: "order_quote", supplier: "usadrop", store: "Walsh & Farley", order_number: "#1169", title: "x", status: "waiting_supplier", closed_at: null, fields: [], data: {}, history: [] }] })
  const ts = `${Math.floor(Date.now() / 1000) - 60}.000100`
  slack.messages = [{ ts, user: "U9", text: "#1169 This order wasn't quoted because we cancelled it as requested" }]
  slack.down = true
  const bad = await readSupplierChannels()
  assert.match(bad.errors.join(), /#1169: cancel not saved, read again next run \(busy\)/)
  assert.deepEqual(slack.patched, [])
  assert.equal(db.tables.sync_status.find((r) => r.key.startsWith("claim:")).result.applied, false)
  slack.down = false
  const good = await readSupplierChannels()
  assert.deepEqual([good.errors, slack.marked, slack.patched], [[], ["1169"], [[5, "cancelled"]]])
  await readSupplierChannels() // handled: not a third time
  assert.equal(slack.marked.length, 1)
})

test("a supplier's answer isn't lost when the order's cases, or the list of handled messages, can't be read", async () => {
  const kase = { id: 6, kind: "order_quote", supplier: "usadrop", store: "Walsh & Farley", order_number: "#1170", title: "x", status: "waiting_supplier", closed_at: null, fields: [], data: {}, history: [] }
  const db = fakeDb({ sync_status: [], slack_cases: [kase] })
  slack.patched = []; slack.down = false
  slack.messages = [{ ts: `${Math.floor(Date.now() / 1000) - 60}.000200`, user: "U9", text: "#1170 we cancelled it as requested" }]
  db.fail = (t, a) => (t === "slack_cases" && a === "select" ? "timeout" : null)
  const bad = await readSupplierChannels()
  assert.match(bad.errors.join(), /#1170: cases not read, read again next run \(timeout\)/)
  assert.equal(db.tables.sync_status.find((r) => r.key.startsWith("claim:")).result.applied, false)
  db.fail = () => null
  await readSupplierChannels()
  assert.deepEqual(slack.patched, [[6, "cancelled"]])
  // Not readable is not the first run: nothing is read or saved
  const before = structuredClone(db.tables.sync_status)
  db.fail = (t, a) => (t === "sync_status" && a === "select" ? "timeout" : null)
  await assert.rejects(readSupplierChannels(), /handled messages couldn't be read: timeout/)
  assert.deepEqual(db.tables.sync_status, before)
})
