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

// Slack channels the team posts in. Create them in Slack with exactly these names.
const SLACK: Record<string, string> = {
  "#cs-escalations": "Angry customers, legal threats, bad reviews, or when you don't know what to do",
  "#refund-approvals": "Ask here before you give more than Stage 3 (30% refund or 100% store credit)",
  "#disputes": "Chargebacks and PayPal claims. Post on the same day",
  "#supplier-issues": "Broken or wrong items, lost parcels, price problems with ShipGoods",
  "#store-ops": "Emails from Google, Shopify or apps about the store",
  "#daily-report": "Your summary at the end of every shift",
}

// What to do with each type of email, in steps, and where to post it in Slack.
const MAIL: { type: string; spot: string; steps: string[]; slack: string; href?: string }[] = [
  {
    type: "Where is my order?",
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
    slack: "#refund-approvals (only for more than Stage 3)",
    href: "/refunds",
  },
  {
    type: "Broken, wrong or damaged item",
    spot: "\"Broken\", \"wrong size sent\", \"damaged\", photos",
    steps: [
      "Ask for a photo of the item.",
      "Do NOT offer Stage 1, 2 or 3. They get a full refund or a new item.",
      "Write it down as a complaint on the Refunds page.",
      "Post the photo and order number in Slack.",
    ],
    slack: "#supplier-issues",
    href: "/risky-products",
  },
  {
    type: "Chargeback or PayPal claim",
    spot: "\"My bank\", \"dispute\", \"PayPal claim\", \"chargeback\"",
    steps: [
      "Do not offer money and do not argue in the email.",
      "Add the \"dispute\" label to the conversation.",
      "Post the order number in Slack the same day.",
      "Open the Disputes page and collect tracking, proof of delivery and the emails.",
      "Send it before the deadline on the Disputes page.",
    ],
    slack: "#disputes (same day)",
    href: "/disputes",
  },
  {
    type: "Very angry or threatens a lawyer",
    spot: "\"Lawyer\", \"scam\", \"report you\", \"trading standards\"",
    steps: [
      "Send only the short reply: \"We are looking into this and will get back to you.\"",
      "Do not promise anything.",
      "Post it in Slack and wait for an answer.",
    ],
    slack: "#cs-escalations",
    href: "/inbox-queue",
  },
  {
    type: "Bad review (Trustpilot)",
    spot: "Trustpilot email, 1 to 3 stars",
    steps: [
      "Find the customer's order.",
      "Fix their problem by email first.",
      "Reply to the review within 24 hours.",
      "Never offer anything to change or delete a review.",
    ],
    slack: "#cs-escalations",
  },
  {
    type: "Email from the supplier (ShipGoods)",
    spot: "Invoices, prices, stock, tracking",
    steps: [
      "Compare the price with the quote sheet.",
      "Price is different: open COGS Invoices and send the ready-made message.",
      "Stock or tracking problem: post it in Slack.",
    ],
    slack: "#supplier-issues",
    href: "/cogs-invoices",
  },
  {
    type: "Email from Google (Merchant Center or Ads)",
    spot: "Products disapproved, account warning, suspension",
    steps: [
      "Do not click anything and do not change settings.",
      "Take a screenshot.",
      "Post it in Slack. Account suspended = write URGENT.",
    ],
    slack: "#store-ops",
    href: "/gmc-health",
  },
  {
    type: "Email from Shopify or payments",
    spot: "Payout on hold, Shopify Payments, app bills, store warnings",
    steps: [
      "Do not change anything.",
      "Post it in Slack for the owner.",
    ],
    slack: "#store-ops",
  },
  {
    type: "Newsletters",
    spot: "Klaviyo, Instagram, TikTok, ChatGPT, Whop, Simprosys",
    steps: ["Close it. No reply needed."],
    slack: "Nothing to post",
  },
  {
    type: "Spam and sales offers",
    spot: "Agencies, SEO offers, strangers asking to \"collab\"",
    steps: [
      "Mark it as spam. Don't reply.",
      "Real influencer or brand asking to work with us: post it in Slack.",
    ],
    slack: "#store-ops (only real requests)",
  },
]

// Workflows the team runs by hand, in steps. The link opens the page they work on.
const TEAM: { name: string; steps: string[]; when: string; slack: string; href?: string }[] = [
  {
    name: "Check the inbox",
    when: "Start of shift, then every 2 hours",
    steps: [
      "Open Inbox Queue. Start with the oldest email.",
      "Read the AI draft. Good: send it. Wrong: fix it, then send. Makes no sense: delete it and write your own.",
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
    slack: "#refund-approvals",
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
    slack: "#supplier-issues",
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
    slack: "#supplier-issues",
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
    slack: "#disputes",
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
    slack: "#supplier-issues",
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
    slack: "#store-ops",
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
    slack: "#store-ops",
    href: "/drafting-system",
  },
  {
    name: "Put new products online",
    when: "Every day",
    steps: [
      "New products are added as draft (offline).",
      "Put 10 per store online each day. Not more.",
    ],
    slack: "Nothing to post",
    href: "/products",
  },
  {
    name: "End of shift",
    when: "Before you stop",
    steps: [
      "Post in Slack: how many emails you handled.",
      "How many refunds and the total amount.",
      "What is still open or waiting on the supplier.",
    ],
    slack: "#daily-report",
  },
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
          <Panel title="Team workflows (workers use): do these in order" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Task and steps</th><th className={`${TH} text-left`}>When</th><th className={`${TH} text-left`}>Post in Slack</th></tr></thead>
                <tbody>
                  {TEAM.map((w) => (
                    <tr key={w.name} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>
                        <div className="font-medium" style={{ color: "var(--text)" }}>{w.href ? <Link href={w.href} className="hover:underline">{w.name}</Link> : w.name}</div>
                        <div className="mt-1"><ol className="list-decimal pl-4 space-y-0.5 text-[11px] max-w-[560px]" style={{ color: "var(--text-muted)" }}>{w.steps.map((x, i) => <li key={i}>{x}</li>)}</ol></div>
                      </td>
                      <td className={`${TD} text-[10px]`} style={{ color: "var(--text-dim)" }}>{w.when}</td>
                      <td className={`${TD} text-[10px] whitespace-nowrap`} style={{ color: "var(--text)" }}>{w.slack}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Emails: what to do, step by step" pad={false} className="mb-4">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Email</th><th className={`${TH} text-left`}>Steps</th><th className={`${TH} text-left`}>Post in Slack</th></tr></thead>
                <tbody>
                  {MAIL.map((m) => (
                    <tr key={m.type} className="row-hover" style={ROW_BORDER}>
                      <td className={TD}>
                        <div className="font-medium" style={{ color: "var(--text)" }}>{m.href ? <Link href={m.href} className="hover:underline">{m.type}</Link> : m.type}</div>
                        <div className="text-[10px] max-w-[260px]" style={{ color: "var(--text-dim)" }}>Looks like: {m.spot}</div>
                      </td>
                      <td className={TD}><ol className="list-decimal pl-4 space-y-0.5 text-[11px] max-w-[560px]" style={{ color: "var(--text-muted)" }}>{m.steps.map((x, i) => <li key={i}>{x}</li>)}</ol></td>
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
