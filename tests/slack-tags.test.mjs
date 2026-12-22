// The supplier's people tagged in every message the bot posts in their chats (owner, 21 Dec 2026: "start tagging them in
// the messages, ShipGoods it's Cici, USAdrop Celine and Becky"; 22 Dec: "tag them in each message you sent"). The real
// slackApi with a fake Slack: what is checked is the text Slack gets. Nothing is posted.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { fakeDb } from "./fake-app.mjs"
import { withTags, tagPost, ANSWER_LINE } from "../src/lib/slack-words.ts"

const { slackApi, postText } = await import("../src/lib/coach-report.ts")
const { channelId, TOPICS, channelName } = await import("../src/lib/slack-channels.ts")
const { SUPPLIER_CONTACTS, tagSupplier } = await import("../src/lib/slack-tags.ts")

const sent = []
const slackIsFake = () => { sent.length = 0; globalThis.fetch = async (url, o) => { sent.push({ method: String(url).split("/api/")[1], ...JSON.parse(o.body) }); return Response.json({ ok: true, ts: "1.1" }) } }
const post = async (body) => { slackIsFake(); await slackApi("chat.postMessage", body, true); return sent[0].text }
const count = (text, id) => text.split(`<@${id}>`).length - 1
const U = tagSupplier("usadrop"), S = tagSupplier("shipgoods")

test("every supplier chat: a message and an answer in a thread tag exactly that supplier's people, once", async () => {
  for (const s of ["usadrop", "shipgoods"]) for (const t of TOPICS) {
    const channel = await channelId(channelName(t, s))
    for (const thread of [{}, { thread_ts: "9.9" }]) {
      const text = await post({ channel, text: "Agreed: $15.00 from today.", ...thread })
      for (const [who, ids] of Object.entries(SUPPLIER_CONTACTS)) for (const id of ids) assert.equal(count(text, id), who === s ? 1 : 0, `${channelName(t, s)} ${JSON.stringify(thread)}: ${text}`)
    }
  }
})

test("a text that has the tags already doesn't get them twice; one missing person is added", async () => {
  const channel = await channelId("usadrop-open-orders")
  assert.equal(await post({ channel, thread_ts: "9.9", text: `${U} Day 5. Please ship today.` }), `${U} Day 5. Please ship today.`)
  const [celine, becky] = SUPPLIER_CONTACTS.usadrop
  assert.equal(await post({ channel, text: `<@${celine}> 12 products ready for quotation` }), `<@${celine}> 12 products ready for quotation\n<@${becky}>`)
})

test("where the tags stand: in front in a thread, above a list, behind someone else's tag, on the last line of a message", async () => {
  const channel = await channelId("address-errors")
  assert.equal(await post({ channel, thread_ts: "9.9", text: "new address, ship now:\nMain Street 1" }), `${S} new address, ship now:\nMain Street 1`)
  assert.equal(await post({ channel, thread_ts: "9.9", text: "• #1001: $2.00\n• #1002: $1.00" }), `${S}\n• #1001: $2.00\n• #1002: $1.00`)
  assert.equal(await post({ channel, thread_ts: "9.9", text: "<@U0CQCVDPWTW> Please email the customer. USAdrop: please hold this order until then." }), `<@U0CQCVDPWTW> Please email the customer. USAdrop: please hold this order until then. ${S}`)
  assert.equal(await post({ channel, text: "Two lines\nof text" }), `Two lines\nof text\n${S}`)
})

test("never in #cs-angel or the coach's channel, and an edit or a read is not touched", async () => {
  fakeDb({ sync_status: [] })
  slackIsFake()
  await postText(await channelId("cs-angel"), "Dispute on #1042")
  await postText("C0COACH0001", "22 December | Profit & Loss")
  assert.deepEqual(sent.map((x) => x.text), ["Dispute on #1042", "22 December | Profit & Loss"])
  const channel = await channelId("usadrop-open-orders")
  slackIsFake()
  await slackApi("chat.update", { channel, ts: "1.1", text: "the pinned post" }, true)
  assert.equal(sent[0].text, "the pinned post")
})

test("the case message keeps the tags after an edit: before the answer line while we wait, else on the last line", () => {
  const open = `*BEST SELLER CHECK* · Wool Coat (Walsh & Farley)\nStatus: waiting for USAdrop\n${ANSWER_LINE}`
  assert.equal(withTags(open, U), `*BEST SELLER CHECK* · Wool Coat (Walsh & Farley)\nStatus: waiting for USAdrop\n${U} ${ANSWER_LINE}`)
  const done = "*BEST SELLER CHECK* · Wool Coat (Walsh & Farley)\nStatus: done"
  assert.equal(withTags(done, U), `${done}\n${U}`)
  assert.equal(withTags(open, ""), open)
  assert.equal(tagPost(done, [], true), done)
})

test("no file posts in Slack around slackApi", () => {
  const files = readdirSync(new URL("../src", import.meta.url), { recursive: true }).filter((f) => /\.tsx?$/.test(f))
  const direct = files.filter((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").includes("slack.com/api"))
  assert.deepEqual(direct, ["lib/coach-report.ts"])
})
