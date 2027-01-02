"use client"
// Workflows, in two segments: automated workflows the dashboard runs (schedule, last run, what it found)
// and team workflows the workers run by hand, with the email routing and Slack channel for each.
import { Fragment, useEffect, useState } from "react"
import { CS_POLICY, CS_RULES, CS_FLOWS, CS_OPEN, PLAYBOOK_URL } from "@/lib/cs-handbook"
import SlackThreadsPanel from "@/components/SlackThreadsPanel"
import SupplierCasesPanel from "@/components/SupplierCasesPanel"
import Link from "next/link"
import { PageShell } from "@/components/PageShell"
import { Panel, Badge, Notice, Loading, TH, TD, ROW_BORDER } from "@/components/ui"
import { More } from "@/components/Section"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { loadTodoCounts, sendTodoCounts } from "@/lib/todo-pages"

type Run = { id: number; started_at: string; completed_at: string | null; status: string; revenue_rows: number | null; spend_rows: number | null; cogs_rows: number | null; error: string | null }
type Data = {
  unread?: string[] // reads that failed: those counts are not shown as 0
  refreshRuns: Run[]
  refreshError: string | null
  risky: { now: number; notTold: number }
  qualityOpen: number
  priceAsked: number
  commslayer: number
  scans24h: { total: number | null; failed: number | null; last: string | null }
}
type Tone = "green" | "amber" | "red" | "grey" | "blue"

