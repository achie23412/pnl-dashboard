"use client"
import {
  AreaChart, Area, LineChart, Line, BarChart, Bar,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from "recharts"
import type { DailyPnL, SpendRow, RevenueRow } from "@/lib/types"
import { STORE_COLORS, CHANNEL_COLORS, storeLabel } from "@/lib/constants"

const tooltipStyle = {
  contentStyle: {
    background: "#232325",
    border: "1px solid rgba(237,237,237,0.1)",
    borderRadius: 10,
    fontSize: 12,
    padding: "8px 12px",
  },
  labelStyle: { color: "#a1a1a6", marginBottom: 4 },
  itemStyle: { color: "#ededed", padding: 0 },
  cursor: { fill: "rgba(255,255,255,0.04)" },
}

const gridStyle = { stroke: "rgba(255,255,255,0.05)", strokeDasharray: "none", vertical: false }
const axisStyle = { tick: { fontSize: 11, fill: "#85858b" } }
const axisLine = false

// "19 Dec", the same on every chart
const fmtDate = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })
const gap = { stroke: "#19191b", strokeWidth: 1.5 } // a thin gap in the card's colour between stacked parts

function ChartBox({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="glass rounded-2xl card-pad">
      <div className="text-[15px] font-medium mb-4" style={{ color: "var(--text)" }}>{title}</div>
      {children}
    </div>
  )
}

function CustomLegend({ payload }: { payload?: Array<{ value: string; color: string }> }) {
  if (!payload) return null
  return (
    <div className="flex items-center justify-center gap-4 mt-2">
      {payload.map((entry) => (
        <div key={entry.value} className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-[2px]" style={{ background: entry.color }} />
          <span className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>{entry.value}</span>
        </div>
      ))}
    </div>
  )
}

export function DailyTrendChart({ data }: { data: DailyPnL[] }) {
  return (
    <ChartBox title="Daily trend">
      <ResponsiveContainer width="100%" height={220}>
        <AreaChart data={data}>
          <defs>
            <linearGradient id="gRevenue" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#4f7fd0" stopOpacity={0.2} />
              <stop offset="100%" stopColor="#4f7fd0" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="gProfit" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#4cc38a" stopOpacity={0.15} />
              <stop offset="100%" stopColor="#4cc38a" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid {...gridStyle} />
          <XAxis dataKey="date" tickFormatter={fmtDate} minTickGap={24} {...axisStyle} axisLine={axisLine} tickLine={false} />
          <YAxis {...axisStyle} axisLine={axisLine} tickLine={false} tickFormatter={(v: number) => (v >= 1000 ? `€${(v / 1000).toFixed(1)}k` : `€${v}`)} width={44} />
          <Tooltip {...tooltipStyle} labelFormatter={fmtDate} formatter={(v: number, name: string) => [`€${Math.round(v).toLocaleString("en-US")}`, name]} />
          <Legend content={<CustomLegend />} />
          <Area type="monotone" dataKey="revenue" stroke="#4f7fd0" fill="url(#gRevenue)" name="Revenue" strokeWidth={1.5} dot={false} />
          <Area type="monotone" dataKey="spend" stroke="#d6567c" fill="transparent" name="Spend" strokeWidth={1.5} dot={false} />
          <Line type="monotone" dataKey="cogs" stroke="#b08d1e" name="COGS" strokeWidth={1} dot={false} strokeDasharray="4 3" />
          <Area type="monotone" dataKey="profit" stroke="#4cc38a" fill="url(#gProfit)" name="Profit" strokeWidth={1.5} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </ChartBox>
  )
}

