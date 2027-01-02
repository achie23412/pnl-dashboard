"use client"
// Disputes / Chargebacks from Shopify Payments, handled per the CS playbook (section 1.5 and E5):
// never refund during an open chargeback; inquiry → a full refund closes it (CS Manager decides);
// chargeback → submit evidence before the respond-by date (thread, tracking, POD, offers made).
import { PickLine } from "@/components/motion"
import { storeLabel } from "@/lib/constants"
import { Fragment, useCallback, useEffect, useMemo, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { useLiveReload } from "@/lib/live"
import { FixBanner } from "@/components/FixBanner"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { More } from "@/components/Section"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import type { Dispute } from "@/app/api/disputes/route"
import { DisputeEvidence } from "@/components/DisputeEvidence"
import { OrderRefundBadge } from "@/components/OrderRefundBadge"
import type { WhopRisk, WhopOpenDisputes } from "@/lib/whop-risk"
import { NOT_ACTIVE, reasonRecord, unreadDisputeStores } from "@/lib/dispute-rules"
import { GOOGLE_STORES } from "@/lib/todo-rules"
import { tidyDay } from "@/lib/tidy-number"

type StoreInfo = { store: string; source: string | null; orders90d: number | null; disputes90d: number; error: string | null }
const EVIDENCE = [
  { key: "thread", label: "Customer conversation (full thread)" },
  { key: "tracking", label: "Tracking with delivery scan" },
  { key: "pod", label: "Proof of delivery (POD)" },
  { key: "offers", label: "Offers made (refund / credit / reship)" },
  { key: "policy", label: "Policy shown at checkout" },
]
const OPEN = ["NEEDS_RESPONSE", "needs_response", "open"]
const REVIEW = ["UNDER_REVIEW", "under_review"]
const label = (s: string) => s.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase())
const daysLeft = (d: string | null) => (d ? Math.floor((Date.parse(d + (d.length === 10 ? "T23:59:59Z" : "")) - Date.now()) / 86400000) : null)
const money = (n: number | null, c: string | null) => (n == null ? "—" : `${c === "USD" ? "$" : c === "GBP" ? "£" : "€"}${n.toFixed(2)}`)

