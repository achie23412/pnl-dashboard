// The supplier's people, tagged in EVERY message the bot posts in their chats (owner, 22 Dec 2026: "tag them in each
// message you sent"): USAdrop = Celine and Becky, ShipGoods = Cici. Before, only the first message of an open case and the
// reminders had them; answers in a thread, credit lists and the quotation alert did not. The tags go in at slackApi
// (coach-report.ts), the one place every post passes, so a new kind of message can't forget them. Other chats
// (#cs-angel, the coach's channel) never get them.
// Override with SLACK_CONTACTS_USADROP / SLACK_CONTACTS_SHIPGOODS = "U…,U…".
import type { Supplier } from "./slack-channels"
import { tagPost } from "./slack-words"

const envIds = (v?: string) => (v || "").split(",").map((x) => x.trim()).filter((x) => /^U[A-Z0-9]{6,}$/.test(x))
export const SUPPLIER_CONTACTS: Record<Supplier, string[]> = {
  usadrop: envIds(process.env.SLACK_CONTACTS_USADROP).length ? envIds(process.env.SLACK_CONTACTS_USADROP) : ["U0BHKJW287N" /* Celine-USAdrop */, "U0B8786K4L8" /* Becky-USAdrop */],
  shipgoods: envIds(process.env.SLACK_CONTACTS_SHIPGOODS).length ? envIds(process.env.SLACK_CONTACTS_SHIPGOODS) : ["U0CM5U2799P" /* Cici */],
}
export const tagSupplier = (s: Supplier) => SUPPLIER_CONTACTS[s].map((u) => `<@${u}>`).join(" ")

// A chat.postMessage body as it goes to Slack: with the tags when it's that supplier's chat and they aren't in it yet
// (supplier = supplierOfChannel in slack-channels.ts, null = not a supplier's chat)
export function withSupplierTags(body: Record<string, unknown>, supplier: Supplier | null): Record<string, unknown> {
  if (!supplier || typeof body.text !== "string" || !body.text) return body
  return { ...body, text: tagPost(body.text, SUPPLIER_CONTACTS[supplier], !!body.thread_ts) }
}
