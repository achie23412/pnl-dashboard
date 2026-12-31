"use client"
// The USAdrop orders that aren't on an uploaded invoice yet (not paid), and how many days each has been waiting
// (owner, 12 Dec 2026). Opened from the "Orders not paid yet" card on the Daily Report.
// "With tracking" = fulfilled in Shopify. USAdrop adds the tracking number before payment but buys and ships nothing
// until it's paid, so those customers wait on our payment.
import { storeLabel } from "@/lib/constants"
import { useEffect, useState } from "react"
import Link from "next/link"
import { Badge, TH, TD, ROW_BORDER } from "@/components/ui"
import { tidyDay } from "@/lib/tidy-number"

export type UnpaidOrder = { store: string; date: string; order: string; cogs_usd: number; unquoted: number; invoiced: boolean; quote_order?: boolean; shipped?: boolean; needs_quote?: boolean }
// Owner, 14 Dec 2026: the one rule for "not quoted" (same as the server's needs_quote)
export const needsQuote = (o: UnpaidOrder) => o.needs_quote ?? (!o.invoiced && !o.quote_order && (o.unquoted || 0) > 0)

const DAY = 86400000
const todayIso = () => new Date().toISOString().slice(0, 10)
// Whole days from the order day to today (both plain dates, so no time-of-day shift)
export const daysWaiting = (date: string) => Math.max(0, Math.round((Date.parse(todayIso()) - Date.parse(date.slice(0, 10))) / DAY))
const waitColor = (d: number) => (d >= 3 ? "var(--red)" : d >= 1 ? "var(--orange)" : "var(--text-dim)")

