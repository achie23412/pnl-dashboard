"use client"
// Find an order (owner, 17 Dec 2026, Slack findings 9): order number, email or name → store, supplier, which Slack chat,
// and the cases on it with their status. Reads only (api/order-lookup).
import { useEffect, useRef, useState } from "react"

type Chat = { name: string; link: string | null }
type Result = {
  store: string; order: string; admin: string | null; created_at: string; customer: string | null; email: string | null; items: string[]
  fulfilled: boolean; cancelled: boolean; supplier: string; switch_from: string | null
  chats: { open_orders: Chat; order_updates: Chat; address: Chat }
  cases: { id: number; what: string; title: string; supplier: string; status: string; open: boolean; opened_at: string; slack: string | null }[]
  issues: { id: number; problem: string; status: string; product: string; created_at: string }[]
}
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" })

export function OrderLookup() {
  const [q, setQ] = useState("")
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<Result[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const run = useRef(0)
  const go = async (text = q) => {
    if (text.trim().length < 3) return
    const me = ++run.current
    setBusy(true); setErr(null); setRes(null)
    try {
      const r = await fetch(`/api/order-lookup?q=${encodeURIComponent(text.trim())}`, { cache: "no-store" })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      if (me === run.current) setRes(j.results || [])
    } catch (e) { if (me === run.current) setErr(e instanceof Error ? e.message : String(e)) }
    if (me === run.current) setBusy(false)
  }
  // Opened from the search in the menu: ?order=#1197 (new page) or the "find-order" event (this page is already open)
  useEffect(() => {
    const open = (text: string) => { setQ(text); go(text) }
    const first = new URLSearchParams(window.location.search).get("order")
    if (first) open(first)
    const on = (e: Event) => open(String((e as CustomEvent<string>).detail || ""))
    window.addEventListener("find-order", on)
    return () => window.removeEventListener("find-order", on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const chatLink = (c: Chat) => (c.link ? <a href={c.link} target="_blank" rel="noreferrer" style={{ color: "#85b3ee" }}>{c.name}</a> : <span>{c.name}</span>)
  return (
    <div className="glass rounded-2xl p-4 mb-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13.5px] font-semibold mr-1" style={{ color: "var(--text)" }}>Find an order</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") go() }} placeholder="#1197, 51096, email or customer name"
          className="flex-1 min-w-[220px] rounded-lg px-3 py-1.5 text-[13px]" style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }} />
        <button onClick={() => go()} disabled={busy || q.trim().length < 3} className="px-3 py-1.5 rounded-lg text-[12.5px] font-semibold disabled:opacity-50" style={{ background: "rgba(79,143,230,0.25)", color: "#cfe0f7" }}>
          {busy ? "Looking…" : "Find"}
        </button>
      </div>
      {err && <div className="mt-2 text-[12.5px]" style={{ color: "#f2555a" }}>{err}</div>}
      {res && !res.length && <div className="mt-2 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No order found in Walsh & Farley, Carter & Collins, Susan & Allen, Helen Downey or Lumé.</div>}
      {res && res.length > 0 && (
        <div className="mt-3 grid gap-2">
          {res.map((r) => (
            <div key={`${r.store}${r.order}`} className="rounded-lg p-3 text-[12.5px]" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)", color: "var(--text)" }}>
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-semibold">{r.order} · {r.store}</span>
                <span style={{ color: "var(--text-dim)" }}>{day(r.created_at)}{r.customer ? ` · ${r.customer}` : ""}{r.email ? ` · ${r.email}` : ""}</span>
                <span style={{ color: r.cancelled ? "#f2555a" : r.fulfilled ? "#4cc38a" : "#e0b94a" }}>{r.cancelled ? "cancelled" : r.fulfilled ? "shipped" : "not shipped"}</span>
                {r.admin && <a href={r.admin} target="_blank" rel="noreferrer" className="ml-auto" style={{ color: "#85b3ee" }}>Open in Shopify</a>}
              </div>
              <div className="mt-1">
                Ships with <b>{r.supplier}</b>{r.switch_from ? <span style={{ color: "var(--text-dim)" }}> (USAdrop from {r.switch_from})</span> : null}. Ask in {chatLink(r.chats.open_orders)} (not shipped, cancel, change), {chatLink(r.chats.order_updates)} (shipped: stuck, lost, returned) or {chatLink(r.chats.address)} (address).
              </div>
              {r.items.length > 0 && <div className="mt-1" style={{ color: "var(--text-dim)" }}>{r.items.join(" · ")}</div>}
              {r.cases.length > 0 && (
                <div className="mt-1.5 space-y-0.5">
                  {r.cases.map((c) => (
                    <div key={c.id}>
                      <span style={{ color: c.open ? "#e0b94a" : "var(--text-dim)" }}>{c.open ? "Open" : "Closed"}</span> · {c.what} ({c.supplier}): {c.status}
                      {c.slack && <a href={c.slack} target="_blank" rel="noreferrer" className="ml-1" style={{ color: "#85b3ee" }}>Slack thread</a>}
                    </div>
                  ))}
                </div>
              )}
              {r.issues.length > 0 && (
                <div className="mt-1.5 space-y-0.5">
                  {r.issues.map((i) => <div key={i.id}>USAdrop Issues #{i.id} · {i.problem} ({i.product}): {i.status.replace(/_/g, " ")}</div>)}
                </div>
              )}
              {!r.cases.length && !r.issues.length && <div className="mt-1" style={{ color: "var(--text-dim)" }}>No supplier case on this order.</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
