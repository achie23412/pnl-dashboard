"use client"
// Workflows, in two segments: automated workflows the dashboard runs (schedule, last run, what it found)
// and team workflows the workers run by hand, with the email routing and Slack channel for each.
import { Fragment, useEffect, useState } from "react"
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

// The real Slack channels (Lume workspace). Who uses them and what goes in them.
const SLACK: { group: string; channels: [string, string][] }[] = [
  {
    group: "Team",
    channels: [
      ["#keano-backend", "Back-end team with Keano: escalations, refunds above Stage 3, chargebacks (same day), Google / Shopify / app emails, and your summary at the end of every shift"],
      ["#cs-angel", "Customer service with Angel: questions about emails and replies"],
    ],
  },
  {
    group: "Supplier: USAdrop (Google stores, after the switch) and ShipGoods (Lumé, older Google orders)",
    channels: [
      ["#usadrop-quality-check", "USAdrop: broken, wrong or damaged items. Post the photo and order number"],
      ["#usadrop-price-deductions", "USAdrop: price problems and volume discounts"],
      ["#quality-check", "ShipGoods: broken, wrong or damaged items. Post the photo and order number"],
      ["#order-updates", "Tracking, lost or late parcels"],
      ["#open-orders", "Orders that are not shipped yet"],
      ["#address-errors", "Wrong or missing address on an order"],
      ["#sizing", "Size problems and size charts"],
      ["#price-deductions", "ShipGoods: price problems and volume discounts"],
      ["#supplier-payments", "Invoices and payments"],
      ["#supplier-discussions", "Everything else for the supplier"],
    ],
  },
  {
    group: "Owner only",
    channels: [
      ["#ascend-keano", "Coach Kevin (Ascend)"],
      ["#oak_keano_walsh-and-farley", "OAK Media, Walsh & Farley ads. The daily P&L image is posted here at 09:00"],
      ["#keano-saabir", "Meta media buying with Saabir"],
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
      "Already shipped: send the returns email.",
      "Write it down on the Refunds page.",
    ],
    slack: "Nothing to post",
    href: "/refunds",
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
      "Want to give more than Stage 3? Ask in Slack first.",
      "Write it down on the Refunds page.",
    ],
    slack: "#keano-backend (only for more than Stage 3)",
    href: "/refunds",
  },
  {
    type: "Broken, wrong or damaged item",
    ai: "draft",
    spot: "\"Broken\", \"wrong size sent\", \"damaged\", photos",
    steps: [
      "Ask for a photo of the item.",
      "Do NOT offer Stage 1, 2 or 3. They get a full refund or a new item.",
      "Write it down as a complaint on the Refunds page.",
      "Post the photo and order number in Slack.",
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
      "Post the order number in Slack the same day.",
      "Open the Disputes page and collect tracking, proof of delivery and the emails.",
      "Send it before the deadline on the Disputes page.",
    ],
    slack: "#keano-backend (same day)",
    href: "/disputes",
  },
  {
    type: "Very angry or threatens a lawyer",
    ai: "escalate",
    spot: "\"Lawyer\", \"scam\", \"report you\", \"trading standards\"",
    steps: [
      "Send only the short reply: \"We are looking into this and will get back to you.\"",
      "Do not promise anything.",
      "Post it in Slack and wait for an answer.",
    ],
    slack: "#keano-backend",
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
    slack: "#keano-backend",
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
      "Post it in Slack. Account suspended = write URGENT.",
    ],
    slack: "#keano-backend",
    href: "/gmc-health",
  },
  {
    type: "Email from Shopify or payments",
    ai: "team",
    spot: "Payout on hold, Shopify Payments, app bills, store warnings",
    steps: [
      "Do not change anything.",
      "Post it in Slack for the owner.",
    ],
    slack: "#keano-backend",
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
      "Real influencer or brand asking to work with us: post it in Slack.",
    ],
    slack: "#keano-backend (only real requests)",
  },
]

// Workflows the team runs by hand, in steps. The link opens the page they work on.
const TEAM: { name: string; steps: string[]; when: string; slack: string; href?: string }[] = [
  {
    name: "Check the inbox",
    when: "Start of shift, then every 2 hours",
    steps: [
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
    name: "Write down refunds",
    when: "After every refund",
    steps: [
      "Open the Refunds page.",
      "Add the order number, amount, reason and stage (1, 2 or 3).",
      "Do it the same day.",
    ],
    slack: "Nothing to post",
    href: "/refunds",
  },
  {
    name: "Ask before a big refund",
    when: "When you want to give more than Stage 3",
    steps: [
      "Post in Slack: order number, amount, reason.",
      "Wait for a yes. Don't send anything before that.",
      "Give the refund and write it down on the Refunds page.",
    ],
    slack: "#keano-backend",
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
      "Write it down as a complaint.",
      "Post the photo and order number in Slack.",
      "Same product, 2 complaints in 7 days: it shows on Risky Products. Tell the supplier.",
    ],
    slack: "#usadrop-quality-check (Google stores) or #quality-check (ShipGoods)",
    href: "/risky-products",
  },
  {
    name: "Chargeback",
    when: "Check every day",
    steps: [
      "Post the new chargeback in Slack the same day.",
      "Open Disputes. Collect tracking, proof of delivery and the emails.",
      "Send it before the deadline. Less than 3 days left = do it first.",
    ],
    slack: "#keano-backend (same day)",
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
      "Post it in Slack.",
      "Don't click appeal and don't change settings.",
    ],
    slack: "#keano-backend",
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
    slack: "#keano-backend",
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
      "Post in Slack: how many emails you handled.",
      "How many refunds and the total amount.",
      "What is still open or waiting on the supplier.",
    ],
    slack: "#keano-backend",
  },
]
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—")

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
      description="Top: the tasks the team does by hand, what to do with each email, and where to post in Slack. Bottom: the jobs the dashboard does by itself."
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
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Task and steps</th><th className={`${TH} text-left`}>When</th><th className={`${TH} text-left`}>Post in Slack</th></tr></thead>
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
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Email</th><th className={`${TH} text-left`}>AI (Commslayer)</th><th className={`${TH} text-left`}>Steps</th><th className={`${TH} text-left`}>Post in Slack</th></tr></thead>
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
          <Panel title="Slack channels" sub="Our real channels in the Lume Slack. Lumé ships with ShipGoods, which has no Slack channel: email them." pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
                <tbody>
                  {SLACK.map((g) => (
                    <Fragment key={g.group}>
                      <tr style={ROW_BORDER}>
                        <td colSpan={2} className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>{g.group}</td>
                      </tr>
                      {g.channels.map(([ch, use]) => (
                        <tr key={ch} className="row-hover" style={ROW_BORDER}>
                          <td className={`${TD} font-medium whitespace-nowrap`} style={{ color: "var(--text)" }}>{ch}</td>
                          <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{use}</td>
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
