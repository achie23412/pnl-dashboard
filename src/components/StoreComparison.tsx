"use client"
import type { StoreKPI } from "@/lib/types"
import { STORE_COLORS, storeLabel } from "@/lib/constants"
import { DeltaPill } from "@/components/ui"

function fmt(n: number, decimals = 0): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

function Metric({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="flex items-center justify-between py-[5px]" style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
      <span className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>{label}</span>
      <span className="text-[13.5px] font-medium tabular-nums" style={{ color: color || "var(--text)" }}>
        {value}
      </span>
    </div>
  )
}

// change = net profit vs the period before, in % (null = nothing to compare with)
export function StoreComparison({ stores, change }: { stores: StoreKPI[]; change?: Record<string, number | null> }) {
  if (stores.length === 0) return null

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-std">
      {stores.map((s) => {
        const color = STORE_COLORS[s.store] || "#666"
        const profitColor = s.profit >= 0 ? "var(--green)" : "var(--red)"
        const roasColor = s.roas >= 2.5 ? "var(--green)" : s.roas >= 1 ? "var(--orange)" : "var(--red)"
        const refundColor = s.refundRate >= 5 ? "var(--red)" : "var(--text)"
        const pct = change?.[s.store]

        return (
          <div key={s.store} className="glass rounded-2xl p-5">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-2 h-2 rounded-full" style={{ background: color }} />
              <div className="text-[13.5px] font-semibold" style={{ color: "var(--text)" }}>{storeLabel(s.store)}</div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[22px] font-medium tracking-tight leading-none tabular-nums" style={{ color: profitColor }}>
                {s.profit < 0 ? "−" : ""}€{fmt(Math.abs(s.profit))}
              </span>
              {pct != null && Number.isFinite(pct) && Math.abs(pct) >= 0.5 && <DeltaPill pct={pct} good={pct > 0} />}
            </div>
            <div className="text-[12px] mt-1.5 mb-3" style={{ color: "var(--text-dim)" }}>Net profit</div>

            {/* Metrics */}
            <div>
              <Metric label="Revenue" value={`€${fmt(s.revenue)}`} />
              <Metric label="Ad spend" value={`€${fmt(s.spend)}`} />
              <Metric label="Orders" value={fmt(s.orders)} />
              <Metric label="ROAS" value={`${s.roas.toFixed(2)}x`} color={roasColor} />
              <div className="flex items-center justify-between pt-[5px]">
                <span className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>Refund rate</span>
                <span className="text-[13.5px] font-medium tabular-nums" style={{ color: refundColor }}>
                  {s.refundRate.toFixed(1)}%
                </span>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
