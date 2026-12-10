"use client"
import { useEffect, useMemo, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { FixBanner } from "@/components/FixBanner"
import { FeedLimitBar } from "@/components/FeedLimitBar"
import { useChangeFacts, PriorityCell, PRIORITY_HELP } from "@/components/ChangePriority"
import { scoreChange, factKey, type Priority } from "@/lib/change-priority"
import { FilterBar } from "@/components/PillSelect"
import { Badge, Button, Notice, Loading, EmptyState, SectionLabel } from "@/components/ui"
import { SHOPIFY_STORES, STORE_COLORS } from "@/lib/constants"
import { useLiveReload } from "@/lib/live"
import { buildAlerts, disapprovedAlerts, alertDoneKey, alertState, planToday, type ProductFacts, type Room, type Alert, type DisapprovedInput, type Severity, type StoreWindow, type WindowProduct } from "@/lib/product-alerts"

const SEV: Record<Severity, { label: string; color: string; tone: "red" | "amber" | "blue" }> = {
  critical: { label: "Critical", color: "var(--red)", tone: "red" },
  warning: { label: "Warning", color: "var(--orange)", tone: "amber" },
  info: { label: "Info", color: "var(--blue)", tone: "blue" },
}

const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)

async function loadWindow(from: string, to: string) {
  const res = await fetch(`/api/product-catalog?store=all&from=${from}&to=${to}`)
  const json = await res.json()
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
  return json as { products: WindowProduct[]; stores: StoreWindow[]; errors?: string[] }
}

function shopifyLink(a: Alert) {
  const cfg = SHOPIFY_STORES[a.store]
  if (!cfg || !a.product_ids[0]) return null
  return `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/products/${a.product_ids[0]}`
}

// "Done" is stored per alert (store + product + rule) and never reopens. An alert also closes by
// itself once Shopify shows the product as draft / archived (hourly feed check).
const doneKey = alertDoneKey
const doneBase = (k: string) => k.replace(/:[^:]*$/, "")
const fmtWhen = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null)