// Slack channel SOPs (owner, 13 Dec 2026: "for our customer support for all our slackchannels make workflows sop for how
// each chat works and what they should do"). Every supplier topic has two twin channels: USAdrop (#usadrop-…) for the Google
// stores from their switch order on (W&F #1133, C&C #1064, S&A #51037, Helen Downey all) and ShipGoods (no prefix) for Lumé
// and older Google orders. The order number decides the channel (src/lib/slack-channels.ts). Bot posts come from the
// "PnL Coach Report" app, every 2 hours 08:45–20:45 (Amsterdam) unless said otherwise.
type SlackSop = {
  ch: string // channel name(s)
  what: string // what the chat is for
  bot: string // what the dashboard posts by itself ("" = nothing)
  format?: string // the pinned format / what a bot post looks like (only where known)
  steps: string[] // what the team does
  done: string // when it's finished
  check: string // when to look
}
const SLACK_SOP: { group: string; note: string; channels: SlackSop[] }[] = [
  {
    group: "Team",
    note: "Our own channels. No supplier in them.",
    channels: [
      {
        ch: "#cs-angel",
        what: "Customer service with Angel: questions about emails, replies and customers, and dispute alerts.",
        bot: "Every new chargeback or inquiry (Shopify Payments) is posted here once: store, order, amount, reason and the evidence deadline. Replies in its thread when 3 days and 24 hours are left and nothing is sent yet, and once with the outcome (won / lost).",
        steps: [
          "Ask here when you're not sure how to answer an email.",
          "Paste the email (or the order number) and your draft; Angel checks it.",
          "Dispute alert: tell Keano the same day, collect the evidence on the Disputes page and send it before the deadline. Reply \"sent\" in its thread.",
        ],
        done: "Angel answered; you sent the reply to the customer.",
        check: "Start of shift, then every 2 hours",
      },
    ],
  },
  {
    group: "Supplier chats: USAdrop (#usadrop-…, Google stores: Walsh & Farley, Carter & Collins, Susan & Allen, Maeve & Shelby) and ShipGoods (same name without usadrop-, Lumé only)",
    note: "Owner, 13 Dec 2026: customer problems only reach Angel, so Angel posts them in the supplier chat herself and replies there. One message per order, every reply in that order's thread. The bot only posts its own automatic checks. Google store order = #usadrop-… chat, Lumé order = the chat without usadrop-. Old Google orders from before the switch (W&F before #1133, C&C before #1064, S&A before #51037) go to the ShipGoods chat. No emojis.",
    channels: [
      {
        ch: "#usadrop-open-orders · #open-orders",
        what: "Orders that are not shipped yet, and cancel or change before shipping (size, colour).",
        bot: "NOT SHIPPED: a paid order with no tracking after 3 days gets its own message. One reminder in its thread on day 5. An order that still waits for its quote only gets the NO QUOTE message. The message updates by itself when tracking appears.",
        steps: [
          "Read the supplier's answer (ship date) in each thread and tell the customer. Never guess a ship date: only the date the supplier gave.",
          "7 days and still not shipped: offer a full refund or to wait.",
          "Customer asks where a not-shipped order is and the bot has no message yet: post it here: order · store – customer asks for the ship date.",
          "Customer cancels: check Shopify it isn't shipped, refund in full (no fees), then post right away: 1016 · Carter & Collins – cancelled, please don't ship.",
          "Customer wants another size or colour before shipping: 1003 · Walsh & Farley – customer wants size M instead of S.",
          "Cancel or change: wait for the supplier's answer in the thread (done / already shipped / can intercept), then tell the customer. Already shipped: return and reorder (no exchanges).",
        ],
        done: "Tracking in Shopify (Status: done), or the supplier answered done on a cancel/change.",
        check: "Start of shift, then every 2 hours",
      },
      {
        ch: "#usadrop-order-updates · #order-updates",
        what: "Shipped orders with a problem: stuck tracking, lost, delivered but not received, returned to sender.",
        bot: "TRACKING STUCK: 17TRACK shows no movement for 3 days, an exception or a return. The message updates by itself when the parcel moves or is delivered.",
        format: "Angel posts one new message per order, like on WhatsApp: order number · store – the problem in a few words. Example: 1123 · Walsh & Farley – received the wrong colour, it should be navy. Photos and the address block go in that thread.",
        steps: [
          "Customer says it never arrived, the tracking is stuck, or it went back: post it here yourself. Example: 1019 · Walsh & Farley – customer did not receive it, tracking says delivered.",
          "The bot already has a message for that order? Reply in that thread instead. Never post the same order twice.",
          "Tell the customer we are checking with the delivery company, then pass on the supplier's answer.",
          "Lost = new item or full refund (never the goodwill ladder). Returned because of a wrong address: the supplier says the resend price; ask Keano for a payment link.",
        ],
        done: "Delivered, or resent with new tracking: the message says Status: done.",
        check: "Start of shift, then every 2 hours",
      },
      {
        ch: "#usadrop-address-errors · #address-errors",
        what: "Orders that can't ship because the address is wrong or incomplete.",
        bot: "One message per order from Shopify's address check (USAdrop: within 15 minutes, day and night) or ShipGoods' address-error feed. The supplier is asked to keep the order on hold and Angel is tagged to email the customer.",
        format: "New address = the labelled block: Full Name / Street Address / Apartment / City / State / ZIP Code / Country.",
        steps: [
          "Email the customer the same day, from the store's inbox. Not emailed after a day = one reminder in the thread.",
          "Customer answers: put the new address in that order's thread (the labelled block). Was the address right? Write \"address is right\". The bot then tells the supplier to ship.",
          "It shipped while it was on hold: the message stays open. Ask the customer if the address is right and answer in the thread.",
          "Customer wants a different address before it ships (no bot message): change it in Shopify, then post it here yourself: 51021 · Susan & Allen – change address, with the labelled block under it.",
        ],
        done: "The supplier ships after your answer in the thread; the message says Status: done.",
        check: "Start of shift, then every 2 hours",
      },
      {
        ch: "#usadrop-quality-check · #quality-check",
        what: "Wrong, broken, damaged or missing items, and best-seller checks.",
        bot: "BEST SELLER: a product that sells 5 times in 7 days gets a check (photos, video and 5 answers from the supplier), max 3 waiting per supplier. Customer problems are not posted by the bot: Angel posts them.",
        format: "Angel posts one new message per order, like on WhatsApp: order number · store – the problem in a few words. Example: 1123 · Walsh & Farley – received the wrong colour, it should be navy. Photos and the address block go in that thread.",
        steps: [
          "Get a photo from the customer first (circle the damage).",
          "Post it: 1123 · Walsh & Farley – received the wrong colour, it should be navy. Put the photo in the thread.",
          "Supplier asks \"need photo\" or \"could you circle it\": add it in the same thread.",
          "Never the goodwill ladder for defects or wrong items: full refund or a new item. Log the refund on the Refunds page with the real reason (it goes on the supplier's weekly credits list).",
        ],
        done: "Resend with tracking, or the supplier answered and the customer is helped.",
        check: "Start of shift, then every 2 hours",
      },
      {
        ch: "#usadrop-sizing · #sizing",
        what: "Size problems: runs small, runs big, wrong size sent (Lumé: frame too small or wide, wrong frame).",
        bot: "",
        format: "Angel posts one new message per order, like on WhatsApp: order number · store – the problem in a few words. Example: 1123 · Walsh & Farley – received the wrong colour, it should be navy. Photos and the address block go in that thread.",
        steps: [
          "Post it: 1131 · Susan & Allen – size M runs small, customer is normally M (chest 96 cm). Give the size ordered and what the customer says.",
          "Wrong size sent = supplier's mistake: full remedy for the customer, photo of the label in the thread.",
          "The supplier answers with the real measurements in the thread; pass them to Keano to fix the size chart.",
          "Already delivered and fits badly: no exchanges (return and reorder), or the goodwill ladder.",
        ],
        done: "The supplier sent the measurements, or the resend has tracking.",
        check: "Once a day",
      },
      {
        ch: "#usadrop-price-deductions · #price-deductions",
        what: "Better prices: products that cost us too much (COGS above 32%), products that sell 20+ in 30 days, and (USAdrop) Coach Kevin's quotation alert for products without a price.",
        bot: "One list a week per supplier, on Monday in their morning: the 10 products that sold most in the last 30 days and need a lower price (20 or 60 sold, COGS above 32%, the old supplier was cheaper, or the exact same product is much cheaper on 1688, with the link). They answer per line number in the thread. No answer after 3 days: a line on Keano's To-do. Keano decides on the dashboard. Agreed prices are checked on every invoice. USAdrop: \"N products ready for quotation\" at most once a day.",
        steps: ["Nothing to do for Angel. A supplier question here: tag Keano."],
        done: "Keano decided.",
        check: "Owner: once a day",
      },
      {
        ch: "#usadrop-supplier-payments · #supplier-payments",
        what: "The weekly credits message: what the supplier billed too much, and refunds that were the supplier's fault.",
        bot: "One message per supplier per week.",
        steps: ["Nothing to do for Angel. Log refunds with the real reason, so the supplier's mistakes end up on this list."],
        done: "The credit is on the invoice.",
        check: "Owner: once a week",
      },
      {
        ch: "#usadrop-supplier-discussions · #supplier-discussions",
        what: "Everything for the supplier that isn't about one order: stock, similar styles, colour differences, processes. Also announcements: holidays, delays, new rules (holidays pause the deadlines).",
        bot: "A colour or size the supplier doesn't have is turned off in our store by itself, with one message here. After 7 days the bot asks if it's back in stock (one reminder after 48 hours). Yes = on sale again by itself, no = asked again 7 days later.",
        steps: ["Order problems never go here: use the order chats above.", "Out of stock: nothing to do. An answer the bot can't read is under Needs us on Supplier chats.", "A product question from a customer (real photo, measurements, stock): post the product link and the exact question."],
        done: "The supplier answered in the thread.",
        check: "Once a day",
      },
    ],
  },
  {
    group: "Owner only",
    note: "Not for the team.",
    channels: [
      { ch: "#ascend-keano", what: "Coach Kevin (Ascend).", bot: "", format: "", steps: [], done: "", check: "" },
      { ch: "#oak_keano_walsh-and-farley", what: "OAK Media, Walsh & Farley ads.", bot: "The daily P&L image at 09:00.", format: "", steps: [], done: "", check: "" },
      { ch: "#keano-saabir", what: "Meta media buying with Saabir.", bot: "", format: "", steps: [], done: "", check: "" },
    ],
  },
]

