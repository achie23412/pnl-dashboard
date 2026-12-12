"use client"
// Upload USAdrop's invoice (.xlsx or .csv): each billed order's real amount becomes its COGS (owner, 12 Dec 2026).
// Step 1 reads the file and shows what it found (store, order, billed $, any order it can't place); step 2 saves.
import { useEffect, useRef, useState } from "react"
import { Panel, Notice, Badge, TH, TD, ROW_BORDER } from "@/components/ui"

type Order = { store: string; order_name: string; order_date: string | null; paid_date?: string | null; billed_usd: number; billed_eur: number | null; currency: string; products?: string }
type Problem = { order: string; reason: string }
type Open = { store: string; order: string; date: string; estimate_usd: number; unquoted: number; shipped?: boolean; fulfillment?: string | null }

export function UsadropInvoiceUpload() {
  const fileRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState<"" | "reading" | "saving">("")
  const [preview, setPreview] = useState<{ orders: Order[]; problems: Problem[] } | null>(null)
  const [msg, setMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null)
  const [saved, setSaved] = useState<{ count: number; total: number; open: Open[]; openError?: string | null; error?: string } | null>(null)
  const [showOpen, setShowOpen] = useState(false)

  const loadSaved = () => fetch("/api/usadrop-invoices", { cache: "no-store" }).then((r) => r.json())
    .then((j) => setSaved({ count: j.billed_count || 0, total: j.billed_usd || 0, open: j.open || [], openError: j.open_error, error: j.error }))
    .catch(() => {})
  useEffect(() => { loadSaved() }, [])

  const send = async (f: File, previewOnly: boolean) => {
    const fd = new FormData()
    fd.append("file", f)
    const r = await fetch(`/api/usadrop-invoices${previewOnly ? "?preview=1" : ""}`, { method: "POST", body: fd })
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
    return j as { orders: Order[]; problems: Problem[]; saved?: number }
  }

  const pick = async (f: File | null) => {
    setFile(f); setPreview(null); setMsg(null)
    if (!f) return
    setBusy("reading")
    try { setPreview(await send(f, true)) } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setBusy("")
  }
  const save = async () => {
    if (!file) return
    setBusy("saving")
    try {
      const j = await send(file, false)
      setMsg({ tone: "success", text: `Saved ${j.saved} billed ${j.saved === 1 ? "order" : "orders"}. Their COGS is now what USAdrop billed.` })
      setPreview(null); setFile(null)
      if (fileRef.current) fileRef.current.value = ""
      loadSaved()
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setBusy("")
  }

  const total = preview ? preview.orders.reduce((s, o) => s + o.billed_usd, 0) : 0
  return (
    <Panel
      title="USAdrop invoices"
      sub="Upload USAdrop's invoice (.xlsx or .csv). Each billed order then uses the exact amount as its COGS, instead of the product price × quantity. Euros are turned into dollars at the ECB rate of the payment day."
      right={saved && !saved.error ? (
        <div className="flex flex-wrap gap-2">
          <Badge tone="green" title="COGS of these orders is exactly what USAdrop billed">Billed: {saved.count} orders · ${saved.total.toFixed(2)}</Badge>
          <Badge tone="amber" title="USAdrop orders of the last 45 days without an invoice yet: not paid yet. Amount = USAdrop prices only; items without a price count $0">
            Not paid yet: {saved.open.length} orders ({saved.open.filter((o) => o.shipped).length} with tracking, waiting for payment) · ${saved.open.reduce((s, o) => s + o.estimate_usd, 0).toFixed(2)} known
          </Badge>
        </div>
      ) : undefined}
      className="mb-4"
    >
      {saved?.error && <Notice tone="warning">{saved.error}.</Notice>}
      {saved && saved.open.length > 0 && (
        <div className="mb-3 text-[12px]" style={{ color: "var(--text-dim)" }}>
          {saved.open.length} USAdrop {saved.open.length === 1 ? "order isn't" : "orders aren't"} on an invoice yet, so not paid yet. Their COGS counts USAdrop prices only (an item without a price counts $0) until its invoice is uploaded. "Tracking added" = Shopify shows it fulfilled. USAdrop adds the tracking number before payment, but buys and ships nothing until it's paid (USAdrop, 12 Dec 2026), so these orders wait on our payment.{" "}
          <button className="underline" style={{ color: "#64b5ff" }} onClick={() => setShowOpen((v) => !v)}>{showOpen ? "Hide" : "Show"} them</button>
          {showOpen && (
            <div className="overflow-x-auto mt-2">
              <table className="w-full text-[12.5px]">
                <thead><tr><th className={TH}>Store</th><th className={TH}>Order</th><th className={TH}>Order day</th><th className={TH}>Tracking</th><th className={`${TH} text-right`}>Known COGS</th><th className={TH}>Note</th></tr></thead>
                <tbody>
                  {saved.open.map((o) => (
                    <tr key={o.store + o.order} style={ROW_BORDER}>
                      <td className={TD}>{o.store}</td>
                      <td className={TD}>{o.order}</td>
                      <td className={TD}>{o.date}</td>
                      <td className={TD} style={{ color: o.shipped ? "var(--orange)" : "var(--text-dim)" }}>{o.shipped ? (o.fulfillment === "PARTIALLY_FULFILLED" ? "Partly added (not shipped until paid)" : "Added (not shipped until paid)") : "No tracking yet"}</td>
                      <td className={`${TD} text-right`}>${o.estimate_usd.toFixed(2)}</td>
                      <td className={TD} style={{ color: "var(--text-dim)" }}>{o.unquoted ? `${o.unquoted} item${o.unquoted === 1 ? "" : "s"} without a USAdrop price` : "From USAdrop prices"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {saved?.openError && <div className="mb-3 text-[11.5px]" style={{ color: "var(--text-dim)" }}>Couldn&apos;t list the orders not billed yet: {saved.openError}</div>}
      <div className="flex flex-wrap items-center gap-3">
        <input ref={fileRef} type="file" accept=".xlsx,.csv" disabled={!!busy} onChange={(e) => pick(e.target.files?.[0] || null)} className="text-[12.5px]" />
        {busy === "reading" && <span className="text-[12px]" style={{ color: "var(--text-dim)" }}>Reading…</span>}
        {preview && preview.orders.length > 0 && (
          <button onClick={save} disabled={!!busy} className="px-3 py-1.5 rounded-lg text-[12.5px] font-semibold" style={{ background: "var(--green)", color: "#fff", opacity: busy ? 0.6 : 1 }}>
            {busy === "saving" ? "Saving…" : `Save ${preview.orders.length} orders ($${total.toFixed(2)})`}
          </button>
        )}
      </div>
      {msg && <div className="mt-3"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      {preview && (
        <div className="mt-3">
          {preview.problems.length > 0 && (
            <Notice tone="warning">
              <div className="font-semibold mb-1">{preview.problems.length} {preview.problems.length === 1 ? "order isn't" : "orders aren't"} saved:</div>
              {preview.problems.map((p) => <div key={p.order} className="text-[11.5px]">{p.order}: {p.reason}</div>)}
            </Notice>
          )}
          {preview.orders.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-[12.5px]">
                <thead><tr><th className={TH}>Store</th><th className={TH}>Order</th><th className={TH}>Order day</th><th className={TH}>Products</th><th className={`${TH} text-right`}>On invoice</th><th className={`${TH} text-right`}>COGS (USD)</th></tr></thead>
                <tbody>
                  {preview.orders.map((o) => (
                    <tr key={o.store + o.order_name} style={ROW_BORDER}>
                      <td className={TD}>{o.store}</td>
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
    </Panel>
  )
}