export function SpendByChannelChart({ data }: { data: SpendRow[] }) {
  const byChannel = new Map<string, Map<string, number>>()
  for (const r of data) {
    if (!byChannel.has(r.date)) byChannel.set(r.date, new Map())
    const day = byChannel.get(r.date)!
    day.set(r.channel, (day.get(r.channel) || 0) + r.spend)
  }
  const chartData = Array.from(byChannel.entries())
    .map(([date, channels]) => ({
      date,
      Meta: channels.get("Meta") || 0,
      TikTok: channels.get("TikTok") || 0,
      Google: channels.get("Google") || 0,
    }))
    .sort((a, b) => a.date.localeCompare(b.date))

  return (
    <ChartBox title="Ad spend by channel">
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={chartData} barCategoryGap="20%">
          <CartesianGrid {...gridStyle} />
          <XAxis dataKey="date" tickFormatter={fmtDate} minTickGap={24} {...axisStyle} axisLine={axisLine} tickLine={false} />
          <YAxis {...axisStyle} axisLine={axisLine} tickLine={false} tickFormatter={(v: number) => (v >= 1000 ? `€${(v / 1000).toFixed(1)}k` : `€${v}`)} width={44} />
          <Tooltip {...tooltipStyle} labelFormatter={fmtDate} formatter={(v: number, name: string) => [`€${Math.round(v).toLocaleString("en-US")}`, name]} />
          <Legend content={<CustomLegend />} />
          <Bar {...gap} dataKey="Meta" stackId="a" fill={CHANNEL_COLORS.Meta} radius={[0, 0, 0, 0]} />
          <Bar {...gap} dataKey="TikTok" stackId="a" fill={CHANNEL_COLORS.TikTok} />
          <Bar {...gap} dataKey="Google" stackId="a" fill={CHANNEL_COLORS.Google} radius={[2, 2, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </ChartBox>
  )
}

export function RevenueByStoreChart({ data }: { data: RevenueRow[] }) {
  const byStore = new Map<string, Map<string, number>>()
  for (const r of data) {
    if (!byStore.has(r.date)) byStore.set(r.date, new Map())
    const day = byStore.get(r.date)!
    day.set(r.store, (day.get(r.store) || 0) + r.revenue)
  }
  // Always the same order, so neighbours in the stack stay easy to tell apart
  const order = Object.keys(STORE_COLORS)
  const stores = Array.from(new Set(data.map((r) => r.store))).sort((a, b) => order.indexOf(a) - order.indexOf(b))
  const chartData = Array.from(byStore.entries())
    .map(([date, storeMap]) => {
      const row: Record<string, number | string> = { date }
      for (const s of stores) row[s] = storeMap.get(s) || 0
      return row
    })
    .sort((a, b) => (a.date as string).localeCompare(b.date as string))

  return (
    <ChartBox title="Revenue by store">
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={chartData} barCategoryGap="20%">
          <CartesianGrid {...gridStyle} />
          <XAxis dataKey="date" tickFormatter={fmtDate} minTickGap={24} {...axisStyle} axisLine={axisLine} tickLine={false} />
          <YAxis {...axisStyle} axisLine={axisLine} tickLine={false} tickFormatter={(v: number) => (v >= 1000 ? `€${(v / 1000).toFixed(1)}k` : `€${v}`)} width={44} />
          <Tooltip {...tooltipStyle} labelFormatter={fmtDate} formatter={(v: number, name: string) => [`€${Math.round(v).toLocaleString("en-US")}`, name]} />
          <Legend content={<CustomLegend />} />
          {stores.map((s, i) => (
            <Bar
              {...gap}
              key={s}
              dataKey={s}
              name={storeLabel(s)}
              stackId="a"
              fill={STORE_COLORS[s] || "#666"}
              radius={i === stores.length - 1 ? [2, 2, 0, 0] : [0, 0, 0, 0]}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartBox>
  )
}

export function SpendByAccountChart({ data }: { data: SpendRow[] }) {
  const accounts = Array.from(new Set(data.map((r) => `${r.channel}: ${r.account}`)))
  const byDate = new Map<string, Map<string, number>>()
  for (const r of data) {
    if (!byDate.has(r.date)) byDate.set(r.date, new Map())
    const day = byDate.get(r.date)!
    const key = `${r.channel}: ${r.account}`
    day.set(key, (day.get(key) || 0) + r.spend)
  }
  const chartData = Array.from(byDate.entries())
    .map(([date, acctMap]) => {
      const row: Record<string, number | string> = { date }
      for (const a of accounts) row[a] = acctMap.get(a) || 0
      return row
    })
    .sort((a, b) => (a.date as string).localeCompare(b.date as string))

  const palette = ["#4f7fd0", "#d6567c", "#b08d1e", "#2f9e74", "#9a6fd0", "#2a9dbd"]

  return (
    <ChartBox title="Ad spend by ad account">
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={chartData} barCategoryGap="20%">
          <CartesianGrid {...gridStyle} />
          <XAxis dataKey="date" tickFormatter={fmtDate} minTickGap={24} {...axisStyle} axisLine={axisLine} tickLine={false} />
          <YAxis {...axisStyle} axisLine={axisLine} tickLine={false} tickFormatter={(v: number) => (v >= 1000 ? `€${(v / 1000).toFixed(1)}k` : `€${v}`)} width={44} />
          <Tooltip {...tooltipStyle} labelFormatter={fmtDate} formatter={(v: number, name: string) => [`€${Math.round(v).toLocaleString("en-US")}`, name]} />
          <Legend content={<CustomLegend />} />
          {accounts.map((a, i) => (
            <Bar
              {...gap}
              key={a}
              dataKey={a}
              stackId="a"
              fill={palette[i % palette.length]}
              radius={i === accounts.length - 1 ? [2, 2, 0, 0] : [0, 0, 0, 0]}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartBox>
  )
}