// What to do with each type of email, in steps, and where to post it in Slack.
// How the Commslayer AI agent ("Customer Care") handles each email type in all four store inboxes
// (Susan & Allen, Carter & Collins, Walsh & Farley, Lumé). Replies wait for approval; labels and notes run at once.
// Matches the Commslayer setup of 8 Dec 2026; change it here when Commslayer changes.
type AiMode = "auto" | "draft" | "escalate" | "team" | "none"
const AI_MODE: Record<AiMode, { label: string; tone: Tone; what: string }> = {
  auto: { label: "Automatic", tone: "green", what: "The AI sends the answer by itself. Nothing to do." },
  draft: { label: "Draft ready", tone: "blue", what: "The AI wrote the answer. Read it, fix it if needed, then send." },
  escalate: { label: "AI escalates", tone: "red", what: "The AI marks it urgent, adds a label and a note, and hands it to you. Its short reply is a draft: read and send." },
  team: { label: "You write it", tone: "amber", what: "No AI. You do the steps yourself." },
  none: { label: "No reply", tone: "grey", what: "Close it. Nothing to send." },
}

const MAIL: { type: string; ai: AiMode; spot: string; steps: string[]; slack: string; href?: string }[] = [
  {
    type: "Where is my order?",
    ai: "draft",
    spot: "\"Where is my order\", \"tracking\", \"not arrived\"",
    steps: [
      "Open the order and check the tracking.",
      "Tracking is moving: send the tracking link (approve or fix the AI draft).",
      "No movement for 7 days, or it says delivered but the customer has nothing: follow \"Lost or late parcel\".",
    ],
    slack: "Nothing to post",
    href: "/inbox-queue",
  },
  {
    type: "Cancel my order",
    ai: "draft",
    spot: "Shopify cancel request, \"cancel my order\"",
    steps: [
      "Check in Shopify if the order is shipped.",
      "Not shipped: cancel it and refund the full amount. No fees.",
      "Right away: post it in #usadrop-open-orders (Google stores) or #open-orders (Lumé): 1016 · Carter & Collins – cancelled, please don't ship. If the order already has a message, reply in its thread.",
      "Already shipped: send the returns email.",
      "Write it down on the Refunds page.",
    ],
    slack: "#usadrop-open-orders · #open-orders",
    href: "/refunds",
  },
  {
    type: "Change my address or size",
    ai: "draft",
    spot: "\"Wrong address\", \"change my address\", \"different size\"",
    steps: [
      "Check in Shopify if the order is shipped.",
      "Already shipped: no change possible. Address: tell the customer and watch the tracking. Size: no exchanges, return and reorder.",
      "Not shipped, address: change it in Shopify, then post it in #usadrop-address-errors or #address-errors: order · store – change address, with the labelled address block.",
      "Not shipped, size or colour: post it in #usadrop-open-orders or #open-orders: 1003 · Walsh & Farley – customer wants size M instead of S.",
      "Wait for the supplier's OK in the thread, then confirm to the customer.",
    ],
    slack: "Address: #usadrop-address-errors · #address-errors. Size or colour: #usadrop-open-orders · #open-orders",
  },
  {
    type: "I want my money back",
    ai: "draft",
    spot: "\"Return\", \"refund\", \"doesn't fit\", \"don't like it\"",
    steps: [
      "Check the order was delivered less than 30 days ago.",
      "We don't do exchanges. They return it and order again.",
      "First offer Stage 1: 10% refund OR 60% store credit. They keep the item.",
      "They say no: offer Stage 2: 20% refund OR 80% store credit.",
      "They say no again: offer Stage 3: 30% refund OR 100% store credit.",
      "They still say no: send the returns email for a full refund after return.",
      "Want to give more than Stage 3? Ask Keano first.",
      "Write it down on the Refunds page.",
    ],
    slack: "Ask Keano (only for more than Stage 3)",
    href: "/refunds",
  },
  {
    type: "Broken, wrong or damaged item",
    ai: "draft",
    spot: "\"Broken\", \"wrong size sent\", \"damaged\", photos",
    steps: [
      "Ask for a photo of the item.",
      "Do NOT offer Stage 1, 2 or 3. They get a full refund or a new item.",
      "Log it on the Refunds page with the exact reason (Damaged, Bad quality, Wrong item…) and what happened.",
      "Post it yourself in #usadrop-quality-check or #quality-check: order · store – what is wrong. Put the customer's photo in that thread.",
    ],
    slack: "#usadrop-quality-check (Google stores) or #quality-check (Lumé)",
    href: "/risky-products",
  },
  {
    type: "Chargeback or PayPal claim",
    ai: "escalate",
    spot: "\"My bank\", \"dispute\", \"PayPal claim\", \"chargeback\"",
    steps: [
      "Do not offer money and do not argue in the email.",
      "Add the \"dispute\" label to the conversation.",
      "Send Keano the order number the same day.",
      "Open the Disputes page and collect tracking, proof of delivery and the emails.",
      "Send it before the deadline on the Disputes page.",
    ],
    slack: "Tell Keano the same day",
    href: "/disputes",
  },
  {
    type: "Very angry or threatens a lawyer",
    ai: "escalate",
    spot: "\"Lawyer\", \"scam\", \"report you\", \"trading standards\"",
    steps: [
      "Send only the short reply: \"We are looking into this and will get back to you.\"",
      "Do not promise anything.",
      "Tell Keano and wait for an answer.",
    ],
    slack: "Tell Keano",
    href: "/inbox-queue",
  },
  {
    type: "Bad review (Trustpilot)",
    ai: "team",
    spot: "Trustpilot email, 1 to 3 stars",
    steps: [
      "Find the customer's order.",
      "Fix their problem by email first.",
      "Reply to the review within 24 hours.",
      "Never offer anything to change or delete a review.",
    ],
    slack: "Tell Keano",
  },
  {
    type: "Email from the supplier (USAdrop or ShipGoods)",
    ai: "team",
    spot: "Invoices, prices, stock, tracking",
    steps: [
      "Compare the price with the quote sheet.",
      "Price is higher than the quote: follow \"Supplier charged too much\". Lower: nothing to do.",
      "Stock or tracking problem: post it in Slack.",
    ],
    slack: "#supplier-discussions · tracking: #order-updates",
    href: "/cogs-invoices",
  },
  {
    type: "Email from Google (Merchant Center or Ads)",
    ai: "team",
    spot: "Products disapproved, account warning, suspension",
    steps: [
      "Do not click anything and do not change settings.",
      "Take a screenshot.",
      "Send it to Keano. Account suspended = write URGENT.",
    ],
    slack: "Tell Keano",
    href: "/gmc-health",
  },
  {
    type: "Email from Shopify or payments",
    ai: "team",
    spot: "Payout on hold, Shopify Payments, app bills, store warnings",
    steps: [
      "Do not change anything.",
      "Send it to Keano.",
    ],
    slack: "Tell Keano",
  },
  {
    type: "Newsletters",
    ai: "none",
    spot: "Klaviyo, Instagram, TikTok, ChatGPT, Whop, Simprosys",
    steps: ["Close it. No reply needed."],
    slack: "Nothing to post",
  },
  {
    type: "Spam and sales offers",
    ai: "none",
    spot: "Agencies, SEO offers, strangers asking to \"collab\"",
    steps: [
      "Mark it as spam. Don't reply.",
      "Real influencer or brand asking to work with us: tell Keano.",
    ],
    slack: "Tell Keano (only real requests)",
  },
]

