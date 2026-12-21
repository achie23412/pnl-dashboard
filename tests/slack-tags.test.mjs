// The supplier's people tagged in the case message as Slack gets it (owner, 21 Dec 2026: "start tagging them in the
// messages, ShipGoods it's Cici, USAdrop Celine and Becky"). The saved text stays without tags (slackText in
// src/lib/slack-cases.ts passes the tags and whether the case is an open announcement).
import { test } from "node:test"
import assert from "node:assert/strict"
import { withTags, ANSWER_LINE } from "../src/lib/slack-words.ts"

const TAG = "<@U0AAAAAAA1> <@U0AAAAAAA2>"

test("tags: in front of the answer line while we wait for the supplier", () => {
  const text = `*BEST SELLER CHECK* · Wool Coat (Walsh & Farley)\nStatus: waiting for USAdrop\n${ANSWER_LINE}`
  assert.equal(withTags(text, TAG, false), `*BEST SELLER CHECK* · Wool Coat (Walsh & Farley)\nStatus: waiting for USAdrop\n${TAG} _Answer in this thread._`)
})

test("tags: none once the case no longer waits (no answer line), none without contacts", () => {
  const text = "*BEST SELLER CHECK* · Wool Coat (Walsh & Farley)\nStatus: done"
  assert.equal(withTags(text, TAG, false), text)
  assert.equal(withTags(`x\n${ANSWER_LINE}`, "", false), `x\n${ANSWER_LINE}`)
})

test("tags: an open announcement gets them on a last line of its own", () => {
  const text = "*PRICE CHANGES*\nNew prices from Monday."
  assert.equal(withTags(text, TAG, true), `${text}\n${TAG}`)
})