export function AlertsTab() {
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [monitored, setMonitored] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [doneKeys, setDoneKeys] = useState<Set<string>>(new Set())
  const [showDone, setShowDone] = useState(false)
  const [facts, setFacts] = useState<ProductFacts>({})
  const [room, setRoom] = useState<Record<string, Room>>({})
  const [factsError, setFactsError] = useState<string | null>(null)
  // Facts from Shopify: product status + today's room under the 10% feed rule (re-checked if > 10 min old)
  const loadFacts = () =>
    fetch("/api/feed-watch?sync=1", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => { setFacts(j.statuses || {}); setRoom(j.room || {}); setFactsError(j.error || null) })
      .catch(() => {})

  // Done marks live in the same store as the calendar to-dos (todos table).
  const loadDone = () =>
    fetch("/api/todos", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => setDoneKeys(new Set((j.doneKeys || []) as string[])))
      .catch(() => {})
  useEffect(() => {
    loadDone()
    loadFacts()
  }, [])

  const setDone = async (a: Alert, done: boolean) => {
    const key = doneKey(a)
    // Undo also clears older marks of the same alert (they had the numbers in the key)
    const keys = done ? [key] : Array.from(new Set([key, ...Array.from(doneKeys).filter((k) => doneBase(k) === doneBase(key))]))
    setDoneKeys((s) => {
      const n = new Set(s)
      for (const k of keys) done ? n.add(k) : n.delete(k)
      return n
    })
    const results = await Promise.all(keys.map((k) => fetch("/api/todos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_key: k, label: `${a.issue}: ${a.product || a.store}`, done }),
    }).catch(() => null)))
    if (results.some((res) => !res || !res.ok)) loadDone() // saving failed: show what's really saved
  }
  const [fStore, setFStoreF] = useState<FilterValue>(EMPTY_FILTER)
  const [fSev, setFSevF] = useState<FilterValue>(EMPTY_FILTER)
  const setFStore = (v: string) => setFStoreF({ mode: "include", values: [v] })
  const setFSev = (v: Severity) => setFSevF({ mode: "include", values: [v] })

  // Deep link from the calendar to-do list: /product-actions?tab=todo&store=<name>
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const st = sp.get("store") || sp.get("fix_store")
    if (st) setFStore(st)
    // Deep links: ?sev=critical|warning|info, ?done=1
    const sev = sp.get("sev")
    if (sev === "critical" || sev === "warning" || sev === "info") setFSev(sev)
    if (sp.get("done") === "1") setShowDone(true)
  }, [])

  const loadAlerts = (silent = false) => {
    // 30 / 14 / 7 days and the 7 days before that (drafting SOP windows).
    const gmc = fetch("/api/gmc-disapproved", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { products: [] })).then((j) => (j.products || []) as DisapprovedInput[]).catch(() => [] as DisapprovedInput[])
    return Promise.all([loadWindow(day(29), day(0)), loadWindow(day(13), day(0)), loadWindow(day(6), day(0)), loadWindow(day(13), day(7)), gmc])
      .then(([d30, d14, d7, prev7, dis]) => {
        setAlerts([...disapprovedAlerts(dis), ...buildAlerts({ d30: d30.products, d14: d14.products, d7: d7.products, prev7: prev7.products, stores: d30.stores })])
        setMonitored(d30.products.filter((p) => p.ad_spend != null || p.units_sold > 0).length)
        setWarnings((d30.errors || []).filter((e) => !e.includes("no Shopify token")))
        setError(null)
      })
      .catch((e: unknown) => {
        if (!silent) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }
  useEffect(() => {
    loadAlerts()
  }, [])
  useLiveReload(() => Promise.all([loadAlerts(true), loadDone(), loadFacts()]))

  const stores = useMemo(() => Array.from(new Set(alerts.map((a) => a.store))).sort(), [alerts])
  const states = new Map(alerts.map((a) => [a.id, alertState(a, doneKeys, facts)]))
  const open = alerts.filter((a) => states.get(a.id)?.state === "open")
  const done = alerts.filter((a) => states.get(a.id)?.state === "done")
  const autoDone = done.filter((a) => { const s = states.get(a.id); return s?.state === "done" && s.how === "drafted" }).length
  // Which alert to act on first: euros per month at stake + trend (facts), highest first
  const cf = useChangeFacts()
  const prio = new Map<string, Priority>()
  for (const a of open) {
    const f = (a.product_ids[0] && cf?.facts[factKey(a.store, a.product_ids[0])]) || (a.product && cf?.facts[factKey(a.store, a.product)]) || null
    const action = a.id.startsWith("gmc-disapproved") ? "fix" : /\|(r1|r4|r8)$/.test(a.id) ? "draft" : "raise"
    prio.set(a.id, scoreChange({ action, m: f, changePct: 10 }))
  }
  open.sort((a, b) => (prio.get(b.id)?.score || 0) - (prio.get(a.id)?.score || 0))
  const rankOf = new Map(open.map((a, i) => [a.id, i + 1]))
  // 10% feed rule: which drafting alerts fit in today's room, which wait until tomorrow (in rank order)
  const plan = planToday(open, room)
  const matchesFilters = (a: Alert) => passes(fStore, a.store) && passes(fSev, a.severity)
  const visible = open.filter(matchesFilters)
  const visibleDone = done.filter(matchesFilters)
  const count = (s: Severity) => open.filter((a) => a.severity === s).length
  const sevOnly = (s: Severity) => fSev.mode === "include" && fSev.values.length === 1 && fSev.values[0] === s
  const jump = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)

  return (
    <PageShell
      title="Product Alerts"
      breadcrumb="Front End → Product Alerts"
      description="Each alert shows the problem, why (the numbers) and how to fix it. First products Google (GMC) rejected, then the Ascend Drafting System rules (last 30 / 14 / 7 days)."
      stats={[
        // Click a tile → the list below shows exactly those (click again = all)
        { label: "Open alerts", value: loading ? "—" : String(open.length), sub: "Click to see all open alerts", active: !fSev.values.length && !fStore.values.length && !showDone, onClick: () => { setFSevF(EMPTY_FILTER); setFStoreF(EMPTY_FILTER); setShowDone(false); jump("alert-list") } },
        { label: "Critical (act now)", value: loading ? "—" : String(count("critical")), color: !loading && count("critical") > 0 ? "var(--red)" : undefined, sub: sevOnly("critical") ? "Showing only critical · click again for all" : "Click to see only these", active: sevOnly("critical"), onClick: () => { if (sevOnly("critical")) setFSevF(EMPTY_FILTER); else { setFSev("critical"); setShowDone(false); jump("alert-list") } } },
        { label: "Done", value: loading ? "—" : String(done.length), sub: autoDone ? `${autoDone} closed by itself (drafted in Shopify) · click to see` : "Click to see them", active: showDone, onClick: () => { const on = !showDone; setShowDone(on); if (on) jump("done-list") } },
        { label: "Products monitored", value: loading ? "—" : String(monitored), sub: "Click to open Product Performance", onClick: () => { window.location.href = "/product-actions?tab=numbers" } },
      ]}
    >
      <FixBanner onApply={(ctx) => {
        if (ctx.store) setFStore(ctx.store)
        setFSev("critical")
      }} />
      <FilterBar>
        <FilterSelect label="Store" options={stores.map((s) => ({ value: s, count: alerts.filter((a) => a.store === s).length }))} value={fStore} onChange={setFStoreF} />
        <FilterSelect
          label="Severity"
          options={(["critical", "warning", "info"] as Severity[]).map((s) => ({ value: s, label: SEV[s].label, count: count(s) }))}
          value={fSev}
          onChange={setFSevF}
        />
      </FilterBar>

      {error && <Notice tone="error">Could not load product data: {error}.</Notice>}
      {warnings.length > 0 && (
        <Notice tone="warning">Some data did not load, so some alerts may be missing: {warnings.join("; ")}</Notice>
      )}

      <div id="alert-list" />
      {factsError && <Notice tone="warning">Shopify product check: {factsError}</Notice>}
      <FeedLimitBar className="mb-3" />

      {loading ? (
        <Loading>Checking products against the drafting rules…</Loading>
      ) : visible.length === 0 ? (
        done.length ? (
          <EmptyState title="All alerts done">Nothing left to do.</EmptyState>
        ) : (
          <EmptyState title="No alerts">No product breaks a drafting rule or goes below breakeven right now.</EmptyState>
        )
      ) : (
        <div className="space-y-2">
          {visible.map((a) => {
            const sev = SEV[a.severity]
            const link = shopifyLink(a)
            return (
              <div key={a.id} className="glass rounded-2xl px-4 py-3" style={{ borderLeft: `3px solid ${sev.color}` }}>
                <div className="flex flex-wrap items-center gap-2">
                  {rankOf.get(a.id) && prio.get(a.id) && (prio.get(a.id)!.eur > 0) && <span title={PRIORITY_HELP}><PriorityCell rank={rankOf.get(a.id)!} p={prio.get(a.id)!} /></span>}
                  <Badge tone={sev.tone}>{sev.label}</Badge>
                  <span className="text-[13.5px] font-semibold" style={{ color: "var(--text)" }}>{a.issue}</span>
                  <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>· {a.rule}</span>
                  {plan.get(a.id) === "today" && <Badge tone="green">Fits today&apos;s 10%</Badge>}
                  {plan.get(a.id) === "tomorrow" && <Badge tone="amber">Wait: today&apos;s 10% is used, do it tomorrow</Badge>}
                  <span className="ml-auto">
                    <Button size="sm" onClick={() => setDone(a, true)} title="Done. It stays done. It also closes by itself once Shopify shows the product as draft.">
                      <svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}><polyline points="20 6 9 17 4 12" /></svg>
                      Mark done
                    </Button>
                  </span>
                </div>
                <div className="text-[12.5px] mt-1" style={{ color: "var(--text)" }}>
                  <span className="inline-flex items-center gap-1 mr-1.5" style={{ color: "var(--text-muted)" }}>
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[a.store] || "#666" }} />
                    {a.store}
                  </span>
                  {a.product && (link ? <a href={link} target="_blank" rel="noreferrer" className="underline">{a.product}</a> : a.product)}
                </div>
                <div className="grid md:grid-cols-[1fr_1fr] mt-2 gap-std">
                  <div>
                    <SectionLabel>Why</SectionLabel>
                    {a.why.map((w, i) => <div key={i} className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>• {w}</div>)}
                  </div>
                  <div>
                    <SectionLabel>How to fix</SectionLabel>
                    <div className="text-[11.5px]" style={{ color: "var(--text)" }}>{a.fix}</div>
                    {a.action && (
                      <a href={a.action.href} className="inline-block mt-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold" style={{ background: "rgba(255,69,58,0.15)", color: "#fecaca" }}>{a.action.label}</a>
                    )}
                  </div>
                </div>
                {a.caveat && <div className="text-[10.5px] mt-1.5" style={{ color: "var(--text-dim)" }}>Note: {a.caveat}</div>}
              </div>
            )
          })}
        </div>
      )}
      {!loading && visibleDone.length > 0 && (
        <div className="mt-4" id="done-list">
          <Button variant="ghost" size="sm" onClick={() => setShowDone((x) => !x)}>
            {showDone ? "▾" : "▸"} Done ({visibleDone.length})
          </Button>
          {showDone && (
            <div className="space-y-1.5 mt-2">
              {visibleDone.map((a) => {
                const st = states.get(a.id)
                const drafted = st?.state === "done" && st.how === "drafted" ? st : null
                return (
                  <div key={a.id} className="glass rounded-2xl px-3 py-2 flex items-center gap-2">
                    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth={3}><polyline points="20 6 9 17 4 12" /></svg>
                    <span className="text-[11.5px] line-through" style={{ color: "var(--text-dim)" }}>
                      {a.issue} · {a.store}{a.product ? ` · ${a.product}` : ""}
                    </span>
                    {drafted
                      ? <span className="ml-auto text-[11px]" style={{ color: "var(--green)" }}>{drafted.status === "archived" ? "Archived" : "Drafted"} in Shopify{drafted.since ? ` ${fmtWhen(drafted.since)}` : ""} (checked by itself)</span>
                      : <span className="ml-auto"><Button variant="ghost" size="sm" onClick={() => setDone(a, false)}>Undo</Button></span>}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
      <div className="text-[10.5px] mt-4" style={{ color: "var(--text-dim)" }}>
        An alert closes by itself once Shopify shows the product as draft or archived (checked every hour and when this page opens). A done alert stays done. Drafting alerts show if they fit in today&apos;s 10% feed-change room; changes made directly in Shopify count too.
        Product rules are for Google stores (spend per product from Google Shopping). Meta/TikTok stores get one alert per store. Not checked yet: single-variant rule, live-date rules 2–3 (need Shopify product data), sudden rise in refunds (refunds come in with the nightly update), competitor price changes.
      </div>
    </PageShell>
  )
}