// Workflows the team runs by hand, in steps. The link opens the page they work on.
const TEAM: { name: string; steps: string[]; when: string; slack: string; href?: string }[] = [
  {
    name: "Check the inbox",
    when: "Start of shift, then every 2 hours",
    steps: [
      "New to this? Read \"Customer support: the full handbook\" below first: store promises, the rules and what to do per question.",
      "Open Inbox Queue. Start with the oldest email.",
      "The AI already wrote a draft (all 4 stores). Read it. Good: send it. Wrong: fix it, then send. Makes no sense: delete it and write your own.",
      "Marked urgent by the AI (chargeback, PayPal claim, lawyer): do these first.",
      "Handed over to you by the AI, or the customer wrote back after that: no new draft. Write the reply yourself.",
      "Not sure what to do? Look in the email table below.",
      "No customer should wait more than 2 hours.",
    ],
    slack: "Nothing to post",
    href: "/inbox-queue",
  },
  {
    name: "Check the Slack supplier channels",
    when: "Start of shift, then every 2 hours",
    steps: [
      "New customer problem: post it yourself in the right chat, one message per order: order number · store – problem.",
      "Open the order chats (open-orders, order-updates, address-errors, quality-check, sizing): read the supplier's answers in each order's thread and update the customer.",
      "Address errors: email every new customer the same day (the email is in the thread).",
      "Always reply in the order's thread, never a second message for the same order.",
      "What each channel is for and what to do: see \"Slack channels: how each chat works\" below.",
    ],
    slack: "Answer in the threads",
    href: "#slack-sop",
  },
  {
    name: "Write down refunds",
    when: "After every refund",
    steps: [
      "Open the Refunds page.",
      "Add the order number, amount, the exact reason from the list and stage (1, 2 or 3), plus what happened in your own words.",
      "Pick the real reason: the supplier's mistakes go on their weekly credits list. (Logging is not posted to Slack: post the problem in the supplier chat yourself.)",
      "Do it the same day.",
    ],
    slack: "Nothing to post",
    href: "/refunds",
  },
  {
    name: "Ask before a big refund",
    when: "When you want to give more than Stage 3",
    steps: [
      "Send Keano: order number, amount, reason.",
      "Wait for a yes. Don't send anything before that.",
      "Give the refund and write it down on the Refunds page.",
    ],
    slack: "Tell Keano",
    href: "/refunds",
  },
  {
    name: "Lost or late parcel",
    when: "No tracking update for 7 days",
    steps: [
      "Post it in #usadrop-order-updates or #order-updates: order · store – no movement since (date). If the bot already posted it, reply in that thread.",
      "Tell the customer we are checking with the delivery company.",
    ],
    slack: "#usadrop-order-updates · #order-updates",
    href: "/supplier-cases",
  },
  {
    name: "Broken or wrong item",
    when: "When a customer complains",
    steps: [
      "Get a photo from the customer.",
      "Log the refund with the exact reason (Damaged, Bad quality, Wrong item…) and what happened.",
      "Post it in the quality-check chat: order · store – what is wrong, and the photo in the thread.",
      "Same product, 2 complaints in 7 days: it shows on Risky Products. Tell the supplier.",
    ],
    slack: "#usadrop-quality-check (Google stores) or #quality-check (Lumé)",
    href: "/risky-products",
  },
  {
    name: "Chargeback",
    when: "Check every day",
    steps: [
      "Send Keano the new chargeback the same day.",
      "Open Disputes. Collect tracking, proof of delivery and the emails.",
      "Send it before the deadline. Less than 3 days left = do it first.",
    ],
    slack: "Tell Keano the same day",
    href: "/disputes",
  },
  {
    name: "Supplier charged too much",
    when: "When COGS Invoices shows Above quote",
    steps: [
      "Nothing to send: the order goes on the supplier's weekly \"Supplier credits\" message by itself, once.",
      "Read what they answer in that thread.",
      "Charged less than the quote: nothing to do.",
    ],
    slack: "#usadrop-supplier-payments (Google stores) or #supplier-payments (ShipGoods)",
    href: "/cogs-invoices",
  },
  {
    name: "Google or Shopify warning",
    when: "When the email comes in",
    steps: [
      "Take a screenshot.",
      "Send it to Keano.",
      "Don't click appeal and don't change settings.",
    ],
    slack: "Tell Keano",
    href: "/gmc-health",
  },
  {
    name: "Take bad products offline",
    when: "Once a week",
    steps: [
      "Open Drafting System and use the numbers on Product Performance.",
      "Follow the rules from top to bottom. The first rule that fits decides.",
      "Max 50 products offline per store per day.",
      "Write down product, date and rule number.",
    ],
    slack: "Tell Keano",
    href: "/product-actions?tab=drafting",
  },
  {
    name: "Put new products online",
    when: "Every day",
    steps: [
      "New products are added as draft (offline).",
      "Put 10 per store online each day. Not more.",
    ],
    slack: "Nothing to post",
    href: "/product-importer",
  },
  {
    name: "End of shift",
    when: "Before you stop",
    steps: [
      "Send Keano: how many emails you handled.",
      "How many refunds and the total amount.",
      "What is still open or waiting on the supplier.",
    ],
    slack: "Tell Keano",
  },
]
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—")

