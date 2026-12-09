"use client"
// Google feed change limit for today, per Google store: at most 10% of the store's feed products may
// change per day (price, title, photo, draft, publish; counted on GMC Health, including changes made
// in Shopify outside the dashboard). Shown on every page that changes the feed.
import { useCallback, useEffect, useState } from "react"
import { useLiveReload } from "@/lib/live"
import { STORE_COLORS } from "@/lib/constants"

type Usage = { store: string; limit: number; changed: number; drafts: number; max_drafts: number; outside: number }

export function FeedLimitBar({ className = "mb-4" }: { className?: string }) {
  const [rows, setRows] = useState<Usage[] | null>(null)
  const load = useCallback(() => fetch("/api/gmc-health?usage=1", { cache: "no-store" }).then((r) => r.json()).then((j) => { if (Array.isArray(j.stores)) setRows(j.stores) }).catch(() => {}), [])
  useEffect(() => { load() }, [load])
  useLiveReload(load)
  if (!rows || rows.length === 0) return null
  return (
    <div className={`glass rounded-2xl px-4 py-3 ${className}`}>
      <div className="flex items-center justify-between mb-2">
        <div className="text-[12.5px] font-semibold" style={{ color: "var(--text)" }}>
          Google feed changes today <span className="font-normal" style={{ color: "var(--text-dim)" }}>· max 10% of each store&apos;s feed per day</span>
        </div>
        <a href="/gmc-health" className="text-[11.5px] underline" style={{ color: "#64b5ff" }}>GMC Health →</a>
      </div>
      <div className="grid gap-x-6 gap-y-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
        {rows.map((s) => {
          const left = s.limit ? Math.max(0, s.limit - s.changed) : 0
          const pct = s.limit ? Math.min(100, (s.changed / s.limit) * 100) : 0
          const full = s.limit > 0 && s.changed >= s.limit
          const color = full ? "var(--red)" : pct >= 75 ? "#fbbf24" : "var(--green)"
          return (
            <div key={s.store} title={s.outside ? `${s.outside} of these were changed in Shopify outside the dashboard` : undefined}>
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="inline-flex items-center gap-1.5" style={{ color: "var(--text-muted)" }}>
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[s.store] || "#666" }} />{s.store}
                </span>
                <span className="tabular-nums" style={{ color }}>
                  {s.limit ? `${s.changed} / ${s.limit}` : "— / —"}
                </span>
              </div>
              <div className="h-1.5 rounded-full mt-1" style={{ background: "rgba(255,255,255,0.06)" }}>
                <div className="h-1.5 rounded-full" style={{ width: `${pct}%`, background: color }} />
              </div>
              <div className="text-[10.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>
                {!s.limit ? "Limit shows after the first GMC sync" : full ? "Limit reached: changes wait until tomorrow" : `${left} product${left === 1 ? "" : "s"} left today`}
                {s.limit ? ` · drafts ${s.drafts}/${s.max_drafts}` : ""}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
