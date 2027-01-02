// Cashflow & Balance (server). Sources:
//  - Windsor Shopify connector: orders (payment gateway per order), Shopify
//    Payments payouts and balance transactions (pending / in transit / fees).
//  - Supabase: ad spend, COGS, refunds (same numbers as the Main Hub).
// Everything in EUR (ECB daily rates). Windsor history is limited to 30 days.
import { fetchWindsor } from "@/lib/windsor"
import { shopifyCashflowRows, shopifyPaymentsNow, type ShopifyCashflowKind, type PaymentsNow } from "@/lib/shopify-cashflow"

// Straight from each store's Shopify app; only stores Shopify couldn't answer for come from Windsor.
type WRow = Awaited<ReturnType<typeof fetchWindsor>>[number]
// unread = stores with no rows from either (audit, 22 Dec 2026: they counted as €0 sales without a word)
async function shopifyRows(kind: ShopifyCashflowKind, from: string, to: string, windsorFields: string[]): Promise<{ rows: WRow[]; unread: string[] }> {
  const direct = await shopifyCashflowRows(kind, from, to).catch(() => ({ rows: [], failed: Object.keys(SHOPIFY_ACCOUNT_MAP) }))
  if (direct.failed.length === 0) return { rows: direct.rows as unknown as WRow[], unread: [] }
  const failed = new Set(direct.failed)
  const w = (await fetchWindsor("shopify", windsorFields, from, to, 1800).catch(() => [] as WRow[])).filter((r) => failed.has(String(r.account_name)))
  return { rows: [...(direct.rows as unknown as WRow[]), ...w], unread: unreadStores(direct.failed, w.map((r) => String(r.account_name)), SHOPIFY_ACCOUNT_MAP, STOPPED_STORES) }
}
import { SHOPIFY_ACCOUNT_MAP, STOPPED_STORES } from "@/lib/constants"
import { unreadStores } from "@/lib/supplier-guards"
import { STORE_CURRENCY, COGS_CURRENCY, AD_SPEND_CURRENCY, fetchEurRates, toEur, type Currency } from "@/lib/currency"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { whopAccounts, fetchWhopBalance, type WhopBalance } from "@/lib/whop"
import { paypalConfigured, fetchPaypalBalances, type PaypalBalance } from "@/lib/paypal"
import { paypalMoves, type PaypalMove } from "@/lib/paypal-orders"

export const PROCESSORS = ["Shopify Payments", "PayPal", "Whop", "Whale Checkout", "Other"] as const
export type Processor = (typeof PROCESSORS)[number]

export function processorOf(gateway: string): Processor {
  const g = gateway.toLowerCase()
  if (g.includes("shopify_payments") || g.includes("shopify payments")) return "Shopify Payments"
  if (g.includes("paypal")) return "PayPal"
  if (g.includes("whop")) return "Whop"
  if (g.includes("manual") || g.includes("whale")) return "Whale Checkout"
  return "Other"
}

