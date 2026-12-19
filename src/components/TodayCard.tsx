"use client"
// Home: today against the same time yesterday, and when the orders came in (owner, 19 Dec 2026: "Build both").
// Revenue and orders only: ad spend and COGS are saved per day, so profit "until now" can't be known and isn't guessed.
import { useCallback, useEffect, useMemo, useState } from "react"
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { BigNumber, DeltaPill, Panel } from "@/components/ui"
import { useLiveReload } from "@/lib/live"
import { STORE_CURRENCY, toEur, type EurRates } from "@/lib/currency"
import { pctChange, sameTime, type StoreTimes } from "@/lib/same-time"

const NOW = "#0a84ff", BEFORE = "#5c5c61"
const eur = (n: number) => `€${Math.round(n).toLocaleString("en-US")}`
const clock = (minute: number) => new Date(minute * 60000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })

function Compare({ label, value, pct, before, title }: { label: string; value: string; pct: number | null; before: string; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <div className="text-[13px]" style={{ color: "var(--text-muted)" }}>{label}</div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 mt-1.5">
        <BigNumber value={value} className="text-[30px]" />
        {pct !== null && Math.abs(pct) >= 0.5 && <DeltaPill pct={pct} good={pct > 0} />}
      </div>
      <div className="text-[12px] mt-1.5" style={{ color: "var(--text-dim)" }}>{before}</div>
    </div>
  )
}

export function TodayCard({ store, rates }: { store: string; rates: EurRates }) {
  const [stores, setStores] = useState<Record<string, StoreTimes> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    fetch("/api/order-times")
      .then(async (r) => { const j = await r.json().catch(() => null); if (!r.ok || !j) throw new Error(j?.error || `HTTP ${r.status}`); return j })
      .then((j) => { setStores(j.stores || {}); setError(null) })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }, [])
  useEffect(() => { load() }, [load])
  useLiveReload(load)

  const d = useMemo(() => {
    if (!stores) return null
    const shown = store === "Overall" ? stores : stores[store] ? { [store]: stores[store] } : {}
    return sameTime(shown, (s, amount, day) => toEur(amount, STORE_CURRENCY[s] || "EUR", day, rates))
  }, [stores, store, rates])

  if (error) return <Panel title="Today" icon={false} className="mb-4"><div className="text-[13px]" style={{ color: "var(--red)" }}>Couldn&apos;t load today&apos;s orders: {error}</div></Panel>
  if (!d) return <Panel title="Today" icon={false} className="mb-4"><div className="text-[13px]" style={{ color: "var(--text-dim)" }}>Loading today&apos;s orders…</div></Panel>
  if (d.asOf === null) return <Panel title="Today" icon={false} className="mb-4"><div className="text-[13px]" style={{ color: "var(--text-dim)" }}>No order times yet. They come with the next Shopify update, within 3 minutes.</div></Panel>

  const bars = d.hours.map((h) => ({ ...h, label: clock(h.from) }))
  const max = Math.max(1, ...bars.map((b) => Math.max(b.now, b.before)))
  return (
    <Panel title="Today" icon={false} className="mb-4"
      right={<span className="text-[12px]" style={{ color: "var(--text-dim)" }} title="When Shopify's orders were last read. Each store is compared on its own clock and its own day.">Until {clock(d.asOf)}</span>}>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:items-end">
        <div className="grid grid-cols-2 gap-4 self-start">
          <Compare label="Revenue" value={eur(d.today.revenue)} pct={pctChange(d.today.revenue, d.sameTime.revenue)}
            before={`${eur(d.sameTime.revenue)} yesterday at this time`} title={`Yesterday ended at ${eur(d.yesterday.revenue)}`} />
          <Compare label="Orders" value={String(d.today.orders)} pct={pctChange(d.today.orders, d.sameTime.orders)}
            before={`${d.sameTime.orders} yesterday at this time`} title={`Yesterday ended at ${d.yesterday.orders} orders`} />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 mb-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
            <span>Orders per hour</span>
            <span className="flex items-center gap-4">
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-[2px]" style={{ background: NOW }} />Last 24 hours</span>
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-[2px]" style={{ background: BEFORE }} />24 hours before</span>
            </span>
          </div>
          <div style={{ height: 128 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bars} barGap={2} barCategoryGap="18%" margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="rgba(255,255,255,0.05)" vertical={false} />
                <XAxis dataKey="label" interval={2} tick={{ fontSize: 11, fill: "rgba(235,235,245,0.4)" }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} domain={[0, max]} width={24} tickCount={3} tick={{ fontSize: 11, fill: "rgba(235,235,245,0.4)" }} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: "rgba(255,255,255,0.04)" }}
                  contentStyle={{ background: "rgba(28,28,30,0.95)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, fontSize: 12, padding: "8px 12px" }}
                  labelStyle={{ color: "#98989d", marginBottom: 4 }} itemStyle={{ color: "#f5f5f7", padding: 0 }}
                  labelFormatter={(l: string) => `${l} to ${l.slice(0, 2)}:59`}
                  formatter={(v: number, name: string) => [`${v} order${v === 1 ? "" : "s"}`, name === "now" ? "Last 24 hours" : "24 hours before"]} />
                <Bar dataKey="before" fill={BEFORE} radius={[3, 3, 0, 0]} maxBarSize={12} isAnimationActive={false} />
                <Bar dataKey="now" fill={NOW} radius={[3, 3, 0, 0]} maxBarSize={12} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </Panel>
  )
}
