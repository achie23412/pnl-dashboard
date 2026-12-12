"use client"
import Link from "next/link"

// Owner, 12 Dec 2026: "put a warning when we haven't paid something yet, check if it has shipped".
// USAdrop orders not on an uploaded invoice yet are not paid. Their COGS counts USAdrop prices only (no estimates:
// an item without a price is $0), so profit for those days is too high until the invoice is uploaded.
// Shipped = Shopify shows the order fulfilled: that cost is definitely coming.
type Row = { store: string; unpaid?: number; unpaid_shipped?: number; unpaid_missing_items?: number }

export function UnpaidCogsBanner({ rows }: { rows: Row[] | null | undefined }) {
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
  return (
    <div className="mb-4 max-w-4xl rounded-xl px-3 py-2 text-[12px] leading-relaxed" style={{ background: "rgba(255,159,10,0.08)", border: "1px solid rgba(255,159,10,0.3)", color: "var(--text-dim)" }}>
      <span className="font-semibold" style={{ color: "var(--orange)" }}>Not paid to USAdrop yet: </span>
      {total} order{total === 1 ? "" : "s"} in this period {total === 1 ? "isn't" : "aren't"} on an uploaded invoice.{" "}
      {Array.from(by.entries()).map(([store, c]) => (
        <span key={store} className="mr-2 inline-block">
          <span style={{ color: "var(--text)" }}>{store}</span>: {c.unpaid} ({c.shipped} shipped, {c.unpaid - c.shipped} not shipped yet){c.missing ? ` · ${c.missing} item${c.missing === 1 ? "" : "s"} without a USAdrop price ($0)` : ""}
        </span>
      ))}
      <br />
      Their COGS counts USAdrop prices only, so profit here is too high until the invoice is uploaded. Shipped orders will be billed for sure.{" "}
      <Link href="/product-actions?tab=numbers" className="underline" style={{ color: "var(--accent)" }}>Upload invoice</Link>
    </div>
  )
}
