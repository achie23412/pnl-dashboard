"use client"
// Customer Service → Store Credit: a log of store credits given instead of a refund.
// Issue the credit (gift card / code) in Shopify, then log it here.
import { useCallback, useEffect, useState } from "react"
import { safeHref } from "@/lib/safe-href"
import { useLiveReload } from "@/lib/live"
import { PageShell } from "@/components/PageShell"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { SingleDatePicker } from "@/components/SingleDatePicker"
import { Panel, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { SHOPIFY_STORES } from "@/lib/constants"
import { STORE_CURRENCY } from "@/lib/currency"
import { PICK_REASONS, GOODWILL_LADDER, reasonLabel, money, type CsStoreCredit, type OrderLookup } from "@/lib/cs-log"

const STORES = Object.keys(SHOPIFY_STORES)
const inputCls = "w-full rounded-lg px-3 py-1.5 text-[12.5px] outline-none"
const inputStyle = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const today = () => new Date().toISOString().slice(0, 10)
const fmtDay = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })

function Field({ label, children, hint, hintError }: { label: string; children: React.ReactNode; hint?: string; hintError?: boolean }) {
  return (
    <div>
      <span className="block text-[11.5px] mb-1" style={{ color: "var(--text-dim)" }}>{label}</span>
      {children}
      {hint && <span className="block text-[10.5px] mt-1" style={{ color: hintError ? "var(--red)" : "var(--text-dim)" }}>{hint}</span>}
    </div>
  )
}

