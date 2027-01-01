"use client"
import { storeLabel } from "@/lib/constants"
import { useState, useEffect, useCallback } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { ProductLink } from "@/components/ProductLink"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { More } from "@/components/Section"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { STORE_CURRENCY } from "@/lib/currency"
import { confirmTwice } from "@/lib/feed-confirm"
import { useLiveReload } from "@/lib/live"
import { useChangeFacts, PriorityCell, whenByRoom, PRIORITY_HELP } from "@/components/ChangePriority"
import { scoreChange, factKey, type Priority } from "@/lib/change-priority"

const CURRENCY_SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }

interface Metrics {
  roas: number
  be_roas: number | null
  units_sold: number
  ad_spend: number
  cogs_usd: number | null
  cogs_local?: number | null // COGS in store currency (same currency as the prices)
  margin_pct: number | null
}

interface LadderStepDetail {
  step: number
  price: number
  change_pct: number
  cogs_pct: number | null
  estimated_date: string
}

interface Suggestion {
  product_name: string
  store: string
  product_ids?: string[]
  current_price: number
  suggested_price: number
  change_pct: number
  rule: string
  rule_id: string
  reason: string
  priority: "high" | "normal" | "low"
  metrics: Metrics
  cooldown_until: string | null
  compare_at_now?: number | null
  compare_at_new?: number | null
  compare_at_note?: string
  target_price: number | null
  steps_info: string
  all_steps: LadderStepDetail[]
}

interface Summary {
  total: number
  increases: number
  decreases: number
  avg_change_pct: number
  high_priority: number
}

type Tone = "red" | "amber" | "blue" | "grey"

const PRIORITY_BADGE: Record<string, { tone: Tone; label: string }> = {
  high: { tone: "red", label: "High" },
  normal: { tone: "amber", label: "Normal" },
  low: { tone: "blue", label: "Low" },
}

const RULE_TONE: Record<string, Tone> = {
  before_draft: "red",
  cogs_70: "red",
  no_sales: "amber",
  under_market: "amber",
  over_market: "blue",
}

