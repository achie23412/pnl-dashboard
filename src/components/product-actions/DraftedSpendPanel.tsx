"use client"
// Warning: Google still spends on products that are drafts in Shopify (owner, 18 Dec 2026). Read only; shown only when
// there is something (or when the check couldn't run).
import { useEffect, useState } from "react"
import { More } from "@/components/Section"
import { Chevron } from "@/components/motion"
import { STORE_COLORS, storeLabel } from "@/lib/constants"
import { useLiveReload } from "@/lib/live"
import type { DraftedSpend } from "@/lib/drafted-spend"

type Res = { from?: string; to?: string; checked_at?: string; total?: number; products: DraftedSpend[]; error?: string; note?: string }
const eur = (n: number) => `€${n.toFixed(2)}`
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })

export function DraftedSpendPanel() {
  const [res, setRes] = useState<Res | null>(null)
  const [all, setAll] = useState(false) // starts with the 4 that cost most
  // silent = reloads by itself: a failed read keeps the list on screen (audit, 22 Dec 2026)
  const load = (silent = false) =>
    fetch("/api/product-actions/drafted-spend", { cache: "no-store" })
      .then((r) => r.json() as Promise<Res>)
      .catch((e): Res => ({ products: [], error: String(e?.message || e) }))
      .then((next) => setRes((old) => (silent && old && !old.error && next.error ? old : next)))
  useEffect(() => { load() }, [])
  useLiveReload((reason) => (reason === "tick" ? undefined : load(true)))
  if (!res || (!res.error && !res.products.length)) return null
  const list = res.products
  return (
    <div className="glass rounded-2xl px-6 py-5 mb-4">
      <div className="text-[15px] font-medium flex items-center gap-2" style={{ color: "var(--text)" }}>{list.length > 0 && <span aria-hidden className="w-2 h-2 rounded-full" style={{ background: "var(--red)" }} />}Google still spends on drafted products</div>
      {res.error ? (
        <div className="text-[12px] mt-1" style={{ color: "var(--text-dim)" }}>Couldn&apos;t check: {res.error}</div>
      ) : (
        <>
          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>
            {list.length} product{list.length === 1 ? "" : "s"}, {eur(res.total || 0)} in the last 7 days. These clicks can&apos;t buy.
          </div>
          {res.note && <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>Not checked: {res.note}</div>}
          <More label="What to do" className="mt-0.5">
            A draft isn&apos;t on the Online Store. Look the product up in Merchant Center (Products). If it&apos;s still active there, Shopify&apos;s Google channel didn&apos;t take it out: exclude it in the Google Ads campaign so the spend stops, and check it again here tomorrow. Spend on the day of the draft itself isn&apos;t counted (it was live for part of that day).
          </More>
          <div className="mt-2 text-[12px]">
            {(all ? list : list.slice(0, 4)).map((p) => (
              <div key={`${p.store}|${p.pid}`} className="flex items-center gap-2.5 py-2 border-t" style={{ borderColor: "rgba(255,255,255,0.06)", color: "var(--text-muted)" }}
                title={`Spent on ${p.days} day${p.days === 1 ? "" : "s"} after the draft (last ${day(p.lastDay)}), ${p.conversions > 0 ? `${+p.conversions.toFixed(1)} sale${p.conversions === 1 ? "" : "s"} in Google` : "no sale"}`}>
                <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: STORE_COLORS[p.store] || "var(--text)" }} />
                <span className="w-[120px] shrink-0 truncate">{storeLabel(p.store)}</span>
                <span className="min-w-0 flex-1 truncate" style={{ color: "var(--text)" }}>{p.title}</span>
                <span className="shrink-0 hidden sm:inline" style={{ color: "var(--text-dim)" }}>{p.clicks} click{p.clicks === 1 ? "" : "s"} · {p.status} {p.sinceDay ? `since ${day(p.sinceDay)}` : "(date not known)"}</span>
                <span className="shrink-0 w-[64px] text-right tabular-nums" style={{ color: "var(--red)" }}>{eur(p.spend)}</span>
              </div>
            ))}
            {list.length > 4 && (
              <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="w-full min-h-[40px] text-[12.5px] inline-flex items-center justify-center gap-1.5 border-t" style={{ borderColor: "rgba(255,255,255,0.06)", color: "#64b5ff" }}>{all ? "Show only the first 4" : `Show all ${list.length}`}<Chevron open={all} size={13} /></button>
            )}
          </div>
          {res.checked_at && <div className="text-[11px] mt-2" style={{ color: "var(--text-dim)" }}>Google read {new Date(res.checked_at).toLocaleTimeString("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit" })}</div>}
        </>
      )}
    </div>
  )
}