// Owner: post (or update) the pinned "how this channel works" post in every Slack channel.
// It sits on the right of the "Slack channels" panel (owner, 17 Dec 2026: every button once, in the same place); what it
// does is in its title (hover). What it sends is unchanged.
function PinnedButton() {
  const [busy, setBusy] = useState(false)
  const [out, setOut] = useState<string | null>(null)
  const run = async () => {
    setBusy(true); setOut(null)
    try {
      const r = await fetch("/api/slack/pinned?unpin_old=1", { method: "POST" })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      const res = (j.results || []) as { channel: string; action: string; error?: string }[]
      const bad = res.filter((x) => x.error)
      setOut(`${res.length - bad.length} of ${res.length} channels done.${bad.length ? ` Problems: ${bad.map((x) => `#${x.channel}: ${x.error}`).join(" · ")}` : ""}`)
    } catch (e) {
      setOut(e instanceof Error ? e.message : String(e))
    } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-3 text-[12px] max-w-[560px]" style={{ color: "var(--text-muted)" }}>
      {out && <span className="whitespace-normal" style={{ color: "var(--text)" }}>{out}</span>}
      <button
        onClick={run}
        disabled={busy}
        title={'Owner only. Posts the "how this channel works" explanation in all 17 channels and pins it, and unpins the old pinned posts; running it again edits the same post.'}
        className="rounded-md px-3 py-1.5 font-semibold"
        style={{ border: "1px solid var(--border)", color: "var(--text)", opacity: busy ? 0.6 : 1 }}
      >
        {busy ? "Updating Slack…" : "Update the pinned posts in Slack"}
      </button>
    </div>
  )
}

