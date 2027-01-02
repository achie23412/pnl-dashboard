"use client"
import { useEffect, useState, useMemo, useRef } from "react"
import { useLiveReload } from "@/lib/live"
import { db } from "@/lib/db-client"
import { STORES, TRANSACTION_FEE_RATE, STORE_TIMEZONE, STORE_MARKET, dropStopped, stoppedWithData, breakEvenRoas, storeLabel } from "@/lib/constants"
import { CURRENCY_SIGN } from "@/lib/cs-log"
import { mediaBuyerRate } from "@/lib/fee-settings"
import { useFeeSettingsRead } from "@/lib/use-fee-settings"
import { STORE_CURRENCY, COGS_CURRENCY, fetchEurRates, toEur, FALLBACK_RATES } from "@/lib/currency"
import type { EurRates } from "@/lib/currency"
import { keepGoodRates, type GoodRates } from "@/lib/keep-rates"
import { orderCogsDayEur, avgCogsPerOrderEur } from "@/lib/cogs-estimate"
import { ordersWithVisits, visitDays } from "@/lib/cvr"
import { failedRead } from "@/lib/failed-read"
import { UnpaidCogsBanner } from "@/components/UnpaidCogsBanner"
import { UnpaidOrdersModal, daysWaiting } from "@/components/UnpaidOrdersModal"
import type { RevenueRow, SpendRow, CogsRow, RefundRow } from "@/lib/types"
import { FixBanner } from "@/components/FixBanner"
import { PageShell } from "@/components/PageShell"
import { DatePicker } from "@/components/DatePicker"
import { getDateRange } from "@/lib/date-range"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Button, Loading, EmptyState, Notice, TH, TD, ROW_BORDER } from "@/components/ui"
import { More } from "@/components/Section"
import { NumberDetail, type CogsRead, type OpenNumber, type StoreTotals } from "@/components/NumberDetail"
import type { CogsDay, DetailKey, RefundSaved } from "@/lib/report-detail"
import type { OrderCogsLine } from "@/lib/order-cogs"
import { storeReasons, COGS_TARGET, COGS_TARGET_STORES, type ProductSpend, type ReasonPeriod, type StoreReasons, type SoldProduct } from "@/lib/store-reasons"
import type { StoreChanges } from "@/lib/change-effects"

// Database reads go through our logged-in server (/api/db), not the public Supabase key
const supabase = db

function toInputDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

function formatDate(dateStr: string) {
  const d = new Date(dateStr + "T00:00:00")
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" })
}

function getLocalDate(tz: string): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: tz })
}

function getLocalTime(tz: string): string {
  return new Date().toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" })
}

interface StoreRow {
  store: string
  revenue: number
  orders: number
  sessions: number | null
  cvr: number | null
  cvrOrders: number // orders of the days with visits: the ones CVR counts (lib/cvr.ts)
  spend: number
  roas: number
  cogs: number
  refunds: number
  profit: number
  txnFee: number
  mbFee: number
  cogsPending: number // orders the supplier hasn't billed yet (counted at EUR 0: never estimated)
  spendByChannel: Record<string, number>
  cogsDays: CogsDay[] // how each day's COGS came about (click on COGS)
}

interface OrderCogsRow { store: string; date: string; cogs_usd: number; priced: number; pending: number; priced_usd: number; usadrop?: number; usadrop_usd?: number; paid?: number; paid_usd?: number; unpaid?: number; unpaid_shipped?: number; unpaid_missing_items?: number; quote_over?: number; quote_over_usd?: number; quote_under?: number; quote_under_usd?: number }

// Same calendar day n days earlier (YYYY-MM-DD)
const shiftIso = (iso: string, n: number) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

interface AdPerfRow {
  store: string
  channel: string
  spend: number
  clicks: number
  impressions: number
  ctr: number
  cpc: number
}

