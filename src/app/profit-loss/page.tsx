"use client"
// Profit & Loss in the exact model of the Ascend "Profit Sheet" (Setup / month tabs / Year Overview):
// PROFIT = Gross Revenue − Refunds − Cost of Goods − Ad Spend − Media Buyer Fee − Transaction Fee
// Filled from the dashboard's own data instead of typing it in by hand.
import { useEffect, useMemo, useRef, useState } from "react"
import { db } from "@/lib/db-client"
import { PageShell } from "@/components/PageShell"
import { FilterBar } from "@/components/PillSelect"
import { DatePicker } from "@/components/DatePicker"
import { RangeButtons } from "@/components/RangeButtons"
import { getDateRange } from "@/lib/date-range"
import { comparePeriod } from "@/lib/compare-period"
import { keepGoodRates, type GoodRates } from "@/lib/keep-rates"
import { withTimeLimit } from "@/lib/time-limit"
import { FilterSelect, passes, type FilterValue } from "@/components/FilterSelect"
import { Panel, Notice, Loading, SectionLabel, TH, TD, ROW_BORDER } from "@/components/ui"
import { More } from "@/components/Section"
import { AVG_COGS_PER_ORDER, TRANSACTION_FEE_RATE, STORE_COLORS, dropStopped, storeLabel } from "@/lib/constants"
import { mediaBuyerRate } from "@/lib/fee-settings"
import { roasOf } from "@/lib/finance-guards"
import { lostChargebacks, lostIn, lostLine, lostOrderIds, type DisputeIn, type DisputeStore, type OrderRefund } from "@/lib/lost-chargebacks"
import { useFeeSettingsRead } from "@/lib/use-fee-settings"
import { useLiveReload } from "@/lib/live"
import { STORE_CURRENCY, COGS_CURRENCY, AD_SPEND_CURRENCY, BACKUP_RATES_TEXT, FALLBACK_RATES, fetchEurRates, toEur, type EurRates } from "@/lib/currency"

// Database reads go through our logged-in server (/api/db), not the public Supabase key
const supabase = db

// Transaction fee as the sheet's Setup tab. The media buyer fee comes from Store Settings (from its start date).
const SHEET_STORES = ["Susan & Allen", "Carter & Collins", "Walsh & Farley", "Helen Downey"]
// Blinky stopped on 26 Nov 2026: still listed in months where it has numbers (dataStores)
const ALL_STORES = [...SHEET_STORES, "LUMEGLASSES"]
const FEES: Record<string, { txn: number }> = Object.fromEntries(
  [...SHEET_STORES, "LUMEGLASSES", "Blinky"].map((s) => [s, { txn: TRANSACTION_FEE_RATE[s] ?? 0.035 }])
)
// The sheet's year runs Sep 2026 – Aug 2027
const YEAR_MONTHS = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2026, 8 + i, 1)).toISOString().slice(0, 7))

type Row = { gross: number; refunds: number; refPending: number; cogs: number; cogsEst: number; ad: number; orders: number }
type Line = Row & { net: number; mb: number; txn: number; profitBefore: number; profit: number; roas: number | null; profitPct: number | null; cogPct: number | null; lost?: number }
type Raw = {
  rev: { date: string; store: string; revenue: number; orders: number }[]
  sp: { date: string; store: string; spend: number }[]
  cg: { date: string; store: string; cogs: number }[]
  ref: { date: string; store: string; amount: number; status?: string | null }[]
}

const empty = (): Row => ({ gross: 0, refunds: 0, refPending: 0, cogs: 0, cogsEst: 0, ad: 0, orders: 0 })
const add = (a: Row, b: Row): Row => ({ gross: a.gross + b.gross, refunds: a.refunds + b.refunds, refPending: a.refPending + b.refPending, cogs: a.cogs + b.cogs, cogsEst: a.cogsEst + b.cogsEst, ad: a.ad + b.ad, orders: a.orders + b.orders })

function finish(r: Row, fees: { mb: number; txn: number }): Line {
  const net = r.gross - r.refunds
  const profitBefore = r.gross - r.cogs - r.ad - fees.mb - fees.txn
  const profit = profitBefore - r.refunds
  return {
    ...r, net, mb: fees.mb, txn: fees.txn, profitBefore, profit,
    roas: roasOf(r.gross, r.ad), // never minus refunds
    profitPct: r.gross > 0 ? (profit / r.gross) * 100 : null,
    cogPct: r.gross > 0 ? (r.cogs / r.gross) * 100 : null,
  }
}

