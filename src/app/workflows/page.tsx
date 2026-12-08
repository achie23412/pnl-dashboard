"use client"
// Workflows, in two segments: automated workflows the dashboard runs (schedule, last run, what it found)
// and team workflows the workers run by hand, with the email routing and Slack channel for each.
import { useEffect, useState } from "react"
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

// Slack channels the team posts in. Proposed names: create them in Slack once, then keep them identical here.
const SLACK: Record<string, string> = {
  "#cs-escalations": "Angry customers, legal threats, negative reviews, anything CS isn't sure about",
  "#refund-approvals": "Any refund or credit beyond goodwill Stage 3, or a remedy the playbook doesn't cover",
  "#disputes": "Chargebacks, PayPal claims, \"my bank\" messages: posted the same day",
  "#supplier-issues": "Defects, wrong items, lost parcels, quote mismatches, stock problems (with photos and order number)",
  "#store-ops": "Google Merchant Center, Google Ads, Shopify, payment-hold and app notices",
  "#daily-report": "Coach report and the end-of-shift summary",
}

// What to do with each type of email a worker may get, and where to post it in Slack.
const MAIL: { type: string; spot: string; action: string; slack: string; href?: string }[] = [
  { type: "Where is my order", spot: "\"where is\", \"tracking\", \"not arrived\"", action: "Approve or edit the AI draft with the tracking link. No movement for 7+ days, or 'delivered' but not received: follow Lost / late parcel.", slack: "—", href: "/inbox-queue" },
  { type: "Cancel before dispatch", spot: "Shopify cancellation request, \"cancel my order\"", action: "Not dispatched yet: cancel in Shopify with a full refund, no fees (published policy). Already dispatched: send the return template. Log it on Refunds.", slack: "—", href: "/refunds" },
  { type: "Return / money back", spot: "\"return\", \"refund\", \"doesn't fit\", \"don't like it\"", action: "30-day money-back from delivery. No exchanges: return and reorder. For a change of mind, offer the goodwill ladder first (Stage 1 → 2 → 3, move up only after a decline).", slack: "#refund-approvals beyond Stage 3", href: "/refunds" },
  { type: "Defect / wrong item / damaged", spot: "\"broken\", \"wrong size sent\", \"damaged\", photos", action: "Ask for a photo, then a full remedy. Never use the goodwill ladder here. Log it as a complaint (feeds the Risky product alert).", slack: "#supplier-issues with photo + order no.", href: "/risky-products" },
  { type: "Chargeback / dispute", spot: "\"my bank\", \"dispute\", \"PayPal claim\", \"chargeback\"", action: "Don't offer goodwill or argue in the email. Tag the conversation, post it, and gather evidence on Disputes before the respond-by date.", slack: "#disputes (same day)", href: "/disputes" },
  { type: "Legal threat / very angry", spot: "\"lawyer\", \"trading standards\", \"scam\", \"report you\"", action: "Reply only with the holding template (we're looking into it). Promise nothing and post it.", slack: "#cs-escalations", href: "/inbox-queue" },
  { type: "Negative review", spot: "Trustpilot notification, 1–3 stars", action: "Find the order, fix the problem in the inbox first, then reply to the review within 24h. Never ask to change or remove a review in exchange for anything.", slack: "#cs-escalations" },
  { type: "Supplier / ShipGoods", spot: "Invoices, quotes, stock, tracking updates from the supplier", action: "Check against the quote sheet. A billed price different from the quote: send the message from COGS Invoices.", slack: "#supplier-issues", href: "/cogs-invoices" },
  { type: "Google Merchant Center / Ads", spot: "Disapproved products, misrepresentation, suspension, policy warnings", action: "Don't click appeal or change GMC settings. Screenshot and post it. Suspension or misrepresentation = urgent.", slack: "#store-ops (urgent if suspension)", href: "/gmc-health" },
  { type: "Shopify / payments", spot: "Payout hold, Shopify Payments, app billing, store warnings", action: "Read only. Don't change payment or account settings. Post it for the owner.", slack: "#store-ops" },
  { type: "Newsletters / no-reply", spot: "Klaviyo, Instagram, TikTok, ChatGPT, Whop, Simprosys updates", action: "Resolve without reply. Nothing to post.", slack: "—" },
  { type: "Spam / sales pitches", spot: "Agencies, SEO offers, \"collab\" offers from strangers", action: "Mark as spam, no reply. A real influencer or partner request: post it for the owner.", slack: "#store-ops (only real partner requests)" },
]

