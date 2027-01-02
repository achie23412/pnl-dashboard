"use client"
import Link from "next/link"
import { storeLabel } from "@/lib/constants"
import { useState, useEffect, useCallback } from "react"
import { PageShell } from "@/components/PageShell"
import { Panel, Badge, Button, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { More } from "@/components/Section"
import { PriorityCell, PRIORITY_HELP } from "@/components/ChangePriority"
import type { Priority } from "@/lib/change-priority"
import { useLiveReload } from "@/lib/live"

interface ProductMetrics {
  spend_7d: number; spend_14d: number; spend_30d: number
  clicks_7d: number; clicks_14d: number; clicks_30d: number
  cpc_30d: number
  sales_7d: number; sales_14d: number; sales_30d: number
  revenue_7d: number; revenue_14d: number; revenue_30d: number
  roas_7d: number; roas_14d: number; roas_30d: number
}

interface DraftingCandidate {
  store: string
  product_id: string
  product_title: string
  rule_number: number
  rule_type: "hard" | "review"
  action: "draft" | "raise_price" | "duplicate" | "keep"
  reason: string
  metrics: ProductMetrics
  when?: "today" | "tomorrow"
  priority?: Priority
  rank?: number
}

interface DraftingResponse {
  generated_at: string
  period: { from: string; to: string }
  summary: { total_products: number; actionable: number; draft: number; raise_price: number; duplicate: number }
  by_store: Record<string, DraftingCandidate[]>
  feed_room?: Record<string, { limit: number; used: number; left: number; draftsLeft: number; pct: number }>
  no_sales?: { store: string; product_id: string; product_title: string }[] // 0 sales in 30 days: To do decides
  two_reds?: { store: string; product_id: string; product_title: string }[] // 7 and 14 days red: To do decides
  price_waiting?: { store: string; product_id: string; product_title: string }[] // on a Price Ladder, or a new price in the last 7 days
  already_done?: { store: string; product_id: string; product_title: string; status?: string; since?: string | null }[]
  errors: string[]
  notes: string[]
}

const HARD_RULES = [
  {
    id: 1,
    situation: "No sale since it went live, and ad spend since live is at or above the spend threshold (€30 or 70% of AOV).",
    action: "Draft now",
    when: "Any day",
  },
  {
    id: 2,
    situation: "Live for 90+ days, and fewer than 2 sales in the last 90 days.",
    action: "Draft",
    when: "Any day",
  },
  {
    id: 3,
    situation: "Live for 60+ days, with no ad spend and no sale in the last 60 days.",
    action: "Draft",
    when: "Any day",
  },
  {
    id: 4,
    situation: "Has sold, but ad spend since live is €50 or more and ROAS since live is below 1.",
    // Owner, 18 Dec 2026: draft again, also when it still sells (Kevin's "don't draft a seller" is for ROAS under 1.9)
    action: "Draft",
    when: "Any day",
  },
  {
    id: 5,
    situation: "Has sold before. Last 30 days: spend €10 or more, ROAS below 1, CPC above €1.05. And no sale in the last 14 days.",
    action: "Draft",
    when: "Any day",
  },
]

const REVIEW_RULES = [
  {
    id: 6,
    situation: "Going up: ROAS rises from 30d → 14d → 7d (e.g. 1.7 → 2.5 → 3.5).",
    action: "Keep",
    note: "Check again next week",
  },
  {
    id: 7,
    situation: "ROAS below 2 over 7d or 14d, with €100 or more spend in that period.",
    action: "Keep",
    note: "The SOP says draft, but Kevin's rule wins: 30-day ROAS is 1.9+ here (under 1.9 = price change or duplicate, Kevin), so it stays live. Watch it",
  },
  {
    id: 8,
    situation: "Sells, but ROAS over the last 30 days is below 1.9 (coach Kevin; the SOP said 1.7).",
    action: "Price / duplicate",
    note: "Kevin, 14 Dec 2026: don't draft it on a beginning store. Change the price where possible and/or duplicate it; check the 7/14/30-day and all-time ROAS (ROAS trend tab). Price at 28-32% COGS already = duplicate only. 7 and 14 days both red on €30+ ad spend each = draft (Kevin, 22 Dec 2026)",
  },
  {
    id: 9,
    situation: "Going down: ROAS falls from 30d → 14d → 7d, and 30d ROAS is 1.9–2.2.",
    action: "Price +10%",
    note: "Only once. Check again after 7 days. Not on a Price Ladder, and not at 28-32% COGS already. Not drafted while 30-day ROAS is 1.9+ (Kevin)",
  },
  {
    id: 10,
    situation: "No sale in 14 days, and spend in the last 7 days is the same or lower than the 7 days before.",
    action: "Keep",
    note: "The SOP says draft, but Kevin's rule wins: 30-day ROAS is 1.9+ here, so it stays live. Watch it",
  },
  {
    id: 11,
    situation: "None of the above.",
    action: "Keep",
    note: "Check again next week",
  },
]

const WEEKLY_STEPS = [
  "Open Product Performance and write down the store’s spend threshold.",
  "Apply hard rules 1–5 to all live products.",
  "Make the review list (30d spend at or above the threshold, 30d ROAS 2.2 or lower). Apply rules 6–11.",
  "Check last week’s price raises and 7-day extensions again. No second extension.",
  "Draft in bulk (max 50 per store per day). Write down product, date and rule number.",
  "Check how many products are live. Keep adding 10 new products a day.",
]

function RuleRow({ id, situation, action, extra, actionTone }: {
  id: number
  situation: string
  action: string
  extra?: string
  actionTone: "red" | "green" | "amber"
}) {
  return (
    <tr style={ROW_BORDER} className="row-hover hover:bg-white/[0.02] transition-colors">
      <td className={`${TD} text-center tabular-nums font-bold`} style={{ color: "var(--text-dim)", width: 40 }}>
        {id}
      </td>
      <td className={TD}>
        <div className="text-[12.5px]" style={{ color: "var(--text)" }}>{situation}</div>
      </td>
      <td className={`${TD} text-center`} style={{ width: 100 }}>
        <Badge tone={actionTone}>{action}</Badge>
      </td>
      <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-dim)", width: 180 }}>
        {extra || "—"}
      </td>
    </tr>
  )
}

