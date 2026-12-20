"use client"
// Main Hub trend card: a chart with the period before drawn faintly behind it, and a row that splits the
// number into its parts. The totals themselves are in the number cards above, so they aren't repeated here.
// Blue dots under the line (owner, 20 Dec 2026): a day we changed something (prices, products put live, Google budget,
// supplier switch); hover or tap that day for what changed, one short line each (src/lib/chart-events.ts).
import { useEffect, useMemo, useRef, useState } from "react"
import { Area, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts"
import type { TooltipProps } from "recharts"
import { DeltaPill, Panel } from "@/components/ui"
import { SlidingTabs } from "@/components/motion"
import { useLiveReload } from "@/lib/live"
import { storeLabel } from "@/lib/constants"
import { eventsByDay, type ChartEvent } from "@/lib/chart-events"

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

// The changes for the dots, for the chart's days; a failed read names what is missing and draws no dots for it
function useChartEvents(from: string, to: string, on: boolean) {
  const [state, setState] = useState<{ events: ChartEvent[]; missing: string[] }>({ events: [], missing: [] })
  const url = `/api/chart-events?from=${from}&to=${to}`
  const urlRef = useRef(url)
  urlRef.current = url
  const read = (u: string) =>
    fetch(u)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { events?: ChartEvent[]; missing?: string[] }) => ({ events: d.events || [], missing: d.missing || [] }))
  useEffect(() => {
    if (!on) return
    let live = true
    read(url)
      .then((d) => live && setState(d))
      .catch(() => live && setState({ events: [], missing: ["the changes"] }))
    return () => {
      live = false
    }
  }, [url, on])
  // Live reload: keep the dots we have when a read fails or the range changed meanwhile
  useLiveReload(() => {
    const u = urlRef.current
    return read(u).then((d) => { if (urlRef.current === u) setState(d) }).catch(() => {})
  }, on)
  return state
}

const MAX_LINES = 8
const firstUp = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)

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
  splits,
  store,
}: {
  days: TrendDay[]
  prevDays: TrendDay[]
  from: string
  to: string
  prevFrom: string
  prevTo: string
  splits: Record<TrendMetric, { title: string; items: SplitItem[] }>
  store?: string // "Overall" or one store: the blue dots follow the store tabs (no dots without it)
}) {
  const [metric, setMetric] = useState<TrendMetric>("profit")
  const m = METRICS.find((x) => x.key === metric)!
  const showPrev = prevDays.length > 0

  const cur = new Map(days.map((d) => [d.date, d[metric]]))
  const prev = new Map(prevDays.map((d) => [d.date, d[metric]]))
  const curDates = eachDay(from, to)
  const prevDates = showPrev ? eachDay(prevFrom, prevTo) : []
  const { events, missing } = useChartEvents(from, to, store !== undefined)
  const byDay = useMemo(() => eventsByDay(events, store), [events, store])
  const oneStore = !!store && store !== "Overall"
  const data = curDates.map((d, i) => ({
    date: d,
    prevDate: prevDates[i] || null,
    cur: cur.get(d) ?? 0,
    prev: prevDates[i] ? prev.get(prevDates[i]) ?? 0 : null,
    ev: byDay.has(d) ? 0 : null, // a dot on the hidden 0–1 axis, just above the bottom of the chart
  }))
  type Row = (typeof data)[number]
  const hasDots = data.some((d) => d.ev !== null)

  const total = days.reduce((a, d) => a + d[metric], 0)
  const color = metric === "profit" ? (total >= 0 ? "#30d158" : "#ff453a") : metric === "spend" ? "#ff6482" : "#0a84ff"
  const last = data.length - 1
  const split = splits[metric]

  const tabs = (
    <SlidingTabs label="Number on the chart" value={metric} onChange={setMetric} tabs={METRICS.map((x) => ({ value: x.key, label: x.label }))} />
  )

  return (
    <Panel title="Trend" icon={false} sub={`${dayLabel(from)} – ${dayLabel(to)}${showPrev ? " · dotted = period before" : ""}${hasDots ? " · blue dot = a change that day" : ""}`} right={tabs}>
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
            <YAxis yAxisId="ev" hide domain={[-0.06, 1]} />
            <Tooltip
              cursor={{ stroke: "rgba(255,255,255,0.15)" }}
              allowEscapeViewBox={{ x: false, y: true }}
              wrapperStyle={{ zIndex: 20, outline: "none" }}
              content={(p: TooltipProps<number, string>) => {
                const row = p.payload?.[0]?.payload as Row | undefined
                if (!p.active || !row) return null
                const evs = byDay.get(row.date) || []
                return (
                  <div style={{ background: "rgba(28,28,30,0.95)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 12, fontSize: 12, padding: "8px 12px", maxWidth: 260 }}>
                    <div style={{ color: "rgba(235,235,245,0.6)", marginBottom: 4 }}>{dayLabel(row.date)}</div>
                    <div className="tabular-nums" style={{ color }}>{m.label}: {eur(row.cur)}</div>
                    {row.prev != null && (
                      <div className="tabular-nums" style={{ color: "rgba(235,235,245,0.6)" }}>
                        Period before{row.prevDate ? ` (${dayLabel(row.prevDate)})` : ""}: {eur(row.prev)}
                      </div>
                    )}
                    {evs.length > 0 && (
                      <div className="mt-2 pt-2 space-y-1" style={{ borderTop: "1px solid rgba(255,255,255,0.08)" }}>
                        {evs.slice(0, MAX_LINES).map((e, i) => (
                          <div key={i} className="flex items-start gap-1.5" style={{ color: "var(--text)" }}>
                            <span className="w-1.5 h-1.5 rounded-full shrink-0 mt-[5px]" style={{ background: "var(--accent)" }} />
                            <span className="min-w-0">{oneStore ? firstUp(e.text) : `${storeLabel(e.store)}: ${e.text}`}</span>
                          </div>
                        ))}
                        {evs.length > MAX_LINES && <div style={{ color: "var(--text-dim)" }}>{evs.length - MAX_LINES} more: pick one store above</div>}
                      </div>
                    )}
                  </div>
                )
              }}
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
            {hasDots && (
              <Line
                yAxisId="ev"
                dataKey="ev"
                name="ev"
                stroke="none"
                legendType="none"
                activeDot={false}
                isAnimationActive={false}
                dot={(p: { index?: number; cx?: number; cy?: number; value?: number | null }) =>
                  p.value != null && p.cx != null && p.cy != null ? (
                    <circle key={`e${p.index}`} cx={p.cx} cy={p.cy} r={3.5} stroke="#0b0b0d" strokeWidth={1.5} style={{ fill: "var(--accent)" }} />
                  ) : (
                    <g key={`e${p.index}`} />
                  )
                }
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {missing.length > 0 && (
        <div className="text-[11.5px] mt-1" style={{ color: "var(--text-dim)" }}>Couldn&apos;t load {missing.join(", ")} for the dots.</div>
      )}

      {split.items.length > 0 && (
        <div className="mt-4 pt-4" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
          <div className="text-[13px] mb-3" style={{ color: "var(--text-dim)" }}>{split.title}</div>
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
