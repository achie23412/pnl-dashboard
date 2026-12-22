"use client"
// Finance → Real Results: the Ascend "Real Result Sheet" in the dashboard. One month at a time:
// income per store, every real bill sorted into its department, the result, the split vs the
// target model, ROAS and the goals loop (last month's goals → did we fix it → next month's goals).
import { PickBox } from "@/components/motion"
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { STOPPED_STORES } from "@/lib/constants"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { Panel, Notice, Loading, Button, Badge, TH, TD, ROW_BORDER } from "@/components/ui"
import { More } from "@/components/Section"
import { isUserEditing, useLiveReload } from "@/lib/live"
import { clearDraft, readDraft, saveDraft, savedAfter } from "@/lib/month-draft"
import {
  DEPARTMENTS, DEPT_LABEL, AUTO_LABEL, STORE_LABEL, INCOME_STORES, compute, sortBill, lineAmount, parseAmounts, amountsText, scopedDash, notForScope, offForScope, emptyMonth, november2026, newId,
  type MonthData, type AutoNumbers, type CostLine, type DeptKey, type GoalLast, type GoalNext,
} from "@/lib/real-results"

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
const eur = (n: number) => `${n < 0 ? "−" : ""}€${Math.abs(n).toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const pct = (n: number | null) => (n === null ? "–" : `${n.toFixed(1)}%`)
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` }
const monthOptions = () => {
  const out: { value: string; label: string }[] = []
  const now = thisMonth()
  for (let y = 2026; y <= Number(now.slice(0, 4)); y++) for (let m = 1; m <= 12; m++) {
    const v = `${y}-${String(m).padStart(2, "0")}`
    if (v > now) break
    out.unshift({ value: v, label: `${MONTHS[m - 1]} ${y}` })
  }
  return out
}
const field = "px-3 py-1.5 rounded-lg text-[13px] outline-none w-full"
const fieldStyle: React.CSSProperties = { background: "rgba(118,118,128,0.18)", border: "1px solid rgba(255,255,255,0.08)", color: "var(--text)" }

type Api = {
  month: string
  saved: { data: MonthData; updated_at: string; updated_by: string } | null
  prev: MonthData | null
  auto: AutoNumbers | null
  autoError: string | null
  tableMissing: boolean
  error: string | null
}

