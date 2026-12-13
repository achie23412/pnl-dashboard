"use client"
// Workflows, in two segments: automated workflows the dashboard runs (schedule, last run, what it found)
// and team workflows the workers run by hand, with the email routing and Slack channel for each.
import { Fragment, useEffect, useState } from "react"
import { CS_POLICY, CS_RULES, CS_FLOWS, CS_OPEN, PLAYBOOK_URL } from "@/lib/cs-handbook"
import SlackThreadsPanel from "@/components/SlackThreadsPanel"
import Link from "next/link"
import { PageShell } from "@/components/PageShell"
import { Panel, Badge, Notice, Loading, TH, TD, ROW_BORDER } from "@/components/ui"

type Run = { id: number; started_at: string; completed_at: string | null; status: string; revenue_rows: number | null; spend_rows: number | null; cogs_rows: number | null; error: string | null }
type Data = {
  refreshRuns: Run[]
  refreshError: string | null
  risky: { now: number; notTold: number }
  qualityOpen: number
  priceAsked: number
  commslayer: number
  scans24h: { total: number; failed: number; last: string | null }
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
          "Dispute alert: tell Keano the same day, collect the evidence on the Disputes page and send it before the deadline. Put ✅ on the post when it's sent.",
        ],
        done: "Angel answered; you sent the reply to the customer.",
        check: "Start of shift, then every 2 hours",
      },
    ],
  },
  {
    group: "Supplier: USAdrop (#usadrop-…, Google stores) and ShipGoods (same name without usadrop-, Lumé and older Google orders)",
    note: "The supplier reads and answers in these channels. Always answer in the THREAD of the post, never as a new post: one thread per order or product.",
    channels: [
      {
        ch: "#usadrop-open-orders · #open-orders",
        what: "Orders that are not shipped yet: no tracking, open too long, or a sizing issue on an order.",
        bot: "Every paid order with no tracking after 48 hours gets ONE post (its own thread). Reminders come as replies in that thread, each once: 3 days, 5 days (past the ship time), 7 days (over the limit). When tracking appears the bot replies \"Tracking added\". Also posted here: a refund logged as \"Out of stock\", and every USAdrop Issues page issue with an order number (both as a reply in the order's thread when it has one).",
        format: "Every bot post: EMOJI ISSUE · #Order | Store | Order date (or Product | Store) / What's wrong / What we need / Reply in this thread within … · ✅ = done. Later steps are replies in that thread (⏰ Reminder, 🔄 Update, ✅ Solved), never a new post. Orders ship within 5 days, never unfulfilled longer than 7 days.",
        steps: [
          "Read the supplier's answer in each thread. No answer after 24 hours: reply in the thread and tag the supplier.",
          "The customer emails about it: give the ship date the supplier gave (never guess one).",
          "7 days and still not shipped: tell the customer, offer a full refund or to wait (cancellation before dispatch = full refund, no fees). Refunds above Stage 3: ask Keano first.",
          "Angel: order cancelled before it shipped: post it here the same day so the supplier does NOT ship it. In the order's thread if it has one, otherwise a new post in the 4 lines: 📦 *CANCELLED, DO NOT SHIP* · `#Order | Store | Order date` / What's wrong: the customer cancelled, refunded in full / What we need: don't ship it, confirm here / Reply in this thread within 24 h · ✅ = not shipped.",
          "Angel: customer asks to change the size before shipping: post it in the 4 lines: 📦 *SIZE CHANGE* · `#Order | Store | Order date` / What's wrong: the customer wants size … instead of … (product) / What we need: change it before shipping, or say it's too late / Reply in this thread within 24 h · ✅ = changed.",
          "Shipped or solved: put ✅ on the post.",
        ],
        done: "The order has tracking (the bot replies) and the post has ✅.",
        check: "Start of shift, then every 2 hours",
      },
      {
        ch: "#usadrop-address-errors · #address-errors",
        what: "Orders that can't ship because the address is wrong or incomplete.",
        bot: "One post per order. Each new address error is posted with the customer's name, email, phone, the address as entered and a ready-to-send email. ShipGoods: from ShipGoods' address-error feed. USAdrop (no feed): every USAdrop order not shipped yet that Shopify's own address check marks as an invalid address. USAdrop can also post a wrong address here themselves: same steps.",
        format: "Every bot post: EMOJI ISSUE · #Order | Store | Order date (or Product | Store) / What's wrong / What we need / Reply in this thread within … · ✅ = done. Later steps are replies in that thread (⏰ Reminder, 🔄 Update, ✅ Solved), never a new post. The customer email is the first reply in the thread.",
        steps: [
          "Copy the email from the post and send it to the customer the same day (from the store's inbox).",
          "When the customer answers: put the corrected address in the post's thread for the supplier.",
          "Angel: customer asks to change the address before shipping: change it in Shopify, then post it in the 4 lines: 🏠 *ADDRESS CHANGE* · `#Order | Store | Order date` / What's wrong: the customer gave a new address: … / What we need: ship to the new address, confirm here / Reply in this thread within 24 h · ✅ = changed.",
          "Put ✅ on the post when the supplier confirms.",
        ],
        done: "Corrected address in the thread and ✅ on the post.",
        check: "Start of shift, then every 2 hours",
      },
      {
        ch: "#usadrop-quality-check · #quality-check",
        what: "Quality: checks on products that sell, and broken, wrong or damaged items.",
        bot: "Every product that reaches 5 sales gets one post with the quality checklist. The supplier answers in the thread within 48 hours (photos of fabric, stitching, size chart, on-model, daylight colour, packaging, and if they recommend it). The Quality Checks page reads the answer. And every refund or store credit you log as Not as described, Damaged, Bad quality, Wrong item, Missing item or Extra item is posted here by itself (one post per order: order, product, what happened, tracking).",
        format: "Every bot post: EMOJI ISSUE · #Order | Store | Order date (or Product | Store) / What's wrong / What we need / Reply in this thread within … · ✅ = done. Later steps are replies in that thread (⏰ Reminder, 🔄 Update, ✅ Solved), never a new post. The quality check lists the 8 points under What's wrong.",
        steps: [
          "A customer sends a broken, wrong or damaged item: get a photo and log the refund (or store credit) with the right reason and what happened. The bot posts it here; then add the customer's photos in that post's thread.",
          "Same product with 2 complaints in 7 days: it shows on Risky Products; tell the supplier in that product's thread.",
          "Check the Quality Checks page: a product still \"Waiting\" after 48 hours, reply in its thread and tag the supplier.",
        ],
        done: "The supplier sent everything (the page says Done), or answered the complaint.",
        check: "Once a day",
      },
      {
        ch: "#usadrop-order-updates · #order-updates",
        what: "Shipped orders with a problem: lost, late, stuck tracking, returned to sender.",
        bot: "Tracking problems by themselves: every shipped order (3+ days) that 17TRACK, the carrier's real scans, shows as Exception, Delivery failure, Expired or with no carrier scan for 3+ days gets one post (or a reply in the order's thread if it already has one), and \"Delivered\" when it arrives. And every refund or store credit you log as Never received, Delay in delivery, No track and trace, Returned to sender, Returned order, Refused / not collected or Return to China is posted here by itself, with the order's tracking from Shopify (one post per order; a second problem on the same order is a reply).",
        format: "Every bot post: EMOJI ISSUE · #Order | Store | Order date (or Product | Store) / What's wrong / What we need / Reply in this thread within … · ✅ = done. Later steps are replies in that thread (⏰ Reminder, 🔄 Update, ✅ Solved), never a new post.",
        steps: [
          "Read the supplier's answer in each tracking-problem thread; no answer after 24 hours: reply and tag the supplier.",
          "Delivered but the customer has nothing: open Supplier Cases, add the order number and tracking.",
          "Not refunded yet (you're still checking): post the order number and tracking here yourself, one post per order. Once you log the refund the bot replies in that order's own post, so don't post it twice.",
          "Tell the customer we are checking with the delivery company.",
          "The supplier answers in the thread: update the customer. Lost = new item sent or full refund (never the goodwill ladder).",
        ],
        done: "The parcel arrived, or a new one was sent / the customer refunded, and ✅ on the post.",
        check: "Once a day",
      },
      {
        ch: "#usadrop-sizing · #sizing",
        what: "Size problems on products: wrong size chart, runs small/big, wrong size sent.",
        bot: "Every refund or store credit you log as Too small, Too big or Wrong size received is posted here by itself (order, product and size, what happened), asking the supplier for the real measurements.",
        format: "Every bot post: EMOJI ISSUE · #Order | Store | Order date (or Product | Store) / What's wrong / What we need / Reply in this thread within … · ✅ = done. Later steps are replies in that thread (⏰ Reminder, 🔄 Update, ✅ Solved), never a new post.",
        steps: [
          "Log the refund with the exact sizing reason and the customer's measurements or size in the note: the bot posts it.",
          "Wrong size sent (not what was ordered): it's a supplier error, full remedy for the customer; post the order number and photo of the label here.",
          "Ask the supplier for the real measurements; give them to the owner to fix the size chart.",
        ],
        done: "The supplier answered and the size chart is fixed.",
        check: "Once a day",
      },
      {
        ch: "#usadrop-price-deductions · #price-deductions",
        what: "Asking the supplier for a better price.",
        bot: "Volume price requests only: a product that reaches 20 units in 30 days gets one post; at 60 units the bot asks again as a reply in the same thread. The supplier replies in the thread; no reply in 48 hours = one reminder. No more requests because COGS is above 32% (owner, 13 Dec 2026): a high COGS is fixed with our own price.",
        format: "Every bot post: EMOJI ISSUE · #Order | Store | Order date (or Product | Store) / What's wrong / What we need / Reply in this thread within … · ✅ = done. Later steps are replies in that thread (⏰ Reminder, 🔄 Update, ✅ Solved), never a new post. Supplier's reply: Old price | New price | Supplier | Valid from (the dashboard reads it into Price Deductions).",
        steps: [
          "Nothing to do for the team: the owner follows these up on the Price Deductions page.",
          "The supplier asks a question in a thread: tag Keano.",
        ],
        done: "The supplier replied in the format (the page shows Agreed + the new price).",
        check: "Owner: once a day",
      },
      {
        ch: "#usadrop-supplier-payments · #supplier-payments",
        what: "Invoices and payments: when the supplier charged us MORE than quoted or agreed.",
        bot: "Every order charged above the quote or the agreed price (over $0.50 and 3%) is posted once, asking for the difference back as a credit. Charged less: never posted.",
        format: "Every bot post: EMOJI ISSUE · #Order | Store | Order date (or Product | Store) / What's wrong / What we need / Reply in this thread within … · ✅ = done. Later steps are replies in that thread (⏰ Reminder, 🔄 Update, ✅ Solved), never a new post. The orders are listed under What's wrong.",
        steps: [
          "Nothing to do for the team: the owner checks the credit on the next invoice.",
          "The supplier disagrees in a thread: tag Keano.",
        ],
        done: "The credit is on the invoice and ✅ on the post.",
        check: "Owner: once a day",
      },
      {
        ch: "#usadrop-quotations",
        what: "New and live products that need a USAdrop price before we list or raise them.",
        bot: "When the owner clicks \"Send to USAdrop (Slack)\" on Ready for Quotation: how many products wait for a quote, with the link.",
        format: "USAdrop fills in on the Ready for Quotation page: price per item incl. shipping (USD) and in stock yes/no",
        steps: ["Nothing to do for the team."],
        done: "Every product on Ready for Quotation has a price.",
        check: "Owner",
      },
      {
        ch: "#usadrop-supplier-discussions · #supplier-discussions",
        what: "Everything else for the supplier that has no channel above (new products, stock, holidays, processes).",
        bot: "Every USAdrop Issues page issue WITHOUT an order number is posted here. New messages, Keano's approve / reject and \"resolved\" follow as replies in its thread.",
        steps: [
          "Use it only when no channel above fits.",
          "Order problems never go here: use open orders, address errors, order updates or quality check.",
        ],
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
      "Right away: post CANCELLED, DO NOT SHIP in #usadrop-open-orders (Google stores) or #open-orders (ShipGoods) in the 4 lines (see the Slack channels SOP below), in the order's thread if it has one, so the supplier doesn't ship it.",
      "Already shipped: send the returns email.",
      "Write it down on the Refunds page.",
    ],
    slack: "#usadrop-open-orders · #open-orders: CANCELLED, do NOT ship",
    href: "/refunds",
  },
  {
    type: "Change my address or size",
    ai: "draft",
    spot: "\"Wrong address\", \"change my address\", \"different size\"",
    steps: [
      "Check in Shopify if the order is shipped.",
      "Already shipped: no change possible. Address: tell the customer and watch the tracking. Size: no exchanges, return and reorder.",
      "Not shipped, address: change the address in Shopify, then post it in #usadrop-address-errors or #address-errors in the 4 lines (ADDRESS CHANGE, see the Slack channels SOP below).",
      "Not shipped, size: post it in #usadrop-open-orders or #open-orders in the 4 lines (SIZE CHANGE, see the Slack channels SOP below).",
      "Wait for the supplier's OK in the thread, then confirm to the customer.",
    ],
    slack: "Address: #usadrop-address-errors · #address-errors. Size: #usadrop-open-orders · #open-orders",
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
      "The bot posts it in the supplier's Slack channel by itself. Add the customer's photo in that post's thread.",
    ],
    slack: "#usadrop-quality-check (Google stores) or #quality-check (ShipGoods)",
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
      "Price is different: open COGS Invoices and send the ready-made message.",
      "Stock or tracking problem: post it in Slack.",
    ],
    slack: "#supplier-discussions · #order-updates for tracking",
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
      "Open #usadrop-open-orders and #open-orders: read the supplier's answers in each order's thread. No answer after 24 hours: reply in the thread and tag them.",
      "Open #usadrop-address-errors and #address-errors: email every new customer the same day (the email text is in the post).",
      "Always answer in the post's thread, never as a new post. Solved: ✅ on the post.",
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
      "The reason decides which supplier Slack channel it's posted in (quality, size, delivery, out of stock), so pick the real one.",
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
      "Open Supplier Cases and add the order number and tracking.",
      "Post it in Slack.",
      "Tell the customer we are checking with the delivery company.",
    ],
    slack: "#order-updates",
    href: "/supplier-cases",
  },
  {
    name: "Broken or wrong item",
    when: "When a customer complains",
    steps: [
      "Get a photo from the customer.",
      "Log the refund with the exact reason (Damaged, Bad quality, Wrong item…) and what happened.",
      "The bot posts it in the supplier's quality-check channel. Add the photo in that post's thread.",
      "Same product, 2 complaints in 7 days: it shows on Risky Products. Tell the supplier.",
    ],
    slack: "#usadrop-quality-check (Google stores) or #quality-check (ShipGoods)",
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
    name: "Supplier charged a different price",
    when: "When the orange price banner shows",
    steps: [
      "Open COGS Invoices.",
      "Send the ready-made message to the supplier.",
      "Write down what they answer.",
    ],
    slack: "#usadrop-price-deductions (Google stores) or #price-deductions (ShipGoods)",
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
      "Open Drafting System and use the Adgain numbers.",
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

// Owner: post (or update) the pinned "how this channel works" post in every Slack channel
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
    <div className="mb-2 flex flex-wrap items-center gap-3 text-[12px]" style={{ color: "var(--text-muted)" }}>
      <button onClick={run} disabled={busy} className="rounded-md px-3 py-1.5 font-semibold" style={{ border: "1px solid var(--border)", color: "var(--text)", opacity: busy ? 0.6 : 1 }}>
        {busy ? "Updating Slack…" : "Update the pinned posts in Slack"}
      </button>
      <span>Owner only. Posts the &quot;how this channel works&quot; explanation in all 17 channels and pins it, and unpins the old pinned posts; running it again edits the same post.</span>
      {out && <span style={{ color: "var(--text)" }}>{out}</span>}
    </div>
  )
}

