// ONE message format for every bot post in the supplier and team Slack channels (owner, 13 Dec 2026: "never send the
// same stuff as duplicates, only reminders. use same format everywhere. make it super easy to understand").
//
//   <emoji> *ISSUE* · <key>                         key = "#Order | Store | Order date" or "Product | Store"
//   *What's wrong:* <one sentence>
//     • optional detail lines (products, orders, checklist)
//   *What we need:* <one sentence>
//   Reply in this thread within <time> · ✅ = <done> · links
//
// Everything after the first post about the same order or product is a REPLY in its thread: a reminder
// ("⏰ Reminder 1 of 3: …") or an update ("🔄 Update: …" / "✅ Solved: …"). Never a second post.
// The pinned post of each channel (PINNED below) explains exactly this, per channel.
import type { Topic } from "./slack-channels"

export const EMOJI = {
  "open-orders": ":package:",
  "address-errors": ":house:",
  "order-updates": ":truck:",
  "quality-check": ":mag:",
  sizing: ":straight_ruler:",
  "price-deductions": ":moneybag:",
  "supplier-payments": ":money_with_wings:",
  "supplier-discussions": ":speech_balloon:",
  dispute: ":rotating_light:",
} as const

export type Post = {
  emoji: string
  issue: string // short, e.g. "No tracking"; shown in capitals
  key: string // orderKey() or productKey()
  wrong: string
  details?: string[] // optional bullet lines under "What's wrong"
  need: string
  within?: string // e.g. "24 h"
  done?: string // what ✅ means, e.g. "shipped"
  links?: { label: string; url: string | null | undefined }[]
  mention?: string // e.g. "<@U123>" in front of "What we need"
}

export function slackPost(p: Post): string {
  const links = (p.links || []).filter((l) => l.url).map((l) => `<${l.url}|${l.label}>`)
  return [
    `${p.emoji} *${p.issue.toUpperCase()}* · ${p.key}`,
    `*What's wrong:* ${p.wrong}`,
    ...(p.details || []).filter(Boolean).map((d) => `   • ${d}`),
    `*What we need:* ${p.mention ? `${p.mention} ` : ""}${p.need}`,
    [`Reply in this thread${p.within ? ` within ${p.within}` : ""}`, `✅ = ${p.done || "done"}`, ...links].join(" · "),
  ].join("\n")
}

export const reminder = (n: number, of: number, text: string) => `:alarm_clock: *Reminder ${n} of ${of}:* ${text}`
export const update = (text: string) => `:arrows_counterclockwise: *Update:* ${text}`
export const solved = (text: string) => `:white_check_mark: *Solved:* ${text}`

const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
export const storeName = (store: string) => BRAND[store] || store
export const slackDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Amsterdam" }) : "date unknown"
export const orderKey = (order: string, store: string, dateIso?: string | null) => `\`#${String(order).replace(/^#/, "")} | ${storeName(store)} | ${slackDay(dateIso)}\``
export const productKey = (title: string, store: string) => `\`${title.slice(0, 120)} | ${storeName(store)}\``

