// Real Results (Finance): one saved month of real bills + the dashboard's own numbers for that month.
// GET ?month=YYYY-MM → { month, saved, prev, auto, tableMissing }
// PUT { month, data } → saves the month (Owner only)
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { selectAll } from "@/lib/opportunity-db"
import { STORE_CURRENCY, COGS_CURRENCY, AD_SPEND_CURRENCY, fetchEurRates, toEur } from "@/lib/currency"
import { WINDSOR_ACCOUNT_MAP, TRANSACTION_FEE_RATE, AVG_COGS_PER_ORDER, isHiddenRow } from "@/lib/constants"
import { mediaBuyerRate, toFeeSettings } from "@/lib/fee-settings"
import { GOOGLE_STORES, type AutoNumbers, type AutoKey, type MonthData } from "@/lib/real-results"

export const dynamic = "force-dynamic"

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/
const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10)
const prevMonth = (m: string) => {
  const d = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 2, 1))
  return d.toISOString().slice(0, 7)
}
const r2 = (n: number) => Math.round(n * 100) / 100

type Rev = { date: string; store: string; revenue: number; orders: number }
type Spend = { date: string; store: string; channel: string; account: string; spend: number }
type Cogs = { date: string; store: string; cogs: number }
type Refund = { date: string; store: string; amount: number }

async function autoNumbers(month: string): Promise<{ numbers: AutoNumbers; fallback: boolean }> {
  const db = getServiceClient()
  const from = `${month}-01`
  const to = lastDay(month)
  const range = (q: any) => q.gte("date", from).lte("date", to) // eslint-disable-line @typescript-eslint/no-explicit-any
  const [rev, spend, cogs, refunds, settings, rates] = await Promise.all([
    selectAll<Rev>(db, "daily_revenue", "date,store,revenue,orders", range, "id"),
    selectAll<Spend>(db, "daily_spend", "date,store,channel,account,spend", range, "id"),
    selectAll<Cogs>(db, "daily_cogs", "date,store,cogs", range, "id"),
    selectAll<Refund>(db, "refunds", "date,store,amount", range),
    db.from("store_settings").select("store,media_buyer_fee_pct,media_buyer_fee_from").then((r) => {
      if (r.error) throw new Error(`Media buyer fee settings: ${r.error.message}`) // never "no fee" (audit, 22 Dec 2026)
      return toFeeSettings(r.data || [])
    }),
    fetchEurRates(from, to),
  ])
  const keep = <T extends { store: string; date: string }>(rows: T[]) => rows.filter((r) => !isHiddenRow(r.store, r.date))

  const income: Record<string, number> = {}
  // Same numbers per store, for the store filter on the page
  const byStore: Record<string, Partial<Record<AutoKey, number>>> = {}
  const put = (store: string, k: AutoKey, v: number) => { const o = (byStore[store] ||= {}); o[k] = (o[k] || 0) + v }
  let fees = 0
  for (const r of keep(rev)) {
    const eur = toEur(Number(r.revenue) || 0, STORE_CURRENCY[r.store] || "EUR", r.date, rates)
    income[r.store] = (income[r.store] || 0) + eur
    fees += eur * (TRANSACTION_FEE_RATE[r.store] || 0)
    put(r.store, "payment_fees", eur * (TRANSACTION_FEE_RATE[r.store] || 0))
  }
  let google = 0, meta = 0, tiktok = 0, media = 0
  for (const r of keep(spend)) {
    const eur = toEur(Number(r.spend) || 0, AD_SPEND_CURRENCY, r.date, rates)
    const ch = (WINDSOR_ACCOUNT_MAP[r.account]?.channel || r.channel || "").toLowerCase()
    const store = WINDSOR_ACCOUNT_MAP[r.account]?.store || r.store
    if (ch.includes("google")) { google += eur; put(store, "google", eur) }
    else if (ch.includes("tiktok")) { tiktok += eur; put(store, "tiktok", eur) }
    else { meta += eur; put(store, "meta", eur) }
    media += eur * mediaBuyerRate(settings, r.store, r.date)
    put(store, "media_buyer", eur * mediaBuyerRate(settings, r.store, r.date))
  }
  let cogsEur = 0
  const cogsDays = new Set<string>()
  for (const r of keep(cogs)) {
    const v = toEur(Number(r.cogs) || 0, COGS_CURRENCY, r.date, rates); cogsEur += v; put(r.store, "cogs", v)
    if (Number(r.cogs) > 0) cogsDays.add(`${r.store}|${r.date}`)
  }
  // Same as Profit & Loss: a day with orders but no supplier costs yet → orders × the store's average COGS per order
  for (const r of keep(rev)) {
    const orders = Number(r.orders) || 0
    if (!orders || cogsDays.has(`${r.store}|${r.date}`)) continue
    const v = orders * toEur(AVG_COGS_PER_ORDER[r.store] || 0, COGS_CURRENCY, r.date, rates)
    cogsEur += v; put(r.store, "cogs", v)
  }
  let refundEur = 0
  for (const r of keep(refunds)) { const v = toEur(Number(r.amount) || 0, STORE_CURRENCY[r.store] || "EUR", r.date, rates); refundEur += v; put(r.store, "refunds", v) }

  for (const k of Object.keys(income)) income[k] = r2(income[k])
  const googleIncome = Object.entries(income).filter(([s]) => GOOGLE_STORES.includes(s)).reduce((a, [, v]) => a + v, 0)
  const total = Object.values(income).reduce((a, v) => a + v, 0)
  const numbers = {
    income,
    google: r2(google), meta: r2(meta), tiktok: r2(tiktok),
    cogs: r2(cogsEur), refunds: r2(refundEur), media_buyer: r2(media), payment_fees: r2(fees),
    googleIncome: r2(googleIncome), metaIncome: r2(total - googleIncome),
    byStore,
  }
  return { numbers, fallback: !!rates.fallback }
}
// The page adds the full stop
const BACKUP_RATES = "Could not get today's ECB exchange rates. We use backup rates (€1 = $1.11 / £0.835 / A$1.70), so amounts can be a little off"

