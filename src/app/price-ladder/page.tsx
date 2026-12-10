"use client"
import { useState, useEffect, useCallback } from "react"
import { PageShell } from "@/components/PageShell"
import { useLiveReload } from "@/lib/live"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { STORE_CURRENCY } from "@/lib/currency"
import { confirmTwice } from "@/lib/feed-confirm"
import { FeedLimitBar } from "@/components/FeedLimitBar"
import { generateSteps } from "@/lib/price-ladder-steps"

const CURRENCY_SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }

interface Ladder {
  id: number
  store: string
  product_name: string
  start_price: number
  target_price: number
  steps: number[]
  current_step: number
  current_price: number
  next_price: number | null
  compare_at_now?: number | null
  compare_at_note?: string
  is_last: boolean
  total_steps: number
  max_drop_pct: number
  status: string
  created_at: string
  cogs_usd: number | null
  cogs_pct_current: number | null
  cogs_pct_next: number | null
  current_orders_day: number | null
  last_step_orders_day: number | null
  last_step_date: string | null
  orders_drop_pct: number | null
  days_on_step: number
  cogs_estimated: boolean
  can_advance: boolean
  advance_reason: string
}

interface Summary {
  total: number
  active: number
  ready: number
  completed: number
}

interface CatalogProduct {
  product_name: string
  store: string
  sales_revenue: number
  units_sold: number
  retail_price: string
}