function ProductRow({ c }: { c: DraftingCandidate }) {
  const [open, setOpen] = useState(false)
  const m = c.metrics
  const actionTone = c.action === "draft" ? "red" as const : c.action === "raise_price" || c.action === "duplicate" ? "amber" as const : "green" as const
  const actionLabel = c.action === "draft" ? "Draft" : c.action === "raise_price" ? (c.rule_number === 8 ? "Price / duplicate" : "Price +10%") : c.action === "duplicate" ? "Duplicate" : "Keep"

  return (
    <>
      <tr
        className="row-hover cursor-pointer"
        style={ROW_BORDER}
        onClick={() => setOpen(!open)}
      >
        <td className={`${TD} whitespace-nowrap`} style={{ width: 150 }}>
          {c.rank && c.priority ? <PriorityCell rank={c.rank} p={c.priority} /> : null}
          <div className="text-[10.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>rule {c.rule_number}</div>
        </td>
        <td className={TD}>
          <div className="text-[12.5px] font-medium" style={{ color: "var(--text)" }}>
            {c.product_title}
          </div>
          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>
            {c.reason}
          </div>
        </td>
        <td className={`${TD} text-center`} style={{ width: 90 }}>
          <Badge tone={actionTone}>{actionLabel}</Badge>
          {c.when === "today" && <div className="text-[10.5px] mt-0.5" style={{ color: "var(--green)" }}>today</div>}
          {c.when === "tomorrow" && <div className="text-[10.5px] mt-0.5" style={{ color: "#ff9f0a" }} title="Today's 15% feed change room is used (changes made in Shopify count too)">tomorrow (15% used)</div>}
        </td>
        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)", width: 80 }}>
          €{m.spend_30d.toFixed(0)}
        </td>
        <td className={`${TD} text-right tabular-nums`} style={{ color: m.roas_30d >= 2 ? "var(--green)" : m.roas_30d >= 1 ? "var(--text)" : "var(--red)", width: 65 }}>
          {m.roas_30d.toFixed(2)}
        </td>
        <td className={`${TD} text-center`} style={{ width: 30 }}>
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
            <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </td>
      </tr>
      {open && (
        <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.03)" }}>
          <td colSpan={6} className="px-3 py-2">
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-3 text-[11.5px]">
              {[
                ["Spend 7d", `€${m.spend_7d.toFixed(0)}`],
                ["Spend 14d", `€${m.spend_14d.toFixed(0)}`],
                ["CPC 30d", `€${m.cpc_30d.toFixed(2)}`],
                ["Sales 7d", String(m.sales_7d)],
                ["Sales 14d", String(m.sales_14d)],
                ["Sales 30d", String(m.sales_30d)],
                ["ROAS 7d", m.roas_7d.toFixed(2)],
                ["ROAS 14d", m.roas_14d.toFixed(2)],
                ["Rev 30d", `€${m.revenue_30d.toFixed(0)}`],
                ["Clicks 7d", String(m.clicks_7d)],
                ["Clicks 14d", String(m.clicks_14d)],
                ["Clicks 30d", String(m.clicks_30d)],
              ].map(([label, val]) => (
                <div key={label}>
                  <div style={{ color: "var(--text-dim)" }}>{label}</div>
                  <div className="font-medium tabular-nums" style={{ color: "var(--text)" }}>{val}</div>
                </div>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

export function DraftingTab() {
  const [checklist, setChecklist] = useState<boolean[]>(WEEKLY_STEPS.map(() => false))
  const [data, setData] = useState<DraftingResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // silent = reloads by itself: no spinner, and a failed or half read keeps the list on screen (audit, 22 Dec 2026)
  const fetchProducts = useCallback(async (silent = false) => {
    if (!silent) { setLoading(true); setError(null) }
    try {
      const res = await fetch("/api/drafting-products")
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `${res.status} ${res.statusText}`)
      const next = (await res.json()) as DraftingResponse
      setData((old) => (silent && old && !old.errors.length && next.errors.length ? old : next))
      setError(null)
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => { fetchProducts() }, [fetchProducts])
  useLiveReload((reason) => (reason === "tick" ? undefined : fetchProducts(true)))

  const toggle = (i: number) =>
    setChecklist((prev) => prev.map((v, j) => (j === i ? !v : v)))

  const done = checklist.filter(Boolean).length
  const total = WEEKLY_STEPS.length

  return (
    <PageShell
      title="Drafting System"
      breadcrumb="Front End → Drafting System"
      description="When to set a product to draft (take it offline). Check the rules from top to bottom. The first rule that matches decides."
      stats={[
        // Numbers only (owner, 17 Dec 2026): the tiles that only jumped to the rules (5 hard, 6 review) are left
        // out; the rules sit folded under the list
        { label: "Spend threshold", value: "€30 / 70% AOV" },
        { label: "Need action", value: data ? String(data.summary.actionable) : "—", color: data && data.summary.actionable > 0 ? "var(--red)" : undefined },
      ]}
    >
      {/* one place: the feed limit bar is shown once by the Product Actions page, above the tabs (owner, 17 Dec 2026) */}
      <div id="needs-action" />
      {/* Products needing action */}
      <Panel
        title={
          data
            ? `Products needing action (${data.summary.actionable})`
            : "Products needing action"
        }
        // one place: Refresh for the whole list sits on the panel's right; the error's "Try again" did the same (owner, 17 Dec 2026)
        right={<Button size="sm" onClick={() => fetchProducts()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</Button>}
        pad={false}
      >
        {loading && (
          <div className="p-6"><Loading /></div>
        )}
        {error && (
          <div className="p-3 text-[12.5px]" style={{ color: "var(--red)" }}>
            Could not load: {error}. Click Refresh to try again.
          </div>
        )}
        {data && (data.no_sales || []).length > 0 && (
          <div className="px-3 py-2 text-[11.5px]" style={{ color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }} title={data.no_sales!.map((p) => `${p.product_title} (${p.store})`).join("\n")}>
            {data.no_sales!.length} product{data.no_sales!.length === 1 ? "" : "s"} with ad spend and 0 sales in 30 days: follow the To do list above, it knows the sales since live.
          </div>
        )}
        {data && (data.two_reds || []).length > 0 && (
          <div className="px-3 py-2 text-[11.5px]" style={{ color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }} title={data.two_reds!.map((p) => `${p.product_title} (${p.store})`).join("\n")}>
            {data.two_reds!.length} product{data.two_reds!.length === 1 ? "" : "s"} with €30+ ad spend and ROAS under 1 over both 7 and 14 days: follow the To do list above, it counts whole days and knows the last price change.
          </div>
        )}
        {data && (data.price_waiting || []).length > 0 && (
          <div className="px-3 py-2 text-[11.5px]" style={{ color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }} title={data.price_waiting!.map((p) => `${p.product_title} (${p.store})`).join("\n")}>
            {data.price_waiting!.length} product{data.price_waiting!.length === 1 ? "" : "s"} left out: on a Price Ladder, or a new price in the last 7 days.
          </div>
        )}
        {/* Not everything read: its reason below, never "nothing to do" (audit, 22 Dec 2026) */}
        {data && data.summary.actionable === 0 && data.errors.length === 0 && !loading && (
          <div className="p-6"><EmptyState title={(data.no_sales || []).length + (data.two_reds || []).length + (data.price_waiting || []).length > 0 ? "No other products need action right now." : "No products need drafting right now."} /></div>
        )}
        {data && data.summary.actionable > 0 && (
          <>
            <div className="px-3 py-2 flex flex-wrap items-center gap-3 text-[11.5px]" style={{ color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
              <span>{data.period.from} — {data.period.to}</span>
              <Badge tone="red">{data.summary.draft} draft</Badge>
              {data.summary.raise_price > 0 && <Badge tone="amber">{data.summary.raise_price} price raise</Badge>}
              {data.summary.duplicate > 0 && <Badge tone="amber">{data.summary.duplicate} duplicate</Badge>}
              <span>{data.summary.total_products} products checked</span>
            </div>
            {Object.entries(data.by_store).map(([store, candidates]) => (
              <div key={store}>
                <div className="px-3 py-1.5 text-[11.5px] font-medium flex flex-wrap gap-x-3" style={{ color: "var(--accent)", background: "rgba(255,255,255,0.02)" }}>
                  <span>{storeLabel(store)} ({candidates.length})</span>
                  {data.feed_room?.[store]?.limit ? (
                    <span style={{ color: "var(--text-dim)" }}>
                      Feed changes left today: <b style={{ color: data.feed_room[store].left > 0 ? "var(--green)" : "var(--red)" }}>{data.feed_room[store].left}</b> of {data.feed_room[store].limit} ({data.feed_room[store].pct}% rule) · drafts left {data.feed_room[store].draftsLeft}
                    </span>
                  ) : null}
                </div>
                <table className="w-full text-[12.5px]">
                  <thead>
                    <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                      <th className={`${TH} text-left`} style={{ color: "var(--text-dim)", width: 150 }} title={PRIORITY_HELP}>Do first</th>
                      <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Product</th>
                      <th className={`${TH} text-center`} style={{ color: "var(--text-dim)", width: 90 }}>Action</th>
                      <th className={`${TH} text-right`} style={{ color: "var(--text-dim)", width: 80 }}>Spend 30d</th>
                      <th className={`${TH} text-right`} style={{ color: "var(--text-dim)", width: 65 }}>ROAS</th>
                      <th className={TH} style={{ width: 30 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {candidates.map((c) => (
                      <ProductRow key={`${c.product_id}-${c.rule_number}`} c={c} />
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {(data.already_done || []).length > 0 && (
              <div className="px-3 py-2 text-[11.5px]" style={{ color: "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.03)" }}>
                <span style={{ color: "var(--green)" }}>✓ Already drafted in Shopify ({data.already_done!.length}), so not on the list:</span>{" "}
                {data.already_done!.slice(0, 12).map((d) => `${d.product_title} (${d.store})`).join(", ")}{data.already_done!.length > 12 ? "…" : ""}
              </div>
            )}
            {data.notes.length > 0 && (
              <div className="px-3 py-2 text-[11.5px] space-y-0.5" style={{ color: "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.03)" }}>
                {data.notes.map((n, i) => <div key={i}>• {n}</div>)}
              </div>
            )}
          </>
        )}
        {data && data.errors.length > 0 && (
          <div className="px-3 py-2 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
            {data.errors.map((e, i) => <div key={i}>⚠ {e}</div>)}
          </div>
        )}
      </Panel>

      {/* The Ascend Drafting SOP itself (rules, exceptions, weekly routine, Adgain): folded, opens on a click (owner, 17 Dec 2026) */}
      <More label="The drafting rules (Ascend SOP)" className="mt-4">
      <div className="space-y-3">
      {/* Basics */}
      <div id="basics" />
      <Panel title="The basics">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-3 text-[12.5px]">
          <div>
            <div className="font-medium mb-1" style={{ color: "var(--text)" }}>When</div>
            <div style={{ color: "var(--text-muted)" }}>One cleanup a week per store. Rules 1–5 can be used any day.</div>
          </div>
          <div>
            <div className="font-medium mb-1" style={{ color: "var(--text)" }}>Daily limit</div>
            <div style={{ color: "var(--text-muted)" }}>Max 50 drafts per store per day. Start with the worst products.</div>
          </div>
          <div>
            <div className="font-medium mb-1" style={{ color: "var(--text)" }}>Spend threshold</div>
            <div style={{ color: "var(--text-muted)" }}>€30, or 70% of the store’s AOV (average order value, last 30 days). Choose one per store and keep it.</div>
          </div>
          <div>
            <div className="font-medium mb-1" style={{ color: "var(--text)" }}>New products</div>
            <div style={{ color: "var(--text-muted)" }}>Always import as draft. Publish 10 a day. Never import live.</div>
          </div>
          <div>
            <div className="font-medium mb-1" style={{ color: "var(--text)" }}>Numbers source</div>
            <div style={{ color: "var(--text-muted)" }}>
              The numbers on this page come from Windsor (Google Ads spend per product) and Shopify (sales and revenue), the same sources Adgain uses. Where the SOP says Adgain, use Product Performance (see below). Kevin&apos;s rule (9 Dec 2026): 30-day ROAS 1.9 or higher is not drafted by itself. 7 and 14 days both red (22 Dec 2026) = draft; at 1.9 or higher you decide.
            </div>
          </div>
          <div>
            <div className="font-medium mb-1" style={{ color: "var(--text)" }}>Catalogue size</div>
            <div style={{ color: "var(--text-muted)" }}>Start with 300–500 live products. Don’t let the feed grow too big.</div>
          </div>
        </div>
      </Panel>

      {/* Hard rules 1-5 */}
      <div id="hard-rules" />
      <Panel title="Hard rules (1–5): always draft, no exceptions" pad={false}>
        <table className="w-full text-[12.5px]">
          <thead>
            <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
              <th className={`${TH} text-center`} style={{ color: "var(--text-dim)", width: 40 }}>#</th>
              <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Situation</th>
              <th className={`${TH} text-center`} style={{ color: "var(--text-dim)", width: 100 }}>Action</th>
              <th className={`${TH} text-left`} style={{ color: "var(--text-dim)", width: 180 }}>Note</th>
            </tr>
          </thead>
          <tbody>
            {HARD_RULES.map((r) => (
              <RuleRow
                key={r.id}
                id={r.id}
                situation={r.situation}
                action={r.action}
                actionTone="red"
                extra={r.when}
              />
            ))}
          </tbody>
        </table>
      </Panel>

      <div id="review-rules" />
      {/* Review rules 6-11 */}
      <Panel
        title="Review rules (6–11): only for products on the review list"
        pad={false}
      >
        <div className="px-3 py-2 text-[11.5px]" style={{ color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
          Review list = products with 30d spend at or above the threshold AND 30d ROAS of 2.2 or lower. Before rules 6–11, Kevin&apos;s rule (22 Dec 2026): ROAS under 1 over both the last 7 and 14 whole days, with €30+ ad spend in each = draft, also when it sells. Less spend = not enough data yet. At 30d ROAS 1.9 or higher you decide (9 Dec 2026).
        </div>
        <table className="w-full text-[12.5px]">
          <thead>
            <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
              <th className={`${TH} text-center`} style={{ color: "var(--text-dim)", width: 40 }}>#</th>
              <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Situation</th>
              <th className={`${TH} text-center`} style={{ color: "var(--text-dim)", width: 100 }}>Action</th>
              <th className={`${TH} text-left`} style={{ color: "var(--text-dim)", width: 180 }}>Note</th>
            </tr>
          </thead>
          <tbody>
            {REVIEW_RULES.map((r) => (
              <RuleRow
                key={r.id}
                id={r.id}
                situation={r.situation}
                action={r.action}
                actionTone={
                  r.action === "Keep" ? "green" : r.action === "Price +10%" || r.action === "Price / duplicate" ? "amber" : "red"
                }
                extra={r.note}
              />
            ))}
          </tbody>
        </table>
      </Panel>

      {/* Single variants */}
      <div className="glass rounded-2xl p-3">
        <div className="text-[12.5px] font-medium mb-1" style={{ color: "var(--text)" }}>Single variants</div>
        <div className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          A variant (one size or colour) with €30 or more ad spend since live and ROAS since live below 0.7 is taken out on its own: it shows on Product Actions by itself. The rest of the product stays live and follows rules 1–11.
        </div>
      </div>

      {/* Exceptions */}
      <Panel title="Exceptions">
        <div className="space-y-3 text-[12.5px]">
          <div className="flex gap-2">
            <Badge tone="red">No exceptions</Badge>
            <span style={{ color: "var(--text-muted)" }}>Rules 1–4 always mean draft.</span>
          </div>
          <div>
            <span className="font-medium" style={{ color: "var(--text)" }}>Trending / in-demand niche:</span>{" "}
            <span style={{ color: "var(--text-muted)" }}>May stay 7 more days when rules 7–10 say draft. Only once. Write down the reason.</span>
          </div>
          <div>
            <span className="font-medium" style={{ color: "var(--text)" }}>Seasonal product, out of season:</span>{" "}
            <span style={{ color: "var(--text-muted)" }}>Draft it, even with good numbers. Put it live again when the season starts. Keep a season calendar.</span>
          </div>
          <div>
            <span className="font-medium" style={{ color: "var(--text)" }}>Store-wide CPC above €1 for 7 days:</span>{" "}
            <span style={{ color: "var(--text-muted)" }}>Don’t use rule 5. The problem is the store, not the product. We advise a Domain Switch.</span>
          </div>
        </div>
      </Panel>

      {/* Weekly routine checklist */}
      <Panel title={`Weekly routine (${done}/${total})`}>
        <div className="space-y-1">
          {WEEKLY_STEPS.map((step, i) => (
            <button
              key={i}
              onClick={() => toggle(i)}
              className="flex items-center gap-3 w-full text-left px-2 py-1.5 rounded-lg transition-colors hover:bg-white/[0.03]"
            >
              <div
                className="w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors"
                style={{
                  borderColor: checklist[i] ? "var(--green)" : "rgba(255,255,255,0.15)",
                  background: checklist[i] ? "var(--green)" : "transparent",
                }}
              >
                {checklist[i] && (
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none">
                    <path d="M3 8l3.5 3.5L13 5" stroke="#000" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </div>
              <span
                className="text-[12.5px]"
                style={{
                  color: checklist[i] ? "var(--text-dim)" : "var(--text)",
                  textDecoration: checklist[i] ? "line-through" : "none",
                }}
              >
                {i + 1}. {step}
              </span>
            </button>
          ))}
        </div>
      </Panel>

      {/* Our own page instead of Adgain (owner, 31 Dec 2026: "make it perfect so we dont need adgain anymore") */}
      <Panel title="Where to find each number">
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                <th className="text-left py-1.5 px-2 font-medium" style={{ color: "var(--text-dim)" }}>What you need</th>
                <th className="text-left py-1.5 px-2 font-medium" style={{ color: "var(--text-dim)" }}>Where on Product Performance</th>
              </tr>
            </thead>
            <tbody>
              {[
                ["Ad spend", "Cost, for the date range you set"],
                ["Revenue", "CV (conversion value)"],
                ["Sales", "Qty."],
                ["ROAS (7d / 14d / 30d)", "ROAS 7D, ROAS 14D, ROAS 30D"],
                ["Trend", "Trend, or compare the three ROAS columns"],
                ["CPC", "CPC"],
                ["Live date", "Published (switch it on under Columns)"],
                ["Single variants", "Click the number under Variants to see each one"],
                ["Sizes and products to take out", "Not on that page: they come into Product Actions → To do by themselves"],
              ].map(([what, where]) => (
                <tr key={what} style={{ borderBottom: "1px solid rgba(255,255,255,0.03)" }}>
                  <td className="py-1.5 px-2 font-medium" style={{ color: "var(--text)" }}>{what}</td>
                  <td className="py-1.5 px-2" style={{ color: "var(--text-muted)" }}>{where}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex gap-2">
          <Link
            href="/performance"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium transition-colors hover:brightness-110"
            style={{ background: "rgba(255,255,255,0.08)", color: "var(--text)" }}
          >
            Open Product Performance
          </Link>
        </div>
      </Panel>

      <div className="text-[10.5px] space-y-0.5" style={{ color: "var(--text-dim)" }}>
        <div>• Two rules: decide on numbers, not on feeling. Write down the reason for every draft or exception.</div>
        <div>• Check rules top to bottom. The first rule that matches decides. Stop there.</div>
        <div>• Source: Ascend E-commerce, Drafting System SOP.</div>
      </div>
      </div>
      </More>
    </PageShell>
  )
}
