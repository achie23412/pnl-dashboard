"use client"
import { PageGuide } from "@/components/PageGuide"
import { useEffect, useState, useMemo, useRef } from "react"
import { db } from "@/lib/db-client"
import { useLiveReload } from "@/lib/live"
import { StoreTabs } from "@/components/StoreTabs"
import { DatePicker } from "@/components/DatePicker"
import { RangeButtons } from "@/components/RangeButtons"
import { TrendCard } from "@/components/TrendCard"
import { TodayCard } from "@/components/TodayCard"
import { NextBestAction } from "@/components/NextBestAction"
import { FixBanner } from "@/components/FixBanner"
import { HomePeakAlerts } from "@/components/SeasonVisits"
import { KPICards } from "@/components/KPICards"
import { StoreComparison } from "@/components/StoreComparison"
import { DailyTable } from "@/components/DailyTable"
import { RoasAlertDetail } from "@/components/RoasAlertDetail"
import { More } from "@/components/Section"
import { Button, Notice } from "@/components/ui"
import {
  SpendByChannelChart,
  RevenueByStoreChart,
  SpendByAccountChart,
} from "@/components/Charts"
import { orderCogsDayEur, avgCogsPerOrderEur } from "@/lib/cogs-estimate"
import { missingCogs, missingPerStore } from "@/lib/missing-cogs"
import { ordersWithVisits, visitDays } from "@/lib/cvr"
import { failedRead } from "@/lib/failed-read"
import { STORE_COLORS, CHANNEL_COLORS, AVG_COGS_PER_ORDER, TRANSACTION_FEE_RATE, STORES, breakEvenRoas, dropStopped, stoppedWithData, storeLabel } from "@/lib/constants"
import { mediaBuyerRate, mediaBuyerRateNow } from "@/lib/fee-settings"
import { useFeeSettingsRead } from "@/lib/use-fee-settings"
import type { StoreName } from "@/lib/constants"
import type {
  RevenueRow, SpendRow, CogsRow, SessionsRow, KPIData,
  RefundRow, StoreKPI, DailyBriefingRow, CogsConfidence,
} from "@/lib/types"
import { STORE_CURRENCY, COGS_CURRENCY, AD_SPEND_CURRENCY, FALLBACK_RATES, fetchEurRates, toEur } from "@/lib/currency"
import type { EurRates } from "@/lib/currency"
import { keepGoodRates, type GoodRates } from "@/lib/keep-rates"
import { getCached, setCache } from "@/lib/cache"
import { getDateRange } from "@/lib/date-range"

// Database reads go through our logged-in server (/api/db), not the public Supabase key
const supabase = db

// "Good morning" etc. by the time in Amsterdam
function greeting(): string {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", hour: "numeric", hourCycle: "h23" }).format(new Date()))
  return h < 6 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"
}

function getPreviousRange(from: string, to: string): [string, string] {
  const f = new Date(from + "T12:00:00")
  const t = new Date(to + "T12:00:00")
  const days = Math.round((t.getTime() - f.getTime()) / 86400000) + 1
  const prevTo = new Date(f.getTime() - 86400000)
  const prevFrom = new Date(prevTo.getTime() - (days - 1) * 86400000)
  return [prevFrom.toISOString().slice(0, 10), prevTo.toISOString().slice(0, 10)]
}

type RoasAlert = {
  store: string
  recentRoas: number
  baselineRoas: number
  breakevenRoas: number
  drop: number
  severity: "loss" | "thin" | "ok"
  recentFrom: string
  baselineFrom: string
  cogsMissing: boolean // orders without a supplier cost in these days: the break-even is too low
}

// loss = last 3 days below break-even ROAS (losing money)
// thin = above break-even but less than 20% headroom
// ok   = dropped, but still comfortably profitable
const ALERT_TONE: Record<RoasAlert["severity"], { color: string; label: string }> = {
  loss: { color: "var(--red)", label: "below break-even, losing money" },
  thin: { color: "var(--orange)", label: "close to break-even" },
  ok: { color: "#94a3b8", label: "still profitable" },
}

