"use client"
import Link from "next/link"

type Row = { store: string; quote_over?: number; quote_over_usd?: number; quote_under?: number; quote_under_usd?: number }

// COGS use the ShipGoods quotation sheet; when ShipGoods billed an item above or below its quote,
// the quote or the bill is wrong, so the supplier should be told (COGS Invoices has the message).
export function QuoteMismatchBanner({ rows }: { rows: Row[] | null | undefined }) {
  if (!rows?.length) return null
  const by = new Map<string, { over: number; overUsd: number; under: number; underUsd: number }>()
  for (const r of rows) {
    if (!r.quote_over && !r.quote_under) continue
    const c = by.get(r.store) || { over: 0, overUsd: 0, under: 0, underUsd: 0 }
    c.over += r.quote_over || 0
    c.overUsd += r.quote_over_usd || 0
    c.under += r.quote_under || 0
    c.underUsd += r.quote_under_usd || 0
    by.set(r.store, c)
  }
  if (!by.size) return null
  const parts = Array.from(by.entries()).map(([store, c]) =>
    [
      c.over ? `${c.over} item${c.over === 1 ? "" : "s"} above quote (+$${c.overUsd.toFixed(2)})` : "",
      c.under ? `${c.under} item${c.under === 1 ? "" : "s"} below quote (−$${c.underUsd.toFixed(2)})` : "",
    ]
      .filter(Boolean)
      .map((t) => `${store}: ${t}`)
      .join(" · "),
  )
  return (
    <div
      className="rounded-lg px-3 py-2 mb-3 text-[12.5px] flex items-start gap-2 flex-wrap"
      style={{ background: "rgba(245,158,11,0.08)", borderLeft: "2px solid #f59e0b", color: "var(--text)" }}
    >
      <span className="font-semibold" style={{ color: "#f59e0b" }}>ShipGoods billed differently from the quote</span>
      <span className="flex-1" style={{ color: "var(--text-muted)" }}>
        {parts.join(" · ")}. COGS here use the quote. Let the supplier know.
      </span>
      <Link href="/cogs-invoices" className="font-semibold" style={{ color: "#64b5ff" }}>
        Message supplier →
      </Link>
    </div>
  )
}
