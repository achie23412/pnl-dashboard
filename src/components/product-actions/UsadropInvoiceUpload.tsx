"use client"
// Upload USAdrop's invoice (.xlsx or .csv): each billed order's real amount becomes its COGS (owner, 12 Dec 2026).
// Daily routine: pay USAdrop → drop the invoice here → check → Save. An order already saved from an earlier invoice is
// skipped (first invoice wins, never counted twice). Below: the USAdrop orders not on an invoice yet, oldest first.
import { storeLabel } from "@/lib/constants"
import { useLiveReload } from "@/lib/live"
import { useEffect, useRef, useState } from "react"
import { Panel, Notice, Badge, TH, TD, ROW_BORDER } from "@/components/ui"
import { daysWaiting } from "@/components/UnpaidOrdersModal"

type Order = { store: string; order_name: string; order_date: string | null; paid_date?: string | null; billed_usd: number; billed_eur: number | null; currency: string; products?: string }
type Problem = { order: string; reason: string }
type Duplicate = { store: string; order_name: string; billed_usd: number; first_usd: number; first_file: string; first_uploaded: string }
type Open = { store: string; order: string; date: string; estimate_usd: number; unquoted: number; shipped?: boolean; fulfillment?: string | null; quote_order?: boolean }
type QuoteOrder = { store: string; order: string; date: string | null; amount_usd: number; lines: { title: string; variant: string; qty: number; unit_usd: number; product_id: string | null }[] }
type Preview = { orders: Order[]; problems: Problem[]; duplicates: Duplicate[] }

const fmtWhen = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
const waitColor = (d: number) => (d >= 3 ? "var(--red)" : d >= 1 ? "var(--orange)" : "var(--text-dim)")

