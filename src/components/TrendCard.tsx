"use client"
// Main Hub trend card: one big number, its change vs the period before, a chart with the
// period before drawn faintly behind it, and a row that splits the number into its parts.
import { useState } from "react"
import { Area, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts"
import { BigNumber, DeltaPill, Panel } from "@/components/ui"

export type TrendMetric = "profit" | "revenue" | "spend"
export type TrendDay = { date: string; profit: number; revenue: number; spend: number; orders: number }
export type SplitItem = { label: string; value: number; pct: number | null; good: "up" | "down"; color?: string; money?: boolean; suffix?: string }

const METRICS: { key: TrendMetric; label: string; good: "up" | "down" }[] = [
  { key: "profit", label: "Net profit", good: "up" },
  { key: "revenue", label: "Revenue", good: "up" },
  { key: "spend", label: "Ad spend", good: "down" },
]

const eur = (n: number, dec = 0) =>
  `${n < 0 ? "−" : ""}€${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec })}`
const short = (n: number) => `${n < 0 ? "−" : ""}€${Math.abs(n) >= 1000 ? `${(Math.abs(n) / 1000).toFixed(1)}K` : Math.round(Math.abs(n))}`
const dayLabel = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })

function eachDay(from: string, to: string): string[] {
  const out: string[] = []
  for (let t = Date.parse(from + "T00:00:00Z"); t <= Date.parse(to + "T00:00:00Z") && out.length < 800; t += 86400000) {
    out.push(new Date(t).toISOString().slice(0, 10))
  }
  return out
}

function Change({ pct, good }: { pct: number | null; good: "up" | "down" }) {
  if (pct === null || !Number.isFinite(pct) || Math.abs(pct) < 0.5) return null
  return <DeltaPill pct={pct} good={good === "up" ? pct > 0 : pct < 0} />
}

