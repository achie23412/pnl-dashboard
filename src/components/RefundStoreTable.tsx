"use client"
// Refunds → "Per store": refunds logged per store with the refund rate, filterable on date, reason and type.
// Refund rate = refunded amount ÷ revenue in the same period, both in € (same rule as the Refund Report).
// "% of orders" = refunded orders ÷ orders. "Still to refund" is always every open refund (any date).
import { useEffect, useMemo, useState } from "react"
import { db } from "@/lib/db-client"
import { Panel, Badge, TH, TD, ROW_BORDER } from "@/components/ui"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { SingleDatePicker } from "@/components/SingleDatePicker"
import { STORE_CURRENCY, fetchEurRates, toEur, type Currency, type EurRates } from "@/lib/currency"
import { REFUND_REASONS, REFUND_TYPES, money, type CsRefund } from "@/lib/cs-log"
import { dropStopped, STORE_COLORS } from "@/lib/constants"

const TARGET = 5 // % of revenue (same goal as the Refund Report)
const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
const pct = (n: number | null) => (n == null || !isFinite(n) ? "—" : `${n.toFixed(1)}%`)
const cur = (s: string): Currency => STORE_CURRENCY[s] || "EUR"
const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
const PERIODS = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "365", label: "Last 12 months" },
  { value: "custom", label: "Pick dates" },
]

type Rev = { date: string; store: string; revenue: number; orders: number }