export function PricesTab() {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [notReady, setNotReady] = useState<string[]>([]) // stores without advice now: their sales or ad spend weren't all read
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [applying, setApplying] = useState<string | null>(null)
  const [applyResult, setApplyResult] = useState<Record<string, { ok: boolean; msg: string }>>({})
  const [expanded, setExpanded] = useState<string | null>(null)
  const [filterStore, setFilterStore] = useState<FilterValue>(EMPTY_FILTER)
  const [filterRule, setFilterRule] = useState<FilterValue>(EMPTY_FILTER)
  // "Show" filter (filter row): all / increases / decreases / high priority (also from the URL: ?show=up|down|high)
  const [show, setShow] = useState<"all" | "up" | "down" | "high">("all")
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "up" || v === "down" || v === "high") setShow(v)
  }, [])

  const fetchSuggestions = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    try {
      const res = await fetch("/api/price-suggestions")
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed")
      setSuggestions(data.suggestions || [])
      setSummary(data.summary || null)
      setNotReady(data.not_ready || [])
      if (silent) setError("")
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => { fetchSuggestions() }, [fetchSuggestions])
  useLiveReload((reason) => (reason === "tick" ? undefined : fetchSuggestions(true)))

  const handleApply = async (s: Suggestion) => {
    const key = `${s.product_name}::${s.store}`
    const isMultiStep = s.all_steps && s.all_steps.length > 1
    const sign = CURRENCY_SIGN[STORE_CURRENCY[s.store] || "EUR"] || ""
    // Two confirmations; Google stores also show today's 15% feed counter
    const ok = await confirmTwice(s.store, `${isMultiStep ? "Start a price ladder" : "Log a price change"} for "${s.product_name}" (${s.store}): ${sign}${s.current_price} → ${sign}${s.suggested_price}${isMultiStep ? ` (first step, target ${sign}${s.target_price})` : ""}.${s.compare_at_note ? `\n\nCompare-at: ${s.compare_at_note}` : ""}`)
    if (!ok) return
    setApplying(key)
    try {
      const res = await fetch("/api/price-suggestions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          product_name: s.product_name,
          store: s.store,
          product_id: s.product_ids?.[0], // the exact product: a renamed one keeps its 7-day wait and ladder (audit, 22 Dec 2026)
          old_price: s.current_price,
          new_price: s.suggested_price,
          change_pct: s.change_pct,
          rule: s.rule_id,
          ...(isMultiStep ? { target_price: s.target_price, all_steps: s.all_steps } : {}),
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setApplyResult(prev => ({ ...prev, [key]: { ok: false, msg: data.error || "Failed" } }))
      } else {
        setApplyResult(prev => ({ ...prev, [key]: { ok: true, msg: data.message || "Saved. Sending to Shopify will work once the tokens are set up." } }))
      }
    } catch (e) {
      setApplyResult(prev => ({ ...prev, [key]: { ok: false, msg: e instanceof Error ? e.message : String(e) } }))
    } finally {
      setApplying(null)
    }
  }

  const stores = Array.from(new Set(suggestions.map(s => s.store)))
  const rules = Array.from(new Set(suggestions.map(s => s.rule)))
  // Ranking: which price change to do first (facts: sales, spend, ROAS vs break-even, 7-day trend)
  const cf = useChangeFacts()
  const prio = new Map<Suggestion, Priority>()
  for (const s of suggestions) {
    prio.set(s, scoreChange({
      action: s.change_pct > 0 ? "raise" : "lower",
      m: cf?.facts[factKey(s.store, s.product_name)] || null,
      spend30: s.metrics.ad_spend, revenue30: s.metrics.units_sold * s.current_price, units30: s.metrics.units_sold,
      roas30: s.metrics.roas, beRoas: s.metrics.be_roas, changePct: s.change_pct,
    }))
  }
  const waiting = (s: Suggestion) => !!(s.cooldown_until && new Date(s.cooldown_until) > new Date())
  const filtered = suggestions.filter(s => {
    if (!passes(filterStore, s.store)) return false
    if (!passes(filterRule, s.rule)) return false
    if (show === "up" && !(s.change_pct > 0)) return false
    if (show === "down" && !(s.change_pct < 0)) return false
    if (show === "high" && s.priority !== "high") return false
    return true
  })

  filtered.sort((a, b) => Number(waiting(a)) - Number(waiting(b)) || (prio.get(b)?.score || 0) - (prio.get(a)?.score || 0))
  const rankOf = new Map(filtered.filter((s) => !waiting(s)).map((s, i) => [s, i + 1]))
  const whenOf = whenByRoom(filtered.filter((s) => !waiting(s)), (s) => s.store, cf?.room)
  const eur = (n: number) => `€${n.toFixed(2)}`
  // Prices are in the store's own currency (S&A/Lumé USD, C&C GBP); ad spend is always EUR
  const money = (n: number, store: string) => `${CURRENCY_SIGN[STORE_CURRENCY[store] || "EUR"] || "€"}${n.toFixed(2)}`

  const cogsColor = (pct: number) => {
    if (pct >= 28 && pct <= 32) return "var(--green)"
    if ((pct >= 25 && pct < 28) || (pct > 32 && pct <= 35)) return "var(--orange)"
    return "var(--red)"
  }

  return (
    <PageShell
      title="Price Suggestions"
      breadcrumb="Front End → Price Suggestions"
      description="Price changes the system suggests, based on ROAS, break-even, COGS% and margin. Check each one before you apply it."
      stats={[
        // Numbers only (owner, 17 Dec 2026): increases / decreases / high priority are picked with "Show" in the filter row
        { label: "Suggestions", value: summary ? String(summary.total) : "—" },
        { label: "Price increases", value: summary ? String(summary.increases) : "—" },
        { label: "Price decreases", value: summary ? String(summary.decreases) : "—" },
        { label: "High priority", value: summary ? String(summary.high_priority) : "—", color: summary && summary.high_priority > 0 ? "var(--red)" : undefined },
      ]}
    >
      {/* one place: the feed limit bar is shown once by the Product Actions page, above the tabs (owner, 17 Dec 2026) */}
      {/* Filters; Refresh for the whole list on the right of the filter row (owner, 17 Dec 2026) */}
      <FilterBar right={
        <Button size="sm" onClick={() => fetchSuggestions()} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }>
        <FilterSelect label="Store" options={stores} value={filterStore} onChange={setFilterStore} />
        <FilterSelect label="Rule" options={rules} value={filterRule} onChange={setFilterRule} />
        {/* one place: this filter used to be the stat tiles (owner, 17 Dec 2026) */}
        <PillSelect label="Show" value={show} onChange={(v) => setShow(v === "up" || v === "down" || v === "high" ? v : "all")}
          options={[
            { value: "all", label: "All suggestions", count: summary?.total },
            { value: "up", label: "Price increases", count: summary?.increases },
            { value: "down", label: "Price decreases", count: summary?.decreases },
            { value: "high", label: "High priority", count: summary?.high_priority },
          ]} />
      </FilterBar>

      {error && <Notice tone="error">Couldn&apos;t load price suggestions: {error}.</Notice>}

      {!error && notReady.length > 0 && <Notice tone="warning">No price advice now for: {notReady.map(storeLabel).join(", ")}. Not all their sales, ad spend or costs could be read.</Notice>}

      {loading && !suggestions.length && <Loading>Loading products and price suggestions…</Loading>}

      {/* Rules legend: folded (owner, 17 Dec 2026: "to many text") */}
      {!loading && suggestions.length > 0 && (
        <More label="Rules we use" className="mb-4">
          <div>Only products with 1+ sale. Checked in this order; the first rule that matches decides. After a price change, a product waits 7 days. Max +10% per step (same as Price Ladder).</div>
          <div className="flex flex-wrap gap-2 pt-1">
            <Badge tone="grey">Google stores: a product that sells under ROAS 1.9 gets a price change or duplicate, no draft unless 7 and 14 days are both red on €30+ ad spend each (Kevin)</Badge>
            <Badge tone="red">On Review (Google, €30+ ad spend in 30 days): ROAS 1.9–2.2 → +10% once</Badge>
            <Badge tone="red">COGS 70%+, Google stores (Kevin, 10 Dec): straight to 32% COGS in one change, no ladder</Badge>
            <Badge tone="amber">Under market price, Google stores (Kevin): own break-even ROAS above 1.9 → raise toward 1.9, max +10% per step. COGS under 28% is lowered to 28-32% too (owner, 18 Dec)</Badge>
            <Badge tone="amber">Under market price, Lumé (TSA USA band 1.3–1.4): break-even ROAS above 1.4 → raise toward 1.35, max +10% per step</Badge>
            <Badge tone="blue">Over market price, Lumé (TSA): break-even ROAS under 1.3, $30+ spend, ROAS 2.2 or less → lower up to 10%, never so far that ROAS would drop under 1.4</Badge>
            <Badge tone="grey">Break-even ROAS = price ÷ (price − COGS − payment fees)</Badge>
          </div>
        </More>
      )}

      {/* Suggestions table */}
      {!loading && filtered.length > 0 && (
        <Panel pad={false}>
          <div className="overflow-x-auto">
          <table id="suggestions-table" className="w-full text-[12.5px] table-tight">
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`} title={PRIORITY_HELP}>Do first</th>
                <th className={`${TH} text-left`}>Product</th>
                <th className={`${TH} text-left`}>Rule</th>
                <th className={`${TH} text-right`}>Price now</th>
                <th className={`${TH} text-right`}>New price</th>
                <th className={`${TH} text-right`}>Change</th>
                <th className={`${TH} text-right`}>
                  <div>COGS%</div>
                  <div className="text-[9.5px] font-normal normal-case">now</div>
                </th>
                <th className={`${TH} text-right`}>
                  <div>COGS%</div>
                  <div className="text-[9.5px] font-normal normal-case">after</div>
                </th>
                <th className={`${TH} text-right`}>ROAS</th>
                <th className={`${TH} text-center`}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((s, i) => {
                const key = `${s.product_name}::${s.store}`
                const isExpanded = expanded === key
                const result = applyResult[key]
                const isOnCooldown = s.cooldown_until && new Date(s.cooldown_until) > new Date()
                const pb = PRIORITY_BADGE[s.priority]
                const ruleTone = RULE_TONE[s.rule_id] || "grey"

                return (
                  <tr
                    key={i}
                    className="row-hover cursor-pointer"
                    style={ROW_BORDER}
                    onClick={() => setExpanded(isExpanded ? null : key)}
                  >
                    <td className={`${TD} align-top`}>
                      {rankOf.get(s) && prio.get(s) ? <PriorityCell rank={rankOf.get(s)!} p={prio.get(s)!} when={whenOf.get(s)} /> : <span className="text-[11px]" style={{ color: "var(--text-dim)" }}>waiting</span>}
                    </td>
                    <td className={TD}>
                      <div className="flex items-center gap-2">
                        {s.priority === "high" && <Badge tone={pb.tone}>{pb.label}</Badge>}
                        <ProductLink store={s.store} name={s.product_name} maxWidth={260} />
                      </div>
                      <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{storeLabel(s.store)}</div>
                      {isExpanded && (
                        <div className="mt-2 p-2 rounded-lg text-[11.5px] leading-relaxed" style={{ background: "rgba(255,255,255,0.02)", color: "var(--text-muted)" }}>
                          <div className="mb-1">{s.reason}</div>
                          {s.compare_at_note && <div className="mb-1"><b>Compare-at:</b> {s.compare_at_note}</div>}
                          <div className="flex flex-wrap gap-4 mt-1 text-[10.5px]" style={{ color: "var(--text-dim)" }}>
                            <span>Sold: {s.metrics.units_sold}</span>
                            <span>Spend: {eur(s.metrics.ad_spend)}</span>
                            {s.metrics.be_roas && <span>BE ROAS: {s.metrics.be_roas.toFixed(2)}x</span>}
                            {s.metrics.margin_pct !== null && <span>Margin: {s.metrics.margin_pct}%</span>}
                            {s.metrics.cogs_usd !== null && <span>COGS: ${s.metrics.cogs_usd.toFixed(2)} USD</span>}
                            {s.target_price !== null && <span style={{ color: "var(--orange)" }}>Target: {money(s.target_price, s.store)}</span>}
                          </div>
                          {/* Price Ladder Steps */}
                          {s.all_steps && s.all_steps.length > 1 && (
                            <div className="mt-3 pt-2" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                              <div className="text-[11.5px] font-medium mb-2" style={{ color: "var(--text)" }}>
                                Price Ladder: {s.all_steps.length} steps to {money(s.target_price!, s.store)}
                              </div>
                              <div className="flex flex-col gap-0">
                                {/* Start: current price */}
                                <div className="flex items-center gap-2 text-[10.5px] py-0.5">
                                  <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: "var(--text-dim)", border: "2px solid var(--text-muted)" }} />
                                  <span className="tabular-nums" style={{ color: "var(--text-muted)", minWidth: 48 }}>Now</span>
                                  <span className="tabular-nums font-medium" style={{ color: "var(--text)" }}>{money(s.current_price, s.store)}</span>
                                </div>
                                {s.all_steps.map((step, si) => (
                                  <div key={si} className="flex items-center gap-2 text-[10.5px] py-0.5">
                                    <span className="w-3 h-3 rounded-full flex-shrink-0" style={{
                                      background: si === s.all_steps.length - 1 ? "var(--green)" : "var(--orange)",
                                      border: si === s.all_steps.length - 1 ? "2px solid var(--green)" : "2px solid var(--orange)",
                                    }} />
                                    <span className="tabular-nums" style={{ color: "var(--text-dim)", minWidth: 48 }}>
                                      {new Date(step.estimated_date).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
                                    </span>
                                    <span className="tabular-nums font-medium" style={{ color: "var(--text)" }}>{money(step.price, s.store)}</span>
                                    <span style={{ color: "var(--green)" }}>+{step.change_pct}%</span>
                                    {step.cogs_pct !== null && (
                                      <span style={{ color: cogsColor(step.cogs_pct) }}>COGS {step.cogs_pct}%</span>
                                    )}
                                    {si === s.all_steps.length - 1 && <Badge tone="green">Target</Badge>}
                                  </div>
                                ))}
                              </div>
                              <div className="mt-1.5 text-[9.5px]" style={{ color: "var(--text-dim)" }}>
                                Each step waits 7 days, then moves to the next. Max +10% per step.
                              </div>
                            </div>
                          )}
                          {result && (
                            <div className="mt-2 text-[11.5px]" style={{ color: result.ok ? "var(--green)" : "var(--red)" }}>
                              {result.msg}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className={TD}>
                      {ruleTone === "red" ? <Badge tone="red">{s.rule}</Badge> : <span className="text-[12px] whitespace-nowrap" style={{ color: "var(--text-muted)" }}>{s.rule}</span>}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{money(s.current_price, s.store)}</td>
                    <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: "var(--text)" }}
                      title={[s.compare_at_note, s.steps_info].filter(Boolean).join("\n") || undefined}>
                      {money(s.suggested_price, s.store)}
                      {/* Only a "was" price that has to go stays in view; steps and compare-at are in the hover and the opened row */}
                      {s.compare_at_note && s.compare_at_now && !s.compare_at_new && (
                        <div className="text-[10px] font-normal" style={{ color: "var(--orange)" }}>{`clear was ${money(s.compare_at_now, s.store)}`}</div>
                      )}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: s.change_pct > 0 ? "var(--green)" : "var(--blue)" }}>
                      {s.change_pct > 0 ? "+" : ""}{s.change_pct}%
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>
                      {(s.metrics.cogs_local ?? s.metrics.cogs_usd) != null && s.current_price > 0 ? (
                        <span style={{ color: cogsColor(((s.metrics.cogs_local ?? s.metrics.cogs_usd)! / s.current_price) * 100) }}>
                          {(((s.metrics.cogs_local ?? s.metrics.cogs_usd)! / s.current_price) * 100).toFixed(1)}%
                        </span>
                      ) : <span style={{ color: "var(--text-dim)" }}>—</span>}
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>
                      {(s.metrics.cogs_local ?? s.metrics.cogs_usd) != null && s.suggested_price > 0 ? (
                        <span style={{ color: cogsColor(((s.metrics.cogs_local ?? s.metrics.cogs_usd)! / s.suggested_price) * 100) }}>
                          {(((s.metrics.cogs_local ?? s.metrics.cogs_usd)! / s.suggested_price) * 100).toFixed(1)}%
                        </span>
                      ) : <span style={{ color: "var(--text-dim)" }}>—</span>}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{s.metrics.roas.toFixed(2)}x</td>
                    <td className={`${TD} text-center`} onClick={e => e.stopPropagation()}>
                      {isOnCooldown ? (
                        <Badge tone="grey">Waiting 7 days</Badge>
                      ) : result?.ok ? (
                        <Badge tone="green">Done</Badge>
                      ) : (
                        <Button size="sm" onClick={() => handleApply(s)} disabled={applying === key}>
                          {applying === key ? "Saving…" : (s.all_steps && s.all_steps.length > 1 ? "Start ladder (log only)" : "Log change")}
                        </Button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
        </Panel>
      )}

      {!loading && suggestions.length === 0 && !error && (
        <EmptyState title="No price suggestions">All prices look fine. Or no product has a sale yet.</EmptyState>
      )}
    </PageShell>
  )
}