export function TrendCard({
  days,
  prevDays,
  from,
  to,
  prevFrom,
  prevTo,
  cmpTo,
  cmpLabel,
  extra,
  splits,
}: {
  days: TrendDay[]
  prevDays: TrendDay[]
  from: string
  to: string
  prevFrom: string
  prevTo: string
  cmpTo: string // last day that counts for the change (yesterday while the range is still running)
  cmpLabel: string
  extra: Record<TrendMetric, string> // small grey pill next to the change, e.g. "15.7% margin"
  splits: Record<TrendMetric, { title: string; items: SplitItem[] }>
}) {
  const [metric, setMetric] = useState<TrendMetric>("profit")
  const m = METRICS.find((x) => x.key === metric)!
  const showPrev = prevDays.length > 0

  const cur = new Map(days.map((d) => [d.date, d[metric]]))
  const prev = new Map(prevDays.map((d) => [d.date, d[metric]]))
  const curDates = eachDay(from, to)
  const prevDates = showPrev ? eachDay(prevFrom, prevTo) : []
  const data = curDates.map((d, i) => ({
    date: d,
    prevDate: prevDates[i] || null,
    cur: cur.get(d) ?? 0,
    prev: prevDates[i] ? prev.get(prevDates[i]) ?? 0 : null,
  }))

  const total = days.reduce((a, d) => a + d[metric], 0)
  const cmpTotal = days.filter((d) => d.date <= cmpTo).reduce((a, d) => a + d[metric], 0)
  const prevTotal = prevDays.reduce((a, d) => a + d[metric], 0)
  const pct = showPrev && prevTotal !== 0 ? ((cmpTotal - prevTotal) / Math.abs(prevTotal)) * 100 : null
  const color = metric === "profit" ? (total >= 0 ? "#30d158" : "#ff453a") : metric === "spend" ? "#ff6482" : "#0a84ff"
  const last = data.length - 1
  const split = splits[metric]

  const tabs = (
    <div className="inline-flex gap-0.5 p-[3px] rounded-full" style={{ background: "rgba(118,118,128,0.24)" }} role="tablist" aria-label="Number on the chart">
      {METRICS.map((x) => (
        <button
          key={x.key}
          type="button"
          role="tab"
          aria-selected={metric === x.key}
          onClick={() => setMetric(x.key)}
          className="px-3 py-[5px] rounded-full text-[12.5px] font-medium transition-colors duration-150"
          style={{ background: metric === x.key ? "rgba(255,255,255,0.92)" : "transparent", color: metric === x.key ? "#0b0b0d" : "var(--text-muted)" }}
        >
          {x.label}
        </button>
      ))}
    </div>
  )

  return (
    <Panel title="Trend" sub={`${dayLabel(from)} – ${dayLabel(to)}${showPrev ? " · dotted line = the period before" : ""}`} right={tabs}>
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2 mb-4">
        <BigNumber value={eur(total)} className="text-[clamp(30px,2.6vw,42px)]" style={{ color: metric === "profit" && total < 0 ? "var(--red)" : "var(--text)" }} />
        <div className="flex flex-wrap items-center gap-2 pb-1.5">
          <Change pct={pct} good={m.good} />
          {pct !== null && <span className="text-[12px]" style={{ color: "var(--text-dim)" }}>{cmpLabel}</span>}
          {extra[metric] && (
            <span className="text-[11.5px] font-medium px-2 py-[3px] rounded-full" style={{ background: "rgba(48,209,88,0.12)", color: "var(--green)" }}>
              {extra[metric]}
            </span>
          )}
        </div>
      </div>

      <div style={{ height: "clamp(200px, 22vw, 300px)" }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 10, right: 12, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.28} />
                <stop offset="100%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="rgba(255,255,255,0.05)" vertical={false} />
            <XAxis dataKey="date" tickFormatter={dayLabel} tick={{ fontSize: 11, fill: "rgba(235,235,245,0.35)" }} axisLine={false} tickLine={false} minTickGap={28} />
            <YAxis tickFormatter={short} tick={{ fontSize: 11, fill: "rgba(235,235,245,0.35)" }} axisLine={false} tickLine={false} width={52} />
            <Tooltip
              cursor={{ stroke: "rgba(255,255,255,0.15)" }}
              contentStyle={{ background: "rgba(28,28,30,0.95)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 12, fontSize: 12, padding: "8px 12px" }}
              labelStyle={{ color: "rgba(235,235,245,0.6)", marginBottom: 4 }}
              labelFormatter={(d: string) => dayLabel(d)}
              formatter={(v: number, name: string, p: { payload?: { prevDate?: string | null } }) =>
                name === "prev" ? [eur(v), `Period before${p.payload?.prevDate ? ` (${dayLabel(p.payload.prevDate)})` : ""}`] : [eur(v), m.label]
              }
            />
            {showPrev && (
              <Line type="monotone" dataKey="prev" name="prev" stroke="rgba(235,235,245,0.32)" strokeWidth={1.5} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
            )}
            <Area
              type="monotone"
              dataKey="cur"
              name="cur"
              stroke={color}
              strokeWidth={2}
              fill="url(#trendFill)"
              isAnimationActive={false}
              dot={(p: { index?: number; cx?: number; cy?: number }) =>
                p.index === last && p.cx != null && p.cy != null ? (
                  <g key="live">
                    <circle cx={p.cx} cy={p.cy} r={9} fill={color} opacity={0.22} />
                    <circle cx={p.cx} cy={p.cy} r={4} fill={color} stroke="#0b0b0d" strokeWidth={1.5} />
                  </g>
                ) : (
                  <g key={`d${p.index}`} />
                )
              }
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {split.items.length > 0 && (
        <div className="mt-4 pt-4" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] mb-3" style={{ color: "var(--text-dim)" }}>{split.title}</div>
          <div className="grid gap-std" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
            {split.items.map((it) => (
              <div key={it.label} className="min-w-0">
                <div className="flex items-center gap-1.5 text-[12.5px] truncate" style={{ color: "var(--text-muted)" }}>
                  {it.color && <span className="w-2 h-2 rounded-full shrink-0" style={{ background: it.color }} />}
                  <span className="truncate">{it.label}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-1">
                  <span className="text-[17px] font-medium tabular-nums" style={{ color: "var(--text)" }}>
                    {it.money === false ? `${it.value.toLocaleString("en-US", { maximumFractionDigits: 2 })}${it.suffix || ""}` : eur(it.value)}
                  </span>
                  <Change pct={it.pct} good={it.good} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Panel>
  )
}