export default function StoreCreditPage() {
  const [rows, setRows] = useState<CsStoreCredit[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [store, setStore] = useState("")
  const [date, setDate] = useState(today())
  const [orderNo, setOrderNo] = useState("")
  const [email, setEmail] = useState("")
  const [amount, setAmount] = useState("")
  const [pct, setPct] = useState("")
  const [reason, setReason] = useState("")
  const [note, setNote] = useState("")
  const [code, setCode] = useState("")
  const [convo, setConvo] = useState("")
  const [loggedBy, setLoggedBy] = useState("")
  const [saving, setSaving] = useState(false)
  // The Shopify order: fills in the email, the order total and the currency, so the
  // credit amount follows from the percentage (still editable).
  const [order, setOrder] = useState<OrderLookup | null>(null)
  const [finding, setFinding] = useState(false)
  const [findError, setFindError] = useState<string | null>(null)
  const [amountTouched, setAmountTouched] = useState(false)
  const [saveMsg, setSaveMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null)

  const [fStore, setFStore] = useState<FilterValue>(EMPTY_FILTER)
  const [fStatus, setFStatus] = useState<FilterValue>(EMPTY_FILTER)
  // tile filter: only credits logged in the last 30 days
  const [onlyRecent, setOnlyRecent] = useState(false)

  // deep link: ?show=open, ?show=used or ?show=recent
  useEffect(() => {
    const show = new URLSearchParams(window.location.search).get("show")
    if (show === "open") setFStatus({ mode: "include", values: ["issued"] })
    if (show === "used") setFStatus({ mode: "include", values: ["used"] })
    if (show === "recent") setOnlyRecent(true)
  }, [])

  const currency = order?.currency || (store && STORE_CURRENCY[store]) || "EUR"

  const findOrder = async () => {
    setFindError(null)
    setOrder(null)
    if (!store) return setFindError("Pick the store first.")
    if (!orderNo.trim()) return setFindError("Enter the order number first.")
    setFinding(true)
    try {
      const r = await fetch(`/api/shopify-order?store=${encodeURIComponent(store)}&order=${encodeURIComponent(orderNo.trim())}`)
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      const o = j as OrderLookup
      setOrder(o)
      setOrderNo(o.order_number)
      if (o.customer_email) setEmail(o.customer_email)
    } catch (e: unknown) {
      setFindError(e instanceof Error ? e.message : String(e))
    } finally {
      setFinding(false)
    }
  }

  // Credit amount = order total × percentage, until someone types an amount themselves
  useEffect(() => {
    if (amountTouched || !order) return
    const p = parseFloat(pct)
    setAmount(p > 0 ? String(Math.round(order.total * p) / 100) : "")
  }, [order, pct, amountTouched])

  const load = useCallback((silent = false) => {
    if (!silent) setLoading(true)
    return fetch("/api/cs-log?kind=credit", { cache: "no-store" })
      .then(async (r) => {
        const j = await r.json()
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
        setRows(j.rows)
        setLoadError(null)
      })
      .catch((e: unknown) => {
        if (!silent) setLoadError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }, [])
  useLiveReload(() => load(true))

  useEffect(() => {
    load()
    try {
      setLoggedBy(localStorage.getItem("cs:name") || "")
    } catch {
      // optional
    }
  }, [load])

  const reset = () => {
    setOrder(null)
    setFindError(null)
    setAmountTouched(false)
    setOrderNo("")
    setEmail("")
    setAmount("")
    setPct("")
    setReason("")
    setNote("")
    setCode("")
    setConvo("")
    setDate(today())
  }

  const save = async () => {
    setSaveMsg(null)
    setSaving(true)
    try {
      try {
        localStorage.setItem("cs:name", loggedBy)
      } catch {
        // optional
      }
      const r = await fetch("/api/cs-log?kind=credit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ store, issue_date: date, order_number: orderNo, customer_email: email, amount, currency, percentage: pct, reason, reason_note: note, code, conversation_url: convo, logged_by: loggedBy }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      setRows((x) => [j.row, ...x])
      setSaveMsg({ tone: "success", text: `Logged ${money(Number(j.row.amount), j.row.currency)} store credit${j.row.order_number ? ` for ${j.row.order_number}` : ""}.` })
      reset()
    } catch (e: unknown) {
      setSaveMsg({ tone: "error", text: `Couldn't save the store credit: ${e instanceof Error ? e.message : String(e)}` })
    } finally {
      setSaving(false)
    }
  }

  const setStatus = async (id: number, status: CsStoreCredit["status"]) => {
    const r = await fetch(`/api/cs-log?kind=credit&id=${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) })
    const j = await r.json()
    if (r.ok) setRows((x) => x.map((y) => (y.id === id ? j.row : y)))
  }
  const remove = async (id: number) => {
    if (!window.confirm("Delete this store credit? This can't be undone.")) return
    const r = await fetch(`/api/cs-log?kind=credit&id=${id}`, { method: "DELETE" })
    if (r.ok) setRows((x) => x.filter((y) => y.id !== id))
  }

  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  const filtered = rows.filter((r) => passes(fStore, r.store) && passes(fStatus, r.status) && (!onlyRecent || r.issue_date >= since))
  const sumBy = (list: CsStoreCredit[]) =>
    Object.entries(list.reduce<Record<string, number>>((a, r) => ({ ...a, [r.currency]: (a[r.currency] || 0) + Number(r.amount) }), {}))
      .map(([c, v]) => money(v, c))
      .join(" · ") || "—"
  const open = rows.filter((r) => r.status === "issued")

  const jump = () => setTimeout(() => document.getElementById("credits-list")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const hint = (on: boolean) => (on ? "Showing only these · click again for all" : "Click to see only these")
  const statusOn = (v: string) => fStatus.mode === "include" && fStatus.values.length === 1 && fStatus.values[0] === v
  const statusTile = (v: string) => ({
    active: statusOn(v),
    onClick: () => { if (statusOn(v)) setFStatus(EMPTY_FILTER); else { setOnlyRecent(false); setFStatus({ mode: "include", values: [v] }); jump() } },
  })
  const recentTile = {
    active: onlyRecent,
    onClick: () => { if (onlyRecent) setOnlyRecent(false); else { setFStatus(EMPTY_FILTER); setOnlyRecent(true); jump() } },
  }

  return (
    <PageShell
      title="Store Credit"
      breadcrumb="Customer Service → Store Credit"
      description="Store credit we gave instead of a refund. 1. Make the credit (gift card or code) in Shopify. 2. Log it here."
      stats={[
        { label: "Logged (last 30 days)", value: loading ? "—" : String(rows.filter((r) => r.issue_date >= since).length), sub: hint(onlyRecent), ...recentTile },
        { label: "Value given (last 30 days)", value: loading ? "—" : sumBy(rows.filter((r) => r.issue_date >= since)), sub: hint(onlyRecent), ...recentTile },
        { label: "Not used yet", value: loading ? "—" : String(open.length), sub: loading ? undefined : `${sumBy(open)} · ${hint(statusOn("issued"))}`, ...statusTile("issued") },
        { label: "Used", value: loading ? "—" : String(rows.filter((r) => r.status === "used").length), sub: hint(statusOn("used")), ...statusTile("used") },
      ]}
    >
      {loadError && <Notice tone="error">Couldn&apos;t load the store credit log: {loadError}</Notice>}

      <Panel title="Log a store credit" sub="Goodwill ladder: Stage 1 = 60% store credit OR 10% refund. Stage 2 = 80% OR 20%. Stage 3 = 100% OR 30%. The customer picks one option per stage." className="mb-4">
        <div className="grid md:grid-cols-4 mb-4 gap-std">
          <Field label="Store">
            <PillSelect fullWidth value={store} onChange={(v) => { setStore(v); setOrder(null) }} options={STORES} placeholder="Pick store" />
          </Field>
          <Field label="Date">
            <SingleDatePicker value={date} onChange={setDate} allowEmpty={false} fullWidth align="left" />
          </Field>
          <Field
            label="Order number"
            hintError={!!findError}
            hint={findError || (order ? `${order.order_number} · total ${money(order.total, order.currency)}${order.refunded ? ` · already refunded ${money(order.refunded, order.currency)}` : ""}` : "Click Find to fill in the email and amount")}
          >
            <div className="flex gap-1.5">
              <input
                value={orderNo}
                onChange={(e) => { setOrderNo(e.target.value); setOrder(null) }}
                onKeyDown={(e) => { if (e.key === "Enter") findOrder() }}
                className={inputCls}
                style={inputStyle}
                placeholder="#1042"
              />
              <Button size="sm" variant="secondary" onClick={findOrder} disabled={finding}>{finding ? "…" : "Find"}</Button>
            </div>
          </Field>
          <Field label="Customer email">
            <input value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} style={inputStyle} placeholder="name@email.com" />
          </Field>
        </div>
        <div className="grid md:grid-cols-4 mb-4 gap-std">
          <Field label="Reason">
            <PillSelect fullWidth value={reason} onChange={setReason} options={PICK_REASONS.map((r) => ({ value: r.value, label: r.label }))} placeholder="What exactly went wrong?" />
          </Field>
          <Field label="Percentage of purchase">
            <div className="flex gap-1.5">
              <input value={pct} onChange={(e) => setPct(e.target.value)} className={inputCls} style={inputStyle} inputMode="decimal" placeholder="%" />
              {GOODWILL_LADDER.map((g) => (
                <Button key={g.stage} size="sm" variant={pct === String(g.creditPct) ? "primary" : "secondary"} onClick={() => setPct(String(g.creditPct))}>
                  {g.creditPct}%
                </Button>
              ))}
            </div>
          </Field>
          <Field label={`Credit amount (${currency})`}>
            <input value={amount} onChange={(e) => { setAmount(e.target.value); setAmountTouched(true) }} className={inputCls} style={inputStyle} inputMode="decimal" placeholder={order ? "Pick a percentage first" : ""} />
          </Field>
          <Field label="Gift card / code">
            <input value={code} onChange={(e) => setCode(e.target.value)} className={inputCls} style={inputStyle} placeholder="Optional" />
          </Field>
        </div>
        <div className="grid md:grid-cols-4 gap-std">
          <div className="md:col-span-2">
            <Field label="CommsLayer conversation">
              <input value={convo} onChange={(e) => setConvo(e.target.value)} className={inputCls} style={inputStyle} placeholder="Paste the conversation link" />
            </Field>
          </div>
          <Field label="Exact problem (required)" hint="What exactly went wrong (product, which part, how) and what was agreed.">
            <input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} style={inputStyle} placeholder="Ordered M, fits too small at the chest. Agreed 80% store credit." />
          </Field>
          <Field label="Logged by">
            <input value={loggedBy} onChange={(e) => setLoggedBy(e.target.value)} className={inputCls} style={inputStyle} placeholder="Your name" />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <Button variant="primary" onClick={save} disabled={saving}>{saving ? "Saving…" : "Log store credit"}</Button>
          <Button variant="ghost" onClick={reset}>Clear</Button>
          {saveMsg && <span className="text-[12.5px]" style={{ color: saveMsg.tone === "success" ? "var(--green)" : "var(--red)" }}>{saveMsg.text}</span>}
        </div>
      </Panel>

      <div id="credits-list" />
      <FilterBar right={<span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{filtered.length} credits{onlyRecent ? " · last 30 days" : ""}</span>}>
        <FilterSelect label="Store" options={STORES} value={fStore} onChange={setFStore} />
        <FilterSelect label="Status" options={[{ value: "issued", label: "Not used yet" }, { value: "used", label: "Used" }, { value: "expired", label: "Expired" }]} value={fStatus} onChange={setFStatus} />
      </FilterBar>

      {loading && rows.length === 0 ? (
        <Loading>Loading store credits…</Loading>
      ) : filtered.length === 0 ? (
        <EmptyState title={rows.length ? "No store credits match these filters" : "No store credits logged yet"}>
          {rows.length ? "Remove a filter to see more." : "Use the form above to log the first one."}
        </EmptyState>
      ) : (
        <Panel pad={false}>
          <table className="w-full">
            <thead>
              <tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Date</th>
                <th className={`${TH} text-left`}>Store</th>
                <th className={`${TH} text-left`}>Order</th>
                <th className={`${TH} text-left`}>Customer</th>
                <th className={`${TH} text-left`}>Reason</th>
                <th className={`${TH} text-right`}>%</th>
                <th className={`${TH} text-right`}>Amount</th>
                <th className={`${TH} text-left`}>Code</th>
                <th className={`${TH} text-left`}>Status</th>
                <th className={`${TH} text-right`}></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.id} className="row-hover" style={ROW_BORDER}>
                  <td className={TD} style={{ color: "var(--text)" }}>{fmtDay(r.issue_date)}</td>
                  <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{r.store}</td>
                  <td className={TD} style={{ color: "var(--text)" }}>{r.order_number || "—"}</td>
                  <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{r.customer_email || "—"}</td>
                  <td className={TD} style={{ color: "var(--text)" }} title={r.reason_note || undefined}>{reasonLabel(r.reason)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.percentage != null ? `${r.percentage}%` : "—"}</td>
                  <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: "var(--text)" }}>{money(Number(r.amount), r.currency)}</td>
                  <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{r.code || "—"}</td>
                  <td className={TD}>
                    <PillSelect
                      value={r.status}
                      onChange={(v) => setStatus(r.id, v as CsStoreCredit["status"])}
                      options={[{ value: "issued", label: "Not used yet" }, { value: "used", label: "Used" }, { value: "expired", label: "Expired" }]}
                    />
                  </td>
                  <td className={`${TD} text-right whitespace-nowrap`}>
                    {r.conversation_url && (
                      <a href={safeHref(r.conversation_url)} target="_blank" rel="noreferrer" className="underline text-[11.5px] mr-2" style={{ color: "var(--accent)" }}>Conversation</a>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => remove(r.id)}>Delete</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </PageShell>
  )
}