export function UsadropInvoiceUpload() {
  const fileRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState<"" | "reading" | "saving">("")
  const [drag, setDrag] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [msg, setMsg] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null)
  const [saved, setSaved] = useState<{ count: number; total: number; open: Open[]; last: { at: string; file: string } | null; openError?: string | null; error?: string } | null>(null)
  const [showOpen, setShowOpen] = useState(false)
  const [showDupes, setShowDupes] = useState(false)
  // USAdrop's order list (quotes for orders not paid yet), pasted from USAdrop's Orders page
  const [qText, setQText] = useState("")
  const [qOpen, setQOpen] = useState(false)
  const [qBusy, setQBusy] = useState<"" | "reading" | "saving">("")
  const [qPreview, setQPreview] = useState<{ orders: QuoteOrder[]; problems: Problem[] } | null>(null)
  const [qMsg, setQMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null)
  const sendQuotes = async (preview: boolean) => {
    const r = await fetch("/api/usadrop-quotes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: qText, preview }) })
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
    return j
  }
  const readQuotes = async () => {
    setQBusy("reading"); setQMsg(null); setQPreview(null)
    try { const j = await sendQuotes(true); setQPreview({ orders: j.orders || [], problems: j.problems || [] }) } catch (e) { setQMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setQBusy("")
  }
  const [paying, setPaying] = useState("")
  const markPaid = async (keys: string[] | "all") => {
    const label = keys === "all" ? "all" : keys[0]
    if (!window.confirm(keys === "all" ? "Mark every quoted order as paid at its quoted amount? An invoice you upload later still replaces it." : `Mark ${label.split("|")[1] ? "#" + label.split("|")[1] : label} as paid at its quoted amount?`)) return
    setPaying(label)
    try {
      const r = await fetch("/api/usadrop-quotes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mark_paid: keys }) })
      const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
      setQMsg({ tone: "success", text: `Marked ${j.marked} quoted order${j.marked === 1 ? "" : "s"} as paid (quoted amount). Upload the invoice later and its amount replaces the quote.` })
      loadSaved()
    } catch (e) { setQMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setPaying("")
  }
  const saveQuotes = async () => {
    setQBusy("saving")
    try {
      const j = await sendQuotes(false)
      setQMsg({ tone: "success", text: `Saved ${j.orders?.length || 0} quoted orders: their COGS is now USAdrop's exact quote until the invoice is in. ${j.prices} product price${j.prices === 1 ? "" : "s"} updated.` })
      setQPreview(null); setQText(""); loadSaved()
    } catch (e) { setQMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setQBusy("")
  }

  const loadSaved = () => fetch("/api/usadrop-invoices", { cache: "no-store" }).then((r) => r.json())
    .then((j) => setSaved({ count: j.billed_count || 0, total: j.billed_usd || 0, open: j.open || [], last: j.last_upload || null, openError: j.open_error, error: j.error }))
    .catch(() => {})
  useEffect(() => { loadSaved() }, [])
  // Owner, 15 Dec 2026 ("make this sync automatic"): the Not paid list reloads with the dashboard's live refresh, so a
  // cancelled or refunded-before-shipping order drops off and a newly billed one moves to Paid without a page reload.
  useLiveReload(() => loadSaved())

  const send = async (f: File, previewOnly: boolean) => {
    const fd = new FormData()
    fd.append("file", f)
    const r = await fetch(`/api/usadrop-invoices${previewOnly ? "?preview=1" : ""}`, { method: "POST", body: fd })
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
    return { orders: j.orders || [], problems: j.problems || [], duplicates: j.duplicates || [], saved: j.saved } as Preview & { saved?: number }
  }

  const reset = () => { setPreview(null); setFile(null); setShowDupes(false); if (fileRef.current) fileRef.current.value = "" }
  const pick = async (f: File | null) => {
    setFile(f); setPreview(null); setMsg(null); setShowDupes(false)
    if (!f) return
    if (!/\.(xlsx|csv)$/i.test(f.name)) { setMsg({ tone: "error", text: "That's not an .xlsx or .csv file. Download the invoice from USAdrop as Excel and drop it here." }); setFile(null); return }
    setBusy("reading")
    try { setPreview(await send(f, true)) } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setBusy("")
  }
  const save = async () => {
    if (!file) return
    setBusy("saving")
    try {
      const j = await send(file, false)
      const d = j.duplicates.length
      const done = `Saved ${j.saved} ${j.saved === 1 ? "order" : "orders"} as paid. Their COGS is now exactly what USAdrop billed.${d ? ` ${d} already saved from an earlier invoice: skipped, the first amount stays.` : ""}`
      setMsg({ tone: "success", text: `${done} Updating product prices from the invoice…` })
      reset()
      loadSaved()
      // Follow-up in its own call (it can take over a minute): billed prices → USAdrop prices, supplier credit check
      fetch("/api/usadrop-invoices?sync_prices=1&credits=1", { method: "POST" })
        .then(async (r) => { const x = await r.json().catch(() => ({ error: `HTTP ${r.status}` })); if (!r.ok || x.error) throw new Error(x.error || `HTTP ${r.status}`); return x as { pnl?: string } })
        .then((x) => { setMsg({ tone: "success", text: `${done} Product prices updated from the invoice. Profit & Loss ${x.pnl === "updated" ? "updated too" : `${x.pnl || "updates"} (the next data refresh fixes it)`}.` }); loadSaved() })
        .catch((e) => setMsg({ tone: "error", text: `${done} Updating product prices from the invoice failed: ${e instanceof Error ? e.message : String(e)}` }))
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setBusy("")
  }

  const total = preview ? preview.orders.reduce((s, o) => s + o.billed_usd, 0) : 0
  const open = saved ? [...saved.open].map((o) => ({ ...o, days: daysWaiting(o.date) })).sort((a, b) => b.days - a.days || a.store.localeCompare(b.store)) : []
  const oldest = open.length ? open[0].days : 0

  return (
    <div id="usadrop-invoices">
      <Panel
        title="USAdrop invoices"
        sub="Paid USAdrop? Drop the invoice here. Each order on it counts as paid and uses the exact billed amount as COGS. An order that's already on an earlier invoice is skipped, so nothing counts twice."
        right={saved && !saved.error ? (
          <div className="flex flex-wrap gap-2">
            <Badge tone="green" title="Orders on an uploaded invoice: COGS is exactly what USAdrop billed">Paid: {saved.count} orders · ${saved.total.toFixed(2)}</Badge>
            <Badge tone={open.length ? (oldest >= 3 ? "red" : "amber") : "green"} title="USAdrop orders of the last 45 days not on an invoice yet. Amount = USAdrop prices only; items without a price count $0">
              {open.length ? `Not paid: ${open.length} orders · oldest ${oldest} ${oldest === 1 ? "day" : "days"}` : "Nothing waiting for payment"}
            </Badge>
          </div>
        ) : undefined}
        className="mb-4"
      >
        {saved?.error && <Notice tone="warning">{saved.error}.</Notice>}

        {/* Step 1: drop zone */}
        {!preview && (
          <div
            onDragOver={(e) => { e.preventDefault(); if (!busy) setDrag(true) }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); if (!busy) pick(e.dataTransfer.files?.[0] || null) }}
            onClick={() => !busy && fileRef.current?.click()}
            className="rounded-xl px-5 py-7 text-center cursor-pointer transition-colors"
            style={{ border: `1.5px dashed ${drag ? "var(--green)" : "rgba(255,255,255,0.18)"}`, background: drag ? "rgba(76,195,138,0.06)" : "rgba(255,255,255,0.02)" }}
          >
            <input ref={fileRef} type="file" accept=".xlsx,.csv" className="hidden" disabled={!!busy} onChange={(e) => pick(e.target.files?.[0] || null)} />
            <div className="text-[14px] font-semibold">{busy === "reading" ? `Reading ${file?.name || "invoice"}…` : "Drop today's USAdrop invoice here"}</div>
            <div className="text-[12px] mt-1" style={{ color: "var(--text-dim)" }}>
              {busy === "reading" ? "Checking every order against what's already saved" : "or click to pick the file (.xlsx or .csv). Nothing is saved until you press Save."}
            </div>
            {saved?.last && !busy && (
              <div className="text-[11.5px] mt-3" style={{ color: "var(--text-dim)" }}>Last invoice: {saved.last.file} · {fmtWhen(saved.last.at)}</div>
            )}
          </div>
        )}

        {msg && <div className="mt-3"><Notice tone={msg.tone}>{msg.text}</Notice></div>}

        {/* Step 2: check and save */}
        {preview && (
          <div className="rounded-xl p-4" style={{ border: "1px solid rgba(255,255,255,0.08)", background: "rgba(255,255,255,0.02)" }}>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <div>
                <div className="text-[13.5px] font-semibold">{file?.name}</div>
                <div className="text-[12px] mt-0.5" style={{ color: "var(--text-dim)" }}>
                  <span style={{ color: "var(--green)" }}>{preview.orders.length} new</span>
                  {preview.duplicates.length > 0 && <> · {preview.duplicates.length} already saved (skipped)</>}
                  {preview.problems.length > 0 && <> · <span style={{ color: "var(--orange)" }}>{preview.problems.length} can&apos;t be placed</span></>}
                </div>
              </div>
              <div className="flex gap-2">
                <button onClick={() => { reset(); setMsg(null) }} disabled={!!busy} className="px-3 py-1.5 rounded-lg text-[12.5px]" style={{ border: "1px solid rgba(255,255,255,0.15)" }}>Cancel</button>
                {preview.orders.length > 0 ? (
                  <button onClick={save} disabled={!!busy} className="px-4 py-1.5 rounded-lg text-[12.5px] font-semibold" style={{ background: "var(--green)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
                    {busy === "saving" ? "Saving…" : `Save ${preview.orders.length} as paid · $${total.toFixed(2)}`}
                  </button>
                ) : (
                  <span className="px-3 py-1.5 text-[12.5px]" style={{ color: "var(--text-dim)" }}>Nothing new to save</span>
                )}
              </div>
            </div>

            {preview.problems.length > 0 && (
              <Notice tone="warning">
                <div className="font-semibold mb-1">{preview.problems.length} {preview.problems.length === 1 ? "order isn't" : "orders aren't"} saved:</div>
                {preview.problems.map((p) => <div key={p.order} className="text-[11.5px]">{p.order}: {p.reason}</div>)}
              </Notice>
            )}

            {preview.duplicates.length > 0 && (
              <div className="text-[12px] mb-2" style={{ color: "var(--text-dim)" }}>
                {preview.duplicates.length} {preview.duplicates.length === 1 ? "order is" : "orders are"} already on an earlier invoice, so {preview.duplicates.length === 1 ? "it's" : "they're"} skipped and the first amount stays.{" "}
                <button className="underline" style={{ color: "#85b3ee" }} onClick={() => setShowDupes((v) => !v)}>{showDupes ? "Hide" : "Show"}</button>
                {showDupes && (
                  <table className="w-full text-[12px] mt-2">
                    <thead><tr><th className={TH}>Store</th><th className={TH}>Order</th><th className={TH}>First invoice</th><th className={`${TH} text-right`}>Kept (first)</th><th className={`${TH} text-right`}>On this file</th></tr></thead>
                    <tbody>
                      {preview.duplicates.map((d) => (
                        <tr key={d.store + d.order_name} style={ROW_BORDER}>
                          <td className={TD}>{storeLabel(d.store)}</td>
                          <td className={TD}>{d.order_name}</td>
                          <td className={TD} style={{ color: "var(--text-dim)" }}>{d.first_file} · {fmtWhen(d.first_uploaded)}</td>
                          <td className={`${TD} text-right`}>${d.first_usd.toFixed(2)}</td>
                          <td className={`${TD} text-right`} style={{ color: Math.abs(d.billed_usd - d.first_usd) > 0.009 ? "var(--orange)" : "var(--text-dim)" }}>${d.billed_usd.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {preview.orders.length > 0 && (
              <div className="overflow-x-auto max-h-[420px]">
                <table className="w-full text-[12.5px]">
                  <thead><tr><th className={TH}>Store</th><th className={TH}>Order</th><th className={TH}>Order day</th><th className={TH}>Products</th><th className={`${TH} text-right`}>On invoice</th><th className={`${TH} text-right`}>COGS (USD)</th></tr></thead>
                  <tbody>
                    {preview.orders.map((o) => (
                      <tr key={o.store + o.order_name} style={ROW_BORDER}>
                        <td className={TD}>{storeLabel(o.store)}</td>
                        <td className={TD}>{o.order_name}</td>
                        <td className={TD}>{o.order_date || "—"}</td>
                        <td className={TD} style={{ color: "var(--text-dim)", maxWidth: 380 }}><div className="truncate" title={o.products}>{o.products}</div></td>
                        <td className={`${TD} text-right`}>{o.currency === "EUR" && o.billed_eur != null ? `€${o.billed_eur.toFixed(2)}` : `$${o.billed_usd.toFixed(2)}`}</td>
                        <td className={`${TD} text-right font-semibold`}>${o.billed_usd.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Quotes for orders not paid yet */}
        <div className="mt-4 rounded-xl p-3" style={{ border: "1px solid rgba(255,255,255,0.08)" }}>
          {/* The explanation sits in the button's title (hover), not on the page (owner, 17 Dec 2026: "to many text") */}
          <button className="text-[13px] font-semibold" onClick={() => setQOpen((v) => !v)}
            title="Each order then uses USAdrop's exact quote as COGS until its invoice is in, and each product gets its USAdrop price.">{qOpen ? "▾" : "▸"} Paste USAdrop&apos;s order list (quotes, not paid yet)</button>
          {qOpen && (
            <div className="mt-2">
              <textarea value={qText} onChange={(e) => { setQText(e.target.value); setQPreview(null) }} rows={6} placeholder="Select the orders on USAdrop's Orders page, copy and paste them here" className="w-full rounded-lg p-2 text-[12px]" style={{ background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.12)" }} />
              <div className="flex gap-2 mt-2 items-center">
                <button onClick={readQuotes} disabled={!qText.trim() || !!qBusy} className="px-3 py-1.5 rounded-lg text-[12.5px]" style={{ border: "1px solid rgba(255,255,255,0.15)", opacity: !qText.trim() || qBusy ? 0.5 : 1 }}>{qBusy === "reading" ? "Reading…" : "Check"}</button>
                {qPreview && qPreview.orders.length > 0 && (
                  <button onClick={saveQuotes} disabled={!!qBusy} className="px-4 py-1.5 rounded-lg text-[12.5px] font-semibold" style={{ background: "var(--green)", color: "#fff", opacity: qBusy ? 0.6 : 1 }}>
                    {qBusy === "saving" ? "Saving…" : `Save ${qPreview.orders.length} quoted orders · $${qPreview.orders.reduce((s, o) => s + o.amount_usd, 0).toFixed(2)}`}
                  </button>
                )}
              </div>
              {qMsg && <div className="mt-2"><Notice tone={qMsg.tone}>{qMsg.text}</Notice></div>}
              {qPreview && qPreview.problems.length > 0 && (
                <div className="mt-2"><Notice tone="warning">{qPreview.problems.map((p) => <div key={p.order} className="text-[11.5px]">{p.order}: {p.reason}</div>)}</Notice></div>
              )}
              {qPreview && qPreview.orders.length > 0 && (
                <div className="overflow-x-auto max-h-[360px] mt-2">
                  <table className="w-full text-[12px]">
                    <thead><tr><th className={TH}>Store</th><th className={TH}>Order</th><th className={TH}>Day</th><th className={TH}>Items (USD each)</th><th className={`${TH} text-right`}>Quote</th></tr></thead>
                    <tbody>
                      {qPreview.orders.map((o) => (
                        <tr key={o.store + o.order} style={ROW_BORDER}>
                          <td className={TD}>{storeLabel(o.store)}</td>
                          <td className={TD}>{o.order}</td>
                          <td className={TD}>{o.date || "—"}</td>
                          <td className={TD} style={{ color: "var(--text-dim)" }}>{o.lines.map((l, i) => <div key={i} className="truncate max-w-[520px]" title={l.title}>{l.qty}× {l.title.slice(0, 48)}{l.variant ? ` (${l.variant})` : ""} · ${l.unit_usd.toFixed(2)}{l.product_id ? "" : " · product not found"}</div>)}</td>
                          <td className={`${TD} text-right font-semibold`}>${o.amount_usd.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Not paid yet */}
        {open.length > 0 && (
          <div className="mt-4 text-[12px]" style={{ color: "var(--text-dim)" }}>
            <span style={{ color: "var(--text)" }}>{open.length} USAdrop {open.length === 1 ? "order isn't" : "orders aren't"} paid yet</span> (not on an invoice) · {open.filter((o) => o.shipped).length} with tracking (USAdrop ships only after payment) · oldest waiting {oldest} {oldest === 1 ? "day" : "days"}.{" "}
            <button className="underline" style={{ color: "#85b3ee" }} onClick={() => setShowOpen((v) => !v)}>{showOpen ? "Hide" : "Show"} them</button>
            {open.some((o) => o.quote_order) && (
              <button className="ml-3 px-2.5 py-1 rounded-lg text-[12px] font-semibold" style={{ background: "var(--green)", color: "#fff", opacity: paying ? 0.6 : 1 }} disabled={!!paying} onClick={() => markPaid("all")}>
                {paying === "all" ? "Marking…" : `Mark ${open.filter((o) => o.quote_order).length} quoted orders paid`}
              </button>
            )}
            {showOpen && (
              <div className="overflow-x-auto mt-2 max-h-[420px]">
                <table className="w-full text-[12.5px]">
                  <thead><tr><th className={TH}>Waiting</th><th className={TH}>Store</th><th className={TH}>Order</th><th className={TH}>Order day</th><th className={TH}>Tracking</th><th className={`${TH} text-right`}>Known COGS</th><th className={TH}>Note</th><th className={TH}></th></tr></thead>
                  <tbody>
                    {open.map((o) => (
                      <tr key={o.store + o.order} style={ROW_BORDER}>
                        <td className={`${TD} font-semibold`} style={{ color: waitColor(o.days) }}>{o.days === 0 ? "today" : `${o.days} ${o.days === 1 ? "day" : "days"}`}</td>
                        <td className={TD}>{storeLabel(o.store)}</td>
                        <td className={TD}>{o.order}</td>
                        <td className={TD}>{o.date}</td>
                        <td className={TD} style={{ color: o.shipped ? "var(--orange)" : "var(--text-dim)" }}>{o.shipped ? "Added (not shipped until paid)" : "No tracking yet"}</td>
                        <td className={`${TD} text-right`}>${o.estimate_usd.toFixed(2)}</td>
                        <td className={TD} style={{ color: "var(--text-dim)" }}>{o.quote_order ? "USAdrop's quote for this order" : o.unquoted ? `${o.unquoted} item${o.unquoted === 1 ? "" : "s"} without a USAdrop price ($0)` : "USAdrop prices"}</td>
                        <td className={TD}>{o.quote_order && <button className="underline" style={{ color: "#85b3ee" }} disabled={!!paying} onClick={() => markPaid([`${o.store}|${o.order.replace(/\D/g, "")}`])}>{paying === `${o.store}|${o.order.replace(/\D/g, "")}` ? "…" : "Mark paid"}</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
        {saved?.openError && <div className="mt-3 text-[11.5px]" style={{ color: "var(--text-dim)" }}>Couldn&apos;t list the orders not paid yet: {saved.openError}</div>}
      </Panel>
    </div>
  )
}
