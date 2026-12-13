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

// ---- The pinned post of every channel (owner, 13 Dec 2026: "so usadrop knows what to do, what the chat is for, and what
// the CS know what to do"). Same text for the ShipGoods channel and its usadrop- twin, with the supplier's name. The example
// is built with slackPost(), so it is exactly what the bot sends. ----
type Pin = {
  title: string
  purpose: string
  posts: string[]
  example: (who: string) => Post
  supplier: string[]
  cs: string[]
  done: string
  reminders: string
}
const EX_ORDER = orderKey("1145", "Walsh & Farley", "2026-12-10T10:00:00Z")
const PIN: Record<Topic, Pin> = {
  "open-orders": {
    title: "OPEN ORDERS: orders that are not shipped yet",
    purpose: "Everything about an order BEFORE it ships: late, cancelled, changed or out of stock.",
    posts: ["Paid orders with no tracking after 48 hours (bot)", "CANCELLED, do NOT ship: the customer cancelled before dispatch (CS)", "Size or colour change before shipping (CS)", "Out of stock: an item couldn't be sent and the customer was refunded (bot)", "Problems from the USAdrop Issues page that have an order number (bot)"],
    example: (who) => ({ emoji: EMOJI["open-orders"], issue: "No tracking", key: EX_ORDER, wrong: "paid 3 days ago, still no tracking number. Orders ship within 5 days, never later than 7.", need: `${who}: the reason and the ship date.`, within: "24 h", done: "shipped" }),
    supplier: ["Reply in the thread within 24 h with the reason and the ship date.", "CANCELLED: do NOT ship it and confirm in the thread.", "Size / colour change: confirm in the thread you changed it, or say it's too late.", "Ship within 5 days of the order, never later than 7."],
    cs: ["Customer cancels before dispatch: cancel + full refund in Shopify, then post CANCELLED, do NOT ship here (in the order's thread if it has one).", "Size change before shipping: post it here, wait for the supplier's OK in the thread, then confirm to the customer.", "Customer asks where it is: give the ship date from the thread, never guess one.", "7 days and still not shipped: offer a full refund or to wait."],
    done: "shipped / handled",
    reminders: "the bot replies at 3, 5 and 7 days without tracking, and \"Tracking added\" when it's there",
  },
  "address-errors": {
    title: "ADDRESS ERRORS: orders that can't ship because of the address",
    purpose: "Wrong or incomplete addresses, and address changes the customer asks for before shipping.",
    posts: ["Address errors from the supplier's feed or Shopify's address check, with the customer's details and a ready email as the first reply (bot)", "Address change before shipping: #Order and the new address (CS)"],
    example: (who) => ({ emoji: EMOJI["address-errors"], issue: "Address error", key: EX_ORDER, wrong: "the address couldn't be validated. The order can't ship.", details: ["Customer: Jane Doe · jane@email.com", "Address as entered: 12 Main St, D02, Dublin, Ireland"], need: `Angel: email the customer today (text in this thread) and put the corrected address in this thread. ${who}: hold the order until then, then ship to the corrected address.`, within: "24 h", done: "shipped to the corrected address" }),
    supplier: ["Hold the order until the corrected address is in the thread.", "Then ship to that address and confirm in the thread."],
    cs: ["Send the customer the email from the first reply the same day (from the store's inbox).", "Customer answers: put the corrected address in the thread.", "Address change asked before shipping: change it in Shopify, then post #Order and the new address here."],
    done: "shipped to the corrected address",
    reminders: "none: CS follows up with the customer",
  },
  "order-updates": {
    title: "ORDER UPDATES: shipped orders with a problem",
    purpose: "Everything AFTER an order shipped: stuck, lost, late, returned or refused parcels.",
    posts: ["Tracking problems from the carrier's real scans (17TRACK): exception, failed delivery, no scan for 3+ days (bot)", "Refunds logged as never received, late, no tracking, returned to sender, refused (bot)"],
    example: (who) => ({ emoji: EMOJI["order-updates"], issue: "Tracking problem", key: EX_ORDER, wrong: "the carrier shows no scan since 5 Dec 2026 (17TRACK).", details: ["Tracking: YunExpress YT1234567890"], need: `${who}: check with the carrier, tell us the status and if you'll resend.`, within: "24 h", done: "delivered / handled" }),
    supplier: ["Check with the carrier and reply in the thread within 24 h: where the parcel is, or returned / lost.", "Lost: tell us if you resend it."],
    cs: ["Tell the customer we're checking with the delivery company.", "Supplier answers: update the customer. Lost = a new item or a full refund (never the goodwill ladder).", "Log the refund with the exact reason: the bot posts it here."],
    done: "delivered / handled",
    reminders: "the bot replies \"Delivered\" when the carrier shows it",
  },
  "quality-check": {
    title: "QUALITY CHECK: product quality",
    purpose: "Checking products that sell, and complaints about broken, wrong or bad items.",
    posts: ["Every product that reaches 5 sales: the 8-point quality checklist (bot)", "Damaged, bad quality, wrong item, missing item or not as described, once CS logs the refund (bot)"],
    example: (who) => ({ emoji: EMOJI["quality-check"], issue: "Damaged", key: EX_ORDER, wrong: "the zipper arrived broken.", details: ["Product: Oversized Wool Coat (M)", "Tracking: YunExpress YT1234567890"], need: `${who}: what went wrong and what you do so it doesn't happen again (CS adds the customer's photos in this thread).`, within: "48 h", done: "answered" }),
    supplier: ["Quality check: send the 8 points as photos and answers in the thread within 48 h.", "Complaint: reply within 48 h with what went wrong and how you prevent it."],
    cs: ["Get a photo, log the refund or store credit with the exact reason (the bot posts it), then add the photo in that post's thread.", "Broken or wrong item: full refund or a new item, never the goodwill ladder."],
    done: "checklist complete / complaint answered",
    reminders: "after 48 h, then every 24 h, at most 3",
  },
  sizing: {
    title: "SIZING: size problems",
    purpose: "Items that are too small, too big, or the wrong size was sent.",
    posts: ["Refunds logged as too small, too big or wrong size received (bot)"],
    example: (who) => ({ emoji: EMOJI.sizing, issue: "Too small", key: EX_ORDER, wrong: "the customer normally wears M, the M is like an S.", details: ["Product: Ribbed Knit Dress (M)", "Tracking: YunExpress YT1234567890"], need: `${who}: the real measurements of this size, and check the right size was packed.`, within: "48 h", done: "answered" }),
    supplier: ["Reply within 48 h with the real measurements of that size and check the right size was packed."],
    cs: ["Log the refund with the exact sizing reason and the customer's size in the note: the bot posts it.", "Wrong size sent = supplier error: full remedy for the customer.", "Give the measurements to Keano to fix the size chart."],
    done: "answered",
    reminders: "none: CS follows up",
  },
  "price-deductions": {
    title: "PRICE DEDUCTIONS: volume price requests",
    purpose: "Asking for a better price when a product sells a lot.",
    posts: ["A product that sold 20 units in 30 days (bot). At 60 units the bot asks again as a reply in the same thread."],
    example: (who) => ({ emoji: EMOJI["price-deductions"], issue: "Volume price request", key: productKey("Oversized Wool Coat", "Walsh & Farley"), wrong: "nothing wrong: we sold *24 units* in 30 days and pay *$18.40* per unit now.", need: "your best price at this volume, as: `Old price | New price | Supplier | Valid from`", within: "48 h", done: "price agreed" }),
    supplier: ["Reply in the thread within 48 h in this exact format: `Old price | New price | Supplier | Valid from` (we read it automatically)."],
    cs: ["Nothing to do. Keano follows these up."],
    done: "price agreed",
    reminders: "1 reminder after 48 h",
  },
  "supplier-payments": {
    title: "SUPPLIER PAYMENTS: we paid more than agreed",
    purpose: "Only when we were quoted or billed MORE than the quote or the agreed price. Paying less is never posted.",
    posts: ["Orders billed above the quote (bot)", "Products quoted or billed above the agreed price (bot)"],
    example: (who) => ({ emoji: EMOJI["supplier-payments"], issue: "Charged above quote", key: "`Walsh & Farley | 2 orders`", wrong: "we were billed more than the quoted price. Total too much: *+$6.40*.", details: ["`Order # | Too much (USD) | Reason`", "#1145 | $3.20 | Charged above quote ($21.60 vs $18.40)"], need: `${who}: credit the difference on the next invoice.`, within: "48 h", done: "credited" }),
    supplier: ["Correct the price and credit the difference on the next invoice; confirm in the thread."],
    cs: ["Nothing to do. Keano checks the credit on the next invoice."],
    done: "credited / corrected",
    reminders: "each order is listed only once; Keano checks the credit on the next invoice",
  },
  "supplier-discussions": {
    title: "SUPPLIER DISCUSSIONS: questions without an order",
    purpose: "Product, stock or alternative questions that are not about one order.",
    posts: ["Issues from the USAdrop Issues page without an order number (bot); messages, Keano's decision and \"resolved\" come as replies"],
    example: (who) => ({ emoji: EMOJI["supplier-discussions"], issue: "Out of stock", key: productKey("Oversized Wool Coat", "Walsh & Farley"), wrong: "black M is out of stock for 2 weeks.", details: ["Alternative: https://example.com/similar-coat"], need: `${who}: your answer or alternative on the page; Keano's decision follows in this thread.`, within: "24 h", done: "resolved" }),
    supplier: ["Answer in the thread or on the USAdrop Issues page; wait for Keano's decision in the thread."],
    cs: ["Nothing to do. Order problems never go here: use open orders, address errors, order updates or quality check."],
    done: "resolved",
    reminders: "messages, the decision and \"resolved\" come as replies",
  },
}