export default function Dashboard() {
  const { feeSettings, feeNotLoaded } = useFeeSettingsRead()
  // Media buyer fee share of ad spend on a day: 0 until its start date (Store Settings)
  const mbOn = (s: string, date: string) => mediaBuyerRate(feeSettings, s, date)
  const [store, setStore] = useState<StoreName>("Overall")
  const [preset, setPreset] = useState("last_30d")
  const [customFrom, setCustomFrom] = useState("")
  const [customTo, setCustomTo] = useState("")
  const [revenue, setRevenue] = useState<RevenueRow[]>([])
  const [spend, setSpend] = useState<SpendRow[]>([])
  const [cogs, setCogs] = useState<CogsRow[]>([])
  const [refunds, setRefunds] = useState<RefundRow[]>([])
  const [lastRefresh, setLastRefresh] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  // Fees on by default, like the profit sheet (transaction fee + media buyer fee)
  const [includeTxnFees, setIncludeTxnFees] = useState(true)
  const [rates, setRates] = useState<EurRates>(FALLBACK_RATES)
  const [sessions, setSessions] = useState<SessionsRow[]>([])
  // A failed first read shows this line instead of €0 (audit, 22 Dec 2026); later failed reloads keep the good numbers
  const [loadError, setLoadError] = useState<string | null>(null)
  const [visitsError, setVisitsError] = useState<string | null>(null) // only the visits failed: the rest of the page is right
  const goodNumbers = useRef(false) // a good read is on screen
  // Details always visible — no toggle needed

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Live reload: re-read the saved data (skips the 5-minute cache), no spinner; a failed read keeps the old numbers.
  useLiveReload(() => load(true))
  // The last good ECB rates and the dates they were read for: a reload whose rate download fails keeps them
  // (lib/keep-rates.ts, audit 20 Dec 2026)
  const goodRates = useRef<GoodRates>(null)
  const ratesKey = (rev: RevenueRow[], cg: CogsRow[]) => {
    const today = new Date().toISOString().slice(0, 10)
    return `${[rev[0]?.date, cg[0]?.date].filter(Boolean).sort()[0] || today}|${today}`
  }

  async function load(silent = false) {
    const cached = silent ? null : getCached<{
      rev: RevenueRow[]; sp: SpendRow[]; cg: CogsRow[];
      ses: SessionsRow[]; ref: RefundRow[]; lr: string | null; rt: EurRates
    }>("hub-data")

    if (cached) {
      setRevenue(dropStopped(cached.rev))
      setSpend(dropStopped(cached.sp))
      setCogs(dropStopped(cached.cg))
      setSessions(dropStopped(cached.ses))
      setRefunds(dropStopped(cached.ref))
      setLastRefresh(cached.lr)
      setRates(cached.rt)
      if (!cached.rt.fallback) goodRates.current = { key: ratesKey(cached.rev, cached.cg), rates: cached.rt }
      goodNumbers.current = true
      setLoading(false)
      return
    }

    if (!silent) { setLoadError(null); setLoading(true) }
    const results = await Promise.all([
      supabase.from("daily_revenue").select("*").order("date"),
      supabase.from("daily_spend").select("*").order("date"),
      supabase.from("daily_cogs").select("*").order("date"),
      supabase.from("refresh_log").select("completed_at").in("status", ["success", "partial"]).order("completed_at", { ascending: false }).limit(1),
      supabase.from("daily_sessions").select("*").order("date"),
      supabase.from("refunds").select("date,store,amount").order("date"),
    ])
    const failed = failedRead({ Revenue: results[0], "Ad spend": results[1], COGS: results[2], Refunds: results[5] })
    const noVisits = results[4].error?.message ?? null
    if (goodNumbers.current && (failed || noVisits)) return
    if (failed) { setLoadError(failed); setLoading(false); return }
    const [{ data: rev }, { data: sp }, { data: cg }, { data: log }, { data: ses }, { data: ref }] = results
    // Stopped stores (Blinky) count until their stop date, then drop out
    const revRows = dropStopped(rev as RevenueRow[])
    const spRows = dropStopped(sp as SpendRow[])
    const cogsRows = dropStopped(cg as CogsRow[])
    const sesRows = dropStopped(ses as SessionsRow[])
    const refRows = dropStopped(ref as RefundRow[])
    const lr = log?.[0]?.completed_at || null
    const firstDate = [revRows[0]?.date, cogsRows[0]?.date].filter(Boolean).sort()[0]
    const today = new Date().toISOString().slice(0, 10)
    const kept = keepGoodRates(goodRates.current, ratesKey(revRows, cogsRows), await fetchEurRates(firstDate || today, today))
    goodRates.current = kept.last
    const rt = kept.rates

    // Never kept for coming back to this page when a read failed (audit, 22 Dec 2026)
    if (!results.some((r) => r.error)) setCache("hub-data", { rev: revRows, sp: spRows, cg: cogsRows, ses: sesRows, ref: refRows, lr, rt })
    setSessions(sesRows)
    setRevenue(revRows)
    setSpend(spRows)
    setCogs(cogsRows)
    setRefunds(refRows)
    if (!results[3].error) setLastRefresh(lr)
    setRates(rt)
    setVisitsError(noVisits)
    setLoadError(null)
    goodNumbers.current = true
    setLoading(false)
  }

  const revenueEur = useMemo(
    () => revenue.map((r) => ({ ...r, revenue: toEur(r.revenue, STORE_CURRENCY[r.store] || "EUR", r.date, rates) })),
    [revenue, rates],
  )
  const spendEur = useMemo(
    () => spend.map((r) => ({ ...r, spend: toEur(r.spend, AD_SPEND_CURRENCY, r.date, rates) })),
    [spend, rates],
  )
  // COGS like the Daily Report: what the supplier (ShipGoods bill or USAdrop quote) costs for the orders placed
  // that day (per store, store's local day), orders it hasn't priced at the day's or store's average. Read for the last 31 days of
  // the selected range; older days keep the saved daily COGS.
  const [orderCogsDay, setOrderCogsDay] = useState<{ store: string; date: string; cogs_usd: number; priced: number; pending: number; quote_over?: number; quote_over_usd?: number; quote_under?: number; quote_under_usd?: number; usadrop?: number; unpaid?: number }[]>([])
  // Which dates' supplier costs are read, and if that worked: only then the orders without a cost can be counted
  const [supplierRead, setSupplierRead] = useState<{ url: string; ok: boolean } | null>(null)
  const ordersAt = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of revenue) m.set(`${r.store}|${r.date}`, (m.get(`${r.store}|${r.date}`) || 0) + r.orders)
    return m
  }, [revenue])
  const cogsEur = useMemo(() => {
    const base = cogs.map((r) => ({ ...r, cogs: toEur(r.cogs, COGS_CURRENCY, r.date, rates) }))
    if (!orderCogsDay.length) return base
    // Unbilled orders at the day's average billed cost (store average when nothing is billed yet), never at €0.
    // Same function as the Daily Report (src/lib/cogs-estimate.ts).
    const supplier = orderCogsDayEur(orderCogsDay, ordersAt, rates)
    return [
      ...base.filter((r) => !supplier.has(`${r.store}|${r.date}`)),
      ...Array.from(supplier.entries()).map(([k, v]) => ({ store: k.split("|")[0], date: k.split("|")[1], cogs: v.cogs })),
    ]
  }, [cogs, rates, orderCogsDay, ordersAt])
  const refundsEur = useMemo(
    () => refunds.map((r) => ({ ...r, amount: toEur(Number(r.amount) || 0, STORE_CURRENCY[r.store] || "EUR", r.date, rates) })),
    [refunds, rates],
  )
  const estCogsPerOrderEur = (storeName: string, date: string) => avgCogsPerOrderEur(storeName, date, rates)

  const [dateFrom, dateTo] = getDateRange(preset, customFrom, customTo)
  // Browser's own calendar day, the same day the date presets use (not UTC)
  const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  const todayStr = localDay(new Date())
  // Compare with the period before. A range that runs until today compares its full days only
  // (today is still running), with the same number of full days before it.
  const live = dateTo >= todayStr && dateFrom < todayStr
  const yesterdayStr = localDay(new Date(Date.now() - 86400000))
  const cmpTo = live ? yesterdayStr : dateTo
  const [prevFrom, prevTo] = getPreviousRange(dateFrom, cmpTo)
  const showComparison = preset !== "today" && preset !== "all_time"
  const cmpLabel = `vs previous ${Math.round((Date.parse(prevTo) - Date.parse(prevFrom)) / 86400000) + 1} days`
  const cmpTitle = live ? "Full days only: today is still running, so it is not in the comparison" : undefined

  // Supplier order costs (ShipGoods / USAdrop) per store per day for the last 31 days of the range (same source as Daily Report)
  const cogsStart = (from: string, to: string) => {
    const from31 = new Date(Date.parse(to) - 30 * 86400000).toISOString().slice(0, 10)
    return from > from31 ? from : from31
  }
  const cogsRange = (from: string, to: string) => `/api/order-cogs?from=${cogsStart(from, to)}&to=${to}&by=day`
  const cogsUrl = useRef("")
  cogsUrl.current = cogsRange(dateFrom, dateTo)
  useEffect(() => {
    let live = true
    const url = cogsRange(dateFrom, dateTo)
    fetch(url)
      .then((r) => (r.ok ? r.json() : { rows: [], error: `HTTP ${r.status}` }))
      .then((d) => { if (live) { setOrderCogsDay(dropStopped(d.rows || [])); setSupplierRead({ url, ok: !d.error || !!d.stale }) } })
      .catch(() => { if (live) setSupplierRead({ url, ok: false }) })
    return () => {
      live = false
    }
  }, [dateFrom, dateTo])
  // Live reload of the supplier order costs: keep the old rows on a failed read or when the range changed meanwhile.
  // A supplier read that failed with no saved answer comes back as { rows: [], error } (no `stale`): that is not
  // "no supplier costs", so the old rows stay too; else profit jumped for one 3-minute tick (audit, 20 Dec 2026).
  useLiveReload(() => {
    const url = cogsUrl.current
    return fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.rows && !(d.error && !d.stale) && cogsUrl.current === url) { setOrderCogsDay(dropStopped(d.rows)); setSupplierRead({ url, ok: true }) } })
      .catch(() => {})
  })

  // Orders without a supplier cost yet count €0 in the profit: how many, per store and day, for the lines below (audit,
  // 22 Dec 2026). Supplier costs are read for the last 31 days of the range at most, so the count covers those days.
  const supplierState = supplierRead?.url !== cogsRange(dateFrom, dateTo) ? "loading" : supplierRead.ok ? "ok" : "failed"
  const missingOn = useMemo(() => {
    const supplier = orderCogsDayEur(orderCogsDay, ordersAt, rates)
    const savedDays = new Set(cogs.map((r) => `${r.store}|${r.date}`))
    return (from: string, to: string) => missingCogs({ ordersAt, supplier, unpaid: orderCogsDay, savedDays, from, to })
  }, [orderCogsDay, ordersAt, rates, cogs])
  const missingBy = useMemo(
    () => (supplierState === "ok" ? missingPerStore(missingOn(cogsStart(dateFrom, dateTo), dateTo)) : {}),
    [supplierState, missingOn, dateFrom, dateTo],
  )
  const missingN = Object.entries(missingBy).reduce((n, [s, v]) => n + (store === "Overall" || s === store ? v : 0), 0)
  const missingDays = cogsStart(dateFrom, dateTo) > dateFrom ? " in the last 31 days" : ""

  const filtered = useMemo(() => {
    const inRange = (d: string) => d >= dateFrom && d <= dateTo
    const inPrevRange = (d: string) => d >= prevFrom && d <= prevTo
    const inStore = (s: string) => store === "Overall" || s === store

    return {
      revenue: revenueEur.filter((r) => inRange(r.date) && inStore(r.store)),
      spend: spendEur.filter((r) => inRange(r.date) && inStore(r.store)),
      cogs: cogsEur.filter((r) => inRange(r.date) && inStore(r.store)),
      sessions: sessions.filter((r) => inRange(r.date) && inStore(r.store)),
      refunds: refundsEur.filter((r) => inRange(r.date) && inStore(r.store)),
      prevRevenue: revenueEur.filter((r) => inPrevRange(r.date) && inStore(r.store)),
      prevSpend: spendEur.filter((r) => inPrevRange(r.date) && inStore(r.store)),
      prevCogs: cogsEur.filter((r) => inPrevRange(r.date) && inStore(r.store)),
      prevRefunds: refundsEur.filter((r) => inPrevRange(r.date) && inStore(r.store)),
      prevSessions: sessions.filter((r) => inPrevRange(r.date) && inStore(r.store)),
    }
  }, [revenueEur, spendEur, cogsEur, sessions, refundsEur, dateFrom, dateTo, prevFrom, prevTo, store])

  function computeKPI(
    rev: typeof filtered.revenue,
    sp: typeof filtered.spend,
    cg: typeof filtered.cogs,
    ses: typeof filtered.sessions,
    ref: typeof filtered.refunds,
    cogsOpen = false, // orders without a supplier cost yet, or the supplier costs could not be read
  ): KPIData {
    const totalRevenue = rev.reduce((s, r) => s + r.revenue, 0)
    const totalOrders = rev.reduce((s, r) => s + r.orders, 0)
    const totalSpend = sp.reduce((s, r) => s + r.spend, 0)
    const actualCogs = cg.reduce((s, r) => s + r.cogs, 0)
    const totalRefundAmount = ref.reduce((s, r) => s + r.amount, 0)

    const cogsDates = new Set(cg.map((r) => `${r.date}|${r.store}`))
    let estCogs = 0
    for (const r of rev) {
      if (!cogsDates.has(`${r.date}|${r.store}`) && AVG_COGS_PER_ORDER[r.store]) {
        estCogs += r.orders * estCogsPerOrderEur(r.store, r.date)
      }
    }
    const totalCogs = actualCogs + estCogs

    let txnFees = 0
    if (includeTxnFees) {
      for (const r of rev) {
        txnFees += r.revenue * (TRANSACTION_FEE_RATE[r.store] || 0.035)
      }
    }

    let mediaBuyerFees = 0
    if (includeTxnFees) {
      for (const r of sp) mediaBuyerFees += r.spend * mbOn(r.store, r.date)
    }

    // Revenue is gross (order rows only); refunds are subtracted here.
    const profit = totalRevenue - totalRefundAmount - totalSpend - totalCogs - txnFees - mediaBuyerFees

    const totalSessions = ses.reduce((s, r) => s + r.sessions, 0)
    const ordersWithSessions = ordersWithVisits(rev, visitDays(ses))

    const cogsPercent = totalRevenue > 0 ? (totalCogs / totalRevenue) * 100 : 0
    let weightedTxnRate = 0
    if (totalRevenue > 0) {
      for (const r of rev) {
        weightedTxnRate += (r.revenue / totalRevenue) * (TRANSACTION_FEE_RATE[r.store] || 0.035)
      }
    }
    const mbRate = totalSpend > 0 ? sp.reduce((s, r) => s + r.spend * mbOn(r.store, r.date), 0) / totalSpend : 0
    const be = breakEvenRoas(cogsPercent / 100, weightedTxnRate, mbRate)
    const breakevenRoas = Number.isFinite(be) ? be : 0

    // "Partial" next to COGS while orders have no supplier cost yet; nothing is estimated since 12 Dec (audit, 22 Dec 2026)
    const cogsConfidence: CogsConfidence = cogsOpen ? "partial" : "actual"

    return {
      revenue: totalRevenue,
      spend: totalSpend,
      cogs: actualCogs,
      estCogs,
      txnFees,
      mediaBuyerFees,
      profit,
      orders: totalOrders,
      roas: totalSpend > 0 ? totalRevenue / totalSpend : 0,
      cogsPercent,
      sessions: totalSessions,
      cvr: totalSessions > 0 ? (ordersWithSessions / totalSessions) * 100 : null,
      refundAmount: totalRefundAmount,
      refundRate: totalRevenue > 0 ? (totalRefundAmount / totalRevenue) * 100 : 0,
      breakevenRoas,
      cogsConfidence,
    }
  }

  const kpi = useMemo(
    () => computeKPI(filtered.revenue, filtered.spend, filtered.cogs, filtered.sessions, filtered.refunds, missingN > 0 || supplierState === "failed"),
    [filtered, includeTxnFees, rates, feeSettings, missingN, supplierState],
  )

  const prevKpi = useMemo((): KPIData | null => {
    if (!showComparison) return null
    return computeKPI(filtered.prevRevenue, filtered.prevSpend, filtered.prevCogs, filtered.prevSessions, filtered.prevRefunds)
  }, [filtered, showComparison, includeTxnFees, rates, feeSettings])

  // The current numbers the deltas compare: without today while the range is still running
  const cmpKpi = useMemo((): KPIData => {
    if (!live) return kpi
    const full = <T extends { date: string }>(xs: T[]) => xs.filter((r) => r.date <= cmpTo)
    return computeKPI(full(filtered.revenue), full(filtered.spend), full(filtered.cogs), full(filtered.sessions), full(filtered.refunds))
  }, [kpi, live, cmpTo, filtered, includeTxnFees, rates, feeSettings])

  const storeKPIs = useMemo((): StoreKPI[] => {
    if (store !== "Overall") return []
    // A stopped store keeps its card only for periods where it still has numbers
    const storeNames: string[] = [...STORES.filter((s) => s !== "Overall"), ...stoppedWithData(filtered.revenue, filtered.spend)]
    return storeNames.map((s) => {
      const rev = filtered.revenue.filter((r) => r.store === s)
      const sp = filtered.spend.filter((r) => r.store === s)
      const cg = filtered.cogs.filter((r) => r.store === s)
      const ref = filtered.refunds.filter((r) => r.store === s)

      const totalRevenue = rev.reduce((sum, r) => sum + r.revenue, 0)
      const totalSpend = sp.reduce((sum, r) => sum + r.spend, 0)
      const totalRefund = ref.reduce((sum, r) => sum + r.amount, 0)
      const actualCog = cg.reduce((sum, r) => sum + r.cogs, 0)

      const cogsDates = new Set(cg.map((r) => r.date))
      let est = 0
      for (const r of rev) {
        if (!cogsDates.has(r.date) && AVG_COGS_PER_ORDER[s]) {
          est += r.orders * estCogsPerOrderEur(s, r.date)
        }
      }
      const totalCog = actualCog + est

      let txn = 0
      if (includeTxnFees) {
        for (const r of rev) txn += r.revenue * (TRANSACTION_FEE_RATE[s] || 0.035)
        for (const r of sp) txn += r.spend * mbOn(s, r.date)
      }

      return {
        store: s,
        revenue: totalRevenue,
        orders: rev.reduce((sum, r) => sum + r.orders, 0),
        spend: totalSpend,
        roas: totalSpend > 0 ? totalRevenue / totalSpend : 0,
        refundAmount: totalRefund,
        refundRate: totalRevenue > 0 ? (totalRefund / totalRevenue) * 100 : 0,
        profit: totalRevenue - totalRefund - totalSpend - totalCog - txn,
      }
    }).filter((s) => s.revenue > 0 || s.spend > 0)
  }, [filtered, store, includeTxnFees, rates, feeSettings])

  type DayRows = { revenue: typeof filtered.revenue; spend: typeof filtered.spend; cogs: typeof filtered.cogs; refunds: typeof filtered.refunds; sessions: typeof filtered.sessions }
  const dailyRows = (f: DayRows): DailyBriefingRow[] => {
    const dates = new Set([
      ...f.revenue.map((r) => r.date),
      ...f.spend.map((r) => r.date),
      ...f.cogs.map((r) => r.date),
    ])

    const revByDate = new Map<string, { revenue: number; orders: number }>()
    for (const r of f.revenue) {
      const entry = revByDate.get(r.date) || { revenue: 0, orders: 0 }
      entry.revenue += r.revenue
      entry.orders += r.orders
      revByDate.set(r.date, entry)
    }

    const spendByDate = new Map<string, number>()
    for (const r of f.spend) spendByDate.set(r.date, (spendByDate.get(r.date) || 0) + r.spend)

    const cogsByDate = new Map<string, number>()
    const cogsDateStores = new Set<string>()
    for (const r of f.cogs) {
      cogsByDate.set(r.date, (cogsByDate.get(r.date) || 0) + r.cogs)
      if (Number(r.cogs) > 0) cogsDateStores.add(`${r.date}|${r.store}`) // a ShipGoods-refund-only day still gets the estimate
    }

    const refundByDate = new Map<string, number>()
    for (const r of f.refunds) refundByDate.set(r.date, (refundByDate.get(r.date) || 0) + r.amount)

    const withVisits = visitDays(f.sessions) // CVR counts only orders of stores whose visits are in, like the CVR card
    const sessionsByDate = new Map<string, number>()
    for (const r of f.sessions) sessionsByDate.set(r.date, (sessionsByDate.get(r.date) || 0) + r.sessions)

    return Array.from(dates)
      .sort()
      .map((date) => {
        const rev = revByDate.get(date) || { revenue: 0, orders: 0 }
        const sp = spendByDate.get(date) || 0
        const actualCog = cogsByDate.get(date) || 0
        const refAmt = refundByDate.get(date) || 0

        let est = 0
        for (const r of f.revenue.filter((x) => x.date === date)) {
          if (!cogsDateStores.has(`${r.date}|${r.store}`) && AVG_COGS_PER_ORDER[r.store]) {
            est += r.orders * estCogsPerOrderEur(r.store, r.date)
          }
        }
        const totalCog = actualCog + est

        let txnOnly = 0
        let mbOnly = 0
        if (includeTxnFees) {
          for (const r of f.revenue.filter((x) => x.date === date)) {
            txnOnly += r.revenue * (TRANSACTION_FEE_RATE[r.store] || 0.035)
          }
          for (const r of f.spend.filter((x) => x.date === date)) {
            mbOnly += r.spend * mbOn(r.store, r.date)
          }
        }
        const dayTxn = txnOnly + mbOnly
        const ses = sessionsByDate.get(date)
        const be = rev.revenue > 0 ? breakEvenRoas(totalCog / rev.revenue, txnOnly / rev.revenue, sp > 0 ? mbOnly / sp : 0) : NaN

        return {
          date,
          revenue: Math.round(rev.revenue),
          orders: rev.orders,
          spend: Math.round(sp),
          roas: sp > 0 ? rev.revenue / sp : 0,
          refundAmount: Math.round(refAmt),
          refundRate: rev.revenue > 0 ? (refAmt / rev.revenue) * 100 : 0,
          cogs: Math.round(totalCog),
          profit: Math.round(rev.revenue - refAmt - sp - totalCog - dayTxn),
          isToday: date === todayStr,
          sessions: ses ?? null,
          cvr: ses && ses > 0 ? (ordersWithVisits(f.revenue.filter((x) => x.date === date), withVisits) / ses) * 100 : null,
          fees: Math.round(dayTxn),
          beRoas: Number.isFinite(be) ? be : null,
        }
      })
  }
  const dailyBriefing = useMemo(
    () => dailyRows(filtered),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filtered, includeTxnFees, rates, todayStr, feeSettings],
  )
  const prevDaily = useMemo(
    () => (showComparison ? dailyRows({ revenue: filtered.prevRevenue, spend: filtered.prevSpend, cogs: filtered.prevCogs, refunds: filtered.prevRefunds, sessions: filtered.prevSessions }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filtered, showComparison, includeTxnFees, rates, feeSettings],
  )

  // ROAS trend alerts: judge trends, not single days. Today (live, partial) is
  // excluded. Compares the last ALERT_RECENT_DAYS complete days with the
  // ALERT_BASELINE_DAYS complete days before that, independent of the date picker.
  const roasAlerts = useMemo(() => {
    const ALERT_RECENT_DAYS = 3
    const ALERT_BASELINE_DAYS = 7
    const MIN_RECENT_SPEND = 30
    const dayStr = (offset: number) => { const d = new Date(); d.setDate(d.getDate() - offset); return localDay(d) }
    const recentFrom = dayStr(ALERT_RECENT_DAYS)
    const baselineFrom = dayStr(ALERT_RECENT_DAYS + ALERT_BASELINE_DAYS)
    const inRecent = (d: string) => d >= recentFrom && d < todayStr
    const inBaseline = (d: string) => d >= baselineFrom && d < recentFrom

    const alerts: RoasAlert[] = []
    const storeNames = store === "Overall" ? STORES.filter((s) => s !== "Overall") : [store]
    const inWindow = (d: string) => d >= baselineFrom && d < todayStr
    for (const s of storeNames) {
      const sum = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((a, r) => a + pick(r), 0)
      const rRev = sum(revenueEur.filter((r) => r.store === s && inRecent(r.date)), (r) => r.revenue)
      const rSpend = sum(spendEur.filter((r) => r.store === s && inRecent(r.date)), (r) => r.spend)
      const bRev = sum(revenueEur.filter((r) => r.store === s && inBaseline(r.date)), (r) => r.revenue)
      const bSpend = sum(spendEur.filter((r) => r.store === s && inBaseline(r.date)), (r) => r.spend)
      if (rSpend < MIN_RECENT_SPEND || bSpend <= 0) continue
      const recentRoas = rRev / rSpend
      const baselineRoas = bRev / bSpend
      if (!(baselineRoas > 0 && recentRoas < baselineRoas * 0.7)) continue

      // Store break-even ROAS over the whole 10-day window (more stable than 3 days):
      // COGS % (actual, else estimated per order) + transaction fee rate.
      const wRev = revenueEur.filter((r) => r.store === s && inWindow(r.date))
      const wCogs = cogsEur.filter((r) => r.store === s && inWindow(r.date))
      const cogsDays = new Set(wCogs.filter((r) => Number(r.cogs) > 0).map((r) => r.date))
      const revTotal = sum(wRev, (r) => r.revenue)
      const cogsTotal =
        sum(wCogs, (r) => r.cogs) +
        sum(wRev.filter((r) => !cogsDays.has(r.date) && AVG_COGS_PER_ORDER[s]), (r) => r.orders * estCogsPerOrderEur(s, r.date))
      const breakevenRoas = breakEvenRoas(revTotal > 0 ? cogsTotal / revTotal : 0, TRANSACTION_FEE_RATE[s] || 0.035, mediaBuyerRateNow(feeSettings, s))

      const severity: RoasAlert["severity"] =
        recentRoas < breakevenRoas ? "loss" : recentRoas < breakevenRoas * 1.2 ? "thin" : "ok"
      alerts.push({
        store: s, recentRoas, baselineRoas, breakevenRoas, severity, recentFrom, baselineFrom,
        cogsMissing: (missingPerStore(missingOn(baselineFrom, dayStr(1)))[s] || 0) > 0,
        drop: ((baselineRoas - recentRoas) / baselineRoas) * 100,
      })
    }
    const rank = { loss: 0, thin: 1, ok: 2 }
    return alerts.sort((a, b) => rank[a.severity] - rank[b.severity])
  }, [revenueEur, spendEur, cogsEur, store, todayStr, rates, feeSettings, missingOn])

  // Dismissed alerts stay hidden for the rest of the day; they come back tomorrow if the drop is still there.
  const [dismissedAlerts, setDismissedAlerts] = useState<string[]>([])
  const dismissKey = `roas-alerts-dismissed-${todayStr}`
  useEffect(() => {
    try {
      setDismissedAlerts(JSON.parse(localStorage.getItem(dismissKey) || "[]"))
    } catch {
      setDismissedAlerts([])
    }
  }, [dismissKey])
  const dismissAlert = (s: string) => {
    const next = [...dismissedAlerts, s]
    setDismissedAlerts(next)
    try {
      localStorage.setItem(dismissKey, JSON.stringify(next))
    } catch {}
  }
  const visibleAlerts = roasAlerts.filter((a) => !dismissedAlerts.includes(a.store))
  const [openAlert, setOpenAlert] = useState<string | null>(null)

  // Trend card: the split row under the chart (per store, per channel, profit parts), each with its change
  const trendSplits = useMemo(() => {
    const full = <T extends { date: string }>(xs: T[]) => (live ? xs.filter((r) => r.date <= cmpTo) : xs)
    const pct = (a: number, b: number | null | undefined) => (showComparison && b ? ((a - b) / Math.abs(b)) * 100 : null)
    const of = <T extends { store: string }>(xs: T[], s: string) => xs.filter((r) => r.store === s)
    const names: string[] = store === "Overall" ? [...STORES.filter((s) => s !== "Overall"), ...stoppedWithData(filtered.revenue, filtered.spend)] : []
    const perStore = names
      .map((s) => {
        const cur = { revenue: of(filtered.revenue, s), spend: of(filtered.spend, s), cogs: of(filtered.cogs, s), sessions: of(filtered.sessions, s), refunds: of(filtered.refunds, s) }
        const k = computeKPI(cur.revenue, cur.spend, cur.cogs, cur.sessions, cur.refunds)
        const c = live ? computeKPI(full(cur.revenue), full(cur.spend), full(cur.cogs), full(cur.sessions), full(cur.refunds)) : k
        const p = showComparison ? computeKPI(of(filtered.prevRevenue, s), of(filtered.prevSpend, s), of(filtered.prevCogs, s), of(filtered.prevSessions, s), of(filtered.prevRefunds, s)) : null
        return { s, k, c, p }
      })
      .filter((x) => x.k.revenue > 0 || x.k.spend > 0)
    const byChannel = (xs: typeof filtered.spend) => {
      const m: Record<string, number> = {}
      for (const r of xs) m[r.channel] = (m[r.channel] || 0) + r.spend
      return m
    }
    const chNow = byChannel(filtered.spend), chCmp = byChannel(full(filtered.spend)), chPrev = byChannel(filtered.prevSpend)
    const channels = Object.keys(chNow).filter((c) => chNow[c] > 0).sort((a, b) => chNow[b] - chNow[a])
    const k = kpi, c = cmpKpi, p = showComparison ? prevKpi : null
    const other = (x: KPIData) => x.refundAmount + (x.txnFees || 0) + (x.mediaBuyerFees || 0)
    return {
      profit: store === "Overall"
        ? { title: "", items: [], change: Object.fromEntries(perStore.map((x) => [x.s, pct(x.c.profit, x.p?.profit)])) } // per store: in the store cards below
        : { title: "Where the money goes", items: [
            { label: "Revenue", value: k.revenue, pct: pct(c.revenue, p?.revenue), good: "up" as const },
            { label: "Ad spend", value: k.spend, pct: pct(c.spend, p?.spend), good: "down" as const },
            { label: "COGS", value: k.cogs + k.estCogs, pct: pct(c.cogs + c.estCogs, p ? p.cogs + p.estCogs : null), good: "down" as const },
            { label: "Refunds + fees", value: other(k), pct: pct(other(c), p ? other(p) : null), good: "down" as const },
          ] },
      revenue: store === "Overall"
        ? { title: "Revenue per store", items: perStore.map((x) => ({ label: storeLabel(x.s), value: x.k.revenue, pct: pct(x.c.revenue, x.p?.revenue), good: "up" as const, color: STORE_COLORS[x.s] })) }
        : { title: "Revenue in parts", items: [
            { label: "Orders", value: k.orders, money: false, pct: pct(c.orders, p?.orders), good: "up" as const },
            { label: "Avg. order", value: k.orders ? k.revenue / k.orders : 0, pct: pct(c.orders ? c.revenue / c.orders : 0, p && p.orders ? p.revenue / p.orders : null), good: "up" as const },
            ...(k.cvr !== null ? [{ label: "CVR", value: Math.round(k.cvr * 100) / 100, money: false, suffix: "%", pct: pct(c.cvr ?? 0, p?.cvr), good: "up" as const }] : []),
          ] },
      spend: { title: "Ad spend per channel", items: channels.map((ch) => ({ label: ch, value: chNow[ch], pct: pct(chCmp[ch] || 0, showComparison ? chPrev[ch] : null), good: "down" as const, color: CHANNEL_COLORS[ch] })) },
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, kpi, cmpKpi, prevKpi, live, cmpTo, showComparison, store, includeTxnFees, rates, feeSettings])


  return (
    <main className="page-enter page-pad min-h-screen">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-6">
        <div>
          <div className="text-[12px] mb-1" style={{ color: "var(--text-dim)" }}>Home</div>
          <h1 className="text-[clamp(26px,2.6vw,40px)] leading-[1.1] font-semibold tracking-[-0.025em]" style={{ color: "var(--text)" }}>{greeting()} boss👋</h1>
          <div className="text-[13px] mt-1" style={{ color: "var(--text-muted)" }}>
            {store === "Overall" ? "All stores" : storeLabel(store)}
            <span style={{ color: "var(--text-dim)" }}>{lastRefresh ? ` · updated ${new Date(lastRefresh).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}</span>
          </div>
        </div>
        {/* Page-wide controls in one place, right of the title (owner, 17 Dec 2026): the fees switch sat above the cards */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 mr-1">
            <span className="text-[12.5px]" style={{ color: "var(--text-muted)" }} title="Switch on to subtract fees, like the profit sheet: transaction fee (6% Google stores, 2.9% Meta stores) + media buyer fee (the % of ad spend set per store in Store Settings, from its start date)">Include fees</span>
            <button
              onClick={() => setIncludeTxnFees(!includeTxnFees)}
              className="relative w-7 h-4 rounded-full transition-all"
              style={{ background: includeTxnFees ? "rgba(10,132,255,0.5)" : "rgba(255,255,255,0.08)" }}
              aria-pressed={includeTxnFees}
              aria-label="Include fees"
            >
              <span
                className="absolute top-[2px] left-[2px] w-3 h-3 rounded-full transition-transform"
                style={{
                  background: includeTxnFees ? "#cfe6ff" : "rgba(255,255,255,0.3)",
                  transform: includeTxnFees ? "translateX(12px)" : "translateX(0)",
                }}
              />
            </button>
          </div>
          <RangeButtons preset={preset} onChange={setPreset} />
          <DatePicker
            preset={preset}
            customFrom={customFrom}
            customTo={customTo}
            onChange={(p, f, t) => {
              setPreset(p)
              if (f) setCustomFrom(f)
              if (t) setCustomTo(t)
            }}
          />
        </div>
      </div>
      <PageGuide />

      <FixBanner onApply={(ctx) => {
        if (ctx.store) {
          const match = STORES.find((s) => s === ctx.store)
          if (match) setStore(match)
        }
      }} />

      {/* No "ShipGoods billed above the quote" banner (owner, 17 Dec 2026: "these should be sent automatic in slack WHY DOES
          IT EVEN SHOW ME"): overpaid orders go to #supplier-payments by themselves; only a failed post is a to-do */}

      <div className="attention glass rounded-2xl mb-4">
        <NextBestAction />
        <HomePeakAlerts />
      </div>

      <div className="mb-4">
        <StoreTabs active={store} onChange={setStore} />
      </div>

      {loading ? (
        <div className="flex flex-col items-center justify-center py-24 gap-3">
          <div className="relative w-8 h-8">
            <div
              className="absolute inset-0 rounded-full animate-spin"
              style={{ border: "2px solid rgba(255,255,255,0.06)", borderTopColor: "var(--accent)" }}
            />
          </div>
          <span className="text-[11.5px] font-medium uppercase tracking-wider" style={{ color: "var(--text-dim)" }}>Loading…</span>
        </div>
      ) : loadError ? (
        <Notice tone="error">
          <div className="flex flex-wrap items-center gap-3">
            <span>Couldn&apos;t load the numbers: {loadError}.</span>
            <Button size="sm" onClick={() => load()}>Try again</Button>
          </div>
        </Notice>
      ) : (
        <>
          {visitsError && <Notice tone="warning">Couldn&apos;t load the visits ({visitsError}), so CVR is not shown.</Notice>}
          {feeNotLoaded && <Notice tone="warning">Media buyer fee not loaded, so profit and break-even ROAS are without it.</Notice>}
          {rates.fallback && (
            <div
              className="rounded-xl px-4 py-2.5 mb-4 flex items-center gap-2"
              style={{ background: "rgba(245,158,11,0.1)", border: "1px solid rgba(245,158,11,0.2)" }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--orange)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
              <span className="text-[12.5px] font-medium" style={{ color: "var(--orange)" }}>
                Could not get today&apos;s ECB exchange rates. We use backup rates (€1 = $1.11 / £0.835 / A$1.70), so amounts can be a little off.
              </span>
            </div>
          )}

          <div className="mb-4">
            <KPICards data={kpi} cmpData={cmpKpi} prevData={showComparison ? prevKpi : null} cmpLabel={cmpLabel} cmpTitle={cmpTitle} includeTxnFees={includeTxnFees} />
          </div>

          <TodayCard store={store} rates={rates} />

          <div className="mb-4">
            <TrendCard
              days={dailyBriefing}
              prevDays={prevDaily}
              from={dateFrom}
              to={dateTo > todayStr ? todayStr : dateTo}
              prevFrom={prevFrom}
              prevTo={prevTo}
              splits={trendSplits}
              store={store}
            />
          </div>

          {visibleAlerts.length > 0 && (
            <div className="attention glass rounded-2xl mb-4">
              {visibleAlerts.map((a) => {
                const tone = ALERT_TONE[a.severity]
                const be = Number.isFinite(a.breakevenRoas) ? `${a.breakevenRoas.toFixed(2)}x` : "n/a"
                const isOpen = openAlert === a.store
                return (
                  <div
                    key={a.store}
                  >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={isOpen}
                    onClick={() => setOpenAlert(isOpen ? null : a.store)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault()
                        setOpenAlert(isOpen ? null : a.store)
                      }
                    }}
                    title={isOpen ? "Hide details" : "Show why this happened"}
                    className="attention-row cursor-pointer" style={{ flexWrap: "nowrap" }}
                  >
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: tone.color }} />
                    <span className="text-[14px] flex-1 min-w-0" style={{ color: "var(--text)" }} title={`Last 3 days ${a.recentRoas.toFixed(2)}x, the 7 days before ${a.baselineRoas.toFixed(2)}x, break-even ${be}`}>
                      {storeLabel(a.store)}: ROAS down {a.drop.toFixed(0)}% to {a.recentRoas.toFixed(2)}x
                      <span style={{ color: "var(--text-dim)" }}> · {tone.label} (break-even {be}{a.cogsMissing ? ", COGS not complete" : ""})</span>
                    </span>
                    <span className="shrink-0 text-[12.5px] flex items-center gap-1" style={{ color: "#64b5ff" }}>
                      {isOpen ? "Hide" : "Why?"}
                      <svg
                        width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                        style={{ transform: isOpen ? "rotate(180deg)" : undefined, transition: "transform 150ms" }}
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        dismissAlert(a.store)
                      }}
                      aria-label={`Hide ${a.store} alert`}
                      title="Hide for today"
                      className="shrink-0 w-6 h-6 rounded-md flex items-center justify-center transition-opacity opacity-60 hover:opacity-100"
                      style={{ color: "var(--text-muted)" }}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                        <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </div>
                  {isOpen && (
                    <RoasAlertDetail
                      store={a.store}
                      revenue={revenueEur.filter((r) => r.store === a.store)}
                      spend={spendEur.filter((r) => r.store === a.store)}
                      sessions={sessions.filter((r) => r.store === a.store)}
                      baselineFrom={a.baselineFrom}
                      recentFrom={a.recentFrom}
                      todayStr={todayStr}
                      recentDays={3}
                      baselineDays={7}
                      breakevenRoas={a.breakevenRoas}
                      color={tone.color}
                    />
                  )}
                  </div>
                )
              })}
            </div>
          )}

          {store === "Overall" && storeKPIs.length > 0 && (
            <div className="mb-4">
              <div className="text-[15px] font-medium tracking-[-0.01em] mt-6 mb-3" style={{ color: "var(--text)" }}>
                Compare stores
              </div>
              <StoreComparison stores={storeKPIs} change={"change" in trendSplits.profit ? trendSplits.profit.change : undefined} />
              {missingN > 0 && (
                <div className="text-[12px] mt-2" style={{ color: "var(--orange)" }} title="These orders count €0, so the profit of these stores is too high until the supplier quotes or bills them">
                  No supplier cost yet{missingDays} (counted €0): {storeKPIs.filter((s) => missingBy[s.store]).map((s) => `${storeLabel(s.store)} ${missingBy[s.store]}`).join(" · ")}
                </div>
              )}
            </div>
          )}

          <div className="mb-4">
            <div className="text-[15px] font-medium tracking-[-0.01em] mt-6 mb-3" style={{ color: "var(--text)" }}>
              Day by day
            </div>
            <DailyTable data={dailyBriefing} />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-std mb-4">
            <SpendByChannelChart data={filtered.spend} />
            {store === "Overall" ? (
              <RevenueByStoreChart data={filtered.revenue} />
            ) : (
              <SpendByAccountChart data={filtered.spend} />
            )}
          </div>

          {/* Less text (owner, 17 Dec 2026): one short line, the conversion details behind "How amounts are converted" */}
          <div className="flex flex-col items-center gap-1 text-[10.5px] py-3" style={{ color: "var(--text-dim)" }}>
            <div>
              All amounts in EUR
              {supplierState === "loading" && " · Loading supplier costs…"}
              {supplierState === "failed" && <span style={{ color: "var(--orange)" }}> · Supplier costs not fully loaded: COGS may be incomplete</span>}
              {missingN > 0 && (
                <span style={{ color: "var(--orange)" }}> · {missingN} order{missingN === 1 ? "" : "s"}{missingDays} {missingN === 1 ? "has" : "have"} no supplier cost yet (counted €0)</span>
              )}
            </div>
            <More label="How amounts are converted">
              Lumé &amp; S&amp;A revenue is converted from USD, C&amp;C from GBP, Maeve &amp; Shelby from AUD, and COGS from USD, with the ECB rate of each day
              {rates.fallback
                ? " (could not get ECB rates, using €1 = $1.11 / £0.835 / A$1.70)"
                : ` (latest €1 = $${rates.byDate[rates.dates[rates.dates.length - 1]].USD.toFixed(4)} / £${rates.byDate[rates.dates[rates.dates.length - 1]].GBP.toFixed(4)} / A$${(rates.byDate[rates.dates[rates.dates.length - 1]].AUD || 0).toFixed(4)})`}
            </More>
          </div>
        </>
      )}
    </main>
  )
}
