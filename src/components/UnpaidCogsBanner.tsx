"use client"
import Link from "next/link"
import { useEffect, useState } from "react"

// Owner, 14 Dec 2026: a close (x) on this banner. Closed = hidden in this browser until the unpaid orders change
// (a new order, another count), then it shows again so nothing new is missed.
const HIDE_KEY = "unpaid-cogs-banner:closed"

// Owner, 12 Dec 2026: "put a warning when we haven't paid something yet, check if it has shipped".
// USAdrop orders not on an uploaded invoice yet are not paid. Their COGS counts USAdrop prices only (no estimates:
// an item without a price is $0), so profit for those days is too high until the invoice is uploaded.
// "Tracking added" = Shopify shows the order fulfilled. USAdrop (12 Dec 2026): it adds tracking numbers before payment,
// but buys and ships nothing until it's paid. So these orders are NOT shipped yet: they wait on our payment.
type Row = { store: string; unpaid?: number; unpaid_shipped?: number; unpaid_missing_items?: number }

export function UnpaidCogsBanner({ rows }: { rows: Row[] | null | undefined }) {
  const [closed, setClosed] = useState<string | null>(null)
  useEffect(() => { try { setClosed(localStorage.getItem(HIDE_KEY)) } catch { /* no storage */ } }, [])
  if (!rows?.length) return null
  const by = new Map<string, { unpaid: number; shipped: number; missing: number }>()
  for (const r of rows) {
    if (!r.unpaid) continue
    const c = by.get(r.store) || { unpaid: 0, shipped: 0, missing: 0 }
    c.unpaid += r.unpaid
    c.shipped += r.unpaid_shipped || 0
    c.missing += r.unpaid_missing_items || 0
    by.set(r.store, c)
  }
  if (!by.size) return null
  const total = Array.from(by.values()).reduce((s, c) => s + c.unpaid, 0)
  const sig = Array.from(by.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([st, c]) => `${st}:${c.unpaid}:${c.shipped}:${c.missing}`).join("|")
  if (closed === sig) return null
  const close = () => { try { localStorage.setItem(HIDE_KEY, sig) } catch { /* no storage */ } setClosed(sig) }
  return (
    <div className="relative mb-4 max-w-4xl rounded-xl pl-3 pr-8 py-2 text-[12px] leading-relaxed" style={{ background: "rgba(255,159,10,0.08)", border: "1px solid rgba(255,159,10,0.3)", color: "var(--text-dim)" }}>
      <button onClick={close} className="absolute top-1.5 right-2 w-5 h-5 rounded-md text-[13px] leading-none hover:bg-white/10" style={{ color: "var(--text-dim)" }} title="Close. It shows again when the unpaid orders change." aria-label="Close">✕</button>
      <span className="font-semibold" style={{ color: "var(--orange)" }}>Not quoted by USAdrop yet: </span>
      {total} order{total === 1 ? "" : "s"} in this period {total === 1 ? "isn't" : "aren't"} on an uploaded invoice.{" "}
      {Array.from(by.entries()).map(([store, c]) => (
        <span key={store} className="mr-2 inline-block">
          <span style={{ color: "var(--text)" }}>{store}</span>: {c.unpaid} ({c.shipped} with tracking, {c.unpaid - c.shipped} without){c.missing ? ` · ${c.missing} item${c.missing === 1 ? "" : "s"} without a USAdrop price ($0)` : ""}
        </span>
      ))}
      <br />
      No quote and no invoice from USAdrop yet: their COGS counts saved USAdrop prices only (no price = $0), so profit here can be too high until USAdrop quotes or bills them.{" "}
      <Link href="/product-actions?tab=numbers#usadrop-invoices" className="underline" style={{ color: "var(--accent)" }}>Paste quotes or upload invoice</Link>
    </div>
  )
}