// "['shopify_payments', 'paypal']" -> ["shopify_payments", "paypal"]
export function parseGateways(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String)
  const s = String(raw || "")
  const m = s.match(/'([^']+)'|"([^"]+)"/g)
  if (m) return m.map((x) => x.replace(/['"]/g, ""))
  return s ? [s] : []
}

const asCur = (c: unknown): Currency => (c === "USD" || c === "GBP" || c === "AUD" ? c : "EUR")
const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
const round = (n: number) => Math.round(n * 100) / 100

export interface StoreBalance {
  store: string
  pending: number // Shopify Payments: sold, not yet in a payout
  in_transit: number // payout on its way to the bank
  paid_out_30d: number
  fees_30d: number
  last_payout: { date: string; amount: number } | null
  // "live" = Shopify's own balance right now; "30d" = added up from the last 30 days of transactions
  // (only when the live read failed, so older unpaid sales can be missing)
  source: "live" | "30d"
  error: string | null
  upcoming: { date: string; amount: number; currency: string; status: string }[]
}

export interface ProcessorFlow {
  processor: Processor
  incoming_7d: number
  incoming_30d: number
  orders_30d: number
  balance_known: boolean
  stores: string[]
}

export interface DayFlow {
  date: string
  incoming: number
  ad_spend: number
  cogs: number
  refunds: number
  fees: number
  net: number
}

export interface CashflowData {
  generated_at: string
  totals: {
    balance_known: number // Shopify Payments pending + in transit
    incoming_7d: number
    outgoing_7d: number
    net_7d: number
    incoming_30d: number
    outgoing_30d: number
    net_30d: number
  }
  stores: StoreBalance[]
  processors: ProcessorFlow[]
  days: DayFlow[]
  payouts: { date: string; store: string; amount: number; currency: string; status: string }[]
  whop_balance: WhopBalance | null // all Whop accounts added up
  whop_error: string | null
  whop_accounts: { label: string; balance: WhopBalance | null; error: string | null; eur: { available: number; pending: number; reserve: number; total: number } | null }[]
  whop_eur: { available: number; pending: number; reserve: number; total: number } | null // all Whop accounts, all currencies, today's rate
  paypal: {
    configured: boolean
    balances: PaypalBalance[]
    eur: { available: number; withheld: number; total: number } | null
    as_of: string | null
    error: string | null
    // Tracked from the stores' PayPal orders (PayPal's own fee/net on each receipt), in EUR
    tracked: {
      gross_30d: number
      fees_30d: number
      refunds_30d: number
      net_30d: number
      orders_30d: number
      anchor: { balance: number; at: string } | null // last PayPal balance typed in on the page
      since_anchor: number // net PayPal money in since that balance was typed in
      estimate: number // anchor + since_anchor, or the last 30 days' net when nothing was typed in
      errors: string[]
    } | null
  }
  whop_uncovered: string[] // stores taking Whop payments without a Whop account connected here
  excluded_orders: { count: number; eur: number } // unpaid, voided or test orders left out of incoming
  unread_stores?: string[] // stores whose sales couldn't be read: missing from money in (an older saved copy has no list)
  backup_rates?: boolean // the ECB rates couldn't be read: the amounts are on the backup rates (owner, 2 Jan 2027)
  notes: string[]
}

// For the 30-minute cache (/api/cashflow): an answer without a store's sales, or on the backup rates (owner, 2 Jan 2027),
// is thrown, so it's never kept. The route shows the data inside it once, with the warning (audit, 22 Dec 2026)
export class CashflowPartial extends Error {
  data: CashflowData
  constructor(data: CashflowData) {
    super([data.unread_stores?.length && `No sales read for ${data.unread_stores.join(", ")}`, data.backup_rates && "No ECB rates read"].filter(Boolean).join(" · "))
    this.data = data
  }
}
export async function buildCashflowComplete(): Promise<CashflowData> {
  const data = await buildCashflow()
  if (data.unread_stores?.length || data.backup_rates) throw new CashflowPartial(data)
  return data
}

export async function buildCashflow(): Promise<CashflowData> {
  const from = day(29)
  const to = day(0)
  const from7 = day(6)
  const db = getServiceClient()
  const storeOf = (acc: string) => SHOPIFY_ACCOUNT_MAP[acc] || acc

  const [ordersRead, payoutsRead, btxRead, spend, cogs, refunds, rates, live] = await Promise.all([
    shopifyRows("orders", from, to, ["date", "account_name", "order_id", "order_total_price", "order_payment_gateways", "order_refund_id"]),
    shopifyRows("payouts", from, to, ["account_name", "payout_id", "payout_date", "payout_amount", "payout_currency", "payout_status"]),
    shopifyRows("balance", from, to, ["date", "account_name", "balance_transaction_type", "balance_transaction_net", "balance_transaction_fee", "balance_transaction_currency", "balance_transaction_payout_status"]),
    selectAll<{ date: string; store: string; spend: number }>(db, "daily_spend", "date,store,spend", (q) => q.gte("date", from), "id"),
    selectAll<{ date: string; store: string; cogs: number }>(db, "daily_cogs", "date,store,cogs", (q) => q.gte("date", from), "id"),
    selectAll<{ date: string; store: string; amount: number }>(db, "refunds", "date,store,amount", (q) => q.gte("date", from)),
    fetchEurRates(from, to),
    shopifyPaymentsNow().catch(() => [] as PaymentsNow[]),
  ])

  // Only for orders: a store without Shopify Payments never has payout or balance rows
  const orders = ordersRead.rows, payouts = payoutsRead.rows, btx = btxRead.rows, unread = ordersRead.unread

  const days = new Map<string, DayFlow>()
  const dayRow = (d: string) => {
    let r = days.get(d)
    if (!r) {
      r = { date: d, incoming: 0, ad_spend: 0, cogs: 0, refunds: 0, fees: 0, net: 0 }
      days.set(d, r)
    }
    return r
  }

  // Incoming: order totals by payment processor (order rows only, deduped).
  const proc = new Map<Processor, ProcessorFlow>()
  const seen = new Set<string>()
  // Only money that was actually taken: paid (refunds are subtracted on their own day). Unpaid
  // (pending / authorized), voided, expired and test orders never brought money in.
  // Windsor fallback rows have no status and are kept.
  const PAID = new Set(["paid", "partially_paid", "partially_refunded", "refunded"])
  const excluded = { count: 0, eur: 0 }
  for (const o of orders) {
    if (o.order_refund_id) continue
    const key = `${o.account_name}:${o.order_id}`
    if (seen.has(key)) continue
    seen.add(key)
    const store = storeOf(String(o.account_name))
    const date = String(o.date).slice(0, 10)
    const eur = toEur(Number(o.order_total_price) || 0, STORE_CURRENCY[store] || "EUR", date, rates)
    const fs = String(o.order_financial_status || "").toLowerCase()
    if (o.order_test === "1" || (fs && !PAID.has(fs))) {
      excluded.count++
      excluded.eur += eur
      continue
    }
    const gws = parseGateways(o.order_payment_gateways)
    const list = gws.length ? gws : ["other"]
    for (const g of list) {
      const p = processorOf(g)
      const share = eur / list.length
      const f = proc.get(p) || { processor: p, incoming_7d: 0, incoming_30d: 0, orders_30d: 0, balance_known: p === "Shopify Payments", stores: [] }
      f.incoming_30d += share
      if (date >= from7) f.incoming_7d += share
      f.orders_30d += 1 / list.length
      if (!f.stores.includes(store)) f.stores.push(store)
      proc.set(p, f)
    }
    dayRow(date).incoming += eur
  }

  // Shopify Payments balances per store.
  const stores = new Map<string, StoreBalance>()
  const sb = (store: string) => {
    let s = stores.get(store)
    if (!s) {
      s = { store, pending: 0, in_transit: 0, paid_out_30d: 0, fees_30d: 0, last_payout: null, source: "30d", error: null, upcoming: [] }
      stores.set(store, s)
    }
    return s
  }
  for (const t of btx) {
    const store = storeOf(String(t.account_name))
    const cur = asCur(t.balance_transaction_currency)
    const date = String(t.date || to).slice(0, 10)
    const net = toEur(Number(t.balance_transaction_net) || 0, cur, date, rates)
    const fee = toEur(Number(t.balance_transaction_fee) || 0, cur, date, rates)
    const status = String(t.balance_transaction_payout_status || "").toUpperCase()
    const type = String(t.balance_transaction_type || "").toUpperCase()
    const s = sb(store)
    s.fees_30d += fee
    dayRow(date).fees += fee
    if (type === "TRANSFER") {
      if (status === "IN_TRANSIT") s.in_transit += -net
    } else if (status === "PENDING") {
      s.pending += net
    }
  }
  const payoutList: CashflowData["payouts"] = []
  for (const p of payouts) {
    const store = storeOf(String(p.account_name))
    const date = String(p.payout_date).slice(0, 10)
    const cur = asCur(p.payout_currency)
    const amount = Number(p.payout_amount) || 0
    const eur = toEur(amount, cur, date, rates)
    const s = sb(store)
    if (String(p.payout_status).toUpperCase() === "PAID") {
      s.paid_out_30d += eur
      if (!s.last_payout || date > s.last_payout.date) s.last_payout = { date, amount: round(eur) }
    }
    payoutList.push({ date, store, amount: round(amount), currency: cur, status: String(p.payout_status) })
  }

  // Exact balance right now from Shopify itself (no 30-day limit): replaces the 30-day estimate
  // for every store Shopify answered for. Converted at today's ECB rate.
  for (const l of live) {
    const store = storeOf(l.domain)
    const stopped = !!STOPPED_STORES[store]
    if (l.error) {
      if (stores.has(store)) stores.get(store)!.error = l.error
      continue
    }
    const bal = l.balance.reduce((a, b) => a + toEur(b.amount, asCur(b.currency), to, rates), 0)
    const up = l.upcoming.reduce((a, p) => a + toEur(p.amount, asCur(p.currency), to, rates), 0)
    if (!stores.has(store) && stopped && !bal && !up) continue
    const s = sb(store)
    s.pending = bal
    s.in_transit = up
    s.source = "live"
    s.upcoming = l.upcoming.sort((a, b) => a.date.localeCompare(b.date))
    if (l.last_paid && (!s.last_payout || l.last_paid.date > s.last_payout.date)) {
      s.last_payout = { date: l.last_paid.date, amount: round(toEur(l.last_paid.amount, asCur(l.last_paid.currency), l.last_paid.date, rates)) }
    }
  }
  // A store Shopify couldn't read live and has no 30-day data either: still list it with the reason
  for (const l of live) {
    const store = storeOf(l.domain)
    if (l.error && !stores.has(store) && !STOPPED_STORES[store] && !/404|no Shopify token/.test(l.error)) sb(store).error = l.error
  }

  // Outgoing: ad spend (store currency), COGS (USD), refunds (store currency).
  for (const r of spend) dayRow(r.date).ad_spend += toEur(Number(r.spend) || 0, AD_SPEND_CURRENCY, r.date, rates)
  for (const r of cogs) dayRow(r.date).cogs += toEur(Number(r.cogs) || 0, COGS_CURRENCY, r.date, rates)
  for (const r of refunds) dayRow(r.date).refunds += toEur(Number(r.amount) || 0, STORE_CURRENCY[r.store] || "EUR", r.date, rates)

  // PayPal tracked from the stores' PayPal orders: PayPal's exact fee per order goes into that day's
  // fees, and the PayPal balance = last typed-in PayPal balance + net PayPal money since then
  // (without a typed-in balance: the last 30 days' net, i.e. assuming nothing was withdrawn).
  const { data: ppAnchorRow } = await db.from("processor_balances").select("balance_eur,updated_at").eq("processor", "PayPal").maybeSingle()
  const ppAnchor = ppAnchorRow ? { balance: Number(ppAnchorRow.balance_eur) || 0, at: new Date(String(ppAnchorRow.updated_at)).toISOString() } : null
  const ppWindow = `${from}T00:00:00.000Z`
  const pp = await paypalMoves(ppAnchor && ppAnchor.at < ppWindow ? ppAnchor.at : ppWindow).catch((e) => ({ moves: [] as PaypalMove[], errors: [String(e)] }))
  const ppT = { gross: 0, fees: 0, refunds: 0, net: 0, orders: 0, sinceAnchor: 0 }
  for (const m of pp.moves) {
    const d = m.at.slice(0, 10)
    const c = asCur(m.currency)
    const net = toEur(m.net, c, d, rates)
    const signed = m.kind === "sale" ? net : -net
    if (m.at >= ppWindow) {
      if (m.kind === "sale") {
        const fee = toEur(m.fee, c, d, rates)
        ppT.gross += toEur(m.gross, c, d, rates)
        ppT.fees += fee
        ppT.orders++
        dayRow(d).fees += fee
      } else ppT.refunds += net
      ppT.net += signed
    }
    if (ppAnchor && m.at > ppAnchor.at) ppT.sinceAnchor += signed
  }

  const dayList = Array.from(days.values())
    .filter((d) => d.date >= from && d.date <= to)
    .map((d) => ({
      ...d,
      incoming: round(d.incoming),
      ad_spend: round(d.ad_spend),
      cogs: round(d.cogs),
      refunds: round(d.refunds),
      fees: round(d.fees),
      net: round(d.incoming - d.ad_spend - d.cogs - d.refunds - d.fees),
    }))
    .sort((a, b) => b.date.localeCompare(a.date))
  const sum = (list: DayFlow[], f: (d: DayFlow) => number) => round(list.reduce((a, d) => a + f(d), 0))
  const last7 = dayList.filter((d) => d.date >= from7)
  const out = (d: DayFlow) => d.ad_spend + d.cogs + d.refunds + d.fees

  const storeList = Array.from(stores.values())
    .map((s) => ({ ...s, pending: round(s.pending), in_transit: round(s.in_transit), paid_out_30d: round(s.paid_out_30d), fees_30d: round(s.fees_30d) }))
    .sort((a, b) => b.pending + b.in_transit - (a.pending + a.in_transit))

  // Every Whop account (main + per store, see src/lib/whop.ts), and their sum
  const whopAccts = await Promise.all(
    whopAccounts().map(async (a) => {
      try {
        return { label: a.label, balance: await fetchWhopBalance(a), error: null as string | null }
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e)
        console.error(`Whop API failed (${a.label}):`, error)
        return { label: a.label, balance: null as WhopBalance | null, error }
      }
    }),
  )
  // Whop in EUR: every currency each account holds (a UK store's Whop money is GBP), at today's rate
  const whopCur = (c: string): Currency => asCur(c.toUpperCase() === "USDT" ? "USD" : c.toUpperCase())
  const whopEurOf = (b: WhopBalance | null) => {
    if (!b?.available) return null
    const e = { available: 0, pending: 0, reserve: 0, total: 0 }
    for (const x of b.balances || []) {
      const c = whopCur(x.currency)
      e.available += toEur(x.available, c, to, rates)
      e.pending += toEur(x.pending, c, to, rates)
      e.reserve += toEur(x.reserve, c, to, rates)
    }
    e.total = e.available + e.pending + e.reserve
    return { available: round(e.available), pending: round(e.pending), reserve: round(e.reserve), total: round(e.total) }
  }
  const whopAcctsEur = whopAccts.map((a) => ({ ...a, eur: whopEurOf(a.balance) }))
  const whopEurList = whopAcctsEur.map((a) => a.eur).filter((x): x is NonNullable<typeof x> => !!x)
  const whopEur = whopEurList.length
    ? whopEurList.reduce((t, e) => ({ available: round(t.available + e.available), pending: round(t.pending + e.pending), reserve: round(t.reserve + e.reserve), total: round(t.total + e.total) }), { available: 0, pending: 0, reserve: 0, total: 0 })
    : null

  // PayPal straight from PayPal when its API keys are set; otherwise it stays a typed-in balance
  const paypal: CashflowData["paypal"] = {
    configured: paypalConfigured(),
    balances: [],
    eur: null,
    as_of: null,
    error: null,
    tracked: pp.moves.length || ppAnchor
      ? {
          gross_30d: round(ppT.gross),
          fees_30d: round(ppT.fees),
          refunds_30d: round(ppT.refunds),
          net_30d: round(ppT.net),
          orders_30d: ppT.orders,
          anchor: ppAnchor,
          since_anchor: round(ppT.sinceAnchor),
          estimate: round(ppAnchor ? ppAnchor.balance + ppT.sinceAnchor : ppT.net),
          errors: pp.errors,
        }
      : null,
  }
  if (paypal.tracked) {
    const ppProc = proc.get("PayPal")
    if (ppProc) ppProc.balance_known = true
  }
  if (paypal.configured) {
    try {
      const pb = await fetchPaypalBalances()
      paypal.balances = pb.balances
      paypal.as_of = pb.as_of
      const e = { available: 0, withheld: 0, total: 0 }
      for (const b of pb.balances) {
        const c = asCur(b.currency)
        e.available += toEur(b.available, c, to, rates)
        e.withheld += toEur(b.withheld, c, to, rates)
        e.total += toEur(b.total, c, to, rates)
      }
      paypal.eur = { available: round(e.available), withheld: round(e.withheld), total: round(e.total) }
      const pp = proc.get("PayPal")
      if (pp) pp.balance_known = true
    } catch (e) {
      paypal.error = e instanceof Error ? e.message : String(e)
    }
  }

  const whopLabels = new Set(whopAccts.filter((a) => a.balance?.available).map((a) => a.label))
  // Stores that stopped taking Whop payments: their old Whop orders don't mean money is missing
  const WHOP_STOPPED = new Set(["LUMEGLASSES"]) // Lumé takes Shopify Payments only (owner, 1 Dec 2026)
  const whopUncovered = (proc.get("Whop")?.stores || []).filter((s) => !whopLabels.has(s) && !WHOP_STOPPED.has(s))
  const okAccts = whopAccts.filter((a) => a.balance?.available)
  const whopBalance: WhopBalance | null = okAccts.length
    ? {
        available: true,
        balances: okAccts.flatMap((a) => a.balance!.balances || []),
        balance_usd: okAccts.reduce((x, a) => x + a.balance!.balance_usd, 0),
        pending_usd: okAccts.reduce((x, a) => x + a.balance!.pending_usd, 0),
        withdrawn_usd: okAccts.reduce((x, a) => x + a.balance!.withdrawn_usd, 0),
        income_usd: okAccts.reduce((x, a) => x + a.balance!.income_usd, 0),
        recent_payouts: okAccts.flatMap((a) => a.balance!.recent_payouts.map((p) => ({ ...p, account: a.label }))).sort((x, y) => y.date.localeCompare(x.date)),
        payouts_error: okAccts.map((a) => (a.balance!.payouts_error ? `${a.label}: ${a.balance!.payouts_error}` : "")).filter(Boolean).join(" · ") || null,
      }
    : null
  const whopError = whopAccts.filter((a) => a.error).map((a) => `${a.label}: ${a.error}`).join(" · ") || null
  if (whopBalance) {
    const wp = proc.get("Whop")
    if (wp) wp.balance_known = true
    // Whale Checkout pays out into the stores' Whop accounts (Whale is the parent Whop company),
    // so its money is already inside the Whop balance
    const wc = proc.get("Whale Checkout")
    if (wc) wc.balance_known = true
  }

  return {
    generated_at: new Date().toISOString(),
    totals: {
      balance_known: round(storeList.reduce((a, s) => a + s.pending + s.in_transit, 0)),
      incoming_7d: sum(last7, (d) => d.incoming),
      outgoing_7d: sum(last7, out),
      net_7d: sum(last7, (d) => d.net),
      incoming_30d: sum(dayList, (d) => d.incoming),
      outgoing_30d: sum(dayList, out),
      net_30d: sum(dayList, (d) => d.net),
    },
    stores: storeList,
    processors: Array.from(proc.values())
      .map((p) => ({ ...p, incoming_7d: round(p.incoming_7d), incoming_30d: round(p.incoming_30d), orders_30d: Math.round(p.orders_30d) }))
      .sort((a, b) => b.incoming_30d - a.incoming_30d),
    days: dayList,
    payouts: payoutList.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 25),
    whop_balance: whopBalance,
    whop_error: whopError,
    whop_accounts: whopAcctsEur,
    whop_eur: whopEur,
    paypal,
    whop_uncovered: whopUncovered,
    excluded_orders: { count: excluded.count, eur: round(excluded.eur) },
    unread_stores: unread,
    backup_rates: rates.fallback,
    notes: [
      ...(unread.length ? [`No sales read for: ${unread.join(", ")} (Shopify and Windsor didn't answer). Their money in is missing here, not zero.`] : []),
      "Shopify Payments balance is read live from each store's Shopify Payments account: not yet paid out (pending) + payouts already created on their way to the bank (in transit). A store marked \"30-day estimate\" couldn't be read live.",
      excluded.count ? `Incoming counts paid orders only: ${excluded.count} unpaid, voided or test order(s) (${"\u20ac"}${Math.round(excluded.eur)}) left out.` : "Incoming counts paid orders only (unpaid, voided and test orders left out).",
      whopError
        ? `Whop API error: ${whopError}`
        : whopBalance?.available
          ? `Whop balance connected via API (${whopAccts.map((a) => a.label).join(", ")}).`
          : "Whop: WHOP_API_KEY not set.",
      ...(paypal.eur ? ["PayPal balance read live from PayPal."] : paypal.error ? [`PayPal API error: ${paypal.error}`] : []),
      "Whale Checkout pays out into the stores' Whop accounts, so it's inside the Whop balance. Bank accounts (and Other) have no API: type them in on this page (saved for everyone, dated).",
      paypal.tracked
        ? `PayPal tracked from ${paypal.tracked.orders_30d} PayPal orders in 30 days (PayPal's own fee per order: ${"\u20ac"}${Math.round(paypal.tracked.fees_30d)}). Balance = ${paypal.tracked.anchor ? "the PayPal balance you typed in + money in since then" : "last 30 days' net, assuming nothing was withdrawn: type in the real PayPal balance once to make it exact"}.`
        : "PayPal: no PayPal orders found to track.",
      "Outgoing = ad spend + COGS (ShipGoods) + refunds + Shopify Payments fees + PayPal fees. Whop fees, agency fees, apps and team costs are not included.",
    ],
  }
}