export default function WorkflowsPage() {
  const [data, setData] = useState<Data | null>(null)
  const [todos, setTodos] = useState<number | null>(null)
  const [disputes, setDisputes] = useState<{ act: number; urgent: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Filter for the refresh history: the "Show" filter above it (also from the URL: ?show=today|failed)
  const [show, setShow] = useState<"all" | "today" | "failed">("all")
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "today" || v === "failed") setShow(v)
  }, [])

  useEffect(() => {
    fetch("/api/workflows").then((r) => r.json()).then((d) => { if (d.error) throw new Error(d.error); setData(d) }).catch((e) => setError(e instanceof Error ? e.message : String(e)))
    // The To-do badge's number: rows of all three sources (must-dos, page issues, calendar), grouped like the To-do page.
    // It counted only /api/todos items one by one, so it differed from the badge and the page (audit, 20 Dec 2026).
    loadTodoCounts(null).then((v) => {
      if (!v) return setTodos(null)
      sendTodoCounts(v) // the menu shows the same number
      setTodos(v.counts["/todos"] || 0)
    }).catch(() => setTodos(null))
    fetch("/api/disputes").then((r) => r.json()).then((d) => {
      if (d.error) throw new Error(d.error) // not read is never "0 to answer" (audit, 22 Dec 2026)
      const act = (d.disputes || []).filter((x: { status: string; evidence_sent?: boolean }) => /needs_response/i.test(x.status) && !x.evidence_sent)
      const urgent = act.filter((x: { evidence_due_by: string | null }) => x.evidence_due_by && Date.parse(x.evidence_due_by) - Date.now() < 3 * 86400000).length
      setDisputes({ act: act.length, urgent })
    }).catch(() => setDisputes(null))
  }, [])

  const runs = data?.refreshRuns || []
  const today = new Date().toISOString().slice(0, 10)
  const runsToday = runs.filter((r) => r.started_at.slice(0, 10) === today)
  const failed = runs.filter((r) => r.status === "error" || r.status === "partial")
  const last = runs[0]
  const historyRows = show === "today" ? runsToday : show === "failed" ? failed : runs.slice(0, 30)
  const lastTone: Tone = !last ? "grey" : last.status === "success" ? "green" : last.status === "running" ? "blue" : last.status === "partial" ? "amber" : "red"

  const rows: { name: string; what: string; when: string; status: [string, Tone]; result: string; href?: string }[] = data ? [
    {
      name: "Hourly data refresh",
      what: "Brings new numbers into the dashboard: Shopify sales and orders, ad spend (Windsor), COGS (supplier: ShipGoods bills, plus USAdrop quotes for the switched Google stores), visits and refunds.",
      when: "Every hour. ShipGoods costs and product lists 20 minutes later · runs by itself (Vercel)",
      status: [last ? (last.status === "success" ? "Ran OK" : last.status === "running" ? "Running" : last.status === "partial" ? "Partly failed" : "Failed") : "Not run yet", lastTone],
      result: last ? `${when(last.started_at)} · ${last.revenue_rows ?? 0} revenue, ${last.spend_rows ?? 0} spend, ${last.cogs_rows ?? 0} COGS rows${last.error ? ` · ${last.error.slice(0, 120)}` : ""}` : "—",
      href: "/daily-report",
    },
    {
      name: "Competitor and product list scan",
      what: "Checks the competitor stores we have not checked for the longest time. Updates our own product lists. Rebuilds Product Ideas.",
      when: "Every day at 05:30 UTC · runs by itself (Vercel)",
      // total null = the count didn't answer in time (busy database during the full scan): never show a wrong 0
      status: data.scans24h.total == null && data.scans24h.last ? ["Ran (count not available right now)", "green"] : data.scans24h.total ? [data.scans24h.failed ? `${data.scans24h.failed} failed` : "Ran OK", data.scans24h.failed ? "amber" : "green"] : ["No scan in 24 hours", "amber"],
      result: data.scans24h.total == null && data.scans24h.last ? `Stores were checked in the last 24 hours · last one ${when(data.scans24h.last)} · the count didn't load (busy database), try again later` : data.scans24h.total ? `${data.scans24h.total} stores checked in the last 24 hours · last one ${when(data.scans24h.last)}` : "No competitor store checked in the last 24 hours.",
      href: "/opportunities",
    },
    {
      name: "To-do list rules",
      what: "Makes the must-do list from our numbers and SOPs: ROAS below break-even, drafting reviews, coach report, refresh problems, season keyword updates.",
      when: "Every time the to-do list loads (To-do, Home or Calendar)",
      status: todos == null ? ["Loading", "grey"] : [todos ? `${todos} open` : "All done", todos ? "amber" : "green"],
      result: todos == null ? "" : `${todos} must-do${todos === 1 ? "" : "s"} still open today`,
      href: "/calendar",
    },
    {
      name: "Risky product alert",
      what: "Marks a product with 2 or more complaints in 7 days (Refunds page + Inbox Queue complaints). It stays on the to-do list until the supplier is told.",
      when: "Right away, every time a refund or complaint is written down",
      status: data.unread?.length ? ["Not read", "amber"] : [data.risky.now ? `${data.risky.now} risky` : "None", data.risky.notTold ? "red" : data.risky.now ? "amber" : "green"],
      result: data.unread?.length ? `Could not read: ${data.unread!.join(", ")}` : data.risky.now ? `${data.risky.notTold} not told to the supplier yet` : "No product has too many complaints",
      href: "/risky-products",
    },
    {
      name: "Quality alert",
      what: "Marks a product when 10% or more of its refunds are for quality, with 20+ sold in 90 days. Then we order a test item or check with the supplier.",
      when: "Always up to date, on Quality Checks",
      status: data.unread?.includes("follow-ups") ? ["Not read", "amber"] : [data.qualityOpen ? `${data.qualityOpen} in follow-up` : "Nothing open", data.qualityOpen ? "amber" : "green"],
      result: data.qualityOpen ? `${data.qualityOpen} product${data.qualityOpen === 1 ? "" : "s"} being checked` : "",
      href: "/quality-checks",
    },
    {
      name: "Inbox reply-time check",
      what: "Reads open CommsLayer conversations. Marks the ones where the customer waits more than 2 hours for us (CS playbook).",
      when: "Always up to date, on Inbox Queue",
      status: data.commslayer ? ["Connected", "green"] : ["Needs CommsLayer token", "red"],
      result: data.commslayer ? `${data.commslayer} CommsLayer account${data.commslayer === 1 ? "" : "s"} connected` : "Add COMMSLAYER_TOKEN in Vercel. The steps are on the Inbox Queue page.",
      href: "/inbox-queue",
    },
    {
      name: "Chargeback deadline check",
      what: "Lists Shopify Payments disputes (chargebacks) with their answer-by date. Due within 3 days = top priority (P1).",
      when: "Always up to date, on Disputes / Chargebacks",
      status: disputes == null ? ["Loading", "grey"] : [disputes.act ? `${disputes.act} to act` : "None open", disputes.urgent ? "red" : disputes.act ? "amber" : "green"],
      result: disputes == null ? "" : disputes.urgent ? `${disputes.urgent} due within 3 days` : "",
      href: "/disputes",
    },
    {
      name: "Volume discount tracker",
      what: "Shows products that sold 20 or 60 units in 30 days. Units come from ShipGoods plus the USAdrop orders of the switched Google stores (from Shopify). Also what we asked the supplier and the prices we agreed.",
      when: "Always up to date, on Price Deductions",
      status: [data.priceAsked ? `${data.priceAsked} waiting on supplier` : "Up to date", data.priceAsked ? "amber" : "green"],
      result: "",
      href: "/price-deductions",
    },
  ] : []

  return (
    <PageShell
      title="Workflows"
      breadcrumb="Workflows"
      description="Top: the tasks the team does by hand, what to do with each email, and who to tell. Bottom: the jobs the dashboard does by itself."
      stats={[
        // Tiles are numbers only (owner, 17 Dec 2026); "today" / "failed" moved to the Show filter above the refresh history
        { label: "Automatic jobs", value: data ? String(rows.length) : "—", sub: `${TEAM.length} team tasks` },
        { label: "Data refreshes today", value: data ? String(runsToday.length) : "—" },
        { label: "Failed (30 days)", value: data ? String(failed.length) : "—", color: failed.length ? "var(--red)" : undefined, sub: "data refreshes" },
        { label: "Last data refresh", value: last ? new Date(last.started_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "—", sub: last ? when(last.started_at) : "" },
      ]}
    >
      {error && <Notice tone="error">Could not load the workflow data: {error}.</Notice>}
      {!data && !error && <Loading>Loading the refresh history…</Loading>}
      {data && (
        <>
          <Panel title="Team workflows (workers use): do these in order" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full table-stack">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Task and steps</th><th className={`${TH} text-left`}>When</th><th className={`${TH} text-left`}>Slack / who to tell</th></tr></thead>
                <tbody>
                  {TEAM.map((w) => (
                    <tr key={w.name} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>
                        <div className="font-medium" style={{ color: "var(--text)" }}>{w.href ? <Link href={w.href} className="hover:underline">{w.name}</Link> : w.name}</div>
                        <div className="mt-1"><ol className="list-decimal pl-4 space-y-0.5 text-[12.5px] max-w-[560px]" style={{ color: "var(--text-muted)" }}>{w.steps.map((x, i) => <li key={i}>{x}</li>)}</ol></div>
                      </td>
                      <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-dim)" }}>{w.when}</td>
                      <td className={`${TD} text-[11.5px] whitespace-nowrap`} style={{ color: "var(--text)" }}>{w.slack}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Emails: what to do, step by step" sub="All 4 stores (S&A, C&C, W&F, Lumé) have the Commslayer AI agent. It writes a draft for every new email; nothing goes to a customer until you send it." pad={false} className="mb-4">
            {/* Legend folded (owner, 17 Dec 2026: "to many text"); each label in the table also says it on hover */}
            <div style={{ padding: "0 var(--space-card) 14px" }}>
              <More label="What the AI labels mean">
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {(Object.keys(AI_MODE) as AiMode[]).map((k) => (
                    <div key={k} className="flex items-center gap-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
                      <Badge tone={AI_MODE[k].tone}>{AI_MODE[k].label}</Badge>
                      <span>{AI_MODE[k].what}</span>
                    </div>
                  ))}
                </div>
              </More>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full table-steps">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Email</th><th className={`${TH} text-left`}>AI (Commslayer)</th><th className={`${TH} text-left`}>Steps</th><th className={`${TH} text-left`}>Slack / who to tell</th></tr></thead>
                <tbody>
                  {MAIL.map((m) => (
                    <tr key={m.type} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>
                        <div className="font-medium" style={{ color: "var(--text)" }}>{m.href ? <Link href={m.href} className="hover:underline">{m.type}</Link> : m.type}</div>
                        <div className="text-[11.5px] max-w-[260px]" style={{ color: "var(--text-dim)" }}>Looks like: {m.spot}</div>
                      </td>
                      <td className={TD}><span title={AI_MODE[m.ai].what}><Badge tone={AI_MODE[m.ai].tone}>{AI_MODE[m.ai].label}</Badge></span></td>
                      <td className={TD}><ol className="list-decimal pl-4 space-y-0.5 text-[12.5px] max-w-[560px]" style={{ color: "var(--text-muted)" }}>{m.steps.map((x, i) => <li key={i}>{x}</li>)}</ol></td>
                      <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text)" }}>{m.slack}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <div id="cs-handbook" />
          <Panel title="Customer support: the full handbook" sub={<>Google stores (Susan & Allen, Carter & Collins, Walsh & Farley). Order of importance: the law first, then the store's published policy, then optional goodwill. Email templates (IDs like C1-transit, D2-S1): <a href={PLAYBOOK_URL} target="_blank" rel="noreferrer" className="font-semibold hover:underline" style={{ color: "#64b5ff" }}>CS playbook → Email templates</a>.</>} pad={false} className="mb-4">
            <div style={{ padding: "0 var(--space-card) 6px" }} className="text-[12.5px] font-semibold"><span style={{ color: "var(--text)" }}>1. What each store promises</span> <span className="font-normal" style={{ color: "var(--text-dim)" }}>(you may give more, never less)</span></div>
            <div className="overflow-x-auto mb-3">
              <table className="w-full table-steps">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Policy</th><th className={`${TH} text-left`}>Susan & Allen (US)</th><th className={`${TH} text-left`}>Carter & Collins (UK)</th><th className={`${TH} text-left`}>Walsh & Farley (IE)</th></tr></thead>
                <tbody>
                  {CS_POLICY.map((r) => (
                    <tr key={r.point} className="row-hover" style={ROW_BORDER}>
                      <td className={`${TD} font-medium text-[12.5px]`} style={{ color: "var(--text)" }}>{r.point}</td>
                      {[r.sa, r.cc, r.wf].map((v, i) => <td key={i} className={`${TD} text-[12px]`} style={{ color: "var(--text-muted)" }}>{v}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: "0 var(--space-card) 6px" }} className="text-[12.5px] font-semibold"><span style={{ color: "var(--text)" }}>2. The rules for every conversation</span></div>
            <div className="grid gap-3 md:grid-cols-2 mb-4" style={{ padding: "0 var(--space-card)" }}>
              {CS_RULES.map((g) => (
                <div key={g.title} className="rounded-lg p-3" style={{ border: "1px solid var(--border)" }}>
                  <div className="text-[12.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>{g.title}</div>
                  <ul className="list-disc pl-4 space-y-0.5 text-[12px]" style={{ color: "var(--text-muted)" }}>{g.items.map((x, i) => <li key={i}>{x}</li>)}</ul>
                </div>
              ))}
            </div>
            <div style={{ padding: "0 var(--space-card) 6px" }} className="text-[12.5px] font-semibold"><span style={{ color: "var(--text)" }}>3. What to do per question</span> <span className="font-normal" style={{ color: "var(--text-dim)" }}>(→ = then, after the customer's reply or a check · the codes are the email templates)</span></div>
            <div className="overflow-x-auto mb-3">
              <table className="w-full table-steps">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Customer asks</th><th className={`${TH} text-left`}>Check first</th><th className={`${TH} text-left`}>What you do</th><th className={`${TH} text-left`}>Done when</th></tr></thead>
                <tbody>
                  {CS_FLOWS.map((g) => (
                    <Fragment key={g.group}>
                      <tr style={ROW_BORDER}><td colSpan={4} className={`${TD} text-[11px] font-semibold uppercase tracking-wide`} style={{ color: "var(--text-dim)" }}>{g.group}</td></tr>
                      {g.rows.map((r) => (
                        <tr key={r.reason} className="row-hover" style={ROW_BORDER}>
                          <td className={`${TD} font-medium text-[12.5px] max-w-[220px]`} style={{ color: "var(--text)" }}>{r.reason}</td>
                          <td className={`${TD} text-[12px] max-w-[220px]`} style={{ color: "var(--text-dim)" }}>{r.check}</td>
                          <td className={`${TD} text-[12px] max-w-[520px]`} style={{ color: "var(--text-muted)" }}>{r.flow}</td>
                          <td className={`${TD} text-[11.5px] max-w-[200px]`} style={{ color: "var(--text-dim)" }}>{r.closes}</td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: "0 var(--space-card) 14px" }}>
              <div className="text-[12.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>4. Not decided yet: don't promise these, ask Keano</div>
              <ul className="list-disc pl-4 space-y-0.5 text-[12px]" style={{ color: "var(--text-muted)" }}>{CS_OPEN.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
          </Panel>
          <div id="slack-sop" />
          <div id="supplier-cases" />
          <SupplierCasesPanel />
          <SlackThreadsPanel title="Old Slack threads (before the case system)" />
          <Panel title="Slack channels: how each chat works (SOP)" sub="One message per order (or product), every reply in its thread. Angel posts customer problems herself: order number · store – problem, like on WhatsApp. The bot posts only its automatic checks (no tracking after 3 days, stuck tracking, address errors, price requests, best sellers) and updates its own message when tracking appears. USAdrop = #usadrop-… (Google stores), ShipGoods = same name without usadrop- (Lumé). 8 chats each, no others. No emojis." right={<PinnedButton />} pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full table-steps">
                <thead>
                  <tr style={{ color: "var(--text-dim)" }}>
                    <th className={`${TH} text-left`}>Channel</th>
                    <th className={`${TH} text-left`}>What comes in</th>
                    <th className={`${TH} text-left`}>What you do</th>
                    <th className={`${TH} text-left`}>Done when · check</th>
                  </tr>
                </thead>
                <tbody>
                  {SLACK_SOP.map((g) => (
                    <Fragment key={g.group}>
                      <tr style={ROW_BORDER}>
                        <td colSpan={4} className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>{g.group}<span className="font-normal"> · {g.note}</span></td>
                      </tr>
                      {g.channels.map((c) => (
                        <tr key={c.ch} className="row-hover align-top" style={ROW_BORDER}>
                          <td className={`${TD} align-top`}>
                            <div className="font-medium" style={{ color: "var(--text)" }}>{c.ch}</div>
                            <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-muted)" }}>{c.what}</div>
                          </td>
                          <td className={`${TD} align-top text-[11.5px]`} style={{ color: "var(--text-muted)" }}>
                            {c.bot ? <div><b style={{ color: "var(--text)" }}>Bot:</b> {c.bot}</div> : <div><b style={{ color: "var(--text)" }}>By hand</b> (no bot posts)</div>}
                            {c.format && <div className="mt-1"><b style={{ color: "var(--text)" }}>Format:</b> {c.format}</div>}
                          </td>
                          <td className={`${TD} align-top text-[11.5px]`} style={{ color: "var(--text-muted)" }}>
                            {c.steps.length ? (
                              <ol className="list-decimal pl-4 space-y-0.5">{c.steps.map((st, i) => <li key={i}>{st}</li>)}</ol>
                            ) : "Not for the team."}
                          </td>
                          <td className={`${TD} align-top text-[11.5px]`} style={{ color: "var(--text-muted)" }}>
                            {c.done && <div><b style={{ color: "var(--text)" }}>Done:</b> {c.done}</div>}
                            {c.check && <div className="mt-1"><b style={{ color: "var(--text)" }}>Check:</b> {c.check}</div>}
                          </td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <div id="automatic-jobs" />
          <Panel title="Automatic jobs (the dashboard does these by itself)" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full table-steps">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Job</th><th className={`${TH} text-left`}>When it runs</th><th className={`${TH} text-left`}>Status</th><th className={`${TH} text-left`}>Last result</th></tr></thead>
                <tbody>
                  {rows.map((w) => (
                    <tr key={w.name} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>
                        <div className="font-medium" style={{ color: "var(--text)" }}>{w.href ? <Link href={w.href} className="hover:underline">{w.name}</Link> : w.name}</div>
                        <div className="text-[11.5px] max-w-[420px]" style={{ color: "var(--text-muted)" }}>{w.what}</div>
                      </td>
                      <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-dim)" }}>{w.when}</td>
                      <td className={TD}><Badge tone={w.status[1]}>{w.status[0]}</Badge></td>
                      <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{w.result}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <div id="refresh-history" />
          <FilterBar>
            <PillSelect
              label="Show"
              value={show}
              onChange={(v) => setShow(v as "all" | "today" | "failed")}
              options={[
                { value: "all", label: "Latest 30 runs" },
                { value: "today", label: "Today", count: runsToday.length },
                { value: "failed", label: "Failed or partly failed", count: failed.length },
              ]}
            />
          </FilterBar>
          <Panel title={show === "today" ? "Data refresh history (today)" : show === "failed" ? "Data refresh history (failed or partly failed)" : "Data refresh history (latest 30 runs)"} pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full whitespace-nowrap">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Started</th><th className={`${TH} text-left`}>Status</th><th className={`${TH} text-right`}>Time taken</th><th className={`${TH} text-right`}>Revenue rows</th><th className={`${TH} text-right`}>Ad spend rows</th><th className={`${TH} text-right`}>COGS rows</th><th className={`${TH} text-left`}>What went wrong</th></tr></thead>
                <tbody>
                  {historyRows.map((r) => (
                    <tr key={r.id} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>{when(r.started_at)}</td>
                      <td className={TD}><Badge tone={r.status === "success" ? "green" : r.status === "partial" ? "amber" : r.status === "running" ? "blue" : "red"}>{r.status === "success" ? "Ran OK" : r.status === "partial" ? "Partly failed" : r.status === "running" ? "Running" : r.status === "error" ? "Failed" : r.status}</Badge></td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.completed_at ? `${Math.round((Date.parse(r.completed_at) - Date.parse(r.started_at)) / 1000)}s` : "—"}</td>
                      <td className={`${TD} text-right tabular-nums`}>{r.revenue_rows ?? "—"}</td>
                      <td className={`${TD} text-right tabular-nums`}>{r.spend_rows ?? "—"}</td>
                      <td className={`${TD} text-right tabular-nums`}>{r.cogs_rows ?? "—"}</td>
                      <td className={`${TD} text-[11.5px] whitespace-normal max-w-[360px]`} style={{ color: "var(--red)" }}>{r.error || ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </PageShell>
  )
}