export default function WorkflowsPage() {
  const [data, setData] = useState<Data | null>(null)
  const [todos, setTodos] = useState<number | null>(null)
  const [disputes, setDisputes] = useState<{ act: number; urgent: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Tile filter for the refresh history (also from the URL: ?show=today|failed)
  const [show, setShow] = useState<"all" | "today" | "failed">("all")
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "today" || v === "failed") setShow(v)
  }, [])

  useEffect(() => {
    fetch("/api/workflows").then((r) => r.json()).then((d) => { if (d.error) throw new Error(d.error); setData(d) }).catch((e) => setError(e instanceof Error ? e.message : String(e)))
    fetch("/api/todos").then((r) => r.json()).then((d) => setTodos((d.auto || []).filter((t: { done: boolean }) => !t.done).length)).catch(() => setTodos(null))
    fetch("/api/disputes").then((r) => r.json()).then((d) => {
      const act = (d.disputes || []).filter((x: { status: string; submitted_at: string | null }) => /needs_response/i.test(x.status) && !x.submitted_at)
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
  const jump = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const tile = (v: "today" | "failed", sub?: string) => ({
    sub: [sub, show === v ? "Showing only these · click again for all" : "Click to see only these"].filter(Boolean).join(" · "),
    active: show === v,
    onClick: () => { if (show === v) setShow("all"); else { setShow(v); jump("refresh-history") } },
  })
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
      status: data.scans24h.total ? [data.scans24h.failed ? `${data.scans24h.failed} failed` : "Ran OK", data.scans24h.failed ? "amber" : "green"] : ["No scan in 24 hours", "amber"],
      result: data.scans24h.total ? `${data.scans24h.total} stores checked in the last 24 hours · last one ${when(data.scans24h.last)}` : "No competitor store checked in the last 24 hours.",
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
      status: [data.risky.now ? `${data.risky.now} risky` : "None", data.risky.notTold ? "red" : data.risky.now ? "amber" : "green"],
      result: data.risky.now ? `${data.risky.notTold} not told to the supplier yet` : "No product has too many complaints",
      href: "/risky-products",
    },
    {
      name: "Quality alert",
      what: "Marks a product when 10% or more of its refunds are for quality, with 20+ sold in 90 days. Then we order a test item or check with the supplier.",
      when: "Always up to date, on Quality Checks",
      status: [data.qualityOpen ? `${data.qualityOpen} in follow-up` : "Nothing open", data.qualityOpen ? "amber" : "green"],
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
        { label: "Automatic jobs", value: data ? String(rows.length) : "—", sub: `${TEAM.length} team tasks · Click to go to the list`, onClick: () => jump("automatic-jobs") },
        { label: "Data refreshes today", value: data ? String(runsToday.length) : "—", ...tile("today") },
        { label: "Failed (30 days)", value: data ? String(failed.length) : "—", color: failed.length ? "var(--red)" : undefined, ...tile("failed", "data refreshes") },
        { label: "Last data refresh", value: last ? new Date(last.started_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "—", sub: last ? `${when(last.started_at)} · Click to see the history` : "", onClick: () => { setShow("all"); jump("refresh-history") } },
      ]}
    >
      {error && <Notice tone="error">Could not load the workflow data: {error}.</Notice>}
      {!data && !error && <Loading>Loading the refresh history…</Loading>}
      {data && (
        <>
          <Panel title="Team workflows (workers use): do these in order" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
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
            <div className="flex flex-wrap gap-x-5 gap-y-2" style={{ padding: "0 var(--space-card) 14px" }}>
              {(Object.keys(AI_MODE) as AiMode[]).map((k) => (
                <div key={k} className="flex items-center gap-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
                  <Badge tone={AI_MODE[k].tone}>{AI_MODE[k].label}</Badge>
                  <span>{AI_MODE[k].what}</span>
                </div>
              ))}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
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
              <table className="w-full">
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
              <table className="w-full">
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
          <PinnedButton />
          <SlackThreadsPanel />
          <Panel title="Slack channels: how each chat works (SOP)" sub="Every bot post has the same 4 lines (ISSUE · order or product / What's wrong / What we need / Reply in this thread · ✅). One post per order or product, ever: reminders and updates are replies in its thread. Supplier topics have two twin channels: #usadrop-… for the Google stores (W&F from #1133, C&C from #1064, S&A from #51037, Helen Downey all) and the same name without usadrop- for ShipGoods (Lumé and older Google orders). The order number decides which one. Always answer in the post's thread." pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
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
              <table className="w-full">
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