export async function GET(req: NextRequest) {
  const month = req.nextUrl.searchParams.get("month") || ""
  if (!MONTH.test(month)) return NextResponse.json({ error: "month must be YYYY-MM" }, { status: 400 })
  const db = getServiceClient()
  const [saved, prev, auto] = await Promise.all([
    db.from("real_results").select("data,updated_at,updated_by").eq("month", month).maybeSingle(),
    db.from("real_results").select("data").eq("month", prevMonth(month)).maybeSingle(),
    autoNumbers(month).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
  ])
  const tableMissing = !!saved.error && /real_results|does not exist|schema cache/i.test(saved.error.message)
  return NextResponse.json({
    month,
    saved: saved.data ? { data: saved.data.data as MonthData, updated_at: saved.data.updated_at, updated_by: saved.data.updated_by } : null,
    prev: (prev.data?.data as MonthData) || null,
    auto: "error" in auto ? null : auto.numbers,
    autoError: "error" in auto ? auto.error : auto.fallback ? BACKUP_RATES : null,
    tableMissing,
    error: saved.error && !tableMissing ? saved.error.message : null,
  })
}

export async function PUT(req: Request) {
  const role = await getRole()
  if (role !== "owner") return NextResponse.json({ error: "Only the Owner can change Real Results." }, { status: 403 })
  const b = (await req.json().catch(() => null)) as { month?: string; data?: MonthData } | null
  if (!b?.month || !MONTH.test(b.month) || !b.data || !Array.isArray(b.data.lines)) {
    return NextResponse.json({ error: "month (YYYY-MM) and data needed" }, { status: 400 })
  }
  const { error } = await getServiceClient()
    .from("real_results")
    .upsert({ month: b.month, data: b.data, updated_at: new Date().toISOString(), updated_by: role }, { onConflict: "month" })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
