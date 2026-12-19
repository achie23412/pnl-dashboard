"use client"
// Warning: Google still spends on products that are drafts in Shopify (owner, 18 Dec 2026). Read only; shown only when
// there is something (or when the check couldn't run).
import { useEffect, useState } from "react"
import { More } from "@/components/Section"
import { STORE_COLORS, storeLabel } from "@/lib/constants"
import type { DraftedSpend } from "@/lib/drafted-spend"

type Res = { from?: string; to?: string; checked_at?: string; total?: number; products: DraftedSpend[]; error?: string }
const eur = (n: number) => `€${n.toFixed(2)}`
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })

export function DraftedSpendPanel() {
  const [res, setRes] = useState<Res | null>(null)
  useEffect(() => {
    fetch("/api/product-actions/drafted-spend", { cache: "no-store" })
      .then((r) => r.json()).then(setRes)
      .catch((e) => setRes({ products: [], error: String(e?.message || e) }))
  }, [])
  if (!res || (!res.error && !res.products.length)) return null
  const list = res.products
  return (
    <div className="rounded-2xl p-4 mb-4" style={{ background: "var(--bg-elevated)", border: "1px solid color-mix(in srgb, var(--red) 45%, transparent)" }}>
      <div className="text-[13px] font-semibold" style={{ color: list.length ? "var(--red)" : "var(--text)" }}>Google still spends on drafted products</div>
      {res.error ? (
        <div className="text-[12px] mt-1" style={{ color: "var(--text-dim)" }}>Couldn&apos;t check: {res.error}</div>
      ) : (
        <>
          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>
            {list.length} product{list.length === 1 ? "" : "s"}, {eur(res.total || 0)} Google spend after they became drafts in Shopify (last 7 days). A draft isn&apos;t on the Online Store, so these clicks can&apos;t buy.
          </div>
          <More label="What to do" className="mt-0.5">
            Look the product up in Merchant Center (Products). If it&apos;s still active there, Shopify&apos;s Google channel didn&apos;t take it out: exclude it in the Google Ads campaign so the spend stops, and check it again here tomorrow. Spend on the day of the draft itself isn&apos;t counted (it was live for part of that day).
          </More>
          <div className="mt-2 text-[12px]">
            {list.map((p) => (
              <div key={`${p.store}|${p.pid}`} className="py-1 border-t" style={{ borderColor: "rgba(255,255,255,0.06)" }}>
                <span style={{ color: STORE_COLORS[p.store] || "var(--text)" }}>●</span> {storeLabel(p.store)} · <span style={{ color: "var(--text)" }}>{p.title}</span>:{" "}
                <b style={{ color: "var(--red)" }}>{eur(p.spend)}</b> on {p.days} day{p.days === 1 ? "" : "s"} after the draft (last {day(p.lastDay)}), {p.clicks} click{p.clicks === 1 ? "" : "s"}, {p.conversions > 0 ? `${+p.conversions.toFixed(1)} sale${p.conversions === 1 ? "" : "s"} in Google` : "no sale"}
                <span style={{ color: "var(--text-dim)" }}> · {p.status} {p.sinceDay ? `since ${day(p.sinceDay)}` : "(date not known)"}</span>
              </div>
            ))}
          </div>
          {res.checked_at && <div className="text-[11px] mt-2" style={{ color: "var(--text-dim)" }}>Google read {new Date(res.checked_at).toLocaleTimeString("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit" })}</div>}
        </>
      )}
    </div>
  )
}
