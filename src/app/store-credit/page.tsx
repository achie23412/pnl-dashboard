"use client"
// Customer Service → Store Credit: a log of store credits given instead of a refund.
// The code is made in Shopify when the credit is logged: one use, no end date, next to the bundle discount (owner, 28 Dec
// 2026). A gift card or code made by hand can still be typed in.
import { LineIcon } from "@/components/icons"
import { useCallback, useEffect, useState } from "react"
import { safeHref } from "@/lib/safe-href"
import { useLiveReload } from "@/lib/live"
import { PageShell } from "@/components/PageShell"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { SingleDatePicker } from "@/components/SingleDatePicker"
import { Panel, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { SHOPIFY_STORES, storeLabel } from "@/lib/constants"
import { STORE_CURRENCY } from "@/lib/currency"
import { reasonShort, PICK_REASONS, GOODWILL_LADDER, isOurCode, money, type CsStoreCredit, type OrderLookup } from "@/lib/cs-log"
import { DISPUTE_QUESTION } from "@/components/RefundDetail"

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

function CopyCode({ code, button }: { code: string; button?: boolean }) {
  const [done, setDone] = useState(false)
  const copy = () => navigator.clipboard.writeText(code).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }).catch(() => {})
  if (button) return <Button size="sm" variant="primary" onClick={copy}>{done ? "Copied" : "Copy code"}</Button>
  return (
    <button type="button" onClick={copy} title="Copy this code" className="whitespace-nowrap hover:underline tabular-nums" style={{ color: done ? "var(--green)" : "var(--text)" }}>
      {done ? "Copied" : code}
    </button>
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
  // The code that was just made, big on the page to copy. blocked = running discounts it doesn't combine with yet
  const [made, setMade] = useState<{ row: CsStoreCredit; blocked: string[] } | null>(null)
  const [listError, setListError] = useState<string | null>(null)

  const [fStore, setFStore] = useState<FilterValue>(EMPTY_FILTER)
  const [fStatus, setFStatus] = useState<FilterValue>(EMPTY_FILTER)
  // "Period" filter: only credits logged in the last 30 days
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
    setMade(null)
    setSaving(true)
    try {
      try {
        localStorage.setItem("cs:name", loggedBy)
      } catch {
        // optional
      }
      const flags: Record<string, boolean> = {}
      const send = async () => {
        const r = await fetch("/api/cs-log?kind=credit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ store, issue_date: date, order_number: orderNo, customer_email: email, amount, currency, percentage: pct, reason, reason_note: note, code, conversation_url: convo, logged_by: loggedBy, ...flags }),
        })
        return { ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) }
      }
      let a = await send()
      // A question from the check: asked once, then sent again with the answer
      if (a.j.code === "duplicate") {
        if (!window.confirm(`${a.j.error}\n\nMake a second code on top of that?`)) throw new Error("this order already has a code. Nothing is made.")
        flags.extra_credit = true
        a = await send()
      }
      if (a.j.code === "dispute_unknown") {
        if (!window.confirm(DISPUTE_QUESTION)) throw new Error("look at Disputes first, or try again in a minute.")
        flags.dispute_checked = true
        a = await send()
      }
      if (!a.ok) throw new Error(a.j.error || `HTTP ${a.status}`)
      const row = a.j.row as CsStoreCredit
      setRows((x) => [row, ...x])
      if (isOurCode(row.code)) setMade({ row, blocked: a.j.blocked || [] })
      else setSaveMsg({ tone: "success", text: `Logged ${money(Number(row.amount), row.currency)} store credit${row.order_number ? ` for ${row.order_number}` : ""}.` })
      reset()
    } catch (e: unknown) {
      setSaveMsg({ tone: "error", text: `Couldn't save the store credit: ${e instanceof Error ? e.message : String(e)}` })
    } finally {
      setSaving(false)
    }
  }

  const setStatus = async (id: number, status: CsStoreCredit["status"]) => {
    setListError(null)
    const r = await fetch(`/api/cs-log?kind=credit&id=${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) })
    const j = await r.json().catch(() => ({}))
    if (r.ok) setRows((x) => x.map((y) => (y.id === id ? j.row : y)))
    else setListError(j.error || `HTTP ${r.status}`)
  }
  const remove = async (row: CsStoreCredit) => {
    if (!window.confirm(`Delete this store credit?${isOurCode(row.code) ? ` Code ${row.code} stops working.` : ""} This can't be undone.`)) return
    setListError(null)
    const r = await fetch(`/api/cs-log?kind=credit&id=${row.id}`, { method: "DELETE" })
    const j = await r.json().catch(() => ({}))
    if (r.ok) { setRows((x) => x.filter((y) => y.id !== row.id)); setMade((m) => (m?.row.id === row.id ? null : m)) }
    else setListError(j.error || `HTTP ${r.status}`)
  }

  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  const filtered = rows.filter((r) => passes(fStore, r.store) && passes(fStatus, r.status) && (!onlyRecent || r.issue_date >= since))
  const sumBy = (list: CsStoreCredit[]) =>
    Object.entries(list.reduce<Record<string, number>>((a, r) => ({ ...a, [r.currency]: (a[r.currency] || 0) + Number(r.amount) }), {}))
      .map(([c, v]) => money(v, c))
      .join(" · ") || "—"
  const open = rows.filter((r) => r.status === "issued")
  // one place: tiles are numbers only; "last 30 days" is the Period filter and Not used / Used the Status filter
  // in the filter row (owner, 17 Dec 2026)

  return (
    <PageShell
      title="Store Credit"
      breadcrumb="Customer Service → Store Credit"
      description="Store credit instead of a refund. Fill in the form: the code is made in Shopify and shown here to send to the customer."
      stats={[
        { label: "Logged (last 30 days)", value: loading ? "—" : String(rows.filter((r) => r.issue_date >= since).length), sub: loading ? undefined : sumBy(rows.filter((r) => r.issue_date >= since)) },
        { label: "Not used yet", value: loading ? "—" : String(open.length), sub: loading ? undefined : sumBy(open) },
        { label: "Used", value: loading ? "—" : String(rows.filter((r) => r.status === "used").length) },
      ]}
    >
      {loadError && <Notice tone="error">Couldn&apos;t load the store credit log: {loadError}</Notice>}

      <Panel title="Make a store credit code" sub="Goodwill ladder: Stage 1 = 60% store credit OR 10% refund. Stage 2 = 80% OR 20%. Stage 3 = 100% OR 30%. The customer picks one option per stage." className="mb-4">
        <div className="grid md:grid-cols-4 mb-4 gap-std">
          <Field label="Store">
            <PillSelect fullWidth value={store} onChange={(v) => { setStore(v); setOrder(null); setAmountTouched(false) }} options={STORES} placeholder="Pick store" />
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
                onChange={(e) => { setOrderNo(e.target.value); setOrder(null); setAmountTouched(false) }}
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
              <input value={pct} onChange={(e) => { setPct(e.target.value); setAmountTouched(false) }} className={inputCls} style={inputStyle} inputMode="decimal" placeholder="%" />
              {GOODWILL_LADDER.map((g) => (
                <Button key={g.stage} size="sm" variant={pct === String(g.creditPct) ? "primary" : "secondary"} onClick={() => { setPct(String(g.creditPct)); setAmountTouched(false) }}>
                  {g.creditPct}%
                </Button>
              ))}
            </div>
          </Field>
          <Field label={`Credit amount (${currency})`}>
            <input value={amount} onChange={(e) => { setAmount(e.target.value); setAmountTouched(true) }} className={inputCls} style={inputStyle} inputMode="decimal" placeholder={order ? "Pick a percentage first" : ""} />
          </Field>
          <Field label="Code" hint="Only type one if you already made it in Shopify.">
            <input value={code} onChange={(e) => setCode(e.target.value)} className={inputCls} style={inputStyle} placeholder="Made for you" />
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
          <Button variant="primary" onClick={save} disabled={saving}>{saving ? (code.trim() ? "Saving…" : "Making the code…") : code.trim() ? "Log store credit" : "Make code"}</Button>
          <Button variant="ghost" onClick={reset}>Clear</Button>
          {saveMsg && <span className="text-[12.5px]" style={{ color: saveMsg.tone === "success" ? "var(--green)" : "var(--red)" }}>{saveMsg.text}</span>}
        </div>
        {made && (
          <div className="mt-4 rounded-lg px-4 py-3" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)" }}>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[20px] font-semibold tracking-wide select-all" style={{ color: "var(--text)" }}>{made.row.code}</span>
              <CopyCode code={made.row.code || ""} button />
            </div>
            <p className="text-[12.5px] mt-1.5" style={{ color: "var(--text-muted)" }}>
              {money(Number(made.row.amount), made.row.currency)} off one order at {storeLabel(made.row.store)}, for {made.row.order_number}. Works once: if the new order is cheaper, the rest is lost.
            </p>
            {made.blocked.length > 0 && (
              <p className="text-[12.5px] mt-1" style={{ color: "var(--orange)" }} title={made.blocked.join(", ")}>
                Doesn&apos;t combine with the bundle discount yet: the customer gets the better of the two. The Owner switches on &quot;Product discounts&quot; under Combinations of that discount in Shopify.
              </p>
            )}
          </div>
        )}
      </Panel>

      {listError && <Notice tone="error">{listError}</Notice>}
      <FilterBar right={<span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{filtered.length} credits{onlyRecent ? " · last 30 days" : ""}</span>}>
        <FilterSelect label="Store" options={STORES} value={fStore} onChange={setFStore} />
        <FilterSelect label="Status" options={[{ value: "issued", label: "Not used yet" }, { value: "used", label: "Used" }, { value: "expired", label: "Expired" }]} value={fStatus} onChange={setFStatus} />
        <PillSelect label="Period" value={onlyRecent ? "30" : "all"} onChange={(v) => setOnlyRecent(v === "30")} options={[{ value: "all", label: "All time" }, { value: "30", label: "Last 30 days" }]} />
      </FilterBar>

      {loading && rows.length === 0 ? (
        <Loading>Loading store credits…</Loading>
      ) : filtered.length === 0 ? (
        <EmptyState title={rows.length ? "No store credits match these filters" : "No store credits logged yet"}>
          {rows.length ? "Remove a filter to see more." : "Use the form above to log the first one."}
        </EmptyState>
      ) : (
        <Panel pad={false}>
          <table className="w-full table-tight">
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
                  <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text)" }}>{fmtDay(r.issue_date)}</td>
                  <td className={`${TD} text-[11.5px] whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{storeLabel(r.store)}</td>
                  <td className={TD} style={{ color: "var(--text)" }}>{r.order_number || "—"}</td>
                  <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}><div className="truncate max-w-[170px]" title={r.customer_email || undefined}>{r.customer_email || "—"}</div></td>
                  <td className={TD} style={{ color: "var(--text)" }} title={r.reason_note || undefined}>{reasonShort(r.reason)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.percentage != null ? `${r.percentage}%` : "—"}</td>
                  <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: "var(--text)" }}>{money(Number(r.amount), r.currency)}</td>
                  <td className={`${TD} text-[11.5px] whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{r.code ? <CopyCode code={r.code} /> : "—"}</td>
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
                    <button type="button" className="row-icon align-middle" data-danger onClick={() => remove(r)} title="Delete this store credit line" aria-label="Delete"><LineIcon name="trash" /></button>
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