export default function RealResultsPage() {
  const [month, setMonth] = useState(thisMonth())
  const [api, setApi] = useState<Api | null>(null)
  const [data, setData] = useState<MonthData | null>(null)
  const [dirty, setDirty] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [role, setRole] = useState<string | null>(null)
  const [fromSheet, setFromSheet] = useState(false)

  useEffect(() => { fetch("/api/auth/me").then((r) => r.json()).then((j) => setRole(j.role)).catch(() => {}) }, [])
  const canEdit = role === "owner"

  const now = useRef({ month, api, data, dirty })
  now.current = { month, api, data, dirty }
  // What you typed and didn't save yet stays in this browser tab, per month (lib/month-draft.ts; audit, 22 Dec 2026)
  const edited = useRef(false) // really typed: November opens as "Not saved yet" by itself
  const kept = useRef<MonthData | null>(null) // the draft as it is stored now
  const [draftNote, setDraftNote] = useState<"back" | "older" | null>(null)

  // silent = live reload: nothing is cleared, a failed read keeps what is on screen, and never over unsaved typing
  const load = useCallback(async (m: string, silent = false) => {
    const typing = () => silent && (now.current.dirty || isUserEditing())
    if (typing()) return
    if (!silent) { setApi(null); setData(null); setLoadError(null); setMsg(null); setDirty(false); setFromSheet(false); setDraftNote(null); edited.current = false }
    try {
      const j = (await fetch(`/api/real-results?month=${m}`).then((r) => r.json())) as Api & { error?: string }
      if (now.current.month !== m || typing()) return // another month was picked, or you started typing meanwhile
      // j.error = the saved month could not be read: that is not an empty month
      if (!j.month || j.error) throw new Error(j.error || "no answer")
      if (silent && j.autoError && now.current.api?.auto && !now.current.api.autoError) return
      setApi(j); setLoadError(null)
      if (j.saved) setData(j.saved.data)
      else if (m === "2026-11") { setData(november2026()); setFromSheet(true); setDirty(true) }
      else setData(emptyMonth(j.prev))
    } catch (e) {
      if (!silent && now.current.month === m) setLoadError(e instanceof Error ? e.message : String(e))
    }
  }, [])
  useEffect(() => { load(month) }, [month, load])
  // Not on the 3-minute tick: a save, a data sync, coming back to the tab or a newer answer is enough (audit, 22 Dec 2026)
  useLiveReload((reason) => (reason === "tick" ? undefined : load(month, true)))

  useEffect(() => {
    if (!edited.current || !api || !data || data === kept.current) return
    kept.current = data
    saveDraft(sessionStorage, api.month, data, new Date().toISOString())
  }, [data, api])
  useEffect(() => {
    if (!canEdit || !api || edited.current) return
    const d = readDraft<MonthData>(sessionStorage, api.month)
    if (!d) return
    edited.current = true
    kept.current = d.data
    setData(d.data); setDirty(true); setDraftNote(savedAfter(d.at, api.saved?.updated_at) ? "older" : "back")
  }, [api, canEdit])

  const change = (fn: (d: MonthData) => MonthData) => { edited.current = true; setData((d) => (d ? fn(d) : d)); setDirty(true); setMsg(null) }
  const auto = api?.auto || null
  // Store filter: left-out stores drop their income and their own costs (ads, COGS, refunds, fees);
  // shared bills are split by income share. Editing is off while filtered (amounts shown are a part).
  const [storeF, setStoreF] = useState<FilterValue>(EMPTY_FILTER)
  const scope = storeF.values.length ? INCOME_STORES.filter((st) => passes(storeF, st)) : null
  const scopeKey = scope ? scope.join("|") : ""
  const c = useMemo(() => (data ? compute(data, auto, scopeKey ? scopeKey.split("|") : null) : null), [data, auto, scopeKey])
  const locked = !canEdit || !!scope

  async function save() {
    if (!data) return
    setSaving(true); setMsg(null)
    try {
      const j = await fetch("/api/real-results", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ month, data }) }).then((r) => r.json())
      if (j.error) throw new Error(j.error)
      // Typed more while it was saving, or picked another month: that part stays "Not saved yet"
      if (now.current.month !== month) { clearDraft(sessionStorage, month); return }
      if (now.current.data === data) {
        clearDraft(sessionStorage, month)
        edited.current = false
        setDirty(false); setFromSheet(false); setDraftNote(null)
      }
      setMsg({ ok: true, text: "Saved." })
    } catch (e) {
      setMsg({ ok: false, text: `Couldn't save: ${e instanceof Error ? e.message : String(e)}` })
    } finally {
      setSaving(false)
    }
  }

  const monthLabel = monthOptions().find((o) => o.value === month)?.label || month
  const [openDept, setOpenDept] = useState<Set<DeptKey>>(new Set())
  const toggleDept = (k: DeptKey) => setOpenDept((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const offCount = data ? data.lines.filter((l) => l.off).length : 0

  return (
    <PageShell
      title="Real Results"
      breadcrumb="Finance → Real Results"
      description="Coach Kevin's Real Result Sheet: income per store minus every real bill of the month. Bills are sorted into departments automatically; ad spend, cost of goods, refunds, payment fees and the media buyer fee can come straight from the dashboard."
      stats={c ? [
        { label: "Total income", value: eur(c.totalIncome), sub: scope ? `Revenue after discounts, ${scope.length === 1 ? STORE_LABEL[scope[0]] || scope[0] : `${scope.length} stores`}` : "Revenue after discounts, all stores" },
        { label: "Total outcome", value: eur(c.totalOutcome), sub: `${scope ? "Their own costs + their share of shared bills" : "Every bill of the month"}${offCount ? ` · ${offCount} turned off` : ""}` },
        { label: "Result", value: eur(c.result), color: c.result >= 0 ? "var(--green)" : "var(--red)", sub: "Income − outcome" },
        { label: "Result %", value: pct(c.resultPct === null ? null : c.resultPct * 100), color: c.result >= 0 ? "var(--green)" : "var(--red)", sub: `Target margin ${c.margin.toFixed(1)}%` },
      ] : undefined}
      actions={canEdit ? <Button variant="primary" onClick={save} disabled={!dirty || saving || !!api?.tableMissing}>{saving ? "Saving…" : dirty ? "Save month" : "Saved"}</Button> : undefined}
    >
      <FilterBar right={dirty ? <Badge tone="amber">Not saved yet</Badge> : api?.saved ? <Badge tone="green">Saved {new Date(api.saved.updated_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</Badge> : undefined}>
        <PillSelect label="Month" value={month} onChange={setMonth} options={monthOptions()} />
        <FilterSelect
          label="Stores"
          options={(c?.allRows || []).map((r) => ({ value: r.store, label: STORE_LABEL[r.store] || r.store }))}
          value={storeF}
          onChange={setStoreF}
        />
      </FilterBar>
      {scope && c && (
        <Notice tone="info">
          Showing {scope.map((st) => STORE_LABEL[st] || st).join(", ")} only. Clear the store filter to change amounts.
          {/* Owner, 17 Dec 2026 ("to many text"): the rules for a store filter open on a click */}
          <More className="mt-1">
            Bills that are €0 for these stores (for example Meta and TikTok ads when only Google stores are picked) are hidden. Ad spend, cost of goods, refunds, payment and media buyer fees follow each store&apos;s own dashboard numbers. Every other bill counts at its full price, never split over the stores. A bill named for one store (for example &quot;Shopify hold plan (Susan &amp; Allen, Carter &amp; Collins)&quot;) is switched off when none of its stores is picked; switch it on to count it anyway.
          </More>
        </Notice>
      )}

      {loadError && <Notice tone="error">Couldn&apos;t load Real Results: {loadError}</Notice>}
      {api?.tableMissing && <Notice tone="warning">Saving is off until the table exists: run supabase/real-results.sql once in Supabase → SQL editor.</Notice>}
      {api?.autoError && <Notice tone="warning">{api.auto ? `${api.autoError}.` : `Couldn't read the dashboard numbers for this month: ${api.autoError}. Bills you type still count.`}</Notice>}
      {draftNote && (
        <Notice tone={draftNote === "older" ? "warning" : "info"}>
          <div className="flex flex-wrap items-center gap-3">
            <span>{draftNote === "older" ? "What you typed before is back, but this month was saved on another screen after that: Save month replaces it." : "What you typed for this month is back. Press Save month to keep it."}</span>
            <Button size="sm" onClick={() => { clearDraft(sessionStorage, month); load(month) }}>Throw away</Button>
          </div>
        </Notice>
      )}
      {fromSheet && <Notice tone="info">November is loaded from your Google Sheet, with every bill sorted into the right department (see the notes on the moved lines). Press Save month to keep it.</Notice>}
      {msg && <Notice tone={msg.ok ? "success" : "error"}>{msg.text}</Notice>}
      {!canEdit && role && <Notice tone="info">View only: the Owner fills in this page.</Notice>}

      {!data || !c ? (
        !loadError && <Loading>Loading {monthLabel}…</Loading>
      ) : (
        <>
          <div className="grid lg:grid-cols-2 gap-std mb-4">
            {/* INCOME */}
            <Panel title="Income" sub="Revenue after discounts per store, in EUR. Empty = the dashboard's number (Shopify)." pad={false}>
              <table className="w-full">
                <thead><tr style={{ color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left`} style={{ paddingLeft: "var(--space-card)" }}>Store</th>
                  <th className={`${TH} text-right`}>Dashboard</th>
                  <th className={`${TH} text-right`} style={{ paddingRight: "var(--space-card)" }}>Amount used</th>
                </tr></thead>
                <tbody>
                  {c.incomeRows.map((r) => (
                    <tr key={r.store} style={ROW_BORDER}>
                      <td className={TD} style={{ paddingLeft: "var(--space-card)" }}>{STORE_LABEL[r.store] || r.store}</td>
                      <td className={`${TD} text-right`} style={{ color: "var(--text-dim)" }}>{eur(r.dashboard)}</td>
                      <td className={`${TD} text-right`} style={{ paddingRight: "var(--space-card)" }}>
                        <AmountInput
                          disabled={locked}
                          value={r.own === null ? "" : amountsText([r.own])}
                          placeholder={amountsText([r.dashboard])}
                          onCommit={(v) => change((d) => ({ ...d, income: { ...d.income, [r.store]: v === null ? null : v.reduce((a, n) => a + n, 0) } }))}
                        />
                      </td>
                    </tr>
                  ))}
                  <tr style={ROW_BORDER}>
                    <td className={`${TD} font-semibold`} style={{ paddingLeft: "var(--space-card)" }}>Total income</td>
                    <td className={TD} />
                    <td className={`${TD} text-right font-semibold`} style={{ paddingRight: "var(--space-card)" }}>{eur(c.totalIncome)}</td>
                  </tr>
                </tbody>
              </table>
            </Panel>

            {/* TARGET MODEL */}
            <Panel title="Target model" sub="The split you are coaching towards. The line furthest above its target is where next month's goal goes.">
              <table className="w-full">
                <thead><tr style={{ color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left !pl-0`}>Share of income</th><th className={`${TH} text-right`}>Target</th><th className={`${TH} text-right !pr-0`}>This month</th>
                </tr></thead>
                <tbody>
                  {(["overhead", "ad", "cog"] as const).map((k) => {
                    const actual = c.actual[k]
                    const over = actual !== null && actual > data.targets[k]
                    return (
                      <tr key={k} style={ROW_BORDER}>
                        <td className={`${TD} !pl-0`}>
                          {k === "overhead" ? "Overhead (everything except ads and goods)" : k === "ad" ? "Ad spend" : "Cost of goods"}
                          {c.worst.k === k && c.worst.gap > 0 && <span className="ml-2"><Badge tone="red">Furthest off</Badge></span>}
                        </td>
                        <td className={`${TD} text-right w-[110px]`}>
                          <input
                            disabled={locked}
                            type="number"
                            className={`${field} text-right !w-[80px]`}
                            style={fieldStyle}
                            value={data.targets[k]}
                            onChange={(e) => change((d) => ({ ...d, targets: { ...d.targets, [k]: Number(e.target.value) || 0 } }))}
                          />
                        </td>
                        <td className={`${TD} text-right !pr-0`} style={{ color: over ? "var(--red)" : "var(--green)" }}>{pct(actual)}</td>
                      </tr>
                    )
                  })}
                  <tr style={ROW_BORDER}>
                    <td className={`${TD} !pl-0`}>Margin</td>
                    <td className={`${TD} text-right`}>{c.margin.toFixed(1)}%</td>
                    <td className={`${TD} text-right !pr-0`} style={{ color: (c.actual.margin ?? -1) >= c.margin ? "var(--green)" : "var(--red)" }}>{pct(c.actual.margin)}</td>
                  </tr>
                  <tr style={ROW_BORDER}>
                    <td className={`${TD} !pl-0`}>Target ROAS (1 ÷ ad share)</td>
                    <td className={`${TD} text-right`}>{c.targetRoas ? `${c.targetRoas.toFixed(2)}x` : "–"}</td>
                    <td className={`${TD} text-right !pr-0`} style={{ color: c.roas.total !== null && c.targetRoas !== null && c.roas.total >= c.targetRoas ? "var(--green)" : "var(--red)" }}>
                      {c.roas.total !== null ? `${c.roas.total.toFixed(2)}x` : "–"}
                    </td>
                  </tr>
                </tbody>
              </table>
            </Panel>
          </div>

          <div className="grid lg:grid-cols-2 gap-std mb-4">
            {/* DEPARTMENT BREAKDOWN */}
            <Panel title="Department breakdown" sub="Share of total income per department. Click a department to see its bills." pad={false}>
              <table className="w-full">
                <thead><tr style={{ color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left`} style={{ paddingLeft: "var(--space-card)" }}>Department</th>
                  <th className={`${TH} text-right`}>% of income</th>
                  <th className={`${TH} text-right`} style={{ paddingRight: "var(--space-card)" }}>Total</th>
                </tr></thead>
                <tbody>
                  {c.depts.map((d) => {
                    const bills = data.lines.filter((l) => l.dept === d.key && !notForScope(l, auto, scope, c.amt(l)))
                    const open = openDept.has(d.key)
                    return (
                      <Fragment key={d.key}>
                        <tr style={{ ...ROW_BORDER, cursor: bills.length ? "pointer" : "default" }} onClick={() => bills.length && toggleDept(d.key)}>
                          <td className={TD} style={{ paddingLeft: "var(--space-card)" }}>
                            <span className="inline-block w-4 text-[11px]" style={{ color: "var(--text-dim)" }}>{bills.length ? (open ? "▾" : "▸") : ""}</span>{d.label}
                            {bills.length > 0 && <span className="ml-1.5 text-[11.5px]" style={{ color: "var(--text-dim)" }}>({bills.length})</span>}
                          </td>
                          <td className={`${TD} text-right`} style={{ color: "var(--text-muted)" }}>{d.pct === null ? "–" : pct(d.pct * 100)}</td>
                          <td className={`${TD} text-right`} style={{ paddingRight: "var(--space-card)" }}>{d.total ? eur(d.total) : "–"}</td>
                        </tr>
                        {open && bills.map((l) => {
                          const v = c.amt(l)
                          const autoOff = offForScope(l, scope)
                          const isOff = !!l.off || autoOff
                          const forcedOn = !l.off && !!l.forceOn && !!scope
                          return (
                            <tr key={l.id} style={{ background: "rgba(255,255,255,0.02)" }}>
                              <td className={`${TD} !py-1.5 text-[12.5px]`} style={{ paddingLeft: "calc(var(--space-card) + 16px)", color: isOff ? "var(--text-dim)" : "var(--text-muted)" }}>
                                <span className="inline-flex items-center gap-2">
                                  <BillSwitch on={!isOff} disabled={!canEdit} title={autoOff ? "Off: this bill is for stores that are filtered out. Click to count it anyway" : isOff ? "Turned off: counts as €0. Click to count it again" : "Counts in the result. Click to turn it off"}
                                    onToggle={() => change((dd) => ({ ...dd, lines: dd.lines.map((x) => (x.id !== l.id ? x : autoOff ? { ...x, off: false, forceOn: true } : forcedOn ? { ...x, forceOn: false } : { ...x, off: !x.off })) }))} />
                                  <span style={{ textDecoration: isOff ? "line-through" : undefined }}>{l.label}</span>
                                  {isOff && <span className="text-[11px]">{l.off ? "off" : "off: not for the picked stores"}</span>}
                                  {forcedOn && <span className="text-[11px]" style={{ color: "var(--text-dim)" }}>switched on by hand</span>}
                                </span>
                              </td>
                              <td className={`${TD} !py-1.5 text-right text-[12.5px]`} style={{ color: "var(--text-dim)" }}>{c.totalIncome && v ? pct((v / c.totalIncome) * 100) : "–"}</td>
                              <td className={`${TD} !py-1.5 text-right text-[12.5px]`} style={{ paddingRight: "var(--space-card)", color: isOff ? "var(--text-dim)" : "var(--text-muted)", textDecoration: isOff ? "line-through" : undefined }}>
                                {isOff ? eur(lineAmount({ ...l, off: false }, auto)) : eur(v)}
                              </td>
                            </tr>
                          )
                        })}
                      </Fragment>
                    )
                  })}
                  <tr style={ROW_BORDER}>
                    <td className={`${TD} font-semibold`} style={{ paddingLeft: "var(--space-card)" }}>Total</td>
                    <td className={`${TD} text-right font-semibold`}>{c.totalIncome ? pct((c.totalOutcome / c.totalIncome) * 100) : "–"}</td>
                    <td className={`${TD} text-right font-semibold`} style={{ paddingRight: "var(--space-card)" }}>{eur(c.totalOutcome)}</td>
                  </tr>
                </tbody>
              </table>
            </Panel>

            {/* ROAS + CHECK */}
            <Panel title="ROAS and check">
              <div className="space-y-3 text-[13px]">
                <Row label="ROAS, all stores (income ÷ all ad spend)" value={c.roas.total !== null ? `${c.roas.total.toFixed(2)}x` : "–"} good={c.roas.total !== null && c.targetRoas !== null && c.roas.total >= c.targetRoas} />
                <Row label={`Google stores (income ÷ Google spend ${eur(c.roas.googleSpend)})`} value={c.roas.google !== null ? `${c.roas.google.toFixed(2)}x` : "–"} good={c.roas.google !== null && c.targetRoas !== null && c.roas.google >= c.targetRoas} />
                <Row label={`${month <= STOPPED_STORES.Blinky.slice(0, 7) ? "Lumé and Blinky" : "Lumé"} (income ÷ Meta + TikTok spend ${eur(c.roas.metaTiktokSpend)})`} value={c.roas.metaTiktok !== null ? `${c.roas.metaTiktok.toFixed(2)}x` : "–"} good={c.roas.metaTiktok !== null && c.targetRoas !== null && c.roas.metaTiktok >= c.targetRoas} />
                <div className="pt-3" style={{ borderTop: "1px solid var(--border)" }}>
                  {c.wrongPlace.length === 0 ? (
                    <div className="flex items-center gap-2"><Badge tone="green">OK</Badge><span style={{ color: "var(--text-muted)" }}>Every bill sits in its department, and departments add up to the total outcome.</span></div>
                  ) : (
                    <div>
                      <div className="flex items-center gap-2 mb-1.5"><Badge tone="amber">Check</Badge><span style={{ color: "var(--text-muted)" }}>These bills look like they belong somewhere else:</span></div>
                      {c.wrongPlace.map((l) => (
                        <div key={l.id} className="flex items-center justify-between gap-2 py-1">
                          <span>{l.label}: {DEPT_LABEL[l.dept]} → {DEPT_LABEL[sortBill(l.label)]}</span>
                          {!locked && <Button size="sm" onClick={() => change((d) => ({ ...d, lines: d.lines.map((x) => (x.id === l.id ? { ...x, dept: sortBill(x.label) } : x)) }))}>Move</Button>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </Panel>
          </div>

          {/* OUTCOME: every bill per department */}
          <AddBill disabled={locked} onAdd={(label, amounts) => change((d) => ({ ...d, lines: [...d.lines, { id: newId(), dept: sortBill(label), label, amounts }] }))} />
          <div className="grid lg:grid-cols-2 gap-std mb-4">
            {DEPARTMENTS.map((dep) => {
              const lines = data.lines.filter((l) => l.dept === dep.key && !notForScope(l, auto, scope, c.amt(l)))
              const total = c.depts.find((d) => d.key === dep.key)!.total
              return (
                <Panel key={dep.key} title={dep.label} sub={dep.hint} right={<span className="text-[15px] font-medium tabular-nums">{eur(total)}</span>} pad={false}>
                  {lines.length === 0 ? (
                    <div className="text-[13px] pb-5" style={{ padding: "0 var(--space-card) var(--space-card)", color: "var(--text-dim)" }}>{scope ? "Nothing for these stores." : "No bills yet."}</div>
                  ) : (
                    <table className="w-full">
                      <tbody>
                        {lines.map((l) => (
                          <BillRow
                            key={l.id}
                            line={l}
                            auto={auto}
                            shown={scope ? c.amt(l) : null}
                            dash={scopedDash(l, auto, scope)}
                            disabled={locked}
                            onChange={(nl) => change((d) => ({ ...d, lines: d.lines.map((x) => (x.id === l.id ? nl : x)) }))}
                            onDelete={() => change((d) => ({ ...d, lines: d.lines.filter((x) => x.id !== l.id) }))}
                          />
                        ))}
                      </tbody>
                    </table>
                  )}
                </Panel>
              )
            })}
          </div>

          {/* GOALS LOOP */}
          <GoalsLast disabled={locked} rows={data.goalsLast} onChange={(rows) => change((d) => ({ ...d, goalsLast: rows }))} />
          <GoalsNext disabled={locked} rows={data.goalsNext} worst={c.worst.gap > 0 ? c.worst.k : null} onChange={(rows) => change((d) => ({ ...d, goalsNext: rows }))} />
        </>
      )}
    </PageShell>
  )
}

function Row({ label, value, good }: { label: string; value: string; good: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span style={{ color: "var(--text-muted)" }}>{label}</span>
      <span className="text-[15px] font-medium tabular-nums" style={{ color: value === "–" ? "var(--text-dim)" : good ? "var(--green)" : "var(--red)" }}>{value}</span>
    </div>
  )
}

// Typed amounts: "139,88 + 141,36" or "1.234,56" — saved when the field loses focus
function AmountInput({ value, placeholder, onCommit, disabled }: { value: string; placeholder?: string; onCommit: (v: number[] | null) => void; disabled?: boolean }) {
  const [text, setText] = useState(value)
  const [bad, setBad] = useState(false)
  useEffect(() => { setText(value); setBad(false) }, [value])
  return (
    <input
      disabled={disabled}
      value={text}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text === value) { setBad(false); return } // nothing typed: not "Not saved yet"
        if (!text.trim()) { setBad(false); onCommit(null); return }
        const v = parseAmounts(text)
        if (!v) { setBad(true); return }
        setBad(false)
        onCommit(v)
      }}
      className={`${field} text-right tabular-nums`}
      style={{ ...fieldStyle, ...(bad ? { borderColor: "var(--red)" } : {}) }}
      title="Type one amount or several with + (for example 139,88 + 141,36)"
    />
  )
}

// The bill cards are only for filling in amounts (owner, 14 Dec 2026); a bill is switched on/off in the
// Department breakdown.
function BillRow({ line, auto, shown, dash, onChange, onDelete, disabled }: { line: CostLine; auto: AutoNumbers | null; shown?: number | null; dash: number | null; onChange: (l: CostLine) => void; onDelete: () => void; disabled?: boolean }) {
  const amount = shown ?? lineAmount(line, auto)
  return (
    <tr style={ROW_BORDER}>
      <td className={`${TD} align-top`} style={{ paddingLeft: "var(--space-card)" }}>
        <div>{line.label}</div>
        {line.note && <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>{line.note}</div>}
        {line.auto && (
          <label className="flex items-center gap-1.5 mt-1 text-[11.5px] cursor-pointer whitespace-nowrap" style={{ color: "var(--text-muted)" }} title={`From ${AUTO_LABEL[line.auto]}`}>
            <PickBox disabled={disabled} on={!!line.useAuto} onChange={(v) => onChange({ ...line, useAuto: v })} label="Use the dashboard number" />
            Use dashboard: {dash !== null ? `€${dash.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "–"}
          </label>
        )}
      </td>
      <td className={`${TD} align-top w-[44%]`}>
        {line.useAuto || shown != null ? (
          <div className="text-right tabular-nums py-1.5">{`€${amount.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}</div>
        ) : (
          <AmountInput disabled={disabled} value={line.amounts.length ? amountsText(line.amounts) : ""} placeholder="0,00" onCommit={(v) => onChange({ ...line, amounts: v || [] })} />
        )}
      </td>
      <td className={`${TD} align-top w-[1%] whitespace-nowrap`} style={{ paddingRight: "var(--space-card)" }}>
        {!disabled && (
          <div className="flex items-center gap-1 py-0.5">
            <PillSelect
              value={line.dept}
              onChange={(v) => onChange({ ...line, dept: v as DeptKey })}
              options={DEPARTMENTS.map((d) => ({ value: d.key, label: d.label }))}
              align="right"
              title="Move to another department"
            />
            <button onClick={onDelete} className="px-2 py-1 rounded-md text-[12px] hover:bg-white/10" style={{ color: "var(--text-dim)" }} title="Delete this bill">✕</button>
          </div>
        )}
      </td>
    </tr>
  )
}

function BillSwitch({ on, onToggle, disabled, title }: { on: boolean; onToggle: () => void; disabled?: boolean; title: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} title={title}
      onClick={(e) => { e.stopPropagation(); onToggle() }}
      className="relative shrink-0 w-[30px] h-[18px] rounded-full transition-colors disabled:cursor-default"
      style={{ background: on ? "var(--green)" : "rgba(118,118,128,0.32)" }}>
      <span className="absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white transition-all" style={{ left: on ? 14 : 2 }} />
    </button>
  )
}

function AddBill({ onAdd, disabled }: { onAdd: (label: string, amounts: number[]) => void; disabled?: boolean }) {
  const [label, setLabel] = useState("")
  const [amount, setAmount] = useState("")
  const [bad, setBad] = useState(false)
  if (disabled) return null
  const dept = label.trim() ? sortBill(label) : null
  const add = () => {
    const v = amount.trim() ? parseAmounts(amount) : []
    if (!label.trim() || v === null) { setBad(true); return }
    onAdd(label.trim(), v)
    setLabel(""); setAmount(""); setBad(false)
  }
  return (
    <Panel title="Add a bill" sub="Type the name and amount. It goes into the right department by itself; you can still move it." className="mb-4">
      <div className="flex flex-wrap items-center gap-2">
        <input value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Bill name, e.g. Shopify, Meta ad spend, Salary" className={`${field} !w-auto flex-1 min-w-[220px]`} style={fieldStyle} />
        <input value={amount} onChange={(e) => setAmount(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Amount, e.g. 18,50 + 190,56" className={`${field} !w-[220px] text-right`} style={{ ...fieldStyle, ...(bad ? { borderColor: "var(--red)" } : {}) }} />
        <Button variant="primary" onClick={add}>Add</Button>
      </div>
      {dept && <div className="text-[12px] mt-2" style={{ color: "var(--text-muted)" }}>Goes to: <span style={{ color: "var(--text)" }}>{DEPT_LABEL[dept]}</span></div>}
    </Panel>
  )
}

function GoalsLast({ rows, onChange, disabled }: { rows: GoalLast[]; onChange: (r: GoalLast[]) => void; disabled?: boolean }) {
  const set = (i: number, k: keyof GoalLast, v: string) => onChange(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)))
  return (
    <Panel title="Last month's goals: did we fix it?" sub="Filled in from last month's “Goals for next month”." pad={false} className="mb-4"
      right={!disabled ? <Button size="sm" onClick={() => onChange([...rows, { area: "", goal: "", actual: "", fixed: "", note: "", next: "" }])}>Add goal</Button> : undefined}>
      {rows.length === 0 ? (
        <div className="text-[13px]" style={{ padding: "0 var(--space-card) var(--space-card)", color: "var(--text-dim)" }}>No goals were set last month.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px]">
            <thead><tr style={{ color: "var(--text-dim)" }}>
              {["Area", "Goal was", "Actual this month", "Fixed?", "Coach note", "Next step"].map((h, i) => <th key={h} className={`${TH} text-left`} style={i === 0 ? { paddingLeft: "var(--space-card)" } : undefined}>{h}</th>)}
              <th className={TH} />
            </tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} style={ROW_BORDER}>
                  {(["area", "goal", "actual"] as const).map((k, j) => (
                    <td key={k} className={TD} style={j === 0 ? { paddingLeft: "var(--space-card)" } : undefined}><input disabled={disabled} value={r[k]} onChange={(e) => set(i, k, e.target.value)} className={field} style={fieldStyle} /></td>
                  ))}
                  <td className={TD}>
                    <PillSelect disabled={disabled} value={r.fixed} onChange={(v) => set(i, "fixed", v)} options={[{ value: "", label: "–" }, { value: "yes", label: "Yes" }, { value: "partly", label: "Partly" }, { value: "no", label: "No" }]} />
                  </td>
                  {(["note", "next"] as const).map((k) => (
                    <td key={k} className={TD}><input disabled={disabled} value={r[k]} onChange={(e) => set(i, k, e.target.value)} className={field} style={fieldStyle} /></td>
                  ))}
                  <td className={TD} style={{ paddingRight: "var(--space-card)" }}>{!disabled && <button onClick={() => onChange(rows.filter((_, j) => j !== i))} className="px-2 py-1 rounded-md text-[12px] hover:bg-white/10" style={{ color: "var(--text-dim)" }}>✕</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

function GoalsNext({ rows, onChange, disabled, worst }: { rows: GoalNext[]; onChange: (r: GoalNext[]) => void; disabled?: boolean; worst: "overhead" | "ad" | "cog" | null }) {
  const set = (i: number, k: keyof GoalNext, v: string) => onChange(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)))
  const hint = worst === "overhead" ? "Overhead" : worst === "ad" ? "Ad spend" : worst === "cog" ? "Cost of goods" : null
  return (
    <Panel title="Goals for next month" sub={`These move to next month's “Last month's goals” by themselves.${hint ? ` Start with ${hint}: it is furthest above its target.` : ""}`} pad={false} className="mb-4"
      right={!disabled ? <Button size="sm" onClick={() => onChange([...rows, { area: hint || "", now: "", goal: "", owner: "", change: "", tool: "" }])}>Add goal</Button> : undefined}>
      {rows.length === 0 ? (
        <div className="text-[13px]" style={{ padding: "0 var(--space-card) var(--space-card)", color: "var(--text-dim)" }}>No goals yet. Add one for the line that is furthest off.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px]">
            <thead><tr style={{ color: "var(--text-dim)" }}>
              {["Area", "This month", "Goal next month", "Owner", "What to change", "Tool / SOP"].map((h, i) => <th key={h} className={`${TH} text-left`} style={i === 0 ? { paddingLeft: "var(--space-card)" } : undefined}>{h}</th>)}
              <th className={TH} />
            </tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} style={ROW_BORDER}>
                  {(["area", "now", "goal", "owner", "change", "tool"] as const).map((k, j) => (
                    <td key={k} className={TD} style={j === 0 ? { paddingLeft: "var(--space-card)" } : undefined}><input disabled={disabled} value={r[k]} onChange={(e) => set(i, k, e.target.value)} className={field} style={fieldStyle} /></td>
                  ))}
                  <td className={TD} style={{ paddingRight: "var(--space-card)" }}>{!disabled && <button onClick={() => onChange(rows.filter((_, j) => j !== i))} className="px-2 py-1 rounded-md text-[12px] hover:bg-white/10" style={{ color: "var(--text-dim)" }}>✕</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}
