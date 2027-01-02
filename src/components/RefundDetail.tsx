"use client"
// One logged refund opened: edit it (every change is kept with who did it),
// see the history, and add photos or a PDF as evidence.
import { PickBox, PickLine } from "@/components/motion"
import { useEffect, useMemo, useRef, useState } from "react"
import { PillSelect } from "@/components/PillSelect"
import { Badge, Button, SectionLabel, ROW_BORDER } from "@/components/ui"
import { REFUND_REASONS, PICK_REASONS, REFUND_TYPES, reasonLabel, money, EUR_OPEN, cleanNote, type CsRefund, type RefundHistory, type OrderLookup, type OrderItem } from "@/lib/cs-log"
import { SHOPIFY_STORES, storeLabel } from "@/lib/constants"

const inputCls = "w-full rounded-lg px-3 py-1.5 text-[12.5px] outline-none"
const inputStyle = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
const FIELD_LABEL: Record<string, string> = {
  refund_date: "date",
  refund_type: "type",
  reason: "reason",
  reason_note: "note",
  percentage: "%",
  amount: "amount",
  conversation_url: "conversation",
  threat: "threat",
  approval_status: "approval",
  shopify_order_id: "Shopify order ID",
  order_number: "order",
  order_total: "order total",
  customer_email: "email",
  items: "products",
}
const itemsText = (v: unknown) => (Array.isArray(v) ? (v as OrderItem[]).map((i) => `${i.qty}× ${i.title}${i.variant ? ` (${i.variant})` : ""}`).join(", ") : "")
const show = (k: string, v: unknown) => (v == null || v === "" ? "—" : k === "reason" ? reasonLabel(String(v)) : k === "items" ? itemsText(v) || "—" : k === "reason_note" ? cleanNote(String(v)) || "—" : String(v))
const round2 = (n: number) => Math.round(n * 100) / 100
type Picked = OrderItem & { picked: boolean; refundQty: number }
// A product typed by hand ("… - 1 pc", "2x …", no size) still finds its order line: same title once the count is taken
// off, and the same variant when one was logged
const normTitle = (t: string) => t.toLowerCase().replace(/\s*[-–(]?\s*\d+\s*(pcs?|pieces?|x)\)?\s*$/i, "").replace(/^\s*\d+\s*[x×]\s*/i, "").replace(/\s+/g, " ").trim()
const same = (logged: OrderItem, line: OrderItem) =>
  logged.line_item_id && line.line_item_id ? logged.line_item_id === line.line_item_id
    : normTitle(logged.title) === normTitle(line.title) && (!logged.variant || String(logged.variant).toLowerCase() === String(line.variant || "").toLowerCase())

// The note always shows in full (owner, 17 Dec 2026: "make it full readable always"): a box that grows with the text
function GrowText({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${el.scrollHeight + 2}px`
  }, [value])
  return (
    <textarea ref={ref} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={2}
      className={`${inputCls} resize-none overflow-hidden whitespace-pre-wrap break-words`} style={{ ...inputStyle, lineHeight: 1.5, minHeight: 56 }} />
  )
}

export const DISPUTE_QUESTION = "Could not check for a bank dispute. Did you check it yourself?\n\nOK = yes, there is no open dispute on this order. Cancel = don't save."

// Saves an edit. The server checks a higher amount or another order like a new refund (audit, 22 Dec 2026): it answers
// some checks with a question, asked here and sent again with the answer.
async function patchRefund(id: number, body: Record<string, unknown>): Promise<CsRefund> {
  const flags: Record<string, boolean> = {}
  for (;;) {
    const r = await fetch(`/api/cs-log?kind=refund&id=${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, ...flags }) })
    const j = (await r.json()) as { row?: CsRefund; error?: string; code?: string }
    if (j.code === "duplicate" && !flags.extra_refund) {
      if (!confirm(`${j.error}\n\nIs this a SECOND, extra refund on top of that? OK = save it as an extra refund. Cancel = don't save.`)) throw new Error("Not saved: that order already has a refund.")
      flags.extra_refund = true
      continue
    }
    if (j.code === "dispute_unknown" && !flags.dispute_checked) {
      if (!confirm(DISPUTE_QUESTION)) throw new Error("Not saved: look at Disputes first, or try again in a minute.")
      flags.dispute_checked = true
      continue
    }
    if (!r.ok || !j.row) throw new Error(j.error || "Could not save.")
    return j.row
  }
}

