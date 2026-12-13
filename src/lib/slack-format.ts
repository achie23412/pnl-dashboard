// ONE simple message for every bot post in the supplier and team Slack channels. Owner, 13 Dec 2026: "even a kid needs to
// understand what the chat is for and what they need to do". Every first post is 3 lines:
//
//   📦 Order #1145 (Walsh & Farley) has no tracking after 2 days.     ← what happened (order / product is a link)
//   👉 USAdrop: when will it ship?                                    ← who does what (one line per person)
//   ✅ when shipped                                                   ← when to put ✅ on the post
//
// Details (product, customer's words, tracking, email text, lists, checklist) go in the FIRST REPLY in the thread, never in
// the post. Everything later about the same order or product is a one-line reply in its thread (⏰ reminder, ✅ solved),
// never a second post. The pinned post of each channel (PIN below) says what the chat is for and who does what.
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
  what: string // one sentence: what happened, starting with orderRef() or productRef()
  todo: string | string[] // "USAdrop: when will it ship?" (one line per person, each gets 👉)
  done: string // "shipped" → "✅ when shipped"
}

export function slackPost(p: Post): string {
  const todo = (Array.isArray(p.todo) ? p.todo : [p.todo]).filter(Boolean)
  return [`${p.emoji} ${p.what}`, ...todo.map((t) => `:point_right: ${t}`), `:white_check_mark: when ${p.done}`].join("\n")
}

// One-line replies in the post's thread
export const reminder = (text: string) => `:alarm_clock: ${text}`
export const solved = (text: string) => `:white_check_mark: ${text}`
export const update = (text: string) => `:arrows_counterclockwise: ${text}`
export const info = (text: string) => `:clipboard: ${text}`

const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
export const storeName = (store: string) => BRAND[store] || store
export const slackDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" }) : "date unknown"
const link = (text: string, url?: string | null) => (url ? `<${url}|${text}>` : text)
// "Order #1145 (Walsh & Farley)" with the order number linked to Shopify
export const orderRef = (order: string, store: string, url?: string | null) => `Order ${link(`#${String(order).replace(/^#/, "")}`, url)} (${storeName(store)})`
// "Wool Coat (Walsh & Farley)" with the product linked
export const productRef = (title: string, store: string, url?: string | null) => `${link(title.slice(0, 120), url)} (${storeName(store)})`

// ---- Pinned post of every channel: what the chat is for, what you see, what the supplier does, what Angel does, ✅.
// Same text for the ShipGoods channel and its usadrop- twin, with the supplier's name. ----
type Pin = { title: string; purpose: string; see: string[]; supplier: string[]; cs?: string[] }
const PIN: Record<Topic, Pin> = {
  "open-orders": {
    title: "OPEN ORDERS",
    purpose: "orders that are NOT shipped yet.",
    see: ["An order with no tracking after 2 days", "An order the customer cancelled or changed", "An item that is out of stock"],
    supplier: ["Always answer in the thread of the message", "Tell us when it will ship", "CANCELLED = do not ship it"],
    cs: ["Customer cancels or changes size? Post it here."],
  },
  "address-errors": {
    title: "ADDRESS ERRORS",
    purpose: "orders with a wrong address.",
    see: ["An order where the address is wrong or not complete", "A customer who wants a new address"],
    supplier: ["Don't ship until the right address is in the thread", "Then ship and say \"shipped\" in the thread"],
    cs: ["Email the customer (the email is ready in the thread)", "Put the right address in the thread"],
  },
  "order-updates": {
    title: "ORDER UPDATES",
    purpose: "orders that are shipped but have a problem.",
    see: ["A parcel that is stuck or not moving", "A customer who never got the parcel", "A parcel that came back"],
    supplier: ["Check with the delivery company", "Tell us where the parcel is, or if it's lost"],
    cs: ["Tell the customer we are checking", "Give the customer the answer from the thread"],
  },
  "quality-check": {
    title: "QUALITY CHECK",
    purpose: "checking products, and broken or bad items.",
    see: ["A product that sold 5 times: time for a check", "An item that arrived broken, wrong or missing"],
    supplier: ["Product check: send the 8 photos (the list is in the thread)", "Broken item: tell us what went wrong"],
    cs: ["Put the customer's photos in the thread"],
  },
  sizing: {
    title: "SIZING",
    purpose: "items that are too big or too small.",
    see: ["A customer whose item doesn't fit"],
    supplier: ["Send the real measurements of that size", "Check that the right size was packed"],
    cs: ["Put what the customer said in the thread"],
  },
  "price-deductions": {
    title: "PRICES",
    purpose: "a better price when we sell a lot.",
    see: ["A product we sold 20 or 60 times in a month"],
    supplier: ["Reply in the thread like this:\n      Old price | New price | Valid from\n      Example: 18.40 | 16.90 | 15 Dec"],
  },
  "supplier-payments": {
    title: "PAYMENTS",
    purpose: "when we paid too much.",
    see: ["Orders where you charged more than agreed (the list is in the thread)"],
    supplier: ["Take it off the next invoice", "Say \"credited\" in the thread"],
  },
  "supplier-discussions": {
    title: "QUESTIONS",
    purpose: "questions about a product, not about one order.",
    see: ["A product that changed, or a new option to choose"],
    supplier: ["Ask or suggest here, Keano answers in the thread"],
  },
}

const bullets = (xs: string[]) => xs.map((x) => `• ${x}`)

export function pinnedText(topic: Topic, supplierName: string): string {
  const p = PIN[topic]
  const usadrop = supplierName === "USAdrop"
  return [
    `:pushpin: *${p.title}*`,
    `This chat is for: *${p.purpose}*`,
    "",
    "*You'll see here:*",
    ...bullets(p.see),
    "",
    `*${supplierName}, do this:*`,
    ...bullets(p.supplier),
    ...(p.cs ? ["", "*Customer service, do this:*", ...bullets(p.cs)] : []),
    "",
    "*Done?* Put :white_check_mark: on the message.",
    usadrop ? "_You also see all of this on your dashboard._" : "_Everything you need is here in Slack._",
  ].join("\n")
}

export function pinnedTextAngel(): string {
  return [
    ":pushpin: *CUSTOMER SERVICE*",
    "This chat is for: *customers who opened a bank dispute.*",
    "",
    "*You'll see here:*",
    ...bullets(["A new dispute, with the money and the deadline", "A reminder when the deadline is close", "The result: won or lost"]),
    "",
    "*Customer service, do this:*",
    ...bullets(["Don't refund the customer, don't argue", "Tell Keano the same day", "Send the proof on the Disputes page before the deadline"]),
    "",
    "*Done?* Put :white_check_mark: on the message.",
  ].join("\n")
}