export function RefundStoreTable({ rows, stores, openByStore, onShowStoreOpen }: {
  rows: CsRefund[]
  stores: string[]
  openByStore: Record<string, number>
  onShowStoreOpen: (store: string) => void
}) {
  const [period, setPeriod] = useState("30")
  const [cFrom, setCFrom] = useState(day(29))
  const [cTo, setCTo] = useState(day(0))
  const [fReason, setFReason] = useState<FilterValue>(EMPTY_FILTER)
  const [fType, setFType] = useState<FilterValue>(EMPTY_FILTER)
  const [rev, setRev] = useState<Rev[]>([])
  const [rates, setRates] = useState<EurRates | null>(null)

  const from = period === "custom" ? (cFrom <= cTo ? cFrom : cTo) : day(Number(period) - 1)
  const to = period === "custom" ? (cFrom <= cTo ? cTo : cFrom) : day(0)

  // Revenue and orders for the same days (for the refund rate)
  useEffect(() => {
    let live = true
    Promise.all([
      db.from("daily_revenue").select("date,store,revenue,orders").gte("date", from).lte("date", to).limit(10000),
      fetchEurRates(from, to).catch(() => null),
    ]).then(([r, x]) => {
      if (!live) return
      setRev(dropStopped(((r.data || []) as Rev[])))
      setRates(x)
    }).catch(() => {})
    return () => { live = false }
  }, [from, to])

  const list = useMemo(
    () => rows.filter((r) => r.refund_date >= from && r.refund_date <= to && passes(fReason, r.reason) && passes(fType, r.refund_type)),
    [rows, from, to, fReason, fType],
  )

  const table = useMemo(() => {
    const eur = (amount: number, c: string, date: string) => (rates ? toEur(amount, c as Currency, date, rates) : amount)
    return stores.map((s) => {
      const xs = list.filter((r) => r.store === s)
      const c = cur(s)
      const inEur = (r: CsRefund) => Number(r.amount_eur) || eur(Number(r.amount) || 0, r.currency, r.refund_date)
      // Amount in the store's own currency (a refund logged in another currency is converted via €)
      const amount = xs.reduce((a, r) => {
        if (r.currency === c) return a + (Number(r.amount) || 0)
        const perEur = eur(1, c, r.refund_date)
        return a + (perEur > 0 ? inEur(r) / perEur : 0)
      }, 0)
      const refundEur = xs.reduce((a, r) => a + inEur(r), 0)
      const sr = rev.filter((r) => r.store === s)
      const revenueEur = sr.reduce((a, r) => a + eur(Number(r.revenue) || 0, c, r.date), 0)
      const orders = sr.reduce((a, r) => a + (Number(r.orders) || 0), 0)
      const refundedOrders = new Set(xs.map((r) => digits(r.order_number)).filter(Boolean)).size
      return {
        store: s, n: xs.length, amount, cur: c, eur: refundEur,
        rate: revenueEur > 0 ? (refundEur / revenueEur) * 100 : null,
        orderRate: orders > 0 ? (refundedOrders / orders) * 100 : null,
        refundedOrders, orders, revenueEur,
        open: openByStore[s] || 0,
      }
    }).filter((x) => x.n > 0 || x.open > 0 || x.orders > 0)
  }, [stores, list, rev, rates, openByStore])

  const tot = useMemo(() => {
    const eurAll = table.reduce((a, t) => a + t.eur, 0)
    const revAll = rev.reduce((a, r) => a + (rates ? toEur(Number(r.revenue) || 0, cur(r.store), r.date, rates) : Number(r.revenue) || 0), 0)
    const ordersAll = table.reduce((a, t) => a + t.orders, 0)
    const refOrdersAll = table.reduce((a, t) => a + t.refundedOrders, 0)
    return { n: table.reduce((a, t) => a + t.n, 0), eur: eurAll, rev: revAll, rate: revAll > 0 ? (eurAll / revAll) * 100 : null, orderRate: ordersAll > 0 ? (refOrdersAll / ordersAll) * 100 : null }
  }, [table, rev, rates])

  const filtered = fReason.values.length > 0 || fType.values.length > 0
  const periodText = period === "custom" ? `${from} to ${to}` : PERIODS.find((p) => p.value === period)?.label.toLowerCase()
  // Refund rate: badge (green under the goal, red above) + a small bar where the goal is the middle
  const rateCell = (v: number | null) =>
    v == null ? <span style={{ color: "var(--text-dim)" }}>—</span> : (
      <div className="inline-flex flex-col items-end gap-1">
        <Badge tone={v > TARGET ? "red" : "green"}>{pct(v)}</Badge>
        <div className="relative h-[3px] w-20 rounded-full" style={{ background: "rgba(255,255,255,0.08)" }} title={`Goal: under ${TARGET}%`}>
          <div className="absolute left-0 top-0 h-full rounded-full" style={{ width: `${Math.min(100, (v / (TARGET * 2)) * 100)}%`, background: v > TARGET ? "var(--red)" : "var(--green)" }} />
          <div className="absolute top-[-2px] h-[7px] w-px" style={{ left: "50%", background: "rgba(255,255,255,0.35)" }} />
        </div>
      </div>
    )
  const dim = { color: "var(--text-dim)" }

  return (
    <Panel
      title="Per store"
      sub={`Refunds logged ${periodText}${filtered ? " (filtered)" : ""}, the refund rate, and what you still have to refund`}
      pad={false}
      className="mb-4"
    >
      <div className="px-3 pt-2">
        <FilterBar>
          <PillSelect label="Period" value={period} onChange={setPeriod} options={PERIODS} />
          {period === "custom" && (
            <>
              <SingleDatePicker value={cFrom} onChange={setCFrom} allowEmpty={false} align="left" />
              <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>to</span>
              <SingleDatePicker value={cTo} onChange={setCTo} allowEmpty={false} align="left" />
            </>
          )}
          <FilterSelect label="Reason" options={REFUND_REASONS.map((r) => ({ value: r.value, label: r.label, count: list.filter((x) => x.reason === r.value).length }))} value={fReason} onChange={setFReason} />
          <FilterSelect label="Type" options={REFUND_TYPES.map((t) => ({ value: t.value, label: t.label }))} value={fType} onChange={setFType} />
          {filtered && (
            <button type="button" onClick={() => { setFReason(EMPTY_FILTER); setFType(EMPTY_FILTER) }} className="text-[11.5px] underline" style={{ color: "#64b5ff" }}>clear filters</button>
          )}
        </FilterBar>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr style={{ color: "var(--text-dim)" }}>
              <th className={`${TH} text-left`}>Store</th>
              <th className={`${TH} text-right`}>Refunds</th>
              <th className={`${TH} text-right`}>Refunded</th>
              <th className={`${TH} text-right`}>Revenue</th>
              <th className={`${TH} text-right`} title={`Refunded amount ÷ revenue in the same days (both in €). Goal: under ${TARGET}%.`}>Refund rate</th>
              <th className={`${TH} text-right`} title="Refunded orders ÷ all orders in the same days">% of orders</th>
              <th className={`${TH} text-right`}>Still to refund</th>
            </tr>
          </thead>
          <tbody>
            {table.map((p) => (
              <tr key={p.store} className="row-hover" style={ROW_BORDER}>
                <td className={TD} style={{ color: "var(--text)" }}>
                  <span className="inline-flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: STORE_COLORS[p.store] || "#666" }} />
                    <span className="font-medium">{p.store}</span>
                  </span>
                </td>
                <td className={`${TD} text-right tabular-nums`}>{p.n || <span style={dim}>0</span>}</td>
                <td className={`${TD} text-right tabular-nums`}>
                  {p.n ? (
                    <div className="leading-tight">
                      <div style={{ color: "var(--text)" }}>{money(p.amount, p.cur)}</div>
                      {p.cur !== "EUR" && <div className="text-[11px]" style={dim}>{money(p.eur, "EUR")}</div>}
                    </div>
                  ) : <span style={dim}>—</span>}
                </td>
                <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{p.revenueEur > 0 ? money(p.revenueEur, "EUR") : <span style={dim}>—</span>}</td>
                <td className={`${TD} text-right`}>{rateCell(p.rate)}</td>
                <td className={`${TD} text-right tabular-nums`} title={`${p.refundedOrders} of ${p.orders} orders`}>
                  {p.orderRate == null ? <span style={dim}>—</span> : (
                    <div className="leading-tight">
                      <div style={{ color: "var(--text)" }}>{pct(p.orderRate)}</div>
                      <div className="text-[11px]" style={dim}>{p.refundedOrders} of {p.orders}</div>
                    </div>
                  )}
                </td>
                <td className={`${TD} text-right`}>
                  {p.open > 0
                    ? <button onClick={() => onShowStoreOpen(p.store)}><Badge tone="red">{p.open} to do →</Badge></button>
                    : <Badge tone="green">✓ none</Badge>}
                </td>
              </tr>
            ))}
            {table.length > 1 && (
              <tr style={{ background: "rgba(255,255,255,0.03)", fontWeight: 600 }}>
                <td className={TD} style={{ color: "var(--text)" }}>All stores</td>
                <td className={`${TD} text-right tabular-nums`}>{tot.n}</td>
                <td className={`${TD} text-right tabular-nums`}>{tot.eur > 0 ? money(tot.eur, "EUR") : "—"}</td>
                <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{tot.rev > 0 ? money(tot.rev, "EUR") : "—"}</td>
                <td className={`${TD} text-right`}>{rateCell(tot.rate)}</td>
                <td className={`${TD} text-right tabular-nums`}>{pct(tot.orderRate)}</td>
                <td className={TD} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="px-3 py-2 text-[10.5px]" style={{ color: "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
        Refund rate = refunded amount ÷ revenue in the same days (in €), goal under {TARGET}% (the line on the bar). % of orders = refunded orders ÷ all orders. With a reason or type filter on, the rate is for those refunds only. Still to refund = every open refund, any date.
      </div>
    </Panel>
  )
}