const monthLabel = (m: string) => new Date(m + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" })
const eur = (n: number) => (Math.abs(n) < 0.005 ? "–" : `${n < 0 ? "−" : ""}€${Math.abs(n).toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
const eur0 = (n: number) => `${n < 0 ? "−" : ""}€${Math.abs(Math.round(n)).toLocaleString("en-IE")}`
const pct = (n: number | null) => (n === null ? "" : `${n.toFixed(1)}%`)
// Today on this computer's own calendar (toISOString would give the UTC day)
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
const xr = (n: number | null) => (n === null ? "" : `${n.toFixed(2)}x`)
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10)
const dayCount = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000) + 1
const fmtDay = (d: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" })
const rangeLabel = (a: string, b: string) => (a === b ? fmtDay(a, { weekday: "short", day: "numeric", month: "short" }) : `${fmtDay(a)} – ${fmtDay(b)}`)
// % change vs the period before; up = good for revenue/orders/ROAS/profit, bad for costs
function Delta({ now, prev, upGood, same }: { now: number; prev: number; upGood: boolean; same?: boolean }) {
  const pill = (text: string, color: string) => (
    <span className="inline-flex items-center rounded-full px-2 py-[1px] text-[11.5px] font-medium tabular-nums" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}>{text}</span>
  )
  if (same && Math.round(now) === Math.round(prev)) return pill("= same", "var(--text-muted)")
  if (!prev || Math.abs(prev) < 0.005) return pill("new", "var(--text-muted)")
  const ch = ((now - prev) / Math.abs(prev)) * 100
  const good = upGood ? ch >= 0 : ch <= 0
  return pill(`${ch >= 0 ? "↑" : "↓"} ${Math.abs(ch).toFixed(0)}%`, good ? "var(--green)" : "var(--red)")
}
const SPLIT = [
  { key: "cogs", label: "COGS", color: "#c7c9d1" },
  { key: "ad", label: "Ad spend", color: "#8b8cf8" },
  { key: "fees", label: "Fees", color: "#6b7280" },
  { key: "refunds", label: "Refunds", color: "#f87171" },
  { key: "profit", label: "Profit", color: "#34d399" },
] as const

export default function ProfitLossPage() {
  const { feeSettings, feeNotLoaded } = useFeeSettingsRead()
  const thisMonth = localDay().slice(0, 7)
  // Default = the 4 Google stores (the profit sheet, SHEET_STORES). "all" = every store with data.
  const [storeF, setStoreF] = useState<FilterValue>({ mode: "include", values: SHEET_STORES })
  // Default = yesterday (a full day, like the coach report)
  // Standard date layout (owner, 11 Dec 2026): quick buttons + the shared date picker, like Home. Default yesterday.
  const [preset, setPreset] = useState("yesterday")
  const [customFrom, setCustomFrom] = useState(addDays(localDay(), -7))
  const [customTo, setCustomTo] = useState(addDays(localDay(), -1))
  const [raw, setRaw] = useState<Raw | null>(null)
  const [rates, setRates] = useState<EurRates>(FALLBACK_RATES)
  const [error, setError] = useState<string | null>(null)
  // USAdrop orders of the chosen days without a quote yet (owner, 14 Dec 2026: "add warning"): their unpriced items
  // count $0, so COGS is too low and profit too high until USAdrop quotes or bills them
  const [openCogs, setOpenCogs] = useState<{ store: string; date: string; order: string; unquoted: number }[] | null>(null)
  const goodRates = useRef<GoodRates>(null) // the last ECB rates that did load, for a reload whose rate download fails
  // Lost chargebacks (owner, 2 Jan 2027: "go fix all"). The disputes come live from every shop, so they are read after the
  // page's own numbers and at most every 30 minutes. A failed reload keeps what is on screen.
  const [disputes, setDisputes] = useState<{ disputes: DisputeIn[]; stores: DisputeStore[]; refunds: OrderRefund[] } | { failed: string } | null>(null)
  const disputesAt = useRef(0)
  const loadDisputes = async () => {
    if (Date.now() - disputesAt.current < 30 * 60_000) return
    try {
      const j = await withTimeLimit(fetch("/api/disputes").then((r) => r.json()), 60_000)
      if (!Array.isArray(j.disputes) || !Array.isArray(j.stores)) throw new Error(j.error || "no answer")
      const ids = lostOrderIds(j.disputes, "2026-09-01")
      const ref = ids.length ? await supabase.from("refunds").select("store,order_id,amount").in("order_id", ids).limit(5000) : { data: [], error: null }
      if (ref.error) throw new Error(ref.error.message)
      disputesAt.current = Date.now()
      setDisputes({ disputes: j.disputes, stores: j.stores, refunds: (ref.data || []) as OrderRefund[] })
    } catch (e) {
      const failed = e instanceof Error ? e.message : String(e)
      setDisputes((last) => (last && !("failed" in last) ? last : { failed }))
    }
  }

  // silent = live reload: a failed reload keeps the numbers on screen and shows no error
  const load = async (silent = false) => {
    try {
      const [rev, sp, cg, ref] = await Promise.all([
        supabase.from("daily_revenue").select("date,store,revenue,orders").gte("date", "2026-09-01").order("date").limit(10000),
        supabase.from("daily_spend").select("date,store,spend").gte("date", "2026-09-01").order("date").limit(10000),
        supabase.from("daily_cogs").select("date,store,cogs").gte("date", "2026-09-01").order("date").limit(10000),
        supabase.from("refunds").select("date,store,amount,status").gte("date", "2026-09-01").order("date").limit(10000),
      ])
      const err = rev.error || sp.error || cg.error || ref.error
      if (err) throw new Error(err.message)
      // Rates first, then rows and rates together: the amounts were drawn with the backup rates for a moment on every
      // open, and a failed rate download replaced good rates without a word (audit, 22 Dec 2026)
      const day = localDay()
      // At most 10 s: a rate service that hangs gives the backup rates and their line, not "Loading" for minutes
      const read = withTimeLimit(fetchEurRates("2026-09-01", day), 10_000).catch(() => FALLBACK_RATES)
      const rt = keepGoodRates(goodRates.current, `2026-09-01|${day}`, await read)
      goodRates.current = rt.last
      setRates(rt.rates)
      // Stopped stores (Blinky) count until their stop date, then drop out
      setRaw({ rev: dropStopped(rev.data as Raw["rev"]), sp: dropStopped(sp.data as Raw["sp"]), cg: dropStopped(cg.data as Raw["cg"]), ref: dropStopped(ref.data as Raw["ref"]) })
      setError(null) // a good reload clears the red line of a failed first load (audit, 22 Dec 2026)
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    }
  }

  useEffect(() => {
    load().then(loadDisputes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Per store per day, in EUR
  const byStoreDay = useMemo(() => {
    const m = new Map<string, Row>()
    if (!raw) return m
    const get = (s: string, d: string) => {
      const k = `${s}|${d}`
      if (!m.has(k)) m.set(k, empty())
      return m.get(k)!
    }
    for (const r of raw.rev) {
      const row = get(r.store, r.date)
      row.gross += toEur(Number(r.revenue) || 0, STORE_CURRENCY[r.store] || "EUR", r.date, rates)
      row.orders += Number(r.orders) || 0
    }
    for (const r of raw.sp) get(r.store, r.date).ad += toEur(Number(r.spend) || 0, AD_SPEND_CURRENCY, r.date, rates)
    for (const r of raw.ref) {
      const v = toEur(Number(r.amount) || 0, STORE_CURRENCY[r.store] || "EUR", r.date, rates)
      const row = get(r.store, r.date)
      row.refunds += v
      // "Refund pending" in Shopify (e.g. Whop still processing): counted, and shown as pending
      if (r.status === "pending") row.refPending += v
    }
    const cogsDays = new Set<string>()
    for (const r of raw.cg) {
      get(r.store, r.date).cogs += toEur(Number(r.cogs) || 0, COGS_CURRENCY, r.date, rates)
      if (Number(r.cogs) > 0) cogsDays.add(`${r.store}|${r.date}`) // a ShipGoods-refund-only day still gets the estimate
    }
    // No COGS row for a day with orders → estimate from the average COGS per order
    m.forEach((row, k) => {
      if (!cogsDays.has(k) && row.orders > 0) {
        const [s, d] = k.split("|")
        const est = row.orders * toEur(AVG_COGS_PER_ORDER[s] || 0, COGS_CURRENCY, d, rates)
        row.cogs += est
        row.cogsEst += est
      }
    })
    return m
  }, [raw, rates])

  // Store list comes from the data, so a new store shows up here without a code change
  const dataStores = useMemo(() => {
    const seen = new Set<string>()
    byStoreDay.forEach((_, k) => seen.add(k.split("|")[0]))
    const known = ALL_STORES.filter((s) => seen.has(s))
    return [...known, ...Array.from(seen).filter((s) => !ALL_STORES.includes(s)).sort()]
  }, [byStoreDay])
  const storesInScope = (dataStores.length ? dataStores : ALL_STORES).filter((s) => passes(storeF, s))

  const lineFor = (stores: string[], inDate: (d: string) => boolean): Line => {
    let total = empty()
    let mb = 0
    let txn = 0
    byStoreDay.forEach((row, k) => {
      const [s, d] = k.split("|")
      if (!stores.includes(s) || !inDate(d)) return
      total = add(total, row)
      mb += row.ad * mediaBuyerRate(feeSettings, s, d)
      txn += row.gross * (FEES[s]?.txn ?? TRANSACTION_FEE_RATE[s] ?? 0.035)
    })
    return finish(total, { mb, txn })
  }

  const inMonth = (m: string) => (d: string) => d.startsWith(m)
  const today = localDay()
  // Chosen days (from–to) and the same number of days just before (for the % changes)
  const [from, to] = (() => {
    const [a, b] = getDateRange(preset, customFrom, customTo)
    const lo = a <= b ? a : b, hi = a <= b ? b : a
    return [lo, hi > today ? today : hi]
  })()
  // A calendar month compares with the same days of the month before (1–8 Dec vs 1–8 Nov)
  const period = preset === "this_month" || preset === "last_month" ? "month" : preset
  const nDays = dayCount(from, to)
  // While today is still running the % changes compare full days only, like Home (audit, 22 Dec 2026)
  const cmp = comparePeriod(from, to, today, period === "month")
  const inRange = (d: string) => d >= from && d <= to
  // Also read again by the live reload: the "COGS not final" line stayed after USAdrop had quoted the orders (audit,
  // 22 Dec 2026). A failed read keeps what is on screen; an answer for other dates than the chosen ones is dropped.
  const openRange = useRef("")
  openRange.current = `${from}|${to}`
  const loadOpenCogs = async () => {
    const range = `${from}|${to}`
    try {
      const j = await fetch(`/api/usadrop-cogs?from=${from}&to=${to}`, { cache: "no-store" }).then((r) => r.json())
      if (openRange.current !== range || !Array.isArray(j.orders)) return
      setOpenCogs((j.orders as { store: string; date: string; order: string; unquoted: number; needs_quote?: boolean }[]).filter((o) => o.needs_quote))
    } catch { /* keep what is on screen */ }
  }
  useEffect(() => {
    setOpenCogs(null)
    loadOpenCogs()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to])
  useLiveReload(() => { loadDisputes(); return Promise.all([load(true), loadOpenCogs()]) })
  const inPrev = (d: string) => d >= cmp.prevFrom && d <= cmp.prevTo
  const storeLines = storesInScope.map((s) => ({ store: s, line: lineFor([s], inRange), prev: lineFor([s], inPrev) }))
  const monthTotal = lineFor(storesInScope, inRange)
  const cmpTotal = cmp.running ? lineFor(storesInScope, (d) => d >= from && d <= cmp.to) : monthTotal // only for the % changes
  const prevTotal = lineFor(storesInScope, inPrev)
  const mtdFrom = `${to.slice(0, 7)}-01`
  const mtd = lineFor(storesInScope, (d) => d >= mtdFrom && d <= to)
  const showMtd = from !== mtdFrom
  // Long ranges ("All time", "Last 12 months"): the day table shows the last 400 days
  const dayLines = Array.from({ length: Math.min(nDays, 400) }, (_, i) => addDays(nDays > 400 ? addDays(to, -399) : from, i))
    .filter((d) => d <= today)
    .map((d) => ({ date: d, line: lineFor(storesInScope, (v) => v === d) }))
  const firstData = raw?.rev[0]?.date
  // Only from the first day this page has numbers for: an older one would stand against a profit that isn't here
  const firstDay = firstData || "2026-09-01"
  const lost = useMemo(
    () => (disputes && !("failed" in disputes) ? lostChargebacks({ ...disputes, currencyOf: STORE_CURRENCY, rates, first: firstDay }) : null),
    [disputes, rates, firstDay],
  )
  const lostNow = disputes && "failed" in disputes
    ? { eur: 0, note: "Lost chargebacks: not read", title: `The disputes could not be read: ${disputes.failed}. The page tries again by itself.` }
    : lost && lostLine(lost, storesInScope, from, to, firstDay)
  const yearLines = YEAR_MONTHS.filter((m) => m <= thisMonth).map((m) => ({
    month: m,
    line: { ...lineFor(storesInScope, inMonth(m)), lost: lostIn(lost, storesInScope, inMonth(m)) },
    byStore: storesInScope.map((s) => lineFor([s], inMonth(m)).profit),
  }))
  const inYear = (d: string) => d >= "2026-09-01" && d < "2027-09-01"
  const yearTotal = { ...lineFor(storesInScope, inYear), lost: lostIn(lost, storesInScope, inYear) }
  const openInScope = (openCogs || []).filter((o) => storesInScope.includes(o.store) && inRange(o.date))
  const openOf = (store: string) => openInScope.filter((o) => o.store === store).length

  const cols: { key: string; label: string; fmt: (l: Line) => string; color?: (l: Line) => string | undefined }[] = [
    { key: "gross", label: "Gross revenue", fmt: (l) => eur(l.gross) },
    { key: "refunds", label: "Refunds", fmt: (l) => eur(l.refunds) + (l.refPending > 0.005 ? ` (${eur(l.refPending)} pending)` : ""), color: (l) => (l.refunds > 0 ? "var(--red)" : undefined) },
    { key: "net", label: "Net revenue", fmt: (l) => eur(l.net) },
    { key: "cogs", label: "Cost of goods", fmt: (l) => eur(l.cogs) + (l.cogsEst > 0.005 ? "*" : "") },
    { key: "ad", label: "Ad spend", fmt: (l) => eur(l.ad) },
    { key: "mb", label: "Media buyer fee", fmt: (l) => eur(l.mb) },
    { key: "txn", label: "Transaction fee", fmt: (l) => eur(l.txn) },
    { key: "pb", label: "Profit before refunds", fmt: (l) => eur(l.profitBefore) },
    { key: "profit", label: "Profit", fmt: (l) => eur(l.profit), color: (l) => (l.profit > 0.005 ? "var(--green)" : l.profit < -0.005 ? "var(--red)" : undefined) },
    { key: "roas", label: "ROAS", fmt: (l) => xr(l.roas) },
    { key: "ppct", label: "Profit %", fmt: (l) => pct(l.profitPct), color: (l) => (l.profitPct === null ? undefined : l.profitPct >= 0 ? "var(--green)" : "var(--red)") },
    { key: "cpct", label: "COGS %", fmt: (l) => pct(l.cogPct) },
  ]

  // Only in the year overview, and only when something was lost there
  const lostCols: typeof cols = [
    { key: "lost", label: "Lost chargebacks", fmt: (l) => eur(-(l.lost || 0)), color: (l) => (l.lost ? "var(--red)" : undefined) },
    { key: "after", label: "Profit after those", fmt: (l) => eur(l.profit - (l.lost || 0)), color: (l) => (l.profit - (l.lost || 0) >= 0 ? "var(--green)" : "var(--red)") },
  ]
  const yearCols = yearTotal.lost > 0.005 ? cols.flatMap((c) => (c.key === "profit" ? [c, ...lostCols] : [c])) : cols

  const table = (head: string, rows: { label: string; line: Line; dim?: boolean }[], total?: { label: string; line: Line }, show = cols) => (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px] whitespace-nowrap table-tight">
        <thead>
          <tr style={{ color: "var(--text-dim)" }}>
            <th className={`${TH} text-left`}>{head}</th>
            {show.map((c) => <th key={c.key} className={`${TH} text-right`}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} style={{ ...ROW_BORDER, opacity: r.dim ? 0.45 : 1 }}>
              <td className={`${TD} font-medium`} style={{ color: "var(--text)" }}>{r.label}</td>
              {show.map((c) => <td key={c.key} className={`${TD} text-right tabular-nums`} style={{ color: c.color?.(r.line) || "var(--text-muted)" }}>{c.fmt(r.line)}</td>)}
            </tr>
          ))}
          {total && (
            <tr style={{ borderTop: "2px solid rgba(255,255,255,0.12)" }}>
              <td className={`${TD} font-bold`} style={{ color: "var(--text)" }}>{total.label}</td>
              {show.map((c) => <td key={c.key} className={`${TD} text-right font-bold tabular-nums`} style={{ color: c.color?.(total.line) || "var(--text)" }}>{c.fmt(total.line)}</td>)}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )

  const t = monthTotal
  const isGoogle = storeF.mode === "include" && storeF.values.length === SHEET_STORES.length && SHEET_STORES.every((s) => storeF.values.includes(s))
  const scopeKey = `${storeF.mode}:${storesInScope.join(",")}:${from}:${to}`
  // Selected stores with no data at all (e.g. Helen Downey before its first sale): named under the heading
  const noDataStores = storeF.mode === "include" && dataStores.length ? storeF.values.filter((st) => !dataStores.includes(st)) : []
  const scopeLabel = !storeF.values.length ? "all stores" : isGoogle ? `Google stores (${SHEET_STORES.length})` : storesInScope.length <= 2 ? storesInScope.join(" + ") : `${storesInScope.length} stores`

  return (
    <PageShell
      title="Profit & Loss"
      breadcrumb="Finance → Profit & Loss"
      description="Profit per store, per day and per month. Same columns and fees as the Ascend profit sheet. Google stores pay a 6% transaction fee on gross revenue. The media buyer fee starts on the date set in Store Settings. The numbers fill in by themselves from Shopify, Windsor (ad spend), refunds and COGS. All amounts are in EUR."
    >
      {/* one place: links to Daily Report, Cashflow, Supplier Costs and Refund Report are in the sidebar (owner, 17 Dec 2026) */}
      <FilterBar>
        <FilterSelect
          label="Stores"
          // Every Google store and every selected store is listed, also without data yet (Helen Downey was selected but
          // missing from the list, so "4 selected" showed 3 stores; owner, 11 Dec 2026)
          options={Array.from(new Set([...(dataStores.length ? dataStores : ALL_STORES), ...SHEET_STORES, ...storeF.values])).map((st) => ({ value: st, label: `${storeLabel(st)}${SHEET_STORES.includes(st) ? " (Google)" : ""}${dataStores.length && !dataStores.includes(st) ? " · no data yet" : ""}` }))}
          summaryText={isGoogle ? `Google stores (${SHEET_STORES.length})` : undefined}
          value={storeF}
          onChange={setStoreF}
        />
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
      </FilterBar>

      {error && <Notice tone="error">Could not load the profit numbers: {error}.</Notice>}
      {raw && rates.fallback && <Notice tone="warning">{BACKUP_RATES_TEXT}</Notice>}
      {raw && feeNotLoaded && <Notice tone="warning">Media buyer fee not loaded, so the fees are too low and profit too high.</Notice>}
      {!raw && !error && <Loading>Loading revenue, ad spend, refunds and COGS…</Loading>}

      {raw && (
        <>
          {(() => {
            const fees = t.mb + t.txn
            const pFees = prevTotal.mb + prevTotal.txn
            const part: Record<string, number> = { cogs: t.cogs, ad: t.ad, fees, refunds: t.refunds, profit: Math.max(0, t.profit) }
            const c = cmpTotal
            const prevLabel = rangeLabel(cmp.prevFrom, cmp.prevTo)
            const cmpTitle = cmp.running ? "Full days only: today is still running, so it is not in the comparison" : undefined
            const big = "text-[24px] md:text-[28px] font-medium tracking-[-0.01em] tabular-nums leading-none"
            const lab = "text-[11.5px] tracking-[0.06em] uppercase font-medium"
            const kpis = [
              { label: "Orders", v: String(t.orders), d: <Delta now={c.orders} prev={prevTotal.orders} upGood same /> },
              { label: "Revenue", v: eur0(t.gross), d: <Delta now={c.gross} prev={prevTotal.gross} upGood /> },
              { label: "COGS", v: eur0(t.cogs) + (t.cogsEst > 0.005 ? "*" : "") + (openInScope.length ? " !" : ""), d: <Delta now={c.cogs} prev={prevTotal.cogs} upGood={false} /> },
              { label: "Ad spend", v: eur0(t.ad), d: <Delta now={c.ad} prev={prevTotal.ad} upGood={false} /> },
              { label: "Refunds", v: eur0(t.refunds), d: <Delta now={c.refunds} prev={prevTotal.refunds} upGood={false} /> },
              { label: "Fees", v: eur0(fees), d: <Delta now={c.mb + c.txn} prev={pFees} upGood={false} /> },
              { label: "ROAS", v: t.roas !== null ? `${t.roas.toFixed(2)}x` : "—", d: <Delta now={c.roas ?? 0} prev={prevTotal.roas ?? 0} upGood /> },
            ]
            const money = (n: number) => eur(n)
            const pc = (n: number) => (n > 0.005 ? "var(--green)" : n < -0.005 ? "var(--red)" : "var(--text-muted)")
            // store = the store's key, for its open orders: the shown name can be another one ("Maeve & Shelby" is Helen Downey; 31 Dec 2026)
            const row = (label: React.ReactNode, l: Line, strong = false, dot?: string, store = "") => (
              <>
                <td className="px-4 py-3.5 text-left" style={{ color: "var(--text)", fontWeight: strong ? 600 : 500 }}>
                  <span className="inline-flex items-center gap-2.5">{dot && <span className="w-2 h-2 rounded-full shrink-0" style={{ background: dot }} />}{label}</span>
                </td>
                <td className="px-4 py-3.5 text-right">{l.orders}</td>
                <td className="px-4 py-3.5 text-right">{money(l.gross)}</td>
                <td className="px-4 py-3.5 text-right">{money(l.cogs)}{l.cogsEst > 0.005 ? "*" : ""}{openOf(store) > 0 && <span title={`${openOf(store)} order${openOf(store) === 1 ? "" : "s"} without a USAdrop quote yet (counted $0)`} style={{ color: "var(--orange)" }}> !</span>}</td>
                <td className="px-4 py-3.5 text-right">{money(l.ad)}</td>
                <td className="px-4 py-3.5 text-right" style={{ color: l.refunds > 0.005 ? "var(--red)" : undefined }}>{money(l.refunds)}</td>
                <td className="px-4 py-3.5 text-right">{money(l.mb + l.txn)}</td>
                <td className="px-4 py-3.5 text-right font-semibold" style={{ color: pc(l.profit) }}>{money(l.profit)}</td>
                <td className="px-4 py-3.5 text-right">
                  {l.profitPct === null ? "–" : <span className="inline-flex rounded-full px-2 py-[1px] text-[12px] font-medium" style={{ color: pc(l.profitPct), background: `color-mix(in srgb, ${pc(l.profitPct)} 14%, transparent)` }}>{pct(l.profitPct)}</span>}
                </td>
                <td className="px-4 py-3.5 text-right">{xr(l.roas) || "–"}</td>
              </>
            )
            return (
              <div key={`report-${scopeKey}`} className="glass rounded-2xl p-5 md:p-8 mb-4">
                <div className="flex flex-wrap items-start justify-between gap-2 mb-6">
                  <div>
                    <div className="text-[18px] md:text-[20px] font-semibold tracking-[-0.01em]" style={{ color: "var(--text)" }}>
                      {from === to ? fmtDay(from, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : `${fmtDay(from, { day: "numeric", month: "long" })} – ${fmtDay(to, { day: "numeric", month: "long", year: "numeric" })}`} · {scopeLabel} · EUR
                    </div>
                    {noDataStores.length > 0 && (
                      <div className="text-[12px] mt-1" style={{ color: "var(--text-muted)" }}>
                        {noDataStores.map(storeLabel).join(", ")}: no sales, ad spend or COGS yet, so not in the table
                      </div>
                    )}
                  </div>
                  <div className="text-[12px] rounded-full px-3 py-1" style={{ color: "var(--text-muted)", background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.08)" }} title={cmpTitle}>% = {cmp.running ? `${rangeLabel(from, cmp.to)} ` : ""}vs {prevLabel}</div>
                </div>
                {openInScope.length > 0 && (() => {
                  const per = Array.from(new Set(openInScope.map((o) => o.store))).map((st) => `${storeLabel(st)} ${openOf(st)}`).join(" · ")
                  const items = openInScope.reduce((a, o) => a + (o.unquoted || 0), 0)
                  return (
                    <Notice tone="warning">
                      <b>COGS not final:</b> {openInScope.length} USAdrop order{openInScope.length === 1 ? "" : "s"} without a quote yet ({per}). Their {items} unpriced item{items === 1 ? "" : "s"} count $0, so COGS is too low and profit too high until USAdrop quotes or bills them. Stores marked ! are affected.
                    </Notice>
                  )
                })()}

                <div className="rounded-2xl grid md:grid-cols-[minmax(220px,1fr)_2.4fr] mb-4" style={{ background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)" }}>
                  <div className="p-5 md:p-7 md:border-r" style={{ borderColor: "rgba(255,255,255,0.06)" }}>
                    <div className={lab} style={{ color: "var(--text-dim)" }}>Profit</div>
                    <div className="text-[44px] md:text-[52px] font-semibold tracking-[-0.02em] tabular-nums leading-none mt-3" style={{ color: t.profit >= 0 ? "var(--green)" : "var(--red)" }}>{eur0(t.profit)}</div>
                    <div className="flex flex-wrap items-center gap-2 mt-4 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                      <Delta now={c.profit} prev={prevTotal.profit} upGood />
                      <span title={cmpTitle}>{c.profit - prevTotal.profit >= 0 ? "+" : "−"}{eur0(Math.abs(c.profit - prevTotal.profit))} vs {prevLabel}</span>
                    </div>
                    {t.profitPct !== null && <div className="text-[12.5px] mt-2" style={{ color: "var(--text-dim)" }}>{t.profitPct.toFixed(1)}% margin on {eur0(t.gross)} revenue</div>}
                    {lostNow && (
                      <div className="text-[12.5px] mt-4 pt-3 space-y-1 tabular-nums" style={{ borderTop: "1px solid rgba(255,255,255,0.06)", color: "var(--text-muted)" }} title={lostNow.title}>
                        {lostNow.eur > 0.005 && <>
                          <div className="flex justify-between gap-3"><span>Lost chargebacks</span><span style={{ color: "var(--red)" }}>{eur(-lostNow.eur)}</span></div>
                          <div className="flex justify-between gap-3"><span>Profit after those</span><span style={{ color: "var(--text)" }}>{eur(t.profit - lostNow.eur)}</span></div>
                        </>}
                        {lostNow.note && <div style={{ color: "var(--orange)" }}>{lostNow.note}</div>}
                      </div>
                    )}
                  </div>
                  <div className="p-5 md:p-7">
                    <div className={lab} style={{ color: "var(--text-dim)" }}>Where each euro of revenue went</div>
                    <div className="flex h-[14px] gap-[3px] mt-5">
                      {t.gross > 0 && SPLIT.map((x) => part[x.key] > 0 && (
                        <div key={x.key} className="rounded-full" style={{ width: `${(part[x.key] / Math.max(t.gross, part.cogs + part.ad + part.fees + part.refunds + part.profit)) * 100}%`, background: x.color }} title={`${x.label}: ${eur(part[x.key])}`} />
                      ))}
                    </div>
                    <div className="grid grid-cols-3 md:grid-cols-5 gap-3 mt-4">
                      {SPLIT.map((x) => (
                        <div key={x.key}>
                          <div className="flex items-center gap-2 text-[12.5px]" style={{ color: "var(--text-muted)" }}><span className="w-2.5 h-2.5 rounded-[3px]" style={{ background: x.color }} />{x.label}</div>
                          <div className="text-[20px] font-medium tabular-nums mt-1" style={{ color: "var(--text)" }}>{t.gross > 0 ? `${Math.round(((x.key === "profit" ? t.profit : part[x.key]) / t.gross) * 100)}%` : "—"}</div>
                          <div className="text-[11.5px] tabular-nums" style={{ color: "var(--text-dim)" }}>{eur0(x.key === "profit" ? t.profit : part[x.key])}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 mb-6" style={{ background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.06)" }}>
                  {kpis.map((k, i) => (
                    <div key={k.label} className="p-4 md:p-5" style={{ borderLeft: i ? "1px solid rgba(255,255,255,0.06)" : undefined }}>
                      <div className={lab} style={{ color: "var(--text-dim)" }}>{k.label}</div>
                      <div className={`${big} mt-3`} style={{ color: "var(--text)" }}>{k.v}</div>
                      <div className="text-[12.5px] mt-2 tabular-nums">{k.d}</div>
                    </div>
                  ))}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-[13.5px] md:text-[15px] whitespace-nowrap tabular-nums" style={{ color: "var(--text-muted)" }}>
                    <thead>
                      <tr className={lab} style={{ color: "var(--text-dim)" }}>
                        {["Store", "Orders", "Revenue", "COGS", "Ad spend", "Refunds", "Fees", "Profit", "Margin", "ROAS"].map((h, i) => (
                          <th key={h} className={`px-4 pb-3 font-normal ${i ? "text-right" : "text-left"}`}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {storeLines.filter((s) => s.line.gross > 0 || s.line.ad > 0 || s.line.refunds > 0).map((s) => (
                        <tr key={s.store} className="row-hover" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>{row(storeLabel(s.store), s.line, false, STORE_COLORS[s.store] || "#666", s.store)}</tr>
                      ))}
                      <tr style={{ borderTop: "1px solid rgba(255,255,255,0.14)", background: "rgba(255,255,255,0.03)" }}>{row("Total", t, true)}</tr>
                      {showMtd && (
                        <tr style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                          {row(<div className="leading-tight">Month to date<div className="text-[11.5px] font-normal" style={{ color: "var(--text-dim)" }}>{fmtDay(mtdFrom, { day: "numeric" })} – {fmtDay(to)}</div></div>, mtd, true)}
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
                {/* Owner, 17 Dec 2026 ("to many text"): the legend opens on a click */}
                <More label="What ! means, and how profit is worked out" className="mt-4">
                  Profit = revenue − COGS − ad spend − fees (media buyer + transaction) − refunds · ROAS = revenue ÷ ad spend (refunds never come off ROAS) · ! = COGS not final: some orders have no USAdrop price yet and count $0 · Team, apps, agency and other bills are not included: see Real Results.
                </More>
              </div>
            )
          })()}

          <Panel key={`store-${scopeKey}`} title="By store: all sheet columns" sub={`${rangeLabel(from, to)} · in EUR`} className="mb-4">
            {table("Store", storeLines.map((s) => ({ label: storeLabel(s.store), line: s.line, dim: s.line.gross === 0 && s.line.ad === 0 })), { label: "Total", line: monthTotal })}
          </Panel>

          {/* key: redraw fully when the store selection changes, so no stale title or rows stay behind */}
          {nDays > 1 && <Panel key={`day-${scopeKey}`} title={`Day by day: ${scopeLabel}`} className="mb-4">
            {table("Date", dayLines.slice().sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({
              label: new Date(d.date + "T00:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }),
              line: d.line,
              dim: d.line.gross === 0 && d.line.ad === 0,
            })))}
          </Panel>}

          <Panel title="Year overview (Sep 2026 – Aug 2027)" className="mb-4">
            {table("Month", yearLines.map((y) => ({ label: monthLabel(y.month), line: y.line, dim: y.line.gross === 0 && y.line.ad === 0 })), { label: "Full year", line: yearTotal }, yearCols)}
            {storesInScope.length > 1 && (
              <div className="overflow-x-auto mt-4">
                <SectionLabel>Profit by store</SectionLabel>
                <table className="w-full text-[12.5px] whitespace-nowrap table-tight">
                  <thead>
                    <tr style={{ color: "var(--text-dim)" }}>
                      <th className={`${TH} text-left`}>Month</th>
                      {storesInScope.map((s) => <th key={s} className={`${TH} text-right`}>{storeLabel(s)}</th>)}
                      <th className={`${TH} text-right`}>Combined</th>
                      <th className={`${TH} text-right`}>Best store</th>
                    </tr>
                  </thead>
                  <tbody>
                    {yearLines.map((y) => {
                      const hasAny = y.byStore.some((v) => Math.abs(v) > 0.005)
                      const best = hasAny ? storesInScope[y.byStore.indexOf(Math.max(...y.byStore))] : "–"
                      return (
                        <tr key={y.month} className="row-hover" style={ROW_BORDER}>
                          <td className={TD} style={{ color: "var(--text)" }}>{monthLabel(y.month)}</td>
                          {y.byStore.map((v, i) => <td key={i} className={`${TD} text-right tabular-nums`} style={{ color: v > 0.005 ? "var(--green)" : v < -0.005 ? "var(--red)" : "var(--text-dim)" }}>{eur(v)}</td>)}
                          <td className={`${TD} text-right font-semibold tabular-nums`} style={{ color: y.line.profit >= 0 ? "var(--green)" : "var(--red)" }}>{eur(y.line.profit)}</td>
                          <td className={`${TD} text-right`} style={{ color: "var(--text-muted)" }}>{best}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {/* Owner, 17 Dec 2026 ("to many text"): how it's worked out opens on a click */}
          <More label="How we calculate">
            <div>How we calculate (same as the Ascend profit sheet): net revenue = gross − refunds · profit before refunds = gross − cost of goods − ad spend − media buyer fee − transaction fee · profit = profit before refunds − refunds · ROAS = gross revenue ÷ ad spend (refunds never come off ROAS, only off profit).</div>
            <div>Fees: Google stores pay a 6% transaction fee on gross revenue (Setup tab). The media buyer fee is a % of ad spend. It only counts from the start date set in Store Settings. Lumé (and Blinky until it stopped on 26 Nov) pay a {(FEES.LUMEGLASSES.txn * 100).toFixed(1)}% transaction fee.</div>
            <div>Refunds &quot;(€… pending)&quot;: part of the refunds is still &quot;Refund pending&quot; in Shopify (e.g. a Whop refund that is processing). It counts on the day the refund was made and loses the &quot;pending&quot; by itself once Shopify finishes it.</div>
            <div>Lost chargebacks: what the bank took back for good, on the day the dispute was closed, minus what was already refunded on that order. They have their own line under Profit and are never in Profit itself. The bank&apos;s dispute fee and Whop disputes are not in it.</div>
            <div>Cost of goods comes from the supplier: what ShipGoods billed, or for USAdrop stores (from their switch order in Store Settings) the USAdrop invoice or price × quantity. Never an estimate: an item without a USAdrop price counts $0 and is marked with !. The sheet uses a flat 30% for now.</div>
            <div>Differences with the sheet: 1. We use the ECB exchange rate of each day. The sheet uses one rate per month. 2. Ad spend is the full Google Ads day from Windsor. In the sheet the daily split is typed by hand. 3. Dashboard data starts {firstData ? new Date(firstData + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "late Oct 2026"}, so September only exists in the sheet.</div>
          </More>
        </>
      )}
    </PageShell>
  )
}
