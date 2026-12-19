"use client"
import { useState } from "react"
import type { DailyBriefingRow } from "@/lib/types"

function fmt(n: number, decimals = 0): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

function fmtDate(d: string) {
  const date = new Date(d + "T12:00:00")
  const day = date.toLocaleDateString("en-US", { weekday: "short" })
  return `${day} ${date.getDate()}/${date.getMonth() + 1}`
}

const VISIBLE_DAYS = 7

const TH = "px-3 py-3 text-[12px] font-medium whitespace-nowrap"
const TD = "px-3 py-2.5 whitespace-nowrap tabular-nums text-[12.5px]"

export function DailyTable({ data }: { data: DailyBriefingRow[] }) {
  const [expanded, setExpanded] = useState(false)
  if (data.length === 0) return null

  const sorted = [...data].sort((a, b) => b.date.localeCompare(a.date))
  const rows = expanded ? sorted : sorted.slice(0, VISIBLE_DAYS)
  const hidden = sorted.length - rows.length

  return (
    <div className="glass rounded-2xl overflow-hidden relative">
      <div className="overflow-x-auto">
        <table className="w-full text-[12.5px]" style={{ borderCollapse: "collapse" }}>
          <thead>
            <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
              <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Date</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Revenue</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Orders</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }} title="Orders ÷ human sessions (bots not counted)">CVR</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>ROAS</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }} title="Break-even ROAS: the ROAS where profit is €0. Formula: (1 + media buyer fee %) ÷ (1 − COGS % − transaction fee %)">Break-even</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Ad spend</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>COGS</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>COGS %</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Refunds</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Refund %</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Fees</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Net profit</th>
              <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Margin</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const roasColor = row.roas >= 2.5 ? "var(--green)" : row.roas >= 1.5 ? "var(--orange)" : "var(--red)" // same as the Daily Report
              const cogsPct = row.revenue > 0 ? row.cogs / row.revenue * 100 : 0
              const cogsPctColor = row.revenue > 0 ? (cogsPct > 35 ? "var(--red)" : "var(--text-muted)") : "var(--text-dim)"
              const refPctColor = row.refundRate > 5 ? "var(--red)" : "var(--text-muted)"
              const profitColor = row.profit >= 0 ? "var(--green)" : "var(--red)"
              const marginPct = row.revenue > 0 ? (row.profit / row.revenue) * 100 : 0

              return (
                <tr
                  key={row.date}
                  className="transition-colors hover:bg-[rgba(255,255,255,0.04)]"
                  style={{
                    opacity: row.isToday ? 0.7 : 1,
                    borderBottom: "1px solid rgba(255,255,255,0.05)",
                  }}
                >
                  {/* Date */}
                  <td className={`${TD} font-medium`} style={{ color: "var(--text)" }}>
                    {fmtDate(row.date)}
                    {row.isToday && (
                      <span
                        className="ml-1.5 px-1 py-px rounded text-[10.5px] font-medium"
                        style={{ background: "rgba(255,159,10,0.15)", color: "var(--orange)" }}
                      >
                        Live
                      </span>
                    )}
                  </td>
                  {/* Revenue */}
                  <td className={`${TD} text-right font-medium`} style={{ color: "var(--text)" }}>€{fmt(row.revenue)}</td>
                  {/* Orders */}
                  <td className={`${TD} text-right`} style={{ color: "var(--text-muted)" }}>{row.orders}</td>
                  {/* CVR */}
                  <td className={`${TD} text-right`} style={{ color: "var(--text)" }} title={row.sessions != null ? `${fmt(row.sessions)} sessions` : undefined}>
                    {row.cvr != null ? `${row.cvr.toFixed(2)}%` : "—"}
                  </td>
                  {/* ROAS */}
                  <td className={`${TD} text-right font-medium`} style={{ color: roasColor }}>{row.roas.toFixed(2)}x</td>
                  {/* BE ROAS */}
                  <td className={`${TD} text-right`} style={{ color: "var(--text-muted)" }}>
                    {row.beRoas != null ? `${row.beRoas.toFixed(2)}x` : "—"}
                  </td>
                  {/* Ad Spend */}
                  <td className={`${TD} text-right font-medium`} style={{ color: "var(--text)" }}>€{fmt(row.spend)}</td>
                  {/* COGS */}
                  <td className={`${TD} text-right`} style={{ color: "var(--text)" }}>€{fmt(row.cogs)}</td>
                  {/* COGS % */}
                  <td className={`${TD} text-right`} style={{ color: cogsPctColor }}>
                    {row.revenue > 0 ? `${cogsPct.toFixed(1)}%` : "—"}
                  </td>
                  {/* Refunds */}
                  <td className={`${TD} text-right`} style={{ color: row.refundAmount > 0 ? "var(--text-muted)" : "var(--text-dim)" }}>
                    €{fmt(row.refundAmount)}
                  </td>
                  {/* Refund % */}
                  <td className={`${TD} text-right`} style={{ color: row.refundAmount > 0 ? refPctColor : "var(--text-dim)" }}>
                    {row.refundAmount > 0 ? `${row.refundRate.toFixed(1)}%` : "—"}
                  </td>
                  {/* Fees */}
                  <td className={`${TD} text-right`} style={{ color: "var(--text-muted)" }}>€{fmt(row.fees ?? 0)}</td>
                  {/* Net Profit */}
                  <td className={`${TD} text-right font-semibold`} style={{ color: profitColor }}>
                    {row.profit < 0 ? "−" : ""}€{fmt(Math.abs(row.profit))}
                  </td>
                  {/* Margin */}
                  <td className={`${TD} text-right`} style={{ color: row.revenue > 0 ? "var(--text-muted)" : "var(--text-dim)" }}>
                    {row.revenue > 0 ? `${marginPct.toFixed(1)}%` : "—"}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {sorted.length > VISIBLE_DAYS && (
        <button
          onClick={() => setExpanded((e) => !e)}
          className="w-full text-[11.5px] font-medium py-2 transition-colors hover:bg-[rgba(255,255,255,0.03)]"
          style={{ color: "var(--text-muted)", borderTop: "1px solid rgba(255,255,255,0.06)" }}
        >
          {expanded ? "Show last 7 days only ▴" : `Show ${hidden} more day${hidden === 1 ? "" : "s"} ▾`}
        </button>
      )}
    </div>
  )
}