// Workflows the team runs by hand, step by step. The dashboard only links the page they work on.
const TEAM: { name: string; what: string; when: string; slack: string; href?: string }[] = [
  { name: "Inbox sweep", what: "Open Inbox Queue, oldest first. Approve, edit or reject every AI draft (Susan & Allen, Carter & Collins, Walsh & Farley). Nothing waits more than 2 hours. Use the email routing table below for anything unusual.", when: "Start of shift, then every 2 hours", slack: "—", href: "/inbox-queue" },
  { name: "Refund and cancellation log", what: "Every refund, store credit or cancellation is logged on Refunds with the reason and goodwill stage, the same day.", when: "After each refund", slack: "—", href: "/refunds" },
  { name: "Refund approval", what: "Anything beyond goodwill Stage 3, or a remedy the playbook doesn't cover: post order number, amount and reason, wait for a yes, then log it.", when: "When needed", slack: "#refund-approvals", href: "/refunds" },
  { name: "Lost / late parcel", what: "No tracking movement for 7+ days, or 'delivered' but not received: open a supplier case with the order number and tracking, tell the customer we're on it.", when: "When needed", slack: "#supplier-issues", href: "/supplier-cases" },
  { name: "Defect and wrong-item complaints", what: "Get the photo, log the complaint, post it. Two complaints on one product in 7 days makes it a risky product: tell the supplier.", when: "When needed", slack: "#supplier-issues", href: "/risky-products" },
  { name: "Dispute response", what: "Post the dispute the day it comes in. Collect tracking, delivery proof and the email history, then submit evidence before the respond-by date (due in 3 days = top priority).", when: "Daily check", slack: "#disputes", href: "/disputes" },
  { name: "Quote mismatch message", what: "When the banner says ShipGoods billed differently from the quote, send the prepared message from COGS Invoices and note the answer.", when: "When the banner shows", slack: "#supplier-issues", href: "/cogs-invoices" },
  { name: "GMC and store notices", what: "Screenshot any Google Merchant Center, Google Ads or Shopify warning and post it. Don't appeal or change settings yourself.", when: "When an email comes in", slack: "#store-ops", href: "/gmc-health" },
  { name: "Weekly drafting cleanup", what: "Run the Drafting System on Adgain numbers: hard rules 1–5, review rules 6–11, max 50 drafts per store per day. Log product, date and rule number.", when: "Weekly", slack: "#store-ops", href: "/drafting-system" },
  { name: "Publish new products", what: "New products are imported as draft and published 10 a day per store.", when: "Daily", slack: "—", href: "/products" },
  { name: "End-of-shift summary", what: "Post: conversations handled, refunds given (count and total), open escalations, anything waiting on the supplier.", when: "End of shift", slack: "#daily-report" },
]
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—")

