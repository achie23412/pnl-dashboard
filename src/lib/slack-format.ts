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

// ---- Pinned post of every channel. Owner, 13 Dec 2026: "our first messages were good, we need a mix of those and the new":
// emoji + TITLE, one line on what we post here, who does what (supplier / customer service), short rules, ✅.
// Same text for the ShipGoods channel and its usadrop- twin; {who} = the supplier's name. ----
type Pin = { title: string; intro: string; supplier: string[]; cs?: string[]; rules: string[] }
const PIN: Record<Topic, Pin> = {
  "open-orders": {
    title: "OPEN ORDERS",
    intro: "When an order isn't shipped after 2 days, we post it here and ask when it ships.",
    supplier: ["reply in the order's thread with the ship date."],
    cs: ["post here when a customer cancels or changes size before shipping."],
    rules: ["Reply within 24 hours", "CANCELLED = do not ship", "Ship within 5 days, never later than 7", "✅ on the message when it's shipped"],
  },
  "address-errors": {
    title: "ADDRESS ERRORS",
    intro: "When an order can't ship because of the address, we post it here.",
    supplier: ["don't ship until the right address is in the thread, then ship it."],
    cs: ["email the customer and put the right address in the thread."],
    rules: ["Customer service emails the same day", "✅ on the message when it's shipped to the right address"],
  },
  "order-updates": {
    title: "ORDER UPDATES",
    intro: "When a shipped parcel is stuck, lost or came back, we post it here.",
    supplier: ["check with the delivery company and reply in the thread: where is it, or is it lost?"],
    cs: ["give the customer the answer from the thread."],
    rules: ["Reply within 24 hours", "Lost = a new item or a full refund for the customer", "✅ on the message when it's delivered or solved"],
  },
  "quality-check": {
    title: "QUALITY CHECK",
    intro: "When a product sells 5 times, or an item arrives broken or wrong, we post it here.",
    supplier: ["product check = send the 8 photos (the list is in the thread). Broken item = tell us what went wrong."],
    cs: ["put the customer's photos in the thread."],
    rules: ["Reply within 48 hours", "Real photos of the stock, no catalogue photos", "✅ on the message when it's done"],
  },
  sizing: {
    title: "SIZING",
    intro: "When an item is too big or too small, we post it here.",
    supplier: ["reply in the thread with the real measurements of that size."],
    cs: ["put what the customer said in the thread."],
    rules: ["Reply within 48 hours", "Check that the right size was packed", "✅ on the message when it's answered"],
  },
  "price-deductions": {
    title: "PRICE DEDUCTIONS",
    intro: "When a product sells well, we post it here and ask for your best price.",
    supplier: ["reply in the product's thread with:\n`Old price | New price | Valid from`\nExample: `18.40 | 16.90 | 15 Dec`"],
    rules: ["Reply within 48 hours", "✅ on the message when the price is agreed"],
  },
  "supplier-payments": {
    title: "SUPPLIER PAYMENTS",
    intro: "When we paid more than the agreed price or your quote, we post it here.",
    supplier: ["take it off the next invoice and say \"credited\" in the thread."],
    rules: ["We only post when we paid too much", "We check every invoice against your quoted and agreed prices", "✅ on the message when it's credited"],
  },
  "supplier-discussions": {
    title: "SUPPLIER DISCUSSIONS",
    intro: "Questions about a product that are not about one order: changes, stock, other options.",
    supplier: ["ask or suggest here. Keano answers in the thread."],
    rules: ["One message per product, answers in the thread", "✅ on the message when it's solved"],
  },
}

const bullets = (xs: string[]) => xs.map((x) => `• ${x}`)

export function pinnedText(topic: Topic, supplierName: string): string {
  const p = PIN[topic]
  const usadrop = supplierName === "USAdrop"
  return [
    `${EMOJI[topic]} *${p.title}*`,
    p.intro,
    "",
    ...p.supplier.map((x) => `*${supplierName}:* ${x}`),
    ...(p.cs || []).map((x) => `*Customer service:* ${x}`),
    "",
    "*Rules:*",
    ...bullets([
      ...p.rules,
      // Out of stock on an order (agreed with USAdrop and coach Kevin, 17 Dec 2026): report it, offer a similar item, wait
      ...(topic === "open-orders" ? [usadrop
        ? "Out of stock: report it the same day on USAdrop Issues (the order, which colour/size, a similar item with its price). Don't ship anything until Keano says yes: we ask the customer first"
        : "Out of stock: tell us the same day in the order's thread (which colour/size, a similar item with its price). Don't ship anything until we say yes: we ask the customer first"] : []),
      usadrop ? "You also see this on your dashboard" : "Everything you need is here in Slack",
    ]),
  ].join("\n")
}

export function pinnedTextAngel(): string {
  return [
    `${EMOJI.dispute} *CUSTOMER SERVICE*`,
    "When a customer opens a bank dispute, we post it here with the amount and the deadline.",
    "",
    "*Customer service:* don't refund the customer and don't argue. Tell Keano the same day and send the proof on the Disputes page.",
    "",
    "*Rules:*",
    ...bullets(["Send the proof before the deadline", "You get a reminder 3 days and 1 day before", "✅ on the message when the proof is sent"]),
  ].join("\n")
}