export function RefundDetail({ row, by, onChange, onDelete }: { row: CsRefund; by: string; onChange: (r: CsRefund) => void; onDelete: () => Promise<string | null> }) {
  const [form, setForm] = useState({
    refund_date: row.refund_date,
    refund_type: row.refund_type,
    reason: row.reason,
    reason_note: cleanNote(row.reason_note), // without the import's marks; the server keeps those (audit, 22 Dec 2026)
    percentage: row.percentage != null ? String(row.percentage) : "",
    amount: String(row.amount),
    conversation_url: row.conversation_url || "",
    threat: row.threat,
  })
  // The order and the products this refund is for (owner, 17 Dec 2026: "select the actual order and what product or
  // refund should be done and link that"). Opening the refund reads the order from Shopify; the ticked lines are saved
  // with their Shopify line ids. The amount NEVER changes by itself (owner, 17 Dec 2026: "it was done automatic dont do
  // that 30% thing": ticking a product multiplied it by the % logged earlier, €46.71 × 30% = €14.01): the ticked
  // products' price is shown with a "Use" button, and only that click (or typing) changes the amount.
  const [orderNo, setOrderNo] = useState(row.order_number || "")
  const [order, setOrder] = useState<OrderLookup | null>(null)
  const [picks, setPicks] = useState<Picked[]>([])
  const [finding, setFinding] = useState(false)
  const [findErr, setFindErr] = useState<string | null>(null)
  const findOrder = async (no = orderNo) => {
    setFinding(true)
    setFindErr(null)
    try {
      const r = await fetch(`/api/shopify-order?store=${encodeURIComponent(row.store)}&order=${encodeURIComponent(no.replace(/^#/, "").trim())}`)
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      const o = j as OrderLookup
      const sameOrder = o.order_number.replace(/\D/g, "") === String(row.order_number || "").replace(/\D/g, "")
      setOrder(o)
      setOrderNo(o.order_number)
      // Each logged product ticks its one order line; when it fits several equal lines (the same product bought twice at
      // different prices) none is ticked, so the right one is picked by hand
      const lines = o.items.map((it) => ({ ...it, picked: o.items.length === 1, refundQty: it.qty }))
      if (sameOrder) for (const was of row.items || []) {
        const fits = lines.map((l, k) => (same(was, l) ? k : -1)).filter((k) => k >= 0)
        if (fits.length === 1) { const l = lines[fits[0]]; l.picked = true; l.refundQty = Math.max(1, Math.min(l.qty, was.qty)) }
      }
      setPicks(lines)
    } catch (e) {
      setFindErr(e instanceof Error ? e.message : String(e))
      setOrder(null)
      setPicks([])
    } finally {
      setFinding(false)
    }
  }
  useEffect(() => {
    if (row.order_number) findOrder(row.order_number)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id])
  const picked = picks.filter((p) => p.picked)
  const base = useMemo(() => (form.refund_type !== "partial" && order ? order.total : round2(picked.reduce((a, p) => a + p.price * p.refundQty, 0))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [picks, order, form.refund_type])
  const setPick = (i: number, ch: Partial<Picked>) => setPicks((xs) => xs.map((x, j) => (j === i ? { ...x, ...ch } : x)))
  // The % that is saved always matches the amount: amount ÷ the ticked products (or the order total for Full)
  const pctFor = (amount: number) => (base > 0 ? String(Math.round((amount / base) * 1000) / 10) : form.percentage)
  const useAmount = (n: number) => setForm((f) => ({ ...f, amount: String(n), percentage: base > 0 ? String(Math.round((n / base) * 1000) / 10) : f.percentage }))

  const [history, setHistory] = useState<RefundHistory[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [linking, setLinking] = useState(false)

  const loadHistory = () =>
    fetch(`/api/cs-log?kind=refund&history=${row.id}`)
      .then((r) => r.json())
      .then((j) => setHistory(j.history || []))
      .catch(() => setHistory([]))
  useEffect(() => {
    loadHistory()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.id])

  const save = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const saved = await patchRefund(row.id, {
        action: "edit", by, ...form,
        percentage: base > 0 && order ? pctFor(parseFloat(form.amount) || 0) : form.percentage,
        // Only when the order was read from Shopify: the order number and the ticked lines (with their Shopify line ids)
        ...(order ? {
          order_number: order.order_number,
          // Nothing ticked = the products stay as they were logged (other edits still save)
          ...(picked.length ? { items: picked.map((p) => ({ title: p.title, variant: p.variant, qty: p.refundQty, price: p.price, product_id: p.product_id, line_item_id: p.line_item_id || null })) } : {}),
        } : {}),
      })
      onChange(saved)
      setForm((f) => ({ ...f, reason_note: cleanNote(saved.reason_note) })) // "reason guessed" is gone once it's checked
      setMsg({ ok: true, text: "Saved." })
      loadHistory()
    } catch (e: unknown) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }

  const linkOrder = async () => {
    setLinking(true)
    setMsg(null)
    try {
      const orderName = (row.order_number || "").replace(/^#/, "")
      const r = await fetch(`/api/shopify-order?store=${encodeURIComponent(row.store)}&order=${encodeURIComponent(orderName)}`)
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      const sid = j.shopify_order_id as string
      onChange(await patchRefund(row.id, { action: "edit", by, shopify_order_id: sid }))
      setMsg({ ok: true, text: "Order linked. The next Shopify check will confirm the refund." })
      loadHistory()
    } catch (e: unknown) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally {
      setLinking(false)
    }
  }

  const upload = async (file: File) => {
    setBusy(true)
    setMsg(null)
    const fd = new FormData()
    fd.set("refund_id", String(row.id))
    fd.set("file", file)
    fd.set("by", by)
    const r = await fetch("/api/cs-evidence", { method: "POST", body: fd })
    const j = await r.json()
    setBusy(false)
    if (!r.ok) return setMsg({ ok: false, text: j.error || "Upload failed." })
    onChange(j.row)
    loadHistory()
  }

  const removeFile = async (path: string) => {
    const r = await fetch(`/api/cs-evidence?refund_id=${row.id}&path=${encodeURIComponent(path)}&by=${encodeURIComponent(by)}`, { method: "DELETE" })
    const j = await r.json()
    if (!r.ok) return setMsg({ ok: false, text: j.error || "Could not remove the file." })
    if (j.row) onChange(j.row)
    loadHistory()
  }

  return (
    <div className="grid lg:grid-cols-3 py-2 gap-std">
      <div className="lg:col-span-2">
        <SectionLabel>Order and products</SectionLabel>
        <div className="rounded-lg p-3 mb-3" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }}>
          <div className="flex flex-wrap items-center gap-2 mb-2 text-[12.5px]">
            <input value={orderNo} onChange={(e) => setOrderNo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && findOrder()} className={inputCls} style={{ ...inputStyle, width: 120 }} placeholder="#1042" />
            <Button size="sm" onClick={() => findOrder()} disabled={finding}>{finding ? "Finding…" : "Find order"}</Button>
            {order && (
              <>
                <span style={{ color: "var(--text-muted)" }}>{storeLabel(row.store)} · paid {money(order.total, order.currency)}{order.refunded > 0 ? ` · already refunded ${money(order.refunded, order.currency)}` : ""}</span>
                <Badge tone={order.fulfillment_status === "fulfilled" ? "amber" : "grey"}>{order.fulfillment_status === "fulfilled" ? "shipped" : order.fulfillment_status === "partial" ? "partly shipped" : "not shipped yet"}</Badge>
                {/* one place: the row above already links this order in Shopify; only a different order found here gets its own link (owner, 17 Dec 2026) */}
                {!(row.shopify_order_id && SHOPIFY_STORES[row.store] && String(order.shopify_order_id) === String(row.shopify_order_id)) && (
                  <a href={order.admin_url} target="_blank" rel="noreferrer" className="ml-auto underline text-[11.5px]" style={{ color: "var(--accent)" }}>Open order in Shopify ↗</a>
                )}
              </>
            )}
          </div>
          {findErr && <div className="text-[11.5px] mb-1" style={{ color: "var(--red)" }}>{findErr}</div>}
          {order && (
            <>
              <div className="text-[11.5px] mb-1" style={{ color: "var(--text-dim)" }}>Tick the product(s) this refund is for, and how many:</div>
              {picks.map((p, i) => (
                <div key={`${p.line_item_id || p.title}-${i}`} className="flex items-center gap-3 py-1.5 text-[12.5px]" style={ROW_BORDER}>
                  <PickBox on={p.picked} onChange={(v) => setPick(i, { picked: v })} label={`Refund ${p.title}`} />
                  <span className="flex-1 min-w-0 break-words" style={{ color: "var(--text)" }}>
                    {p.title}{p.variant && <span style={{ color: "var(--text-dim)" }}> · {p.variant}</span>}
                  </span>
                  <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>qty</span>
                  <input type="number" min={1} max={p.qty} value={p.refundQty}
                    onChange={(e) => setPick(i, { refundQty: Math.max(1, Math.min(p.qty, parseInt(e.target.value) || 1)), picked: true })}
                    className="w-12 rounded px-1.5 py-0.5 text-[12.5px] text-right" style={inputStyle} />
                  <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>of {p.qty}</span>
                  <span className="w-20 text-right tabular-nums" style={{ color: "var(--text-muted)" }}>{money(p.price, order.currency)}</span>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-2 mt-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
                {form.refund_type !== "partial"
                  ? <span>Full refund = the order total {money(order.total, order.currency)}</span>
                  : picked.length
                    ? <span>Ticked: {`${picked.map((p) => `${p.refundQty}× ${money(p.price, order.currency)}`).join(" + ")} = `}<b style={{ color: "var(--text)" }}>{money(base, order.currency)}</b> (price paid)</span>
                    : <span style={{ color: "#ff9f0a" }}>No product ticked yet{(row.items || []).length ? ` (logged as: ${itemsText(row.items)})` : ""}: tick the one(s) this refund is for.</span>}
                {base > 0 && Math.abs((parseFloat(form.amount) || 0) - base) > 0.009 && (
                  <>
                    <span style={{ color: (parseFloat(form.amount) || 0) > base ? "#ff9f0a" : "var(--text-dim)" }}>· the refund amount is {money(parseFloat(form.amount) || 0, order.currency)} ({pctFor(parseFloat(form.amount) || 0)}% of that{(parseFloat(form.amount) || 0) > base ? ": more than the customer paid for it" : ""})</span>
                    <button type="button" onClick={() => useAmount(base)} className="underline text-[11.5px]" style={{ color: "var(--accent)" }}>Use {money(base, order.currency)}</button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
        <SectionLabel>Edit</SectionLabel>
        <div className="grid gap-2 md:grid-cols-4">
          <input type="date" value={form.refund_date} onChange={(e) => setForm({ ...form, refund_date: e.target.value })} className={inputCls} style={inputStyle} />
          <PillSelect fullWidth value={form.refund_type} onChange={(v) => setForm({ ...form, refund_type: v as CsRefund["refund_type"] })} options={REFUND_TYPES.map((t) => ({ value: t.value, label: t.label }))} />
          <PillSelect fullWidth value={form.reason} onChange={(v) => setForm({ ...form, reason: v })} options={(PICK_REASONS.some((r) => r.value === form.reason) ? PICK_REASONS : REFUND_REASONS.filter((r) => r.value === form.reason || PICK_REASONS.includes(r as never))).map((r) => ({ value: r.value, label: r.label }))} />
          <div className="flex gap-1.5">
            <input value={base > 0 && order ? pctFor(parseFloat(form.amount) || 0) : form.percentage} readOnly={base > 0 && !!order} onChange={(e) => setForm({ ...form, percentage: e.target.value })} className={inputCls} style={{ ...inputStyle, ...(base > 0 && order ? { opacity: 0.7 } : {}) }} placeholder="%" inputMode="decimal"
              title={base > 0 && order ? "The amount as a % of the ticked products (or the order total for Full). It follows the amount; it never changes the amount." : "Percentage"} />
            <input value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className={inputCls} style={inputStyle} placeholder={row.currency} inputMode="decimal" />
          </div>
          <div className="md:col-span-4">
            <GrowText value={form.reason_note} onChange={(v) => setForm({ ...form, reason_note: v })} placeholder="Note: which product (size / colour), what is wrong, proof, what we agreed" />
          </div>
          <input value={form.conversation_url} onChange={(e) => setForm({ ...form, conversation_url: e.target.value })} className={`${inputCls} md:col-span-4`} style={inputStyle} placeholder="CommsLayer conversation link" />
        </div>
        <PickLine className="mt-2 text-[11.5px]" on={form.threat} onChange={(v) => setForm({ ...form, threat: v })}>
          <span style={{ color: "var(--text-muted)" }}>Customer threatens a chargeback, bank dispute or lawyer</span>
        </PickLine>
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <Button variant="primary" size="sm" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save changes"}</Button>
          <Button variant="danger" size="sm" onClick={async () => { const error = await onDelete(); if (error) setMsg({ ok: false, text: error }) }}>Delete</Button>
          {msg && <span className="text-[11.5px]" style={{ color: msg.ok ? "var(--green)" : "var(--red)" }}>{msg.text}</span>}
        </div>

        <div className="mt-4">
          <SectionLabel>Evidence</SectionLabel>
          <div className="flex flex-wrap items-center gap-2">
            {row.attachments.map((a) => (
              <span key={a.path} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)" }}>
                <a href={`/api/cs-evidence?path=${encodeURIComponent(a.path)}`} target="_blank" rel="noreferrer" className="underline" style={{ color: "var(--accent)" }}>{a.name}</a>
                <span style={{ color: "var(--text-dim)" }}>{Math.round(a.size / 1024)} KB</span>
                <button type="button" onClick={() => removeFile(a.path)} style={{ color: "var(--text-dim)" }} title="Remove file">×</button>
              </span>
            ))}
            <label className="text-[11.5px] underline cursor-pointer" style={{ color: "var(--text-muted)" }}>
              + Add photo or PDF (max 4 MB)
              <input type="file" accept="image/*,application/pdf" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            </label>
          </div>
        </div>
      </div>

      <div>
        <SectionLabel>Shopify</SectionLabel>
        <div className="text-[11.5px] space-y-0.5 mb-3" style={{ color: "var(--text-muted)" }}>
          <div>Amount logged: {money(Number(row.amount), row.currency)}{row.currency === "EUR" ? "" : row.amount_eur == null ? ` (${EUR_OPEN})` : ` (€${Number(row.amount_eur).toFixed(2)})`}</div>
          <div>Refunded in Shopify: {row.shopify_refunded != null ? money(Number(row.shopify_refunded), row.currency) : "not checked yet"}{row.shopify_refunded_at ? ` · ${when(row.shopify_refunded_at)}` : ""}</div>
          {row.shopify_checked_at && <div style={{ color: "var(--text-dim)" }}>{row.shopify_refunded == null && row.shopify_status !== "no_order" ? "Last tried" : "Last checked"} {when(row.shopify_checked_at)}</div>}
          {row.refund_confirmed_by && <div style={{ color: "var(--green)" }}>✓ &quot;I refunded it&quot; by {row.refund_confirmed_by}{row.refund_confirmed_at ? ` · ${when(row.refund_confirmed_at)}` : ""}</div>}
          {row.approved_by && <div>{row.approval_status === "rejected" ? "Rejected" : "Approved"} by {row.approved_by}{row.approved_at ? ` · ${when(row.approved_at)}` : ""}</div>}
          {row.shopify_status === "no_order" && (
            <div className="mt-1.5">
              <Button size="sm" onClick={linkOrder} disabled={linking}>{linking ? "Finding…" : "Link order to Shopify"}</Button>
            </div>
          )}
        </div>
        <SectionLabel>History</SectionLabel>
        {history == null ? (
          <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>Loading…</div>
        ) : history.length === 0 ? (
          <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>No changes yet.</div>
        ) : (
          <div className="space-y-1.5 max-h-[220px] overflow-y-auto">
            {history.map((h) => (
              <div key={h.id} className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                <span style={{ color: "var(--text)" }}>{h.changed_by || "someone"}</span> · {h.action.replace(/_/g, " ")} · <span style={{ color: "var(--text-dim)" }}>{when(h.changed_at)}</span>
                {h.action === "edited" && (
                  <div style={{ color: "var(--text-dim)" }}>
                    {Object.entries(h.changes as Record<string, { from: unknown; to: unknown }>).map(([k, v]) => (
                      <div key={k}>{FIELD_LABEL[k] || k}: {show(k, v?.from)} → {show(k, v?.to)}</div>
                    ))}
                  </div>
                )}
                {h.action === "verified" && <div style={{ color: "var(--text-dim)" }}>{String((h.changes as { note?: string }).note || "")}</div>}
                {(h.action === "evidence_added" || h.action === "evidence_removed") && <div style={{ color: "var(--text-dim)" }}>{String((h.changes as { file?: string }).file || "")}</div>}
              </div>
            ))}
          </div>
        )}
        {row.threat && <div className="mt-2"><Badge tone="red">Threat: full refund, right away</Badge></div>}
      </div>
    </div>
  )
}