export default function DisputesPage() {
  const [disputes, setDisputes] = useState<Dispute[] | null>(null)
  const [stores, setStores] = useState<StoreInfo[]>([])
  const [whop, setWhop] = useState<WhopOpenDisputes[]>([]) // open disputes at Whop, which Shopify doesn't have (audit, 22 Dec 2026)
  const [error, setError] = useState<string | null>(null)
  const [fStore, setFStore] = useState<FilterValue>(EMPTY_FILTER)
  const [fState, setFState] = useState<FilterValue>(EMPTY_FILTER)
  const [open, setOpen] = useState<string | null>(null)
  // one place: the tiles no longer filter; the same groups are the State filter plus the Period filter
  // (owner, 17 Dec 2026). The URL still works: ?show=act|waiting|won|lost
  const [last90, setLast90] = useState(false)
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    const m: Record<string, string[]> = { act: ["act"], waiting: ["submitted", "review"], won: ["won"], lost: ["lost"] }
    if (v && m[v]) {
      setFState({ mode: "include", values: m[v] })
      if (v === "won" || v === "lost") setLast90(true)
    }
  }, [])
  const [saveError, setSaveError] = useState<string | null>(null) // of the open row
  const [draft, setDraft] = useState<{ decision: string | null; evidence: Record<string, boolean>; note: string }>({ decision: null, evidence: {}, note: "" })

  const load = useCallback((silent = false) =>
    fetch("/api/disputes", { cache: "no-store" }).then((r) => r.json()).then((d) => {
      if (d.error) throw new Error(d.error)
      setDisputes(d.disputes || [])
      setStores(d.stores || [])
      setWhop(d.whop || [])
      setError(null)
    }).catch((e) => {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    }), [])
  useEffect(() => { load() }, [load])
  // Live reload: the list only; the open row's draft and the evidence form are left alone.
  useLiveReload(() => load(true))

  const stateOf = (d: Dispute) => (OPEN.includes(d.status) ? (d.evidence_sent ? "submitted" : "act") : REVIEW.includes(d.status) ? "review" : ["WON", "won"].includes(d.status) ? "won" : ["LOST", "lost"].includes(d.status) ? "lost" : "closed")
  const list = useMemo(() => disputes || [], [disputes])
  const since90 = new Date(Date.now() - 90 * 86400000).toISOString()
  // The same 90-day test for the Won / Lost tiles and for the Period filter
  const in90 = (d: Dispute) => (d.finalized_on || d.initiated_at || "") >= since90.slice(0, 10)
  const TILE: Record<"waiting" | "won90" | "lost90", (d: Dispute) => boolean> = {
    waiting: (d) => ["review", "submitted"].includes(stateOf(d)),
    won90: (d) => stateOf(d) === "won" && in90(d),
    lost90: (d) => stateOf(d) === "lost" && in90(d),
  }
  const shown = list.filter((d) => passes(fStore, d.store) && passes(fState, stateOf(d)) && (!last90 || in90(d)))
  const toAct = list.filter((d) => stateOf(d) === "act")
  const urgent = toAct.filter((d) => (daysLeft(d.evidence_due_by) ?? 99) <= 3)

  const save = async (d: Dispute, submitted?: boolean) => {
    setSaveError(null)
    const r = await fetch("/api/disputes", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store: d.store, dispute_id: d.id, order_number: d.order_name, decision: draft.decision, evidence: draft.evidence, note: draft.note, submitted }) }).catch(() => null)
    // Not saved: say so and keep what was typed (31 Dec 2026: the page only reloaded the old state)
    if (!r?.ok) return setSaveError((await r?.json().catch(() => null))?.error || (r ? `HTTP ${r.status}` : "no connection"))
    load()
  }
  const whopToAct = whop.reduce((a, w) => a + w.needs_answer.length, 0)
  const needsScope = stores.some((s) => /access|scope|permission|denied/i.test(s.error || ""))

  return (
    <PageShell
      title="Disputes / Chargebacks"
      breadcrumb="Disputes → Disputes & Chargebacks"
      description="Bank disputes from Shopify Payments for every store, with the deadline to respond. Chargeback: do not refund. Send evidence before the deadline. Inquiry: a full refund closes it. The CS Manager decides (CS playbook E5)."
      stats={[
        { label: "Action needed", value: disputes ? String(toAct.length + whopToAct) : "—", color: toAct.length + whopToAct ? "var(--red)" : undefined, sub: [urgent.length ? `${urgent.length} due within 3 days` : "need an answer from us", whopToAct ? `${whopToAct} in Whop` : ""].filter(Boolean).join(" · ") },
        { label: "Waiting", value: disputes ? String(list.filter(TILE.waiting).length) : "—", sub: "evidence sent / under review" },
        { label: "Won (90 days)", value: disputes ? String(list.filter(TILE.won90).length) : "—", color: "var(--green)" },
        { label: "Lost (90 days)", value: disputes ? String(list.filter(TILE.lost90).length) : "—" },
      ]}
    >
      <FixBanner />
      {error && <Notice tone="error">Couldn&apos;t load disputes: {error}.</Notice>}
      {needsScope && <Notice tone="warning">Reason, amount and deadline are missing. The store&apos;s Shopify app needs the read_shopify_payments_disputes permission, approved in the store. Until then, this list uses the dispute status on each order (last 90 days).</Notice>}

      {whop.filter((w) => w.open || w.error).map((w) => (
        <Notice key={w.account} tone={w.needs_answer.length ? "error" : "warning"}>
          {w.error
            ? `Whop disputes of ${storeLabel(w.account)} could not be read: ${w.error}.`
            : `${storeLabel(w.account)} has ${w.open} open dispute${w.open === 1 ? "" : "s"} in Whop: ${w.needs_answer.length ? `${w.needs_answer.length} need${w.needs_answer.length === 1 ? "s" : ""} an answer from us, in Whop` : "under review, nothing to answer now"}.`}
        </Notice>
      ))}

      {stores.length > 0 && (
        <Panel title="Dispute rate per store" sub="Disputes in the last 90 days ÷ orders in the last 90 days. Card companies start watching a store at about 0.65–1%." className="mb-4" pad={false}>
          <table className="w-full whitespace-nowrap">
            <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Store</th><th className={`${TH} text-right`}>Disputes (90 days)</th><th className={`${TH} text-right`}>Orders (90 days)</th><th className={`${TH} text-right`}>Rate</th><th className={`${TH} text-left`}>Source</th></tr></thead>
            <tbody>
              {stores.map((s) => {
                // Not on Shopify Payments, or not read now: "—", never 0 and 0.00% (audit, 22 Dec 2026)
                const known = s.error !== NOT_ACTIVE && !unreadDisputeStores([s]).length
                const rate = known && s.orders90d ? s.disputes90d / s.orders90d : null
                return (
                  <tr key={s.store} className="row-hover" style={ROW_BORDER}>
                    <td className={`${TD} whitespace-nowrap`}>{storeLabel(s.store)}</td>
                    <td className={`${TD} text-right tabular-nums`}>{known ? s.disputes90d : "—"}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{s.orders90d ?? "—"}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: rate != null && rate >= 0.0065 ? "var(--red)" : "var(--text)" }}>{rate != null ? `${(rate * 100).toFixed(2)}%` : "—"}</td>
                    <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-dim)" }}>{s.source === "payments" ? "Shopify Payments" : s.source === "orders" ? "order status" : "—"}{s.error ? ` · ${s.error}` : ""}{s.error === NOT_ACTIVE && whop.some((w) => w.account === s.store) ? " · see Whop below" : ""}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Panel>
      )}

      <WhopRiskPanel />

      <FilterBar>
        <FilterSelect label="Store" options={Array.from(new Set(list.map((d) => d.store))).map((s) => ({ value: s, count: list.filter((d) => d.store === s).length }))} value={fStore} onChange={setFStore} />
        <FilterSelect label="State" options={[
          { value: "act", label: "Action needed", count: toAct.length },
          { value: "submitted", label: "Evidence sent", count: list.filter((d) => stateOf(d) === "submitted").length },
          { value: "review", label: "Under review", count: list.filter((d) => stateOf(d) === "review").length },
          { value: "won", label: "Won", count: list.filter((d) => stateOf(d) === "won").length },
          { value: "lost", label: "Lost", count: list.filter((d) => stateOf(d) === "lost").length },
          { value: "closed", label: "Other closed", count: list.filter((d) => stateOf(d) === "closed").length },
        ]} value={fState} onChange={setFState} />
        <PillSelect label="Period" value={last90 ? "90" : "all"} onChange={(v) => setLast90(v === "90")} options={[{ value: "all", label: "All" }, { value: "90", label: "Last 90 days" }]} />
      </FilterBar>

      {!disputes && !error && <Loading>Loading disputes from Shopify…</Loading>}
      {disputes && shown.length === 0 && <EmptyState title={list.length ? "No disputes match these filters" : "No disputes"}>{list.length ? "Change the filters to see other disputes." : "No disputes or chargebacks found in the stores' Shopify Payments."}</EmptyState>}
      {disputes && shown.length > 0 && (
        <Panel pad={false} className="mb-4">
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap">
              <thead><tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Order</th><th className={`${TH} text-left`}>Type</th><th className={`${TH} text-left`}>Reason</th><th className={`${TH} text-right`}>Amount</th><th className={`${TH} text-left`}>Deadline</th><th className={`${TH} text-left`}>Status</th><th className={`${TH} text-left`}>Our decision</th>
              </tr></thead>
              <tbody>
                {shown.map((d) => {
                  const left = daysLeft(d.evidence_due_by)
                  const st = stateOf(d)
                  return (
                    <Fragment key={d.key}>
                      <tr style={ROW_BORDER} className="row-hover cursor-pointer hover:bg-white/[0.02]" onClick={() => { setOpen(open === d.key ? null : d.key); setSaveError(null); setDraft({ decision: d.decision, evidence: d.evidence || {}, note: d.note || "" }) }}>
                        <td className={TD}>{d.admin_url ? <a href={d.admin_url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="underline" style={{ color: "#64b5ff" }}>{d.order_name || "order"}</a> : d.order_name || "—"}<OrderRefundBadge store={d.store} order={d.order_name} /><div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{storeLabel(d.store)}</div></td>
                        <td className={TD}><Badge tone={/INQUIRY/i.test(d.type) ? "blue" : "red"}>{/INQUIRY/i.test(d.type) ? "Inquiry" : "Chargeback"}</Badge></td>
                        <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{d.reason ? label(d.reason) : "—"}</td>
                        <td className={`${TD} text-right tabular-nums`}>{money(d.amount, d.currency)}</td>
                        <td className={`${TD} tabular-nums`} style={{ color: left != null && left <= 3 && st === "act" ? "var(--red)" : "var(--text-muted)" }}>{d.evidence_due_by ? `${tidyDay(d.evidence_due_by)}${st === "act" && left != null ? ` · ${left}d left` : ""}` : "—"}</td>
                        <td className={TD}><Badge tone={st === "act" ? "red" : st === "won" ? "green" : st === "lost" ? "grey" : "amber"}>{st === "act" ? "Needs response" : st === "submitted" ? "Evidence sent" : label(d.status)}</Badge></td>
                        <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{d.decision === "fight" ? "Fight" : d.decision === "accept" ? "Accept" : d.decision === "refund_inquiry" ? "Refund inquiry" : "—"}</td>
                      </tr>
                      {open === d.key && (
                        <tr><td colSpan={7} className="px-3 pb-3 whitespace-normal text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                          <div className="mb-2">
                            {/INQUIRY/i.test(d.type)
                              ? "Inquiry: a full refund closes it. A partial refund can still become a full chargeback. The CS Manager decides (playbook E5)."
                              : "Chargeback: do not refund (Shopify would pay the money out twice). The CS Manager sends evidence in Shopify before the deadline: the full conversation, tracking, proof of delivery and the offers made. Tag the order dispute-open (playbook 1.5 / E5)."}
                          </div>
                          {!/INQUIRY/i.test(d.type) && <DisputeEvidence store={d.store} disputeId={d.id} record={reasonRecord(d.reason, GOOGLE_STORES.includes(d.store) ? GOOGLE_STORES : [d.store], list, stores)} />}
                          <div className="flex flex-wrap gap-2 mb-2">
                            {[{ v: "fight", l: "Fight (submit evidence)" }, { v: "accept", l: "Accept" }, ...(/INQUIRY/i.test(d.type) ? [{ v: "refund_inquiry", l: "Full refund (inquiry)" }] : [])].map((o) => (
                              <Button key={o.v} size="sm" variant={draft.decision === o.v ? "primary" : "secondary"} onClick={() => setDraft({ ...draft, decision: o.v })}>{o.l}</Button>
                            ))}
                          </div>
                          {draft.decision === "fight" && (
                            <div className="grid sm:grid-cols-2 gap-1 mb-2">
                              {EVIDENCE.map((e) => (
                                <PickLine key={e.key} className="text-[12.5px]" on={!!draft.evidence[e.key]} onChange={(v) => setDraft({ ...draft, evidence: { ...draft.evidence, [e.key]: v } })}>{e.label}</PickLine>
                              ))}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            <input value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="Note (what you sent, CommsLayer link…)" className="px-2 py-1 rounded-md text-[12.5px] flex-1 min-w-[220px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }} />
                            <Button size="sm" onClick={() => save(d)}>Save</Button>
                            {st === "act" && <Button size="sm" variant="primary" onClick={() => save(d, true)}>Evidence sent</Button>}
                            {d.submitted_at && <span className="text-[11.5px]">Sent {tidyDay(d.submitted_at)}</span>}
                            {d.submitted_at && (st === "act" || st === "submitted") && <Button size="sm" variant="ghost" onClick={() => save(d, false)}>Undo</Button>}
                            {/* one place: the order number on the row opens the order in Shopify (owner, 17 Dec 2026) */}
                          </div>
                          {saveError && <div className="mt-2"><Notice tone="error">Couldn&apos;t save this dispute: {saveError}.</Notice></div>}
                        </td></tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <More label="Where this data comes from">
        Data from Shopify Payments (every store with a Shopify app). Whop disputes are not in this list: the ones of {whop.length ? whop.map((w) => storeLabel(w.account)).join(" and ") : "the connected Whop accounts"} are counted at the top and in the Whop table; answer them in Whop. {whop.some((w) => w.account === "LUMEGLASSES") ? "" : "Lumé's Whop payments and "}PayPal disputes are not on this page. After a customer threatens a chargeback, watch for a dispute for 120 days (playbook E4).
      </More>
    </PageShell>
  )
}

// Whop's new risk engine (Dec 2026, coach Kevin: "be extra sharp on your dispute rate in Whop now"): the reserve moves
// every 6 hours with disputes, dispute alerts and fraud warnings vs sales. Straight from the Whop API.
function WhopRiskPanel() {
  const [data, setData] = useState<{ accounts?: WhopRisk[]; error?: string } | null>(null)
  const load = useCallback(() => fetch("/api/whop-risk", { cache: "no-store" }).then((r) => r.json()).then(setData).catch((e) => setData({ error: String(e) })), [])
  useEffect(() => { load() }, [load])
  useLiveReload(load)
  if (!data) return <Panel title="Whop reserve risk" className="mb-4"><Loading>Reading Whop…</Loading></Panel>
  const accts = data.accounts || []
  if (!accts.length) return data.error ? <Notice tone="warning">Whop reserve risk: {data.error}</Notice> : null
  const pct = (n: number | null) => (n == null ? "—" : `${n.toFixed(2)}%`)
  const tone = (n: number | null, red: number, amber: number) => (n == null ? "var(--text-muted)" : n >= red ? "var(--red)" : n >= amber ? "#fb923c" : "var(--green)")
  const cur = (c: string) => (c === "usd" ? "$" : c === "gbp" ? "£" : c === "eur" ? "€" : c.toUpperCase() + " ")
  return (
    <Panel className="mb-4" pad={false} title="Whop reserve risk (new risk engine)"
      sub="Since 1 Dec 2026 Whop sets the reserve automatically and re-checks it every 6 hours from chargebacks, dispute alerts and fraud warnings compared with your orders. It comes down by itself when these drop, and goes back up just as fast. Dispute alerts are auto-refunded and not in the dispute rate, but they DO count toward the reserve. Whop's guide uses under 0.7% disputes over 90 days as a clean history.">
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap table-tight">
          <thead><tr style={{ color: "var(--text-dim)" }}>
            <th className={`${TH} text-left`}>Whop account</th>
            <th className={`${TH} text-right`}>Orders 30d / 90d</th>
            <th className={`${TH} text-right`}>Chargebacks 30d / 90d</th>
            <th className={`${TH} text-right`}>Dispute rate 90d</th>
            <th className={`${TH} text-right`} title="Dispute alerts + fraud warnings, last 90 days">Alerts + fraud</th>
            <th className={`${TH} text-right`} title="Chargebacks, alerts and fraud together, as % of orders: last 30 days / last 90 days">All signals</th>
            <th className={`${TH} text-right`} title="Last 30 days">Refund rate</th>
            <th className={`${TH} text-right`} title="Open disputes">Open</th>
            <th className={`${TH} text-right`} title="What Whop holds back now">Reserve</th>
            <th className={`${TH} text-right`}>Payouts 30d</th>
          </tr></thead>
          <tbody>
            {accts.map((a) => (
              <tr key={a.account} style={ROW_BORDER} title={a.errors.length ? a.errors.join("\n") : undefined}>
                <td className={TD}>{a.account}{a.errors.length ? <span className="text-[10.5px] ml-1" style={{ color: "var(--red)" }}>({a.errors.length} not read)</span> : null}</td>
                <td className={`${TD} text-right tabular-nums`}>{a.w30.paid ?? "—"} / {a.w90.paid ?? "—"}</td>
                <td className={`${TD} text-right tabular-nums`}>{a.w30.disputes ?? "—"} / {a.w90.disputes ?? "—"}{a.w90.inquiries ? <span style={{ color: "var(--text-dim)" }} title={`${a.w90.inquiries} inquiries (90 days)`}> +{a.w90.inquiries}</span> : null}</td>
                <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: tone(a.w90.dispute_rate, 0.7, 0.5) }}>{pct(a.w90.dispute_rate)}</td>
                <td className={`${TD} text-right tabular-nums`}>{a.w90.alerts ?? "—"} + {a.w90.fraud ?? "—"}</td>
                <td className={`${TD} text-right tabular-nums`} style={{ color: tone(a.w30.signal_rate, 1, 0.7) }}>{pct(a.w30.signal_rate)} / {pct(a.w90.signal_rate)}</td>
                <td className={`${TD} text-right tabular-nums`}>{pct(a.w30.refund_rate)}</td>
                <td className={`${TD} text-right tabular-nums`} style={{ color: a.open_disputes ? "var(--red)" : undefined }}>{a.open_disputes ?? "—"}{a.needs_response ? ` (${a.needs_response} to answer)` : ""}</td>
                <td className={`${TD} text-right tabular-nums`}>{a.reserve.length ? a.reserve.map((r) => `${cur(r.currency)}${r.amount.toFixed(2)}`).join(" · ") : "none"}</td>
                <td className={`${TD} text-right tabular-nums`}>{a.payouts_30d ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <More label="What brings the reserve down" className="px-4 py-3">
        <div><b style={{ color: "var(--text)" }}>What brings the reserve down (Whop&apos;s guide):</b> 1. fewer disputes and dispute alerts: refund before a complaint becomes a dispute, answer emails fast, keep alert auto-refunds on. 2. Tracking on every order, with realistic delivery times. 3. Steady, clean sales over time. Also watched: refund rate, how fast you withdraw, sudden sales spikes, payout method changes. Asking Whop to lower it doesn&apos;t work; only the numbers do.</div>
        <div>Colours: dispute rate red at 0.7% (Whop&apos;s line), orange from 0.5%; all signals red at 1%, orange from 0.7% (dashboard&apos;s own early warning, not a Whop number).</div>
      </More>
    </Panel>
  )
}