export default function DailyReportPage() {
  // Date range, same picker and presets as the Main Hub (one day = from and to the same day)
  const [preset, setPreset] = useState("today")
  const [customFrom, setCustomFrom] = useState("")
  const [customTo, setCustomTo] = useState("")
  const [from, to] = getDateRange(preset, customFrom, customTo)
  const date = to // the range's last day (rates, single-day labels)
  const oneDay = from === to
  const nDays = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1
  const setRange = (f: string, t: string) => {
    setPreset("custom")
    setCustomFrom(f)
    setCustomTo(t)
  }
  // A link to one day (To-do "Unusual yesterday": /daily-report?date=YYYY-MM-DD) opens on that day
  useEffect(() => {
    const d = new URLSearchParams(window.location.search).get("date")
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) setRange(d, d)
  }, [])
  const [revenue, setRevenue] = useState<RevenueRow[]>([])
  const [spend, setSpend] = useState<SpendRow[]>([])
  const [cogs, setCogs] = useState<CogsRow[]>([])
  const [refunds, setRefunds] = useState<RefundRow[]>([])
  const [sessions, setSessions] = useState<{ store: string; date: string; sessions: number }[]>([])
  // errors = the channels (or one Google store) that couldn't be read, so the rows are not everything (audit, 22 Dec 2026)
  const [adRead, setAdRead] = useState<{ rows: AdPerfRow[]; errors: string[] }>({ rows: [], errors: [] })
  // "Why each store did this": the same store's days before (at least 7) and where the Google spend went
  const [base, setBase] = useState<{ rev: RevenueRow[]; sp: SpendRow[]; ses: { store: string; sessions: number; date: string }[]; ad: AdPerfRow[]; adErrors: string[]; rates: EurRates; days: number } | null>(null)
  const [products, setProducts] = useState<(ProductSpend & { store: string })[] | null>(null)
  const [productsError, setProductsError] = useState<string | null>(null) // Google's spend per product, not (all) read
  const productsGood = useRef(false) // the products on screen are complete: a silent reload that fails keeps them
  const [changesRead, setChangesRead] = useState(false) // our changes log came back: only then "no change of ours" can be said
  const [changes, setChanges] = useState<StoreChanges[]>([])
  const [sold, setSold] = useState<Record<string, SoldProduct[]> | null>(null) // Shopify units per product (product-catalog)
  const [prevChanges, setPrevChanges] = useState<StoreChanges[]>([]) // one-day report: the day before (a full day)
  // Include or exclude stores: the table, the totals and Ad Performance only count these
  const [fStore, setFStoreState] = useState<FilterValue>(EMPTY_FILTER)
  // remembered in this browser
  useEffect(() => {
    try {
      const v = localStorage.getItem("daily-report:stores")
      if (v) setFStoreState(JSON.parse(v) as FilterValue)
    } catch {
      // optional
    }
  }, [])
  const setFStore = (f: FilterValue) => {
    setFStoreState(f)
    try {
      localStorage.setItem("daily-report:stores", JSON.stringify(f))
    } catch {
      // optional
    }
  }
  // Notes: saved in this browser (localStorage), one note per day (or per range)
  const noteKey = `daily-report:note:${from === to ? from : `${from}_${to}`}`
  const [note, setNote] = useState("")
  useEffect(() => {
    try {
      setNote(localStorage.getItem(noteKey) || "")
    } catch {
      setNote("")
    }
  }, [noteKey])
  const saveNote = (v: string) => {
    setNote(v)
    try {
      if (v.trim()) localStorage.setItem(noteKey, v)
      else localStorage.removeItem(noteKey)
    } catch {
      // optional
    }
  }
  const [orderCogs, setOrderCogs] = useState<OrderCogsRow[] | null>(null)
  // The orders behind those supplier costs, from the same answer, so they always add up to them (click on COGS)
  const [cogsLines, setCogsLines] = useState<OrderCogsLine[] | null>(null)
  const [cogsRead, setCogsRead] = useState<CogsRead>({ error: null, old: false, failed: [], errors: [] })
  // The number that was clicked: every box and table number opens the exact rows behind it (owner, 23 Dec 2026)
  const [number, setNumber] = useState<OpenNumber | null>(null)
  // USAdrop orders of these days (fast: Shopify + uploaded invoices, no ShipGoods): paid = on an invoice
  type UdOrder = { store: string; date: string; order: string; cogs_usd: number; unquoted: number; invoiced: boolean; quote_order?: boolean; shipped?: boolean; needs_quote?: boolean }
  // Owner, 12 Dec 2026: "instead of Orders not paid to USAdrop yet make it not quoted yet". An order's COGS is known
  // once USAdrop quoted it (pasted order list) or billed it (invoice); only orders with neither are still waiting.
  // One rule (owner, 14 Dec 2026): no invoice, no order quote, and an item without a USAdrop price (server: needs_quote)
  const notQuoted = (o: UdOrder) => (o.needs_quote ?? (!o.invoiced && !o.quote_order && (o.unquoted || 0) > 0))
  const [udOrders, setUdOrders] = useState<UdOrder[] | null>(null)
  const [unpaidOpen, setUnpaidOpen] = useState(false)
  const { feeSettings, feeNotLoaded } = useFeeSettingsRead()
  const [rates, setRates] = useState<EurRates>(FALLBACK_RATES)
  const [loading, setLoading] = useState(true)
  // A failed read shows this line instead of "No data", and no numbers: the ones on screen can be another day's
  // (audit, 22 Dec 2026)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [visitsError, setVisitsError] = useState<string | null>(null) // only the visits failed: the rest of the page is right
  const shown = useRef("") // the dates whose numbers are on screen
  const [lastRefresh, setLastRefresh] = useState<string | null>(null)
  const [now, setNow] = useState(new Date())
  // Bumped when a new hourly refresh lands, so the open page reloads its numbers by itself
  const [refreshTick, setRefreshTick] = useState(0)

  useEffect(() => {
    const check = () =>
      supabase.from("refresh_log")
        .select("completed_at")
        .in("status", ["success", "partial"])
        .order("completed_at", { ascending: false })
        .limit(1)
        .then(({ data }) => {
          const at = data?.[0]?.completed_at as string | undefined
          if (!at) { setLastRefresh((prev) => prev ?? ""); return } // no refresh logged: load anyway
          setLastRefresh((prev) => {
            if (prev && prev !== at) setRefreshTick((t) => t + 1)
            return at
          })
        })
    check()
    const timer = setInterval(check, 2 * 60_000)
    window.addEventListener("pnl-refreshed", check) // "Refresh all data now" in the sidebar
    return () => {
      clearInterval(timer)
      window.removeEventListener("pnl-refreshed", check)
    }
  }, [])

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])

  // silent = live reload or a reload after a refresh: the page stays on screen, old numbers stay
  // until the new ones arrive, and a failed read keeps the old numbers.
  const loadSeq = useRef(0)
  // The last good ECB rates for the period and for the days before it: a reload whose rate download fails keeps them
  // when they were read for the same dates (lib/keep-rates.ts, audit 20 Dec 2026)
  const goodRates = useRef<GoodRates>(null)
  const goodBaseRates = useRef<GoodRates>(null)
  async function load(live: boolean) {
    const range = `${from}|${to}`
    const silent = live && shown.current === range // other dates than on screen: never silently under the new date
    const seq = ++loadSeq.current
    const stale = () => seq !== loadSeq.current // the date range changed meanwhile
    if (!silent) setLoading(true)
    const res = await Promise.all([
      supabase.from("daily_revenue").select("*").gte("date", from).lte("date", to).limit(20000),
      supabase.from("daily_spend").select("*").gte("date", from).lte("date", to).limit(20000),
      supabase.from("daily_cogs").select("*").gte("date", from).lte("date", to).limit(20000),
      supabase.from("refunds").select("*").gte("date", from).lte("date", to).limit(20000),
      supabase.from("daily_sessions").select("store,sessions,date").gte("date", from).lte("date", to).limit(20000),
    ])
    if (stale()) return
    const failed = failedRead({ Revenue: res[0], "Ad spend": res[1], COGS: res[2], Refunds: res[3] })
    const noVisits = res[4].error?.message ?? null
    if (silent && (failed || noVisits)) { setLoading(false); return }
    if (failed) { shown.current = ""; setUdOrders(null); setLoadError(failed); setLoading(false); return }
    const [{ data: rev }, { data: sp }, { data: cg }, { data: ref }, { data: ses }] = res
    const kept = keepGoodRates(goodRates.current, `${from}|${to}`, await fetchEurRates(from, to))
    if (stale()) return
    goodRates.current = kept.last
    const newRates = kept.rates
    // Stopped stores (Blinky) only show for days before their stop date
    setRevenue(dropStopped(rev as RevenueRow[]))
    setSpend(dropStopped(sp as SpendRow[]))
    setCogs(dropStopped(cg as CogsRow[]))
    setRefunds(dropStopped(ref as RefundRow[]))
    setSessions(dropStopped(((ses as { store: string; sessions: number; date: string }[]) || [])))
    setRates(newRates)
    setVisitsError(noVisits)
    setLoadError(null)
    shown.current = range
    // Actual supplier cost of the orders placed in these days (ShipGoods, per order). Longer than
    // 31 days: the saved daily COGS is used instead (ShipGoods would take too long).
    const setSupplier = (d: { rows?: OrderCogsRow[]; lines?: OrderCogsLine[]; error?: string; stale?: boolean; usadrop_errors?: string[]; usadrop_failed?: string[] } | null) => {
      setOrderCogs(d && dropStopped(d.rows || [])); setCogsLines(d && dropStopped(d.lines || []))
      const part = d?.usadrop_errors || []
      setCogsRead({ error: d?.error && !part.length ? d.error : null, old: !!d?.stale, failed: d?.usadrop_failed || [], errors: part })
    }
    if (!silent) setSupplier(null)
    if (!silent) setUdOrders(null)
    const udLoad = fetch(`/api/usadrop-cogs?from=${from}&to=${to}`)
      .then((r) => (r.ok ? r.json() : { orders: [] }))
      .then((d) => { if (!stale()) setUdOrders((d.orders || []) as UdOrder[]) })
      .catch(() => { if (!stale()) setUdOrders([]) })
    let cogsLoad: Promise<void> = Promise.resolve()
    if (nDays <= 31) {
      cogsLoad = fetch(`/api/order-cogs?from=${from}&to=${to}&by=day&lines=1`) // per day, so each day converts at its own rate
        .then((r) => (r.ok ? r.json() : silent ? null : { rows: [], error: `HTTP ${r.status}` }))
        // A reload whose supplier read failed with no saved answer ({ rows: [], error }, no `stale`) keeps the old rows:
        // it is not "no supplier costs" (profit jumped for one tick and differed from Home; audit, 20 Dec 2026)
        .then((d) => { if (d && !(silent && d.error && !d.stale) && !stale()) setSupplier(d) })
        .catch((e) => { if (!silent && !stale()) setSupplier({ error: e instanceof Error ? e.message : String(e) }) })
    } else setSupplier({})
    // Ad performance (clicks, impressions, CTR, CPC), up to the last 92 days, rebuilt per hourly refresh
    const adFrom = nDays > 92 ? new Date(Date.parse(to) - 91 * 86400000).toISOString().slice(0, 10) : from
    if (!silent) setAdRead({ rows: [], errors: [] })
    const adOf = (path: string) => fetch(path).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => ({ rows: (d.rows || []) as AdPerfRow[], errors: (d.errors || []) as string[] })).catch(() => ({ rows: [] as AdPerfRow[], errors: ["All"] }))
    const adLoad = adOf(`/api/ad-performance?from=${adFrom}&to=${to}&r=${encodeURIComponent(lastRefresh || "")}`)
      .then((d) => { if (!stale()) setAdRead((old) => (silent && d.errors.length && !old.errors.length ? old : d)) })
    // The store's own days before this period (at least 7), to compare with in "Why each store did this"
    const bDays = Math.max(7, nDays)
    const bFrom = shiftIso(from, -bDays), bTo = shiftIso(from, -1)
    if (!silent) { setBase(null); setProducts(null); setSold(null); setChangesRead(false); setProductsError(null); productsGood.current = false }
    const baseLoad = Promise.all([
      supabase.from("daily_revenue").select("*").gte("date", bFrom).lte("date", bTo).limit(20000),
      supabase.from("daily_spend").select("*").gte("date", bFrom).lte("date", bTo).limit(20000),
      supabase.from("daily_sessions").select("store,sessions,date").gte("date", bFrom).lte("date", bTo).limit(20000),
      fetchEurRates(bFrom, bTo),
      adOf(`/api/ad-performance?from=${bFrom}&to=${bTo}&r=${encodeURIComponent(lastRefresh || "")}`),
    ]).then(([r, s, se, freshRt, ad]) => {
      if (stale() || r.error || s.error) return
      const keptBase = keepGoodRates(goodBaseRates.current, `${bFrom}|${bTo}`, freshRt)
      goodBaseRates.current = keptBase.last
      const rt = keptBase.rates
      setBase((old) => ({
        rev: dropStopped((r.data || []) as RevenueRow[]),
        sp: dropStopped((s.data || []) as SpendRow[]),
        ses: dropStopped(((se.data || []) as { store: string; sessions: number; date: string }[])),
        ...(silent && ad.errors.length && old && !old.adErrors.length ? { ad: old.ad, adErrors: [] } : { ad: ad.rows, adErrors: ad.errors }),
        rates: rt,
        days: bDays,
      }))
    }).catch(() => {})
    // Google spend per product on these days (Google Ads API), up to 31 days
    const prodLoad = nDays <= 31
      ? fetch(`/api/ad-performance?view=products&from=${from}&to=${to}&base=${bDays}&r=${encodeURIComponent(lastRefresh || "")}`)
          // A failed load is no change log: "no change of ours" is only said when the log really came back (review, 18 Dec 2026)
          .then((r) => (r.ok ? r.json() : silent ? null : { products: [], changes: null, google_error: `HTTP ${r.status}` }))
          .then((d) => {
            if (!d || stale() || (silent && d.google_error && productsGood.current)) return
            productsGood.current = !!d.products && !d.google_error
            setProductsError(d.google_error || null)
            setProducts(d.products || []); setChanges(d.changes || []); setChangesRead(Array.isArray(d.changes))
          })
          .catch(() => { if (!silent && !stale()) { setProducts([]); setChanges([]); setChangesRead(false); setProductsError("no answer") } })
      : Promise.resolve((setProducts([]), setChanges([]), setChangesRead(false)))
    // Best seller per store: units from the period's Shopify orders (the same numbers as Product Actions → Numbers)
    const soldLoad = fetch(`/api/product-catalog?store=all&from=${from}&to=${to}`)
      .then((r) => (r.ok ? r.json() : silent ? null : { products: [] }))
      .then((d) => {
        if (!d || stale()) return
        const by: Record<string, SoldProduct[]> = {}
        for (const p of (d.products || []) as { store: string; product_name: string; units_sold: number; eur?: { revenue: number } | null; product_ids?: string[] }[]) {
          if (p.units_sold > 0) (by[p.store] ||= []).push({ title: p.product_name, units: p.units_sold, revenue: p.eur ? p.eur.revenue : null, ids: p.product_ids || [] })
        }
        for (const k of Object.keys(by)) by[k] = by[k].sort((a, b) => b.units - a.units || (b.revenue ?? 0) - (a.revenue ?? 0)).slice(0, 10)
        setSold(by)
      })
      .catch(() => { if (!silent && !stale()) setSold({}) })
    // One day that isn't over yet: the day before as a full day, for the verdict on our price changes
    const prevDay = shiftIso(from, -1)
    const prevLoad = nDays === 1
      ? fetch(`/api/ad-performance?view=products&from=${prevDay}&to=${prevDay}&base=7&r=${encodeURIComponent(lastRefresh || "")}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => { if (d && !stale()) setPrevChanges(d.changes || []) })
          .catch(() => {})
      : Promise.resolve(setPrevChanges([]))
    setLoading(false)
    await Promise.all([cogsLoad, adLoad, udLoad, baseLoad, prodLoad, prevLoad, soldLoad])
  }

  useEffect(() => {
    if (lastRefresh === null) return // wait for the refresh time, so the ad table is tied to it
    load(refreshTick !== 0) // a reload after an hourly refresh keeps the page on screen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, refreshTick, lastRefresh === null])

  // Near-live: re-read the numbers every 3 minutes without a spinner (the refresh_log check above stays).
  useLiveReload(() => (lastRefresh === null ? undefined : load(true)))

  const storeRows = useMemo((): StoreRow[] => {
    const storeNames: string[] = [...STORES.filter((s) => s !== "Overall"), ...stoppedWithData(revenue, spend)]
    return storeNames.map((s) => {
      const rev = revenue.filter((r) => r.store === s)
      const sp = spend.filter((r) => r.store === s)
      const cg = cogs.filter((r) => r.store === s)
      const ref = refunds.filter((r) => r.store === s)

      const totalRevEur = rev.reduce((sum, r) => sum + toEur(r.revenue, STORE_CURRENCY[r.store] || "EUR", r.date, rates), 0)
      const totalOrders = rev.reduce((sum, r) => sum + r.orders, 0)
      const totalSpend = sp.reduce((sum, r) => sum + r.spend, 0)
      const totalRefund = ref.reduce((sum, r) => sum + toEur(Number(r.amount) || 0, STORE_CURRENCY[r.store] || "EUR", r.date, rates), 0)

      // COGS per day, the same way as Home (src/lib/cogs-estimate.ts), USD → EUR at each day's own ECB rate:
      // 1. supplier cost of the orders placed that day, unbilled orders at the day's average billed cost
      // 2. else the saved daily COGS  3. else orders × the store's average COGS per order (never €0)
      const ordersAt = new Map<string, number>()
      for (const r of rev) ordersAt.set(`${s}|${r.date}`, (ordersAt.get(`${s}|${r.date}`) || 0) + r.orders)
      const supplier = orderCogsDayEur((orderCogs || []).filter((r) => r.store === s), ordersAt, rates)
      const savedAt = new Map<string, number>()
      for (const r of cg) savedAt.set(r.date, (savedAt.get(r.date) || 0) + toEur(r.cogs, COGS_CURRENCY, r.date, rates))
      let totalCogs = 0
      let cogsPending = 0
      const cogsDays: CogsDay[] = []
      const days = new Set([...Array.from(ordersAt.keys()).map((k) => k.split("|")[1]), ...Array.from(savedAt.keys()), ...Array.from(supplier.keys()).map((k) => k.split("|")[1])])
      days.forEach((d) => {
        const sup = supplier.get(`${s}|${d}`)
        const n = ordersAt.get(`${s}|${d}`) || 0
        const add = (eur: number, from: CogsDay["from"]) => { totalCogs += eur; cogsDays.push({ store: s, date: d, eur, from, orders: n }) }
        if (sup) { add(sup.cogs, "supplier"); cogsPending += sup.estOrders; return }
        if (savedAt.has(d)) { add(savedAt.get(d) || 0, "saved"); return }
        add(n * avgCogsPerOrderEur(s, d, rates), "none")
        cogsPending += n
      })

      // Revenue is gross (order rows only); refunds are subtracted here.
      // Same as the profit sheet: minus transaction fee (% of gross) and media buyer fee (% of ad spend)
      const txnFee = totalRevEur * (TRANSACTION_FEE_RATE[s] ?? 0.035)
      // 0 before its start date (Store Settings), per day so a range can straddle the start date
      const mbFee = sp.reduce((sum, r) => sum + r.spend * mediaBuyerRate(feeSettings, s, r.date), 0)
      const profit = totalRevEur - totalRefund - totalSpend - totalCogs - txnFee - mbFee
      const roas = totalSpend > 0 ? totalRevEur / totalSpend : 0

      // CVR = orders ÷ human sessions (bots excluded), from Shopify Analytics
      const ses = sessions.filter((r) => r.store === s)
      const storeSessions = ses.length ? ses.reduce((sum, r) => sum + r.sessions, 0) : null
      const cvrOrders = ordersWithVisits(rev, visitDays(ses)) // only days with visits, like Home (audit, 22 Dec 2026)
      const cvr = storeSessions && storeSessions > 0 ? (cvrOrders / storeSessions) * 100 : null

      const spendByChannel: Record<string, number> = {}
      for (const r of sp) {
        const ch = r.channel || "Other"
        spendByChannel[ch] = (spendByChannel[ch] || 0) + r.spend
      }

      return { store: s, revenue: totalRevEur, orders: totalOrders, sessions: storeSessions, cvr, cvrOrders, spend: totalSpend, roas, cogs: totalCogs, refunds: totalRefund, profit, txnFee, mbFee, cogsPending, spendByChannel, cogsDays }
    }).filter((s) => (s.revenue > 0 || s.spend > 0) && passes(fStore, s.store))
  }, [revenue, spend, cogs, refunds, sessions, rates, date, orderCogs, feeSettings, fStore])

  const totals = useMemo(() => {
    const r = storeRows.reduce((acc, s) => ({
      revenue: acc.revenue + s.revenue,
      orders: acc.orders + s.orders,
      spend: acc.spend + s.spend,
      cogs: acc.cogs + s.cogs,
      refunds: acc.refunds + s.refunds,
      profit: acc.profit + s.profit,
      cogsPending: acc.cogsPending + s.cogsPending,
      txnFee: acc.txnFee + s.txnFee,
      mbFee: acc.mbFee + s.mbFee,
    }), { revenue: 0, orders: 0, spend: 0, cogs: 0, refunds: 0, profit: 0, cogsPending: 0, txnFee: 0, mbFee: 0 })
    // Total CVR only over stores that have session data
    const withSessions = storeRows.filter((s) => s.sessions !== null)
    const totalSessions = withSessions.reduce((a, s) => a + (s.sessions || 0), 0)
    const ordersWithSessions = withSessions.reduce((a, s) => a + s.cvrOrders, 0)
    return {
      ...r,
      roas: r.spend > 0 ? r.revenue / r.spend : 0,
      sessions: withSessions.length ? totalSessions : null,
      cvrOrders: ordersWithSessions,
      cvr: totalSessions > 0 ? (ordersWithSessions / totalSessions) * 100 : null,
    }
  }, [storeRows])

  const fmt = (n: number) => `${Math.round(n) < 0 ? "−" : ""}€${Math.abs(Math.round(n)).toLocaleString("en-IE")}`
  // Break-even ROAS for the day, same formula as Main Hub: (1 + MB fee %) ÷ (1 − COGS % − transaction fee %).
  // At this ROAS the day's profit is €0 before refunds. null = no revenue that day, so no COGS % to base it on.
  const beRoas = (r: { revenue: number; cogs: number; txnFee: number; mbFee: number; spend: number }): number | null => {
    if (r.revenue <= 0) return null
    const be = breakEvenRoas(r.cogs / r.revenue, r.txnFee / r.revenue, r.spend > 0 ? r.mbFee / r.spend : 0)
    return Number.isFinite(be) ? be : null
  }
  const beCell = (roas: number, be: number | null, spend: number) => {
    if (be === null) return <span style={{ color: "var(--text-dim)" }}>—</span>
    const above = roas >= be
    return (
      <>
        <span style={{ color: "var(--text)" }}>{be.toFixed(2)}x</span>
        {spend > 0 && (
          <span className="block text-[10.5px] font-normal" style={{ color: above ? "var(--green)" : "var(--red)" }}>
            {above ? "above" : "below"} ({roas >= be ? "+" : ""}{((roas / be - 1) * 100).toFixed(0)}%)
          </span>
        )}
      </>
    )
  }
  const totalBe = beRoas(totals)
  // A number of the table: looks the same, a click opens what it is made of. store null = the Total row
  const num = (key: DetailKey, store: string | null, children: React.ReactNode, title?: string) => (
    <button type="button" className="number-click" onClick={() => setNumber({ key, store })} title={`${title ? `${title}. ` : ""}Click to see what this number is made of`}>{children}</button>
  )
  // The same for the ad results: row null = its Total row
  const ad = (r: AdPerfRow | null, children: React.ReactNode) => (
    <button type="button" className="number-click" onClick={() => setNumber({ key: "ads", store: r?.store ?? null, channel: r?.channel })} title="Click to see where this number comes from">{children}</button>
  )
  const detailStores: StoreTotals[] = storeRows.map((r) => ({ ...r, be: beRoas(r) }))
  // Profit margin: profit as a share of revenue
  const profitPct = (profit: number, revenue: number) => (revenue > 0 ? `${((profit / revenue) * 100).toFixed(1)}%` : "—")
  // ← / → move the whole range by its own length (one day for a single day)
  const shiftDay = (n: number) => {
    const move = (iso: string) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n * nDays); return toInputDate(d) }
    setRange(move(from), move(to))
  }
  const rangeLabel = oneDay ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)} (${nDays} days)`
  const hasData = !loading && !loadError && storeRows.length > 0
  const adRows = adRead.rows.filter((r) => passes(fStore, r.store))
  // COGS paid (owner, 12 Dec 2026): real money only. USAdrop = orders on an uploaded invoice; ShipGoods = what ShipGoods
  // billed. Not paid = USAdrop orders without an invoice. "With tracking" = fulfilled in Shopify; USAdrop ships only after payment.
  // From the fast USAdrop order list (owner, 12 Dec 2026: show how many orders aren't paid yet, so we know COGS isn't final)
  const udMine = (udOrders || []).filter((o) => passes(fStore, o.store))
  const cogsPaid = (() => {
    let paidEur = 0, paid = 0, unpaid = 0, shipped = 0, missing = 0, oldest = 0
    for (const o of udMine) {
      if (o.invoiced) { paid++; paidEur += toEur(o.cogs_usd, "USD", o.date, rates) }
      else if (notQuoted(o)) { unpaid++; if (o.shipped) shipped++; missing += o.unquoted || 0; oldest = Math.max(oldest, daysWaiting(o.date)) }
    }
    return { eur: paidEur, paid, unpaid, shipped, missing, oldest, total: udMine.length }
  })()
  // Owner, 12 Dec 2026: COGS is green only when it's final (every USAdrop order paid = on an invoice, every ShipGoods
  // order billed); otherwise orange with how many aren't paid yet
  const unpaidOf = (store: string) => udMine.filter((o) => o.store === store && notQuoted(o)).length
  const unpaidAll = udMine.filter(notQuoted).length
  // Said in items: an order with one priced and one unquoted item has a cost (owner, 31 Dec 2026)
  const unquotedText = (store?: string) => { const n = udMine.filter((o) => notQuoted(o) && (!store || o.store === store)).reduce((a, o) => a + (o.unquoted || 0), 0); return `${n} item${n === 1 ? "" : "s"} not quoted` }
  const unpaidTip = (n: number) => `${n} USAdrop order${n === 1 ? " has" : "s have"} an item without a quote, and no invoice yet: that item counts $0, so COGS isn't final until USAdrop quotes or bills it`
  // Same list, per store and day, for the warning banner
  const unpaidRows = (() => {
    const m = new Map<string, { store: string; unpaid: number; unpaid_shipped: number; unpaid_missing_items: number }>()
    for (const o of udMine) {
      if (!notQuoted(o)) continue
      const r = m.get(o.store) || { store: o.store, unpaid: 0, unpaid_shipped: 0, unpaid_missing_items: 0 }
      r.unpaid++
      if (o.shipped) r.unpaid_shipped++
      r.unpaid_missing_items += o.unquoted || 0
      m.set(o.store, r)
    }
    return Array.from(m.values())
  })()
  // "Why each store did this" (owner, 18 Dec 2026): facts from the numbers above, against the store's own days before
  const reasonsOf = (s: StoreRow): StoreReasons => {
    const sum = (rows: AdPerfRow[]) => rows.length ? { adSpend: rows.reduce((a, r) => a + r.spend, 0), clicks: rows.reduce((a, r) => a + r.clicks, 0), impressions: rows.reduce((a, r) => a + r.impressions, 0) } : { adSpend: null, clicks: null, impressions: null }
    // A channel that couldn't be read on one of the two sides counts on neither: half a store's clicks is no CPC change
    const unread = [...adRead.errors, ...(base?.adErrors || [])]
    const adOfStore = (rows: AdPerfRow[]) => sum(rows.filter((r) => r.store === s.store && !unread.some((e) => e === r.channel || e === `${r.channel} (${r.store})`)))
    let b: ReasonPeriod | null = null
    if (base) {
      const rev = base.rev.filter((r) => r.store === s.store)
      const ses = base.ses.filter((r) => r.store === s.store)
      const sesDays = new Set(ses.map((r) => r.date))
      b = {
        days: base.days,
        revenue: rev.reduce((a, r) => a + toEur(r.revenue, STORE_CURRENCY[r.store] || "EUR", r.date, base.rates), 0),
        orders: rev.reduce((a, r) => a + r.orders, 0),
        spend: base.sp.filter((r) => r.store === s.store).reduce((a, r) => a + r.spend, 0),
        sessions: ses.length ? ses.reduce((a, r) => a + r.sessions, 0) : null,
        cvrOrders: rev.filter((r) => sesDays.has(r.date)).reduce((a, r) => a + r.orders, 0),
        ...adOfStore(base.ad),
      }
    }
    const tz = STORE_TIMEZONE[s.store] || "UTC"
    const localDate = getLocalDate(tz)
    const notQuoted = unpaidOf(s.store)
    return storeReasons({
      now: { days: nDays, revenue: s.revenue, orders: s.orders, spend: s.spend, sessions: s.sessions, cvrOrders: s.cvrOrders, ...adOfStore(adRows) },
      base: b,
      baseLabel: `the ${base?.days ?? Math.max(7, nDays)} days before`,
      cogs: s.cogs,
      refunds: s.refunds,
      refundCount: refunds.filter((r) => r.store === s.store && (Number(r.amount) || 0) > 0).length,
      txnFee: s.txnFee,
      txnRate: TRANSACTION_FEE_RATE[s.store] ?? 0.035,
      mbFee: s.mbFee,
      mbRate: s.spend > 0 ? s.mbFee / s.spend : 0,
      profit: s.profit,
      be: beRoas(s),
      cogsTarget: COGS_TARGET_STORES.includes(s.store) ? COGS_TARGET : null,
      notQuoted,
      notBilled: notQuoted ? 0 : s.cogsPending,
      dayOpen: localDate >= from && localDate <= to ? getLocalTime(tz) : null,
      products: products?.find((p) => p.store === s.store) || null,
      changes: changes.find((c) => c.store === s.store) || null,
      // The hourly feed watch logs changes made outside the dashboard only for the Google stores
      changesKnown: changesRead && COGS_TARGET_STORES.includes(s.store),
      prevDay: (() => {
        if (!(nDays === 1 && localDate >= from && localDate <= to)) return null
        const c = prevChanges.find((x) => x.store === s.store)
        const d = new Date(`${shiftIso(from, -1)}T12:00:00Z`)
        return c ? { label: `Yesterday, ${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}`, changes: c } : null
      })(),
      recentConv: to >= shiftIso(localDate, -2),
      sold: sold ? sold[s.store] || [] : null,
      cur: CURRENCY_SIGN[STORE_CURRENCY[s.store] || "EUR"] || "",
    })
  }
  const tile = (key: DetailKey) => (hasData ? { onClick: () => setNumber({ key, store: null }), hint: "Click to see what this number is made of" } : {})
  const storeOptions = Array.from(new Set([...STORES.filter((x) => x !== "Overall"), ...revenue.map((r) => r.store), ...spend.map((r) => r.store)]))

  return (
    <PageShell
      title="Daily Report"
      breadcrumb="Home → Daily Report"
      description={`Sales, ad spend, COGS (what we pay the supplier), refunds and profit per store for ${rangeLabel}. All amounts in EUR.${lastRefresh ? ` · Last data refresh: ${new Date(lastRefresh).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}` : ""}`}
      stats={[
        // Every tile opens the exact rows behind its number (owner, 23 Dec 2026: "make everything clickable")
        { label: "Revenue", value: hasData ? fmt(totals.revenue) : "—", color: "var(--green)", ...tile("revenue") },
        { label: "Orders", value: hasData ? String(totals.orders) : "—", ...tile("orders") },
        { ...tile("aov"), label: "AOV", value: hasData && totals.orders > 0 ? fmt(totals.revenue / totals.orders) : "—", sub: hasData ? "Average order value" : undefined },
        { label: "Ad spend", value: hasData ? fmt(totals.spend) : "—", ...tile("spend") },
        { ...tile("roas"), label: "ROAS", value: hasData ? `${totals.roas.toFixed(2)}x` : "—", sub: hasData && totalBe !== null ? `Break-even ${totalBe.toFixed(2)}x` : undefined, color: hasData && totalBe !== null ? (totals.roas >= totalBe ? "var(--green)" : "var(--red)") : undefined },
        {
          label: "Items not quoted",
          ...(udOrders && !loadError && cogsPaid.total > 0 ? { onClick: () => setUnpaidOpen(true), hint: "Click to see these orders" } : {}),
          value: loadError ? "—" : udOrders === null ? "…" : cogsPaid.total === 0 ? "—" : String(cogsPaid.missing),
          color: udOrders && cogsPaid.unpaid > 0 ? "var(--orange)" : udOrders && cogsPaid.total > 0 ? "var(--green)" : undefined,
          sub: loadError ? "Not loaded"
            : udOrders === null ? "Loading USAdrop orders…"
            : cogsPaid.total === 0 ? "No USAdrop orders in this period"
            : cogsPaid.unpaid === 0 ? `All ${cogsPaid.total} USAdrop orders quoted or billed: COGS final`
            : `in ${cogsPaid.unpaid} of ${cogsPaid.total} USAdrop orders · waiting up to ${cogsPaid.oldest} ${cogsPaid.oldest === 1 ? "day" : "days"} · COGS not final`,
        },
        { ...tile("profit"), label: "Profit", value: hasData ? fmt(totals.profit) : "—", sub: hasData ? `${profitPct(totals.profit, totals.revenue)} of revenue` : undefined, color: hasData ? (totals.profit >= 0 ? "var(--green)" : "var(--red)") : undefined },
      ]}
      actions={
        <>
          <Button size="sm" onClick={() => shiftDay(-1)} title={oneDay ? "Previous day" : `Previous ${nDays} days`}>←</Button>
          <DatePicker preset={preset} customFrom={customFrom} customTo={customTo} onChange={(p, f, t) => { setPreset(p); setCustomFrom(f); setCustomTo(t) }} />
          <Button size="sm" onClick={() => shiftDay(1)} title={oneDay ? "Next day" : `Next ${nDays} days`}>→</Button>
          <Button size="sm" onClick={() => setPreset("today")}>Today</Button>
        </>
      }
    >
      {/* No related-pages row (owner, 17 Dec 2026): Profit & Loss, Product Actions and Google Ads Scaling are in the menu */}
      <FixBanner />
      <UnpaidCogsBanner rows={unpaidRows} />
      <UnpaidOrdersModal
        open={unpaidOpen}
        onClose={() => setUnpaidOpen(false)}
        periodOrders={udOrders || []}
        periodLabel={oneDay ? `This day (${from})` : `${from} – ${to}`}
        storeFilter={(s) => passes(fStore, s)}
      />
      <NumberDetail
        open={hasData ? number : null}
        onClose={() => setNumber(null)}
        from={from} to={to} label={rangeLabel}
        stores={detailStores}
        totals={{ ...totals, store: "", be: totalBe }}
        revenue={revenue} spend={spend} refunds={refunds as RefundSaved[]} sessions={sessions} rates={rates}
        cogsDays={storeRows.flatMap((r) => r.cogsDays)} cogsLines={cogsLines} cogsRead={cogsRead} feeSettings={feeSettings} ads={adRows}
      />

      <FilterBar
        right={
          <>
            {fStore.values.length > 0 && <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{fStore.mode === "include" ? "Only" : "Without"} {fStore.values.join(", ")}</span>}
            {/* one place: the list of USAdrop orders not quoted yet (it opened from a click on the tile; owner, 17 Dec 2026) */}
            <Button size="sm" onClick={() => setUnpaidOpen(true)} disabled={!udOrders} title="The USAdrop orders of these days with no quote and no invoice yet, and how many days each has waited">
              See items not quoted
            </Button>
          </>
        }
      >
        <FilterSelect label="Store" options={storeOptions} value={fStore} onChange={setFStore} />
      </FilterBar>

      {/* Store timezone clocks */}
      <div className="flex gap-2 mb-4 flex-wrap">
        {STORES.filter(s => s !== "Overall" && passes(fStore, s)).map((s) => {
          const tz = STORE_TIMEZONE[s] || "UTC"
          const market = STORE_MARKET[s] || ""
          const localDate = getLocalDate(tz)
          const localTime = getLocalTime(tz)
          const isSelectedDate = localDate >= from && localDate <= to
          const isFuture = from > localDate
          return (
            <div
              key={s}
              className="glass flex items-center gap-2 px-3 py-1.5 rounded-lg text-[11.5px]"
            >
              <span className="font-medium" style={{ color: "var(--text-muted)" }}>{storeLabel(s)}</span>
              <span style={{ color: "var(--text-dim)" }}>{market}</span>
              <span className="font-mono tabular-nums" style={{ color: "var(--text)" }} suppressHydrationWarning>{localTime}</span>
              {isFuture && <Badge tone="amber">Still {localDate.slice(5)}</Badge>}
              {isSelectedDate && <Badge tone="green">{oneDay ? "Today" : "Includes today"}</Badge>}
            </div>
          )
        })}
      </div>

      {loading ? (
        <Loading>Loading the daily report…</Loading>
      ) : loadError ? (
        <Notice tone="error">
          <div className="flex flex-wrap items-center gap-3">
            <span>Couldn&apos;t load the numbers for {rangeLabel}: {loadError}.</span>
            <Button size="sm" onClick={() => load(false)}>Try again</Button>
          </div>
        </Notice>
      ) : (
        <div className="space-y-4">
          {visitsError && <Notice tone="warning">Couldn&apos;t load the visits ({visitsError}), so CVR is not shown.</Notice>}
          {feeNotLoaded && <Notice tone="warning">Media buyer fee not loaded, so profit and break-even ROAS are without it.</Notice>}
          {storeRows.length === 0 ? (
            <EmptyState title={`No data for ${rangeLabel}`}>The numbers for this date may not be in yet. The data refreshes every hour.</EmptyState>
          ) : (
            <Panel pad={false}>
              <div id="store-table" />
              <div className="overflow-x-auto">
                <table className="w-full text-[12.5px] table-tight">
                  <thead>
                    <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", color: "var(--text-dim)" }}>
                      <th className={`${TH} text-left`}>Store</th>
                      <th className={`${TH} text-left`}>Market</th>
                      <th className={`${TH} text-right`}>Revenue</th>
                      <th className={`${TH} text-right`}>Orders</th>
                      <th className={`${TH} text-right`} title="AOV (average order value) = revenue ÷ orders">AOV</th>
                      <th className={`${TH} text-right`} title="CVR (conversion rate) = orders ÷ visits by real people (bots left out)">CVR</th>
                      <th className={`${TH} text-right`}>ROAS</th>
                      <th className={`${TH} text-right`} title="Break-even ROAS for this day: (1 + media buyer fee %) ÷ (1 − COGS % − transaction fee %). Below this number we lose money on the day (before refunds).">BE ROAS</th>
                      <th className={`${TH} text-right`}>Ad spend</th>
                      <th className={`${TH} text-right`}>COGS</th>
                      <th className={`${TH} text-right`}>COGS %</th>
                      <th className={`${TH} text-right`}>Refunds</th>
                      <th className={`${TH} text-right`} title="Transaction fee (% of revenue) + media buyer fee (% of ad spend). The media buyer fee counts from its start date in Store Settings.">Fees</th>
                      <th className={`${TH} text-right`} title="Revenue − refunds − ad spend − COGS − transaction fee − media buyer fee">Profit</th>
                      <th className={`${TH} text-right`} title="Profit ÷ revenue">Profit %</th>
                    </tr>
                  </thead>
                  <tbody>
                    {storeRows.map((s) => {
                      const tz = STORE_TIMEZONE[s.store] || "UTC"
                      const localDate = getLocalDate(tz)
                      const isFuture = from > localDate
                      return (
                        <tr key={s.store} className="row-hover" style={{ ...ROW_BORDER, opacity: isFuture ? 0.5 : 1 }}>
                          <td className={`${TD} font-medium whitespace-nowrap`} style={{ color: "var(--text)" }}>{storeLabel(s.store)}</td>
                          <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-dim)" }}>
                            {STORE_MARKET[s.store] || ""}
                            {isFuture
                              ? <span className="ml-1 text-[10.5px]" style={{ color: "var(--orange)" }} title="This day has not started yet in this store's time zone">(day not started)</span>
                              : localDate >= from && localDate <= to && <span className="block text-[10.5px] whitespace-nowrap" style={{ color: "var(--text-dim)" }} title="This day is not over yet in this store's time zone">so far</span>}
                          </td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--green)" }}>{num("revenue", s.store, fmt(s.revenue))}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{num("orders", s.store, s.orders)}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: s.orders > 0 ? "var(--text)" : "var(--text-dim)" }}>{num("aov", s.store, s.orders > 0 ? fmt(s.revenue / s.orders) : "—")}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>
                            {num("cvr", s.store, <>
                              {s.cvr !== null ? `${s.cvr.toFixed(2)}%` : "—"}
                              {s.sessions !== null && <span className="block text-[10.5px]" style={{ color: "var(--text-dim)" }}>{s.sessions.toLocaleString("en-IE")} sess.</span>}
                            </>, s.sessions !== null ? `${s.cvrOrders} orders ÷ ${s.sessions.toLocaleString("en-IE")} visits by real people` : "No visit data for this day yet")}
                          </td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: s.roas >= 2.5 ? "var(--green)" : s.roas >= 1.5 ? "var(--orange)" : "var(--red)" }}>{num("roas", s.store, `${s.roas.toFixed(2)}x`)}</td>
                          <td className={`${TD} text-right tabular-nums`}>{num("be", s.store, beCell(s.roas, beRoas(s), s.spend))}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                            {num("spend", s.store, <>
                              {fmt(s.spend)}
                              {Object.keys(s.spendByChannel).length > 1 && (
                                <span className="block text-[10.5px]" style={{ color: "var(--text-dim)" }}>
                                  {Object.entries(s.spendByChannel).sort(([,a],[,b]) => b - a).map(([ch, v]) => `${ch} ${fmt(v)}`).join(" · ")}
                                </span>
                              )}
                            </>)}
                          </td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: s.orders === 0 ? "var(--text-dim)" : s.cogsPending === 0 && unpaidOf(s.store) === 0 ? "var(--green)" : "var(--orange)" }}>{num("cogs", s.store, <>{fmt(s.cogs)}{(unpaidOf(s.store) > 0 || s.cogsPending > 0) && s.orders > 0 && <span className="block text-[10.5px]" style={{ color: "var(--orange)" }}>{unpaidOf(s.store) ? unquotedText(s.store) : `${s.cogsPending} not billed by ShipGoods`}</span>}</>, unpaidOf(s.store) ? unpaidTip(unpaidOf(s.store)) : s.cogsPending ? `${s.cogsPending} order(s) not billed by ShipGoods yet: counted at EUR 0 (no estimates), so this COGS is incomplete` : "Final: every order is paid / billed")}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: s.revenue > 0 ? (s.cogs / s.revenue * 100 > 35 ? "var(--red)" : s.cogs / s.revenue * 100 > 25 ? "var(--orange)" : s.cogsPending === 0 && unpaidOf(s.store) === 0 ? "var(--green)" : "var(--orange)") : "var(--text-dim)" }}>{num("cogs_pct", s.store, s.revenue > 0 ? `${(s.cogs / s.revenue * 100).toFixed(1)}%` : "—", s.cogsPending ? `${s.cogsPending} order(s) not billed by ShipGoods yet: counted at EUR 0 (no estimates), so this COGS is incomplete` : "COGS from real supplier costs only (see the warning above for USAdrop orders not quoted yet)")}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: s.refunds > 0 ? "var(--red)" : "var(--text-dim)" }}>{num("refunds", s.store, fmt(s.refunds))}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                            {num("fees", s.store, <>
                              {fmt(s.txnFee + s.mbFee)}
                              {s.mbFee > 0 && <span className="block text-[10.5px]" style={{ color: "var(--text-dim)" }}>txn {fmt(s.txnFee)} · MB {fmt(s.mbFee)}</span>}
                            </>, `Transaction fee ${fmt(s.txnFee)}${s.mbFee > 0 ? ` + media buyer fee ${fmt(s.mbFee)}` : " · no media buyer fee"}`)}
                          </td>
                          <td className={`${TD} text-right tabular-nums font-medium whitespace-nowrap`} style={{ color: s.profit >= 0 ? "var(--green)" : "var(--red)" }}>{num("profit", s.store, fmt(s.profit))}</td>
                          <td className={`${TD} text-right tabular-nums font-medium whitespace-nowrap`} style={{ color: s.profit >= 0 ? "var(--green)" : "var(--red)" }}>{num("profit_pct", s.store, profitPct(s.profit, s.revenue))}</td>
                        </tr>
                      )
                    })}
                    <tr style={{ borderTop: "2px solid rgba(255,255,255,0.1)" }}>
                      <td className={`${TD} font-bold`} style={{ color: "var(--text)" }}>Total</td>
                      <td className={TD}></td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: "var(--green)" }}>{num("revenue", null, fmt(totals.revenue))}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: "var(--text)" }}>{num("orders", null, totals.orders)}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: totals.orders > 0 ? "var(--text)" : "var(--text-dim)" }}>{num("aov", null, totals.orders > 0 ? fmt(totals.revenue / totals.orders) : "—")}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: "var(--text)" }}>
                        {num("cvr", null, <>
                          {totals.cvr !== null ? `${totals.cvr.toFixed(2)}%` : "—"}
                          {totals.sessions !== null && <span className="block text-[10.5px] font-normal" style={{ color: "var(--text-dim)" }}>{totals.sessions.toLocaleString("en-IE")} sess.</span>}
                        </>)}
                      </td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: totals.roas >= 2.5 ? "var(--green)" : totals.roas >= 1.5 ? "var(--orange)" : "var(--red)" }}>{num("roas", null, `${totals.roas.toFixed(2)}x`)}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`}>{num("be", null, beCell(totals.roas, totalBe, totals.spend))}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: "var(--text-muted)" }}>{num("spend", null, fmt(totals.spend))}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: totals.orders === 0 ? "var(--text-dim)" : totals.cogsPending === 0 && unpaidAll === 0 ? "var(--green)" : "var(--orange)" }}>{num("cogs", null, <>{fmt(totals.cogs)}{(unpaidAll > 0 || totals.cogsPending > 0) && totals.orders > 0 && <span className="block text-[10.5px] font-normal" style={{ color: "var(--orange)" }}>{unpaidAll ? unquotedText() : `${totals.cogsPending} not billed by ShipGoods`}</span>}</>, unpaidAll ? unpaidTip(unpaidAll) : totals.cogsPending ? `${totals.cogsPending} order${totals.cogsPending === 1 ? "" : "s"} not billed by ShipGoods yet: counted at EUR 0 (no estimates)` : "Final: every order is paid / billed")}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: totals.revenue > 0 ? (totals.cogs / totals.revenue * 100 > 35 ? "var(--red)" : totals.cogs / totals.revenue * 100 > 25 ? "var(--orange)" : totals.cogsPending === 0 && unpaidAll === 0 ? "var(--green)" : "var(--orange)") : "var(--text-dim)" }}>{num("cogs_pct", null, totals.revenue > 0 ? `${(totals.cogs / totals.revenue * 100).toFixed(1)}%` : "—", unpaidAll ? unpaidTip(unpaidAll) : totals.cogsPending ? `${totals.cogsPending} order${totals.cogsPending === 1 ? "" : "s"} not billed by ShipGoods yet: counted at EUR 0 (no estimates)` : "Final: every order is paid / billed")}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: totals.refunds > 0 ? "var(--red)" : "var(--text-dim)" }}>{num("refunds", null, fmt(totals.refunds))}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: "var(--text-muted)" }}>
                        {num("fees", null, <>
                          {fmt(totals.txnFee + totals.mbFee)}
                          {totals.mbFee > 0 && <span className="block text-[10.5px] font-normal" style={{ color: "var(--text-dim)" }}>txn {fmt(totals.txnFee)} · MB {fmt(totals.mbFee)}</span>}
                        </>)}
                      </td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: totals.profit >= 0 ? "var(--green)" : "var(--red)" }}>{num("profit", null, fmt(totals.profit))}</td>
                      <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: totals.profit >= 0 ? "var(--green)" : "var(--red)" }}>{num("profit_pct", null, profitPct(totals.profit, totals.revenue))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              {/* Less text (owner, 17 Dec 2026): one short line; how profit is worked out sits behind "How it's worked out" */}
              <div className="px-3 py-2 text-[10.5px]" style={{ color: "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                Click any number to see what it is made of · All amounts in EUR{orderCogs == null ? " · Loading supplier costs…" : totals.cogsPending > 0 ? ` · ${totals.cogsPending} order${totals.cogsPending === 1 ? "" : "s"} not billed by ShipGoods yet (Lumé ships via ShipGoods), counted at EUR 0 until the bill comes in (no estimates)` : ""}
                <More label="How it's worked out" className="mt-1">
                  Revenue is converted with the ECB rate of each day{rates.fallback ? " (backup rates)" : ""} · Times are in each store&apos;s own market time zone · Profit = revenue − refunds − ad spend − COGS ({nDays <= 31 ? "supplier cost of the orders placed on these days: ShipGoods bill for Lumé, USAdrop invoice or quote for the Google stores" : "saved daily COGS, because for more than 31 days we don't read the supplier per order"}) − transaction fee − media buyer fee (from its start date in Store Settings) · BE ROAS = break-even ROAS for this period, from its COGS % and fees · Team, apps, agency and other bills are not included: see Real Results.
                </More>
              </div>
            </Panel>
          )}

          {/* Why each store did this (owner, 18 Dec 2026): under the store table, one card per store */}
          {storeRows.length > 0 && (
            <Panel title="Why each store did this" sub={`Against each store's own ${base?.days ?? Math.max(7, nDays)} days before${base ? "" : " (loading…)"}`}>
              {!!base?.adErrors.length && <Notice tone="warning">{base.adErrors.join(", ")} ad results of the days before couldn&apos;t be read just now, so they aren&apos;t compared.</Notice>}
              {productsError && <Notice tone="warning">Google spend per product isn&apos;t complete: {productsError}.</Notice>}
              <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
                {storeRows.map((s) => {
                  const r = reasonsOf(s)
                  const dot = (t: string) => (t === "bad" ? "var(--red)" : t === "good" ? "var(--green)" : "var(--text-dim)")
                  return (
                    <div key={s.store} className="glass rounded-lg px-3 py-2.5">
                      <div className="flex items-baseline justify-between gap-2 mb-1.5">
                        <span className="font-medium text-[12.5px]" style={{ color: "var(--text)" }}>{storeLabel(s.store)}</span>
                        <span className="text-[12px] font-medium tabular-nums" style={{ color: dot(r.tone) }}>{r.headline}</span>
                      </div>
                      {/* Our take: the most likely cause and whether our changes look like it (owner, 18 Dec 2026) */}
                      {r.take && (
                        <div className="mb-1.5 rounded-md px-2 py-1 text-[12px] leading-snug" style={{ background: "rgba(255,255,255,0.04)", color: "var(--text)" }}>
                          <span className="font-semibold" style={{ color: dot(r.take.tone) }}>Our take: </span>{r.take.text}
                        </div>
                      )}
                      {/* At most 4 short lines; every fact under Details (owner, 18 Dec 2026: "simplify to much text") */}
                      <ul className="space-y-1">
                        {r.main.map((x, k) => (
                          <li key={k} className="flex gap-2 text-[12px] leading-snug" style={{ color: "var(--text)" }}>
                            <span className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dot(x.tone) }} />
                            <span>{x.text}</span>
                          </li>
                        ))}
                        {products === null && nDays <= 31 && <li className="text-[11px]" style={{ color: "var(--text-dim)" }}>Loading Google spend per product…</li>}
                      </ul>
                      {(r.products.length > 0 || sold === null) && (
                        <div className="mt-2 pt-1.5" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                          <div className="text-[10.5px] uppercase tracking-wide mb-1" style={{ color: "var(--text-dim)" }}>Products</div>
                          <ul className="space-y-1">
                            {r.products.map((x, k) => (
                              <li key={k} className="flex gap-2 text-[12px] leading-snug" style={{ color: "var(--text)" }}>
                                <span className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dot(x.tone) }} />
                                <span>{x.text}</span>
                              </li>
                            ))}
                            {sold === null && <li className="text-[11px]" style={{ color: "var(--text-dim)" }}>Loading best sellers…</li>}
                          </ul>
                        </div>
                      )}
                      <More label="Details" className="mt-1.5">
                        <ul className="mt-1 space-y-1">
                          {r.reasons.map((x, k) => (
                            <li key={k} className="flex gap-2 text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>
                              <span className="mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: dot(x.tone) }} />
                              <span>{x.text}</span>
                            </li>
                          ))}
                        </ul>
                      </More>
                    </div>
                  )
                })}
              </div>
              <More label="How this is worked out" className="mt-2 text-[10.5px]">
                Red = cost us money, green = helped, grey = to know · &quot;The days before&quot; = the same number of days right before this period (at least 7), same store, per day where it&apos;s a total · A change shows from 15% up or down · CPC and CTR come from the ad results below, CVR = orders ÷ visits by real people, AOV = revenue ÷ orders · Products: Google Shopping spend per product with Google&apos;s own conversion count (Google can still add conversions for recent clicks) · Our changes: the applied changes from the changes log, on the store&apos;s own day; products with a new price are compared on Google&apos;s clicks and conversions in the 7 days before their change vs this period (products drafted later are left out), and set against the products we didn&apos;t change; red = clearly fewer conversions than their old rate gives for these clicks (under a 5% chance by luck) while the unchanged products didn&apos;t drop the same way, drafted products on their Google spend before and after the draft day · Nothing is estimated: orders not quoted or billed yet are named, not filled in
              </More>
            </Panel>
          )}

          {/* Ad Performance breakdown */}
          {adRead.errors.length > 0 && <Notice tone="warning">{adRead.errors.join(", ")} ad results couldn&apos;t be read just now.</Notice>}
          {adRows.length > 0 && (
            <div id="ad-results">
            <Panel title="Ad results" pad={false}>
              <div className="overflow-x-auto">
                <table className="w-full text-[12.5px] table-tight">
                  <thead>
                    <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)", color: "var(--text-dim)" }}>
                      <th className={`${TH} text-left`}>Store</th>
                      <th className={`${TH} text-left`}>Platform</th>
                      <th className={`${TH} text-right`}>Spend</th>
                      <th className={`${TH} text-right`}>Clicks</th>
                      <th className={`${TH} text-right`}>Impressions</th>
                      <th className={`${TH} text-right`}>CTR</th>
                      <th className={`${TH} text-right`}>CPC</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adRows
                      .sort((a, b) => b.spend - a.spend)
                      .map((r) => (
                        <tr key={`${r.store}|${r.channel}`} style={ROW_BORDER} className="row-hover">
                          <td className={`${TD} font-medium whitespace-nowrap`} style={{ color: "var(--text)" }}>{storeLabel(r.store)}</td>
                          <td className={TD}>
                            <Badge tone={r.channel === "Google" ? "blue" : r.channel === "Meta" ? "accent" : "amber"}>
                              {r.channel}
                            </Badge>
                          </td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{ad(r, fmt(r.spend))}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{ad(r, r.clicks.toLocaleString("en-IE"))}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{ad(r, r.impressions.toLocaleString("en-IE"))}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: r.ctr >= 2 ? "var(--green)" : r.ctr >= 1 ? "var(--text)" : "var(--orange)" }}>
                            {ad(r, `${r.ctr.toFixed(2)}%`)}
                          </td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: r.cpc <= 0.5 ? "var(--green)" : r.cpc <= 1 ? "var(--text)" : "var(--red)" }}>
                            {ad(r, `€${r.cpc.toFixed(2)}`)}
                          </td>
                        </tr>
                      ))}
                    {/* Totals row */}
                    {(() => {
                      const totalSpend = adRows.reduce((s, r) => s + r.spend, 0)
                      const totalClicks = adRows.reduce((s, r) => s + r.clicks, 0)
                      const totalImpressions = adRows.reduce((s, r) => s + r.impressions, 0)
                      const totalCtr = totalImpressions > 0 ? (totalClicks / totalImpressions) * 100 : 0
                      const totalCpc = totalClicks > 0 ? totalSpend / totalClicks : 0
                      return (
                        <tr style={{ borderTop: "2px solid rgba(255,255,255,0.1)" }}>
                          <td className={`${TD} font-bold`} style={{ color: "var(--text)" }}>Total</td>
                          <td className={TD}></td>
                          <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: "var(--text-muted)" }}>{ad(null, fmt(totalSpend))}</td>
                          <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: "var(--text)" }}>{ad(null, totalClicks.toLocaleString("en-IE"))}</td>
                          <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: "var(--text)" }}>{ad(null, totalImpressions.toLocaleString("en-IE"))}</td>
                          <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: totalCtr >= 2 ? "var(--green)" : totalCtr >= 1 ? "var(--text)" : "var(--orange)" }}>
                            {ad(null, `${totalCtr.toFixed(2)}%`)}
                          </td>
                          <td className={`${TD} text-right tabular-nums font-bold`} style={{ color: totalCpc <= 0.5 ? "var(--green)" : totalCpc <= 1 ? "var(--text)" : "var(--red)" }}>
                            {ad(null, `€${totalCpc.toFixed(2)}`)}
                          </td>
                        </tr>
                      )
                    })()}
                  </tbody>
                </table>
              </div>
              <div className="px-3 py-2 text-[10.5px]" style={{ color: "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                {nDays > 92 && <div className="mb-1">Ad results show only the last 92 days of this range</div>}
                <More label="Where these numbers come from">
                  Spend, clicks, impressions (times the ad was shown), CTR (click rate) and CPC come straight from Google Ads, Meta and TikTok. TikTok comes through Windsor until it&apos;s connected · Days are each store's own market time zone, same as the store table above (TikTok ranges over 14 days use the ad account's days) · All ad spend in EUR · Updated with the hourly refresh{lastRefresh ? ` of ${new Date(lastRefresh).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}` : ""}
                </More>
              </div>
            </Panel>
            </div>
          )}

          <Panel title="Notes" sub={`Saved in this browser, per ${oneDay ? "day" : "date range"}. Other people and other browsers don't see it.`}>
            <textarea
              className="w-full bg-transparent border rounded-lg p-3 text-[12.5px] resize-none"
              style={{ borderColor: "rgba(255,255,255,0.08)", color: "var(--text)", minHeight: 80 }}
              placeholder={oneDay ? "Notes for this day: what happened, what to check tomorrow…" : "Notes for this period: what happened, what to check next…"}
              value={note}
              onChange={(e) => saveNote(e.target.value)}
            />
          </Panel>
        </div>
      )}
    </PageShell>
  )
}
