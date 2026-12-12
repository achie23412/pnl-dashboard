"use client"
import { useEffect, useState } from "react"
import Link from "next/link"

type Row = { store: string; quote_over?: number; quote_over_usd?: number; quote_under?: number; quote_under_usd?: number }

// COGS use the ShipGoods quotation sheet. Owner, 12 Dec 2026: only warn when ShipGoods billed an item ABOVE its quote
// (billed below = in our favour, no warning), and the warning can be closed with ×. Closing hides exactly this
// finding (stores, item counts, amounts); a new or bigger overcharge shows again.
const KEY = "quote-over-dismissed"

export function QuoteMismatchBanner({ rows }: { rows: Row[] | null | undefined }) {
  const [dismissed, setDismissed] = useState<string | null>(null)
  useEffect(() => { try { setDismissed(localStorage.getItem(KEY)) } catch {} }, [])

  if (!rows?.length) return null
  const by = new Map<string, { over: number; overUsd: number }>()
  for (const r of rows) {
    if (!r.quote_over) continue
    const c = by.get(r.store) || { over: 0, overUsd: 0 }
    c.over += r.quote_over || 0
    c.overUsd += r.quote_over_usd || 0
    by.set(r.store, c)
  }
  if (!by.size) return null
  const entries = Array.from(by.entries()).sort(([a], [b]) => a.localeCompare(b))
  const sig = entries.map(([s, c]) => `${s}:${c.over}:${c.overUsd.toFixed(2)}`).join("|")
  if (dismissed === sig) return null
  const parts = entries.map(([store, c]) => `${store}: ${c.over} item${c.over === 1 ? "" : "s"} billed above quote (+$${c.overUsd.toFixed(2)})`)
  const close = () => { try { localStorage.setItem(KEY, sig) } catch {}; setDismissed(sig) }

  return (
    <div
      className="rounded-lg px-3 py-2 mb-3 text-[12.5px] flex items-start gap-2 flex-wrap"
      style={{ background: "rgba(245,158,11,0.08)", borderLeft: "2px solid #f59e0b", color: "var(--text)" }}
    >
      <span className="font-semibold" style={{ color: "#f59e0b" }}>ShipGoods billed above the quote</span>
      <span className="flex-1" style={{ color: "var(--text-muted)" }}>
        {parts.join(" · ")}. COGS here use the quote. Let the supplier know.
      </span>
      <Link href="/cogs-invoices" className="font-semibold" style={{ color: "#64b5ff" }}>
        Message supplier →
      </Link>
      <button onClick={close} title="Hide this warning (it comes back if there's a new overcharge)" aria-label="Hide" className="px-1 text-[16px] leading-none" style={{ color: "var(--text-dim)" }}>×</button>
    </div>
  )
}