export function UnpaidOrdersModal({ open, onClose, periodOrders, periodLabel, storeFilter }: {
  open: boolean
  onClose: () => void
  periodOrders: UnpaidOrder[] // USAdrop orders of the selected days (paid and unpaid)
  periodLabel: string
  storeFilter: (store: string) => boolean
}) {
  const [scope, setScope] = useState<"period" | "all">("period")
  const [all, setAll] = useState<UnpaidOrder[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  // Marked "Not USAdrop" here (paid/shipped via ShipGoods): hidden right away, the server drops it everywhere
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const markNotOurs = async (o: UnpaidOrder) => {
    if (!confirm(`${storeLabel(o.store)} ${o.order} was not fulfilled by USAdrop (paid and shipped via ShipGoods)?\n\nIt leaves the USAdrop COGS and this list, and its ShipGoods bill counts once ShipGoods bills it.`)) return
    setBusy(o.store + o.order)
    const r = await fetch("/api/usadrop-not-ours", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store: o.store, order: o.order, on: true }) }).then((x) => x.json()).catch((e) => ({ error: String(e) }))
    setBusy(null)
    if (r.error) { alert(`Couldn't save: ${r.error}`); return }
    setHidden((h) => new Set(h).add(`${o.store}|${o.order}`))
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose() }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, onClose])

  // All unpaid USAdrop orders of the last 45 days (same fast list), loaded when that tab is opened
  useEffect(() => {
    if (!open || scope !== "all" || all) return
    const from = new Date(Date.now() - 45 * DAY).toISOString().slice(0, 10)
    fetch(`/api/usadrop-cogs?from=${from}&to=${todayIso()}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => { if (j.error) setErr(j.error); else setAll((j.orders || []) as UnpaidOrder[]) })
      .catch((e) => setErr(String(e)))
  }, [open, scope, all])

  if (!open) return null
  const source = scope === "period" ? periodOrders : all || []
  // Not quoted yet (owner, 12 Dec 2026): no USAdrop quote and no invoice, so its cost isn't known
  const rows = source.filter((o) => needsQuote(o) && storeFilter(o.store) && !hidden.has(`${o.store}|${o.order}`))
    .map((o) => ({ ...o, days: daysWaiting(o.date) }))
    .sort((a, b) => b.days - a.days || a.store.localeCompare(b.store) || a.order.localeCompare(b.order))

  const byStore = new Map<string, { n: number; tracking: number; oldest: number; usd: number; missing: number }>()
  for (const o of rows) {
    const s = byStore.get(o.store) || { n: 0, tracking: 0, oldest: 0, usd: 0, missing: 0 }
    s.n++; if (o.shipped) s.tracking++; s.oldest = Math.max(s.oldest, o.days); s.usd += o.cogs_usd; s.missing += o.unquoted || 0
    byStore.set(o.store, s)
  }
  const knownUsd = rows.reduce((s, o) => s + o.cogs_usd, 0)
  const missing = rows.reduce((s, o) => s + (o.unquoted || 0), 0)
  const loadingAll = scope === "all" && !all && !err

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 md:p-10" style={{ background: "rgba(0,0,0,0.6)" }} onClick={onClose}>
      <div className="w-full max-w-[980px] max-h-[85vh] overflow-hidden flex flex-col rounded-2xl" style={{ background: "var(--panel, #141414)", border: "1px solid rgba(255,255,255,0.08)" }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 px-5 pt-5 pb-3">
          <div>
            <div className="text-[17px] font-semibold">Orders with an item USAdrop hasn&apos;t quoted yet</div>
            <div className="text-[12px] mt-1" style={{ color: "var(--text-dim)" }}>
              No quote from USAdrop and no invoice yet. Their COGS counts saved USAdrop prices only (an item without a price counts $0), so COGS isn&apos;t final until USAdrop quotes or bills them. Paste USAdrop&apos;s order list (Product Actions → Numbers → USAdrop invoices) to fill them in. Orders whose items all have a USAdrop price are not here: their COGS is final. After 3 days without a quote, USAdrop gets a message in #usadrop-open-orders. Paid via ShipGoods instead? Click Not USAdrop.
              &quot;With tracking&quot; = USAdrop added a tracking number; it buys and ships nothing until it&apos;s paid.
            </div>
          </div>
          <button onClick={onClose} className="text-[20px] leading-none px-2" style={{ color: "var(--text-dim)" }} aria-label="Close">×</button>
        </div>

        <div className="flex flex-wrap items-center gap-2 px-5 pb-3">
          {(["period", "all"] as const).map((s) => (
            <button key={s} onClick={() => setScope(s)} className="px-3 py-1 rounded-full text-[12px]"
              style={{ background: scope === s ? "rgba(255,255,255,0.12)" : "transparent", border: "1px solid rgba(255,255,255,0.1)" }}>
              {s === "period" ? periodLabel : "All, last 45 days"}
            </button>
          ))}
          {!loadingAll && (
            <span className="text-[12px] ml-1" style={{ color: "var(--text-dim)" }}>
              {rows.length} not quoted · {rows.filter((o) => o.shipped).length} with tracking · ${knownUsd.toFixed(2)} known{missing ? ` · ${missing} item${missing === 1 ? "" : "s"} without a USAdrop price` : ""}
            </span>
          )}
        </div>

        {byStore.size > 0 && (
          <div className="flex flex-wrap gap-2 px-5 pb-3">
            {Array.from(byStore).map(([store, s]) => (
              <Badge key={store} tone={s.oldest >= 3 ? "red" : "amber"} title={`${s.tracking} with tracking · $${s.usd.toFixed(2)} known${s.missing ? ` · ${s.missing} items without a USAdrop price` : ""}`}>
                {store}: {s.n} · oldest {s.oldest} {s.oldest === 1 ? "day" : "days"}
              </Badge>
            ))}
          </div>
        )}

        <div className="overflow-auto px-2 pb-2">
          {err && <div className="px-3 py-4 text-[12.5px]" style={{ color: "var(--red)" }}>Couldn&apos;t load the orders: {err}</div>}
          {loadingAll && <div className="px-3 py-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>Loading…</div>}
          {!loadingAll && !err && rows.length === 0 && <div className="px-3 py-6 text-[13px]" style={{ color: "var(--green)" }}>Every USAdrop order here is billed, quoted or fully priced: COGS is final.</div>}
          {rows.length > 0 && (
            <table className="w-full text-[12.5px]">
              <thead><tr>
                <th className={TH}>Waiting</th><th className={TH}>Store</th><th className={TH}>Order</th><th className={TH}>Order day</th>
                <th className={TH}>Tracking</th><th className={`${TH} text-right`}>Known COGS</th><th className={TH}>Note</th><th className={TH}></th>
              </tr></thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.store + o.order} style={ROW_BORDER}>
                    <td className={`${TD} font-semibold`} style={{ color: waitColor(o.days) }}>{o.days === 0 ? "today" : `${o.days} ${o.days === 1 ? "day" : "days"}`}</td>
                    <td className={`${TD} whitespace-nowrap`}>{storeLabel(o.store)}</td>
                    <td className={TD}>{o.order}</td>
                    <td className={TD}>{tidyDay(o.date)}</td>
                    <td className={TD} style={{ color: o.shipped ? "var(--orange)" : "var(--text-dim)" }}>{o.shipped ? "Added (not shipped until paid)" : "No tracking yet"}</td>
                    <td className={`${TD} text-right`}>${o.cogs_usd.toFixed(2)}</td>
                    <td className={TD} style={{ color: "var(--text-dim)" }}>{o.unquoted ? `${o.unquoted} item${o.unquoted === 1 ? "" : "s"} without a USAdrop price ($0)` : "USAdrop prices"}</td>
                    <td className={`${TD} text-right whitespace-nowrap`}>
                      <button onClick={() => markNotOurs(o)} disabled={busy === o.store + o.order} className="text-[11.5px] underline" style={{ color: "var(--text-dim)" }} title="Paid and shipped via ShipGoods, not USAdrop">{busy === o.store + o.order ? "Saving…" : "Not USAdrop"}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="px-5 py-3 text-[12px] flex justify-between gap-3" style={{ borderTop: "1px solid rgba(255,255,255,0.06)", color: "var(--text-dim)" }}>
          <span>Paid the invoice? Drop it in and these orders move to paid.</span>
          <Link href="/product-actions?tab=numbers#usadrop-invoices" className="underline" style={{ color: "#64b5ff" }}>Upload invoice →</Link>
        </div>
      </div>
    </div>
  )
}