export default function PriceLadderPage() {
  const [ladders, setLadders] = useState<Ladder[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [setupNeeded, setSetupNeeded] = useState(false)
  const [filterStore, setFilterStore] = useState<FilterValue>(EMPTY_FILTER)
  const [filterStatus, setFilterStatus] = useState<FilterValue>(EMPTY_FILTER)
  // tile filter: only ladders ready for the next step
  const [onlyReady, setOnlyReady] = useState(false)

  // deep link: ?show=active, ?show=ready or ?show=completed
  useEffect(() => {
    const show = new URLSearchParams(window.location.search).get("show")
    if (show === "active" || show === "completed") setFilterStatus({ mode: "include", values: [show] })
    if (show === "ready") setOnlyReady(true)
  }, [])
  const [acting, setActing] = useState<number | null>(null)
  const [expanded, setExpanded] = useState<number | null>(null)

  // New ladder form
  const [showForm, setShowForm] = useState(false)
  const [catalog, setCatalog] = useState<CatalogProduct[]>([])
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [formStore, setFormStore] = useState("")
  const [formProduct, setFormProduct] = useState("")
  const [formTarget, setFormTarget] = useState("")
  const [formError, setFormError] = useState("")
  const [creating, setCreating] = useState(false)

  const fetchLadders = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    try {
      const res = await fetch("/api/price-ladder")
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed")
      setLadders(data.ladders || [])
      setSummary(data.summary || null)
      if (data.setup_needed) setSetupNeeded(true)
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => { fetchLadders() }, [fetchLadders])
  useLiveReload(() => fetchLadders(true))

  const fetchCatalog = useCallback(async () => {
    setCatalogLoading(true)
    try {
      const res = await fetch("/api/product-catalog?store=all")
      const data = await res.json()
      if (res.ok) setCatalog(data.products || [])
    } catch { /* ignore */ }
    setCatalogLoading(false)
  }, [])

  const handleShowForm = () => {
    if (!showForm && catalog.length === 0) fetchCatalog()
    setShowForm(!showForm)
    setFormError("")
  }

  const handleCreate = async () => {
    if (!formStore || !formProduct || !formTarget) {
      setFormError("Please fill in all fields")
      return
    }
    const target = parseFloat(formTarget)
    if (!target || target <= 0) {
      setFormError("Target price is not a valid number")
      return
    }
    // Two confirmations; Google stores also show today's 15% feed counter
    const sign = CURRENCY_SIGN[STORE_CURRENCY[formStore] || "EUR"] || ""
    if (!(await confirmTwice(formStore, `Start a price ladder for "${formProduct}" (${formStore}) to ${sign}${target}.`))) return
    setCreating(true)
    setFormError("")
    try {
      const res = await fetch("/api/price-ladder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product_name: formProduct, store: formStore, target_price: target }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed")
      setShowForm(false)
      setFormStore("")
      setFormProduct("")
      setFormTarget("")
      fetchLadders()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e))
    } finally {
      setCreating(false)
    }
  }

  const handleAction = async (ladderId: number, action: string) => {
    const l = ladders.find((x) => x.id === ladderId)
    // Moving to the next price: two confirmations; Google stores also show today's 15% feed counter
    if (action === "advance" && l) {
      const sign = CURRENCY_SIGN[STORE_CURRENCY[l.store] || "EUR"] || ""
      if (!(await confirmTwice(l.store, `Move "${l.product_name}" (${l.store}) to the next price: ${sign}${l.current_price} → ${sign}${l.next_price ?? "?"}. This changes the price in Shopify now.${l.compare_at_note ? `\n\nCompare-at: ${l.compare_at_note}` : ""}`))) return
    }
    setActing(ladderId)
    try {
      if (action === "advance" && l) {
        // Same as Approve and apply on Product Actions: changes every variant in Shopify (compare-at kept while
        // higher, cleared if not), counts toward the feed limit, then moves the ladder one step
        const res = await fetch("/api/product-actions/apply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: [{ id: `ladder|${l.store}|${l.id}`, store: l.store, product: l.product_name, product_ids: [], kind: "ladder", ladder_id: l.id, old_price: l.current_price, new_price: l.next_price }] }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || "Failed")
        const r = (data.results || [])[0]
        if (!r?.ok) throw new Error(r?.msg || "Failed")
      } else {
        const res = await fetch("/api/price-ladder", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ladder_id: ladderId, action }),
        })
        if (!res.ok) {
          const data = await res.json()
          throw new Error(data.error || "Failed")
        }
      }
      fetchLadders()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setActing(null)
    }
  }

  const stores = Array.from(new Set(ladders.map((l) => l.store)))
  const statuses = Array.from(new Set(ladders.map((l) => l.status)))
  // same rule as the "Ready for next step" count from the API
  const isReady = (l: Ladder) => l.can_advance && !l.is_last
  const filtered = ladders.filter((l) => {
    if (!passes(filterStore, l.store)) return false
    if (!passes(filterStatus, l.status)) return false
    if (onlyReady && !isReady(l)) return false
    return true
  })

  const jump = () => setTimeout(() => document.getElementById("ladders-table")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const hint = (on: boolean) => (on ? "Showing only these · click again for all" : "Click to see only these")
  const statusOn = (v: string) => filterStatus.mode === "include" && filterStatus.values.length === 1 && filterStatus.values[0] === v
  const statusTile = (v: string) => ({
    sub: hint(statusOn(v)),
    active: statusOn(v),
    onClick: () => { if (statusOn(v)) setFilterStatus(EMPTY_FILTER); else { setOnlyReady(false); setFilterStatus({ mode: "include", values: [v] }); jump() } },
  })

  const money = (n: number, store: string) =>
    `${CURRENCY_SIGN[STORE_CURRENCY[store] || "EUR"] || "€"}${n.toFixed(2)}`

  const cogsColor = (pct: number) => {
    if (pct >= 25 && pct <= 32) return "var(--green)"
    if ((pct >= 20 && pct < 25) || (pct > 32 && pct <= 38)) return "var(--orange)"
    return "var(--red)"
  }

  const statusTone = (s: string): "green" | "amber" | "grey" | "red" | "blue" => {
    if (s === "active") return "green"
    if (s === "paused") return "amber"
    if (s === "completed") return "blue"
    return "grey"
  }

  // Product list for the form, filtered by selected store
  const formProducts = formStore
    ? Array.from(new Set(catalog.filter((p) => p.store === formStore).map((p) => p.product_name))).sort()
    : []

  const currentFormPrice = (() => {
    if (!formStore || !formProduct) return null
    const p = catalog.find((c) => c.product_name === formProduct && c.store === formStore)
    if (!p) return null
    return p.sales_revenue > 0 && p.units_sold > 0
      ? Math.round((p.sales_revenue / p.units_sold) * 100) / 100
      : parseFloat(p.retail_price) || null
  })()

  return (
    <PageShell
      title="Price Ladder"
      breadcrumb="Front End → Price Ladder"
      description="Raise a price in small steps, not one big jump. After 7 full days on a price the orders are checked each morning (coach Kevin: wait, not too fast). Orders held (drop under 15%, or up) → the next step goes to Shopify by itself in the 07:45 run, first in the day and within the 15% feed target. Bigger drop → it stays. Pause a ladder to stop it."
      stats={[
        { label: "Active ladders", value: summary ? String(summary.active) : "—", ...statusTile("active") },
        {
          label: "Ready for next step", value: summary ? String(summary.ready) : "—", color: summary && summary.ready > 0 ? "var(--green)" : undefined,
          sub: hint(onlyReady), active: onlyReady,
          onClick: () => { if (onlyReady) setOnlyReady(false); else { setFilterStatus(EMPTY_FILTER); setOnlyReady(true); jump() } },
        },
        { label: "Completed", value: summary ? String(summary.completed) : "—", ...statusTile("completed") },
      ]}
      actions={
        <div className="flex gap-2">
          <Button onClick={handleShowForm}>{showForm ? "Cancel" : "New ladder"}</Button>
          <Button onClick={() => fetchLadders()} disabled={loading}>{loading ? "Loading…" : "Refresh"}</Button>
        </div>
      }
    >
      <FeedLimitBar />
      {setupNeeded && (
        <Notice tone="warning">
          The price_ladders table is missing in the database. Ask the developer to set it up in Supabase. The SQL is in the API route file.
        </Notice>
      )}

      {error && <Notice tone="error">{error}</Notice>}

      {/* New Ladder form */}
      {showForm && (
        <Panel title="New price ladder" sub="1. Pick a store and product. 2. Type the target price. The steps are made for you, with .95 endings.">
          <div className="flex flex-wrap gap-3 items-end">
            <div>
              <label className="block text-[10.5px] uppercase tracking-wider mb-1" style={{ color: "var(--text-dim)" }}>Store</label>
              <select
                value={formStore}
                onChange={(e) => { setFormStore(e.target.value); setFormProduct("") }}
                className="rounded-lg px-2 py-1.5 text-[12.5px] outline-none"
                style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)", minWidth: 160 }}
              >
                <option value="">Select store…</option>
                {Array.from(new Set(catalog.map((p) => p.store))).sort().map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10.5px] uppercase tracking-wider mb-1" style={{ color: "var(--text-dim)" }}>Product</label>
              <select
                value={formProduct}
                onChange={(e) => setFormProduct(e.target.value)}
                disabled={!formStore}
                className="rounded-lg px-2 py-1.5 text-[12.5px] outline-none"
                style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)", minWidth: 240, maxWidth: 320 }}
              >
                <option value="">{catalogLoading ? "Loading…" : "Select product…"}</option>
                {formProducts.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </div>
            {currentFormPrice !== null && (
              <div>
                <label className="block text-[10.5px] uppercase tracking-wider mb-1" style={{ color: "var(--text-dim)" }}>Current price</label>
                <div className="text-[12.5px] py-1.5" style={{ color: "var(--text-muted)" }}>
                  {money(currentFormPrice, formStore)}
                </div>
              </div>
            )}
            <div>
              <label className="block text-[10.5px] uppercase tracking-wider mb-1" style={{ color: "var(--text-dim)" }}>Target price</label>
              <input
                type="number"
                step="0.01"
                value={formTarget}
                onChange={(e) => setFormTarget(e.target.value)}
                placeholder="89.95"
                className="rounded-lg px-2 py-1.5 text-[12.5px] outline-none w-24"
                style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }}
              />
            </div>
            <Button variant="primary" onClick={handleCreate} disabled={creating}>
              {creating ? "Creating…" : "Create ladder"}
            </Button>
          </div>
          {formError && <div className="mt-2 text-[11.5px]" style={{ color: "var(--red, #ff453a)" }}>{formError}</div>}
          {currentFormPrice !== null && formTarget && parseFloat(formTarget) > currentFormPrice && (
            <div className="mt-2 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
              {(() => {
                // Same generator as the API, so the preview shows the exact steps the ladder gets
                const preview = generateSteps(currentFormPrice, parseFloat(formTarget))
                return <>Preview: {preview.length} steps: {preview.map((x) => money(x, formStore)).join(" → ")}</>
              })()}
            </div>
          )}
        </Panel>
      )}

      <div id="ladders-table" />
      <FilterBar>
        <FilterSelect label="Store" options={stores} value={filterStore} onChange={setFilterStore} />
        <FilterSelect label="Status" options={statuses} value={filterStatus} onChange={setFilterStatus} />
      </FilterBar>

      {loading && !ladders.length && <Loading>Loading price ladders…</Loading>}

      {/* How it works */}
      {!loading && ladders.length > 0 && (
        <Panel className="mb-4" title="How it works" sub="Steps go to Shopify by themselves, but only after 7 days on a price and only if orders held. Pause or Cancel a ladder to stop it.">
          <div className="flex flex-wrap gap-2 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
            <Badge tone="green">1. Create a ladder: start price → target price</Badge>
            <Badge tone="blue">2. Steps are made for you (.95 endings, at most 6 prices from start to target, in the store&apos;s own currency)</Badge>
            <Badge tone="amber">3. After 7 full days on a price, each morning at 07:45: orders per day on this step vs the step before. Drop under 15% (or up) = the next step goes to Shopify by itself, within the 15% target. Bigger drop = it stays on this price</Badge>
            <Badge tone="grey">4. Next step here moves it now instead (same as the morning run). Every variant gets the new price; compare-at kept while higher, cleared if not, never raised</Badge>
          </div>
        </Panel>
      )}

      {/* Ladders table */}
      {!loading && filtered.length > 0 && (
        <Panel pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left`}>Product</th>
                  <th className={`${TH} text-left`}>Store</th>
                  <th className={`${TH} text-center`}>Step</th>
                  <th className={`${TH} text-right`}>Price now</th>
                  <th className={`${TH} text-right`}>Next price</th>
                  <th className={`${TH} text-right`}>Target</th>
                  <th className={`${TH} text-right`}>
                    <div>COGS%</div>
                    <div className="text-[9.5px] font-normal normal-case">now</div>
                  </th>
                  <th className={`${TH} text-right`}>
                    <div>COGS%</div>
                    <div className="text-[9.5px] font-normal normal-case">next</div>
                  </th>
                  <th className={`${TH} text-right`}>
                    <div>Orders/day</div>
                    <div className="text-[9.5px] font-normal normal-case">this step</div>
                  </th>
                  <th className={`${TH} text-right`}>
                    <div>Orders/day</div>
                    <div className="text-[9.5px] font-normal normal-case">step before</div>
                  </th>
                  <th className={`${TH} text-right`}>Orders change</th>
                  <th className={`${TH} text-center`}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((l) => {
                  const isExpanded = expanded === l.id
                  const progress = l.total_steps > 1 ? ((l.current_step) / (l.total_steps - 1)) * 100 : 0

                  return (
                    <tr
                      key={l.id}
                      className="row-hover cursor-pointer"
                      style={ROW_BORDER}
                      onClick={() => setExpanded(isExpanded ? null : l.id)}
                    >
                      <td className={TD}>
                        <div className="flex items-center gap-2">
                          <Badge tone={statusTone(l.status)} title={l.advance_reason}>
                            {l.status === "active" ? (l.can_advance && !l.is_last ? "Ready" : l.is_last ? "Done" : "Wait") : l.status}
                          </Badge>
                          <span className="truncate max-w-[200px]" style={{ color: "var(--text)" }} title={l.product_name}>
                            {l.product_name}
                          </span>
                        </div>
                        {isExpanded && (
                          <div className="mt-2 p-2 rounded-lg text-[11.5px] leading-relaxed" style={{ background: "rgba(255,255,255,0.02)", color: "var(--text-muted)" }}>
                            <div className="mb-1.5 font-medium" style={{ color: "var(--text)" }}>Ladder steps</div>
                            <div className="flex flex-wrap gap-1 mb-2">
                              {l.steps.map((step, i) => (
                                <span
                                  key={i}
                                  className="px-2 py-0.5 rounded text-[10.5px]"
                                  style={{
                                    background: i === l.current_step ? "rgba(10,132,255,0.2)" : i < l.current_step ? "rgba(74,222,128,0.1)" : "rgba(255,255,255,0.04)",
                                    color: i === l.current_step ? "#cfe6ff" : i < l.current_step ? "#4ade80" : "var(--text-dim)",
                                    border: i === l.current_step ? "1px solid rgba(10,132,255,0.4)" : "1px solid transparent",
                                  }}
                                >
                                  {money(step, l.store)}
                                </span>
                              ))}
                            </div>
                            {/* Progress bar */}
                            <div className="h-1.5 rounded-full mb-2" style={{ background: "rgba(255,255,255,0.06)" }}>
                              <div
                                className="h-full rounded-full transition-all"
                                style={{ width: `${progress}%`, background: l.is_last ? "var(--green)" : "var(--accent)" }}
                              />
                            </div>
                            <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>
                              {l.advance_reason}
                              {l.last_step_date && (
                                <span> · Last step: {new Date(l.last_step_date).toLocaleDateString("en-GB", { day: "2-digit", month: "short" })} ({l.days_on_step} full day{l.days_on_step === 1 ? "" : "s"} ago)</span>
                              )}
                              {l.cogs_estimated && <span> · COGS% is an estimate (store average cost per order)</span>}
                              {l.max_drop_pct !== 15 && <span> · Max drop allowed: {l.max_drop_pct}%</span>}
                            </div>
                            {l.status === "active" && !l.is_last && (
                              <div className="flex gap-2 mt-2">
                                <Button size="sm" onClick={(e) => { e.stopPropagation(); handleAction(l.id, "pause") }} disabled={acting === l.id}>
                                  Pause
                                </Button>
                                <Button size="sm" variant="danger" onClick={(e) => { e.stopPropagation(); handleAction(l.id, "cancel") }} disabled={acting === l.id}>
                                  Cancel
                                </Button>
                              </div>
                            )}
                            {l.status === "paused" && (
                              <div className="flex gap-2 mt-2">
                                <Button size="sm" onClick={(e) => { e.stopPropagation(); handleAction(l.id, "resume") }} disabled={acting === l.id}>
                                  Resume
                                </Button>
                                <Button size="sm" variant="danger" onClick={(e) => { e.stopPropagation(); handleAction(l.id, "cancel") }} disabled={acting === l.id}>
                                  Cancel
                                </Button>
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{l.store}</td>
                      <td className={`${TD} text-center tabular-nums`} style={{ color: "var(--text-muted)" }}>
                        {l.current_step + 1}/{l.total_steps}
                      </td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>
                        {money(l.current_price, l.store)}
                      </td>
                      <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: l.next_price ? "var(--accent)" : "var(--text-dim)" }}>
                        {l.next_price ? money(l.next_price, l.store) : "—"}
                        {l.compare_at_note && l.status === "active" && !l.is_last && (
                          <div className="text-[9.5px] font-normal max-w-[180px] ml-auto" style={{ color: "var(--text-dim)" }} title={l.compare_at_note}>
                            {l.compare_at_now ? `was ${money(l.compare_at_now, l.store)}: ` : ""}{l.compare_at_note.split(":")[0].split(" (")[0]}
                          </div>
                        )}
                      </td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-dim)" }}>
                        {money(l.target_price, l.store)}
                      </td>
                      <td className={`${TD} text-right tabular-nums`}>
                        {l.cogs_pct_current !== null ? (
                          <span style={{ color: cogsColor(l.cogs_pct_current) }}>{l.cogs_pct_current.toFixed(1)}%</span>
                        ) : <span style={{ color: "var(--text-dim)" }}>—</span>}
                      </td>
                      <td className={`${TD} text-right tabular-nums`}>
                        {l.cogs_pct_next !== null ? (
                          <span style={{ color: cogsColor(l.cogs_pct_next) }}>{l.cogs_pct_next.toFixed(1)}%</span>
                        ) : <span style={{ color: "var(--text-dim)" }}>—</span>}
                      </td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>
                        {l.current_orders_day !== null ? l.current_orders_day.toFixed(1) : "—"}
                      </td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                        {l.last_step_orders_day !== null ? l.last_step_orders_day.toFixed(1) : "—"}
                      </td>
                      <td className={`${TD} text-right tabular-nums`}>
                        {l.orders_drop_pct !== null ? (
                          <span style={{ color: l.orders_drop_pct >= 0 ? "var(--green)" : l.orders_drop_pct > -l.max_drop_pct ? "var(--orange)" : "var(--red)" }}>
                            {l.orders_drop_pct >= 0 ? "+" : ""}{l.orders_drop_pct.toFixed(1)}%
                          </span>
                        ) : <span style={{ color: "var(--text-dim)" }}>—</span>}
                      </td>
                      <td className={`${TD} text-center`} onClick={(e) => e.stopPropagation()}>
                        {l.status === "active" && !l.is_last && l.can_advance ? (
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => handleAction(l.id, "advance")}
                            disabled={acting === l.id}
                          >
                            {acting === l.id ? "…" : "Next step"}
                          </Button>
                        ) : l.is_last ? (
                          <Badge tone="green">Target</Badge>
                        ) : l.status === "active" ? (
                          <Badge tone="amber" title={l.advance_reason}>Wait</Badge>
                        ) : (
                          <Badge tone="grey">{l.status}</Badge>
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

      {!loading && ladders.length > 0 && filtered.length === 0 && (
        <EmptyState title="No ladders match these filters">Remove the store or status filter{onlyReady ? ", or click the Ready tile again" : ""}.</EmptyState>
      )}

      {!loading && ladders.length === 0 && !error && !setupNeeded && (
        <EmptyState title="No price ladders yet">
          Click &quot;New ladder&quot; to raise a product&apos;s price in small steps.
        </EmptyState>
      )}
    </PageShell>
  )
}