const list = (xs: string[]) => xs.map((x) => `   • ${x}`)

// ShipGoods has no dashboard login: their channels are one way (our info → ShipGoods), so nothing in their pinned post
// points to a dashboard page. USAdrop works in the dashboard too: their chat and their login are one living thing.
const DASHBOARD = /USAdrop Issues|the page|on the page/i
export function pinnedText(topic: Topic, supplierName: string): string {
  const usadrop = supplierName === "USAdrop"
  const base = PIN[topic]
  const p: Pin = usadrop ? base : {
    ...base,
    posts: base.posts.filter((x) => !DASHBOARD.test(x)).length ? base.posts.filter((x) => !DASHBOARD.test(x)) : ["Questions from us about products or stock that are not about one order"],
    supplier: base.supplier.map((x) => (DASHBOARD.test(x) ? "Answer in the thread; we reply in the same thread." : x)),
    example: (who) => { const e = base.example(who); return { ...e, need: e.need.replace(/ on the page; Keano's decision follows in this thread\./, "; we reply in this thread.") } },
  }
  const sync = usadrop
    ? "*USAdrop + dashboard = one:* everything here is also on your dashboard login (USAdrop Issues, Ready for Quotation), and your replies and ✅ here show on our dashboard."
    : "*ShipGoods:* you don't need the dashboard. Everything you need comes here in Slack; just answer in the thread."
  return [
    `${EMOJI[topic]} *${p.title}*`,
    `_Pinned · how this channel works · kept up to date by the dashboard_`,
    "",
    `*What this chat is for:* ${p.purpose}`,
    "",
    "*What gets posted here:*",
    ...list(p.posts),
    "",
    "*Every message looks exactly like this:*",
    ...slackPost(p.example(supplierName)).split("\n").map((l) => `> ${l}`),
    "",
    `*${supplierName}, what you do:*`,
    ...list([...p.supplier, "Always answer IN THE THREAD of the post, never as a new message."]),
    "",
    "*Customer service (Angel), what you do:*",
    ...list(p.cs),
    "",
    "*Posting yourself (CS or supplier)?* Use the same 4 lines: EMOJI *ISSUE* · `#Order | Store | Order date` / *What's wrong:* … / *What we need:* … / Reply in this thread within … · ✅ = …",
    `*Never twice:* one post per order or product. Anything later is a reply in its thread (⏰ Reminder, 🔄 Update, ✅ Solved). Reminders: ${p.reminders}.`,
    `*✅ on the post* = ${p.done}.`,
    sync,
  ].join("\n")
}

export function pinnedTextAngel(): string {
  const ex = slackPost({ emoji: EMOJI.dispute, issue: "Chargeback", key: EX_ORDER, wrong: "the customer disputed EUR 89.95 with the bank (product not received). *Evidence due 20 Dec 2026 (7 days left).*", need: "Angel: don't offer money or argue with the customer. Tell Keano today, collect tracking, proof of delivery and the emails on the Disputes page and send it before the deadline.", done: "evidence sent" })
  return [
    `${EMOJI.dispute} *CS-ANGEL: customer service with Angel*`,
    `_Pinned · how this channel works · kept up to date by the dashboard_`,
    "",
    "*What this chat is for:* questions about customer emails and replies, and alerts for chargebacks and inquiries.",
    "",
    "*What gets posted here:*",
    ...list(["Every new chargeback or inquiry (Shopify Payments) with the amount, reason and evidence deadline (bot)", "Your questions about an email: the order number and your draft (CS)"]),
    "",
    "*Every message looks exactly like this:*",
    ...ex.split("\n").map((l) => `> ${l}`),
    "",
    "*Customer service (Angel), what you do:*",
    ...list(["Dispute: tell Keano the same day, collect the evidence on the Disputes page and send it before the deadline. ✅ on the post when it's sent.", "Not sure how to answer an email: post the order number and your draft here.", "Supplier problems never go here: use the supplier channels."]),
    "",
    "*Never twice:* one post per dispute. Reminders come as replies when 3 days and 24 h are left, then the outcome.",
    "*✅ on the post* = evidence sent / answered.",
  ].join("\n")
}