// ---- The pinned post of every channel (same text for the ShipGoods and the usadrop- twin, with the supplier's name) ----
type Pin = { title: string; posts: string[]; you: string; done: string; reminders: string }
const PIN: Record<Topic, Pin> = {
  "open-orders": {
    title: "Orders that are not shipped yet",
    posts: ["Paid orders with no tracking after 48 hours", "Orders cancelled before dispatch: CANCELLED, do NOT ship", "Size changes before shipping", "Items out of stock, and problems from the USAdrop Issues page with an order number"],
    you: "the reason and the ship date (or confirm the cancel / change)",
    done: "shipped / handled",
    reminders: "3 days, 5 days and 7 days without tracking; \"Tracking added\" when it's there",
  },
  "address-errors": {
    title: "Orders that can't ship because of the address",
    posts: ["Address errors from the supplier's feed or Shopify's address check", "Address changes the customer asked for before shipping"],
    you: "nothing until we post the corrected address in the thread; then ship to that address and confirm",
    done: "shipped to the corrected address",
    reminders: "none: we follow up with the customer",
  },
  "order-updates": {
    title: "Shipped orders with a problem",
    posts: ["Tracking problems from the carrier's real scans (17TRACK): exception, failed delivery, no scan for 3+ days", "Refunds for never received, late, no tracking, returned to sender, refused"],
    you: "the status from the carrier and what you'll do (resend or not)",
    done: "delivered / handled",
    reminders: "\"Delivered\" when the carrier shows it",
  },
  "quality-check": {
    title: "Product quality",
    posts: ["Every product that reaches 5 sales: the quality checklist", "Broken, damaged, wrong, missing or not-as-described items a customer got"],
    you: "the checklist photos and answers, or what went wrong and how you prevent it",
    done: "checklist complete / complaint answered",
    reminders: "after 48 h, then every 24 h, at most 3",
  },
  sizing: {
    title: "Size problems",
    posts: ["Refunds for too small, too big or the wrong size sent"],
    you: "the real measurements of that size, and check the right size was packed",
    done: "answered",
    reminders: "none: CS follows up",
  },
  "price-deductions": {
    title: "Volume price requests",
    posts: ["Products that sold 20 units in 30 days, and again at 60 (the 60 is a reply in the same thread)"],
    you: "your best price as: Old price | New price | Supplier | Valid from",
    done: "price agreed",
    reminders: "1 reminder after 48 h",
  },
  "supplier-payments": {
    title: "We paid more than agreed",
    posts: ["Orders billed above the quote", "Products quoted or billed above the agreed price"],
    you: "correct the price and credit the difference",
    done: "credited / corrected",
    reminders: "each order is listed only once; we check the credit on the next invoice",
  },
  "supplier-discussions": {
    title: "Questions without an order",
    posts: ["Issues from the USAdrop Issues page that have no order number"],
    you: "your answer or alternative; the decision follows in the thread",
    done: "resolved",
    reminders: "messages, the decision and \"resolved\" come as replies",
  },
}

export function pinnedText(topic: Topic, supplierName: string): string {
  const p = PIN[topic]
  return [
    `${EMOJI[topic]} *HOW THIS CHANNEL WORKS: ${p.title}* (pinned, kept up to date by the dashboard)`,
    `*The bot posts here:*`,
    ...p.posts.map((x) => `   • ${x}`),
    `*Every post looks the same:*`,
    "   1. EMOJI *ISSUE* · `#Order | Store | Order date` (or `Product | Store`)",
    "   2. *What's wrong:* …",
    "   3. *What we need:* …",
    "   4. Reply in this thread within … · ✅ = done",
    `*${supplierName}:* always answer IN THE THREAD of the post, never as a new message. We need: ${p.you}.`,
    `*Never twice:* one post per order or product. Anything later about it is a reply in its thread. Reminders: ${p.reminders}.`,
    `*✅ on the post* = ${p.done}.`,
  ].join("\n")
}

export function pinnedTextAngel(): string {
  return [
    `${EMOJI.dispute} *HOW THIS CHANNEL WORKS: customer service with Angel* (pinned, kept up to date by the dashboard)`,
    "*The bot posts here:*",
    "   • Every new chargeback or inquiry (Shopify Payments), with the amount, reason and evidence deadline",
    "*Every post looks the same:*",
    "   1. EMOJI *ISSUE* · `#Order | Store | Order date`",
    "   2. *What's wrong:* …",
    "   3. *What we need:* …",
    "   4. Reply in this thread · ✅ = done",
    "*One post per dispute, ever.* Reminders come as replies when 3 days and 24 h are left, then the outcome.",
    "*✅ on the post* = evidence sent. Questions about emails: ask here with the order number and your draft.",
  ].join("\n")
}