export default function WorkflowsPage() {
  const [data, setData] = useState<Data | null>(null)
  const [todos, setTodos] = useState<number | null>(null)
  const [disputes, setDisputes] = useState<{ act: number; urgent: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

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
  const lastTone: Tone = !last ? "grey" : last.status === "success" ? "green" : last.status === "running" ? "blue" : last.status === "partial" ? "amber" : "red"

  const rows: { name: string; what: string; when: string; status: [string, Tone]; result: string; href?: string }[] = data ? [
    {
      name: "Hourly data refresh",
      what: "Pulls Shopify revenue and orders, ad spend (Windsor), COGS (ShipGoods), sessions and refunds into the dashboard.",
      when: "Every hour (within the hour), ShipGoods costs and catalogues 20 min later · Vercel cron",
      status: [last ? (last.status === "success" ? "Ran OK" : last.status === "running" ? "Running" : last.status === "partial" ? "Partly failed" : "Failed") : "No runs", lastTone],
      result: last ? `${when(last.started_at)} · ${last.revenue_rows ?? 0} revenue, ${last.spend_rows ?? 0} spend, ${last.cogs_rows ?? 0} COGS rows${last.error ? ` · ${last.error.slice(0, 120)}` : ""}` : "—",
      href: "/daily-report",
    },
    {
      name: "Competitor and catalogue scan",
      what: "Scans the oldest-scanned competitor stores, refreshes our own catalogues and rebuilds Product Opportunities.",
      when: "Daily 05:30 UTC · Vercel cron",
      status: data.scans24h.total ? [data.scans24h.failed ? `${data.scans24h.failed} failed` : "Ran OK", data.scans24h.failed ? "amber" : "green"] : ["No scan in 24h", "amber"],
      result: data.scans24h.total ? `${data.scans24h.total} stores scanned in 24h · last ${when(data.scans24h.last)}` : "No competitor store scanned in the last 24 hours.",
      href: "/opportunities",
    },
    {
      name: "To-do rules",
      what: "Builds the must-dos from data and SOPs: ROAS below breakeven, drafting reviews, coach report, refresh problems, season keyword refresh.",
      when: "Every time the Calendar opens",
      status: todos == null ? ["Loading", "grey"] : [todos ? `${todos} open` : "All done", todos ? "amber" : "green"],
      result: todos == null ? "" : `${todos} open must-do${todos === 1 ? "" : "s"} today`,
      href: "/calendar",
    },
    {
      name: "Risky product alert",
      what: "Flags a product with 2+ complaints in 7 days (refund log + Inbox Queue complaints) and shows it on the to-do list until the supplier is told.",
      when: "Live, whenever a refund or complaint is logged",
      status: [data.risky.now ? `${data.risky.now} risky` : "None", data.risky.notTold ? "red" : data.risky.now ? "amber" : "green"],
      result: data.risky.now ? `${data.risky.notTold} not told to the supplier yet` : "No product over the threshold",
      href: "/risky-products",
    },
    {
      name: "Quality alert",
      what: "Flags a product at 10%+ quality refunds with 20+ units sold (90 days) for a test unit or supplier check.",
      when: "Live, on Quality Checks",
      status: [data.qualityOpen ? `${data.qualityOpen} in follow-up` : "Nothing open", data.qualityOpen ? "amber" : "green"],
      result: data.qualityOpen ? `${data.qualityOpen} product${data.qualityOpen === 1 ? "" : "s"} being checked` : "",
      href: "/quality-checks",
    },
    {
      name: "Inbox SLA watch",
      what: "Reads open CommsLayer conversations and marks the ones waiting on us for more than 2 hours (CS playbook).",
      when: "Live, on Inbox Queue",
      status: data.commslayer ? ["Connected", "green"] : ["Needs CommsLayer token", "red"],
      result: data.commslayer ? `${data.commslayer} CommsLayer account${data.commslayer === 1 ? "" : "s"} connected` : "Add COMMSLAYER_TOKEN in Vercel (steps on the Inbox Queue page)",
      href: "/inbox-queue",
    },
    {
      name: "Dispute deadline watch",
      what: "Lists Shopify Payments disputes with their respond-by date; due within 3 days counts as P1.",
      when: "Live, on Disputes / Chargebacks",
      status: disputes == null ? ["Loading", "grey"] : [disputes.act ? `${disputes.act} to act` : "None open", disputes.urgent ? "red" : disputes.act ? "amber" : "green"],
      result: disputes == null ? "" : disputes.urgent ? `${disputes.urgent} due within 3 days` : "",
      href: "/disputes",
    },
    {
      name: "Volume discount tracker",
      what: "Shows products at 20 / 60 units in 30 days (ShipGoods) and the asks and agreed prices.",
      when: "Live, on Price Deductions",
      status: [data.priceAsked ? `${data.priceAsked} waiting on supplier` : "Up to date", data.priceAsked ? "amber" : "green"],
      result: "",
      href: "/price-deductions",
    },
  ] : []

  return (
    <PageShell
      title="Workflows"
      breadcrumb="Workflows"
      description="Automated workflows we run, and the team workflows our workers follow: what to do with each email and which Slack channel to post in."
      stats={[
        { label: "Automated workflows", value: data ? String(rows.length) : "—", sub: `${TEAM.length} team workflows` },
        { label: "Refresh runs today", value: data ? String(runsToday.length) : "—" },
        { label: "Failed (30d)", value: data ? String(failed.length) : "—", sub: "refresh runs", color: failed.length ? "var(--red)" : undefined },
        { label: "Last refresh", value: last ? new Date(last.started_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "—", sub: last ? when(last.started_at) : "" },
      ]}
    >
      {error && <Notice tone="error">Couldn&apos;t load workflow data: {error}.</Notice>}
      {!data && !error && <Loading>Loading run history…</Loading>}
      {data && (
        <>
          <Panel title="Automated workflows (we run)" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Workflow</th><th className={`${TH} text-left`}>Runs</th><th className={`${TH} text-left`}>Status</th><th className={`${TH} text-left`}>Last result</th></tr></thead>
                <tbody>
                  {rows.map((w) => (
                    <tr key={w.name} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>
                        <div className="font-medium" style={{ color: "var(--text)" }}>{w.href ? <Link href={w.href} className="hover:underline">{w.name}</Link> : w.name}</div>
                        <div className="text-[10px] max-w-[420px]" style={{ color: "var(--text-muted)" }}>{w.what}</div>
                      </td>
                      <td className={`${TD} text-[10px]`} style={{ color: "var(--text-dim)" }}>{w.when}</td>
                      <td className={TD}><Badge tone={w.status[1]}>{w.status[0]}</Badge></td>
                      <td className={`${TD} text-[10px]`} style={{ color: "var(--text-muted)" }}>{w.result}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Team workflows (workers use)" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Workflow</th><th className={`${TH} text-left`}>When</th><th className={`${TH} text-left`}>Slack</th></tr></thead>
                <tbody>
                  {TEAM.map((w) => (
                    <tr key={w.name} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>
                        <div className="font-medium" style={{ color: "var(--text)" }}>{w.href ? <Link href={w.href} className="hover:underline">{w.name}</Link> : w.name}</div>
                        <div className="text-[10px] max-w-[520px]" style={{ color: "var(--text-muted)" }}>{w.what}</div>
                      </td>
                      <td className={`${TD} text-[10px]`} style={{ color: "var(--text-dim)" }}>{w.when}</td>
                      <td className={`${TD} text-[10px] whitespace-nowrap`} style={{ color: "var(--text)" }}>{w.slack}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Emails: what to do and where to post" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Email</th><th className={`${TH} text-left`}>What to do</th><th className={`${TH} text-left`}>Slack</th></tr></thead>
                <tbody>
                  {MAIL.map((m) => (
                    <tr key={m.type} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>
                        <div className="font-medium" style={{ color: "var(--text)" }}>{m.href ? <Link href={m.href} className="hover:underline">{m.type}</Link> : m.type}</div>
                        <div className="text-[10px] max-w-[260px]" style={{ color: "var(--text-dim)" }}>{m.spot}</div>
                      </td>
                      <td className={`${TD} text-[10px] max-w-[480px]`} style={{ color: "var(--text-muted)" }}>{m.action}</td>
                      <td className={`${TD} text-[10px]`} style={{ color: "var(--text)" }}>{m.slack}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Slack channels" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
                <tbody>
                  {Object.entries(SLACK).map(([ch, use]) => (
                    <tr key={ch} className="row-hover" style={ROW_BORDER}>
                      <td className={`${TD} font-medium whitespace-nowrap`} style={{ color: "var(--text)" }}>{ch}</td>
                      <td className={`${TD} text-[10px]`} style={{ color: "var(--text-muted)" }}>{use}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Daily refresh: last 30 days" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full whitespace-nowrap">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Started</th><th className={`${TH} text-left`}>Status</th><th className={`${TH} text-right`}>Took</th><th className={`${TH} text-right`}>Revenue</th><th className={`${TH} text-right`}>Spend</th><th className={`${TH} text-right`}>COGS</th><th className={`${TH} text-left`}>Error</th></tr></thead>
                <tbody>
                  {runs.slice(0, 30).map((r) => (
                    <tr key={r.id} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>{when(r.started_at)}</td>
                      <td className={TD}><Badge tone={r.status === "success" ? "green" : r.status === "partial" ? "amber" : r.status === "running" ? "blue" : "red"}>{r.status}</Badge></td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.completed_at ? `${Math.round((Date.parse(r.completed_at) - Date.parse(r.started_at)) / 1000)}s` : "—"}</td>
                      <td className={`${TD} text-right tabular-nums`}>{r.revenue_rows ?? "—"}</td>
                      <td className={`${TD} text-right tabular-nums`}>{r.spend_rows ?? "—"}</td>
                      <td className={`${TD} text-right tabular-nums`}>{r.cogs_rows ?? "—"}</td>
                      <td className={`${TD} text-[10px] whitespace-normal max-w-[360px]`} style={{ color: "var(--red)" }}>{r.error || ""}</td>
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
