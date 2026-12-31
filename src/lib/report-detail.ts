// Click on a number of the Daily Report: the exact rows behind it (owner, 23 Dec 2026: "make everything clickable ... all
// based on exact data always"). Pure: turns what the page already counted, plus the orders and refunds read on the click, into
// rows whose EUR amounts add up to the number. Something without a known amount is a row with eur = null (counts €0), never a
// guess. tests/report-detail.test.mjs
import { SHOPIFY_STORES, WINDSOR_ACCOUNT_MAP, storeLabel } from "@/lib/constants"
import { CURRENCY_SIGN } from "@/lib/cs-log"
import { STORE_CURRENCY, COGS_CURRENCY, rateUsed, toEur, type Currency, type EurRates } from "@/lib/currency"
import type { OrderCogsLine, CogsFrom } from "@/lib/order-cogs"
import type { SaleLine, RefundInfo } from "@/lib/report-lines"

export type DetailKey = "revenue" | "orders" | "aov" | "cvr" | "visits" | "roas" | "be" | "spend" | "cogs" | "cogs_pct" | "refunds" | "fees" | "profit" | "profit_pct" | "ads"

export type DetailRow = {
  key: string
  store: string
  name: string // order number, ad account, day
  href?: string
  what?: string // products or note
  when: string
  day: string // YYYY-MM-DD, for the order of the rows
  own?: string // the amount in its own currency
  rate?: string // how it became euros
  eur: number | null // null = not known yet, counted at €0
  count?: number // visits or orders instead of money
  from?: string // where this row comes from
  warn?: boolean // needs a look (not known yet)
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
export const dayText = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`
export const eur2 = (n: number) => { const v = Math.round(Math.abs(n) * 100) / 100; return `${n < 0 && v > 0 ? "−" : ""}€${v.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` }
const ownText = (n: number, c: Currency) => `${CURRENCY_SIGN[c]}${n.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
export const orderUrl = (store: string, id: string | null | undefined): string | undefined => {
  const cfg = SHOPIFY_STORES[store]
  return cfg && id ? `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/orders/${id}` : undefined
}
// "£46.95" and "£0.8712 = €1 (ECB, 22 Dec)"
function money(amount: number, c: Currency, date: string, rates: EurRates): Pick<DetailRow, "own" | "rate" | "eur"> {
  if (c === "EUR") return { own: undefined, rate: undefined, eur: amount }
  const r = rateUsed(c, date, rates)
  return { own: ownText(amount, c), rate: `${CURRENCY_SIGN[c]}${r.rate} = €1 (${r.day ? `ECB, ${dayText(r.day)}` : "backup rate, the ECB rate couldn't be read"})`, eur: toEur(amount, c, date, rates) }
}
const curOf = (store: string): Currency => STORE_CURRENCY[store] || "EUR"
const newest = (a: DetailRow, b: DetailRow) => b.day.localeCompare(a.day) || a.store.localeCompare(b.store) || b.when.localeCompare(a.when)
export const sumEur = (rows: DetailRow[]) => rows.reduce((a, r) => a + (r.eur || 0), 0)

// ---- Revenue and orders ----
export function saleRows(store: string, sales: SaleLine[], rates: EurRates): DetailRow[] {
  return sales.map((o) => ({
    key: `${store}|${o.id}`, store, name: o.name, href: orderUrl(store, o.id), day: o.date, when: `${dayText(o.date)} ${o.time}`, ...money(o.paid, curOf(store), o.date, rates),
    what: o.items,
    from: o.cancelled ? "Paid, cancelled later" : Math.abs(o.total - o.paid) > 0.005 ? `Order total ${ownText(o.total, curOf(store))}, this is what the customer paid` : undefined,
  })).sort(newest)
}
// The saved numbers per day: for more than 31 days, or when Shopify can't be read right now
export function savedDayRows(rev: { store: string; date: string; revenue: number; orders: number }[], rates: EurRates): DetailRow[] {
  return rev.filter((r) => r.revenue || r.orders).map((r) => ({ key: `${r.store}|${r.date}`, store: r.store, name: dayText(r.date), day: r.date, when: dayText(r.date), what: plural(r.orders, "order"), count: r.orders, ...money(r.revenue, curOf(r.store), r.date, rates), from: "Saved day total" })).sort(newest)
}

// ---- Refunds ----
export type RefundSaved = { date: string; store: string; amount: number | string; order_id?: string | null; reason?: string | null; status?: string | null; source?: string | null }
const refundId = (r: RefundSaved) => r.reason?.match(/Shopify refund (\d+)/)?.[1] || null
export function refundRows(refunds: RefundSaved[], info: Map<string, RefundInfo>, rates: EurRates): DetailRow[] {
  return refunds.map((r, i) => {
    const id = refundId(r), d = id ? info.get(id) : undefined
    const what = [d?.items || (d ? "An amount, no product picked" : ""), d?.note ? `note "${d.note}"` : "", d?.cs_reason ? `our log: ${d.cs_reason}` : ""].filter(Boolean).join(" · ")
    return {
      key: `${r.store}|${id || i}`, store: r.store, name: d?.order_name || (r.order_id ? `Order ${r.order_id}` : "Refund"), href: /^\d{8,}$/.test(String(r.order_id || "")) ? orderUrl(r.store, r.order_id) : undefined, day: r.date,
      when: `${dayText(r.date)}${d ? ` ${d.time}` : ""}`, ...money(Number(r.amount) || 0, curOf(r.store), r.date, rates),
      what: `${what}${d && d.order_date !== r.date ? `${what ? " · " : ""}order of ${dayText(d.order_date)}` : ""}`,
      from: r.source && r.source !== "shopify" ? "Added by hand on the dashboard" : [d?.by || "Shopify", r.status === "pending" ? "refund still pending" : ""].filter(Boolean).join(", "),
    }
  }).sort(newest)
}

// ---- COGS ----
// How the page got a store's COGS of one day: the supplier's orders, the saved day total (more than 31 days), or nothing yet
export type CogsDay = { store: string; date: string; eur: number; from: "supplier" | "saved" | "none"; orders: number }
export const COGS_FROM: Record<CogsFrom, string> = {
  sg_bill: "ShipGoods bill",
  sg_quote: "ShipGoods bill, quoted items at their quote price",
  sg_refunded: "ShipGoods bill minus its refund",
  sg_order: "Price on the ShipGoods order, no bill yet",
  sg_waiting: "No price at ShipGoods yet, counted at €0",
  ud_invoice: "USAdrop invoice",
  ud_paid_quote: "USAdrop quote, marked paid",
  ud_order_quote: "USAdrop quote for this order",
  ud_prices: "USAdrop price per product",
  ud_missing: "Not quoted by USAdrop yet",
  ud_cancelled: "Cancelled at USAdrop, no cost",
}
const digits = (s: string) => s.replace(/\D/g, "")
// ShipGoods keeps Lumé's order number without its prefix (#120510 is 20510 there): the same number first, else the one order
// that ends in it. More than one = no match, so no wrong products or link.
export function saleOfLine(line: Pick<OrderCogsLine, "order" | "shopify_id">, sales: SaleLine[]): SaleLine | null {
  if (line.shopify_id) return sales.find((s) => s.id === line.shopify_id) || null
  const d = digits(line.order)
  const same = sales.filter((s) => digits(s.name) === d)
  if (same.length === 1) return same[0]
  if (same.length || d.length < 4) return null
  const ends = sales.filter((s) => digits(s.name).endsWith(d))
  return ends.length === 1 ? ends[0] : null
}
// sales: per store the Shopify orders of these days; a store that isn't there wasn't read (yet), so nothing is said about
// orders without a cost. unread: the supplier's costs couldn't be read (for this store), so an order without one is "not
// read", never "no cost yet"
export function cogsRows(days: CogsDay[], lines: OrderCogsLine[], sales: Record<string, SaleLine[] | undefined>, rates: EurRates, unread: (store: string) => boolean = () => false): DetailRow[] {
  const rows: DetailRow[] = []
  const src = new Map(days.map((d) => [`${d.store}|${d.date}`, d]))
  const used = new Set<string>()
  lines.forEach((l, i) => {
    if (src.get(`${l.store}|${l.date}`)?.from !== "supplier") return
    const s = saleOfLine(l, sales[l.store] || [])
    if (s) used.add(`${l.store}|${s.id}`)
    const all = l.items || [], priced = all.some((x) => x.usd != null), named = (x: (typeof all)[number]) => `${x.qty}× ${x.title}${x.variant && x.variant !== "Default Title" ? ` (${x.variant})` : ""}`
    const units = (list: typeof all) => list.reduce((a, x) => a + x.qty, 0), cost = (x: (typeof all)[number]) => (x.usd != null ? ` $${x.usd.toFixed(2)}` : "")
    // An order with a priced item and one USAdrop hasn't quoted shows a cost: say which item is missing, never "not quoted" for
    // the whole order (owner, 31 Dec 2026: "why is the price shown but still marked as unquoted")
    const gaps = l.from === "ud_missing" ? all.filter((x) => x.usd == null) : [], part = priced && gaps.length > 0
    const items = !all.length ? s?.items : part ? `No price yet: ${gaps.map(named).join(", ")} · Priced: ${all.filter((x) => x.usd != null).map((x) => named(x) + cost(x)).join(", ")}`
      : all.map((x) => named(x) + (gaps.length ? " no price yet" : cost(x))).join(", ")
    rows.push({
      key: `${l.store}|${l.order}|${i}`, store: l.store, name: s?.name || l.order, href: orderUrl(l.store, l.shopify_id || s?.id), day: l.date, when: dayText(l.date), what: items,
      ...(l.usd == null ? { eur: null } : money(l.usd, COGS_CURRENCY, l.date, rates)),
      from: part ? `${units(gaps)} of ${units(all)} items not quoted, at €0` : COGS_FROM[l.from], warn: l.from === "ud_missing" || l.from === "sg_waiting",
    })
  })
  for (const d of days) if (d.from === "saved" && d.eur) rows.push({ key: `${d.store}|${d.date}|saved`, store: d.store, name: dayText(d.date), day: d.date, when: dayText(d.date), what: d.orders ? plural(d.orders, "order") : "", eur: d.eur, from: "Saved cost of the day" })
  // Orders of these days without a cost: named with why, at €0
  for (const [store, list] of Object.entries(sales)) for (const s of list || []) {
    const d = src.get(`${store}|${s.date}`)
    if (!d || d.from === "saved" || used.has(`${store}|${s.id}`)) continue
    const over = s.cancelled || (/^(REFUNDED|VOIDED)$/.test(s.status) && !s.shipped)
    rows.push({ key: `${store}|${s.id}|none`, store, name: s.name, href: orderUrl(store, s.id), day: s.date, when: dayText(s.date), what: s.items, eur: null, from: s.cancelled ? "Cancelled in Shopify, no cost" : over ? "Refunded before it shipped, no cost" : unread(store) ? "Cost couldn't be read just now, counted at €0" : "No cost from the supplier yet, counted at €0", warn: !over })
  }
  return rows.sort((a, b) => b.day.localeCompare(a.day) || a.store.localeCompare(b.store) || digits(b.name).localeCompare(digits(a.name), undefined, { numeric: true }))
}

// ---- Ad spend and visits ----
export function spendRows(spend: { store: string; date: string; channel: string; account: string; spend: number }[]): DetailRow[] {
  return spend.filter((r) => r.spend).map((r) => ({ key: `${r.store}|${r.date}|${r.channel}|${r.account}`, store: r.store, name: r.channel || "Other", day: r.date, when: dayText(r.date), eur: r.spend, from: `Ad account "${r.account}"` }))
    .sort((a, b) => b.day.localeCompare(a.day) || (b.eur || 0) - (a.eur || 0))
}
export function visitRows(sessions: { store: string; date: string; sessions: number }[], rev: { store: string; date: string; orders: number }[]): DetailRow[] {
  return sessions.map((r) => ({ key: `${r.store}|${r.date}`, store: r.store, name: dayText(r.date), day: r.date, when: dayText(r.date), eur: null, count: r.sessions, what: plural(rev.filter((x) => x.store === r.store && x.date === r.date).reduce((a, x) => a + x.orders, 0), "order") }))
    .sort(newest)
}

// ---- Worked out numbers: the parts, each of which opens its own rows ----
export type Totals = { revenue: number; orders: number; spend: number; cogs: number; refunds: number; profit: number; txnFee: number; mbFee: number; sessions: number | null; cvrOrders: number }
export type Part = { sign?: "+" | "−" | "÷" | "="; label: string; value: string; open?: DetailKey; note?: string; result?: boolean; tone?: "good" | "bad" }
const pct = (n: number, d = 1) => `${(n * 100).toFixed(d)}%`
export function partsOf(key: DetailKey, t: Totals, be: number | null): Part[] {
  const none = { value: "—", result: true, sign: "=" as const }
  const tone = (n: number) => (n >= 0 ? ("good" as const) : ("bad" as const))
  switch (key) {
    case "aov": return [{ label: "Revenue", value: eur2(t.revenue), open: "revenue" }, { sign: "÷", label: "Orders", value: String(t.orders), open: "orders" }, t.orders ? { sign: "=", label: "Average order value", value: eur2(t.revenue / t.orders), result: true } : { ...none, label: "Average order value" }]
    case "roas": return [{ label: "Revenue", value: eur2(t.revenue), open: "revenue", note: "refunds are never taken off ROAS" }, { sign: "÷", label: "Ad spend", value: eur2(t.spend), open: "spend" }, t.spend ? { sign: "=", label: "ROAS", value: `${(t.revenue / t.spend).toFixed(2)}x`, result: true } : { ...none, label: "ROAS" }]
    case "cogs_pct": return [{ label: "COGS", value: eur2(t.cogs), open: "cogs" }, { sign: "÷", label: "Revenue", value: eur2(t.revenue), open: "revenue" }, t.revenue ? { sign: "=", label: "COGS %", value: pct(t.cogs / t.revenue), result: true } : { ...none, label: "COGS %" }]
    case "cvr": return [{ label: "Orders", value: String(t.cvrOrders), open: "orders", note: t.cvrOrders !== t.orders ? "only of the days that have visits" : undefined }, { sign: "÷", label: "Visits by real people", value: t.sessions === null ? "—" : t.sessions.toLocaleString("en-IE"), open: "visits", note: "Shopify Analytics, bots left out" }, t.sessions ? { sign: "=", label: "Conversion rate", value: pct(t.cvrOrders / t.sessions, 2), result: true } : { ...none, label: "Conversion rate" }]
    case "be": {
      if (!t.revenue) return [{ ...none, label: "Break-even ROAS", note: "no revenue, so no COGS % to work with" }]
      const c = t.cogs / t.revenue, f = t.txnFee / t.revenue, m = t.spend ? t.mbFee / t.spend : 0
      return [
        { label: "COGS", value: `${pct(c, 2)} of revenue`, open: "cogs_pct" }, { label: "Transaction fee", value: `${pct(f, 2)} of revenue`, open: "fees" }, { label: "Media buyer fee", value: `${pct(m, 2)} of ad spend`, open: "fees" },
        { sign: "=", label: `(1 + ${pct(m, 2)}) ÷ (1 − ${pct(c, 2)} − ${pct(f, 2)})`, value: be === null ? "—" : `${be.toFixed(2)}x`, result: true, note: "before refunds" },
      ]
    }
    case "profit": return [
      { label: "Revenue", value: eur2(t.revenue), open: "revenue" }, { sign: "−", label: "Refunds", value: eur2(t.refunds), open: "refunds" }, { sign: "−", label: "Ad spend", value: eur2(t.spend), open: "spend" }, { sign: "−", label: "COGS", value: eur2(t.cogs), open: "cogs" },
      { sign: "−", label: "Transaction fee", value: eur2(t.txnFee), open: "fees" }, { sign: "−", label: "Media buyer fee", value: eur2(t.mbFee), open: "fees" }, { sign: "=", label: "Profit", value: eur2(t.profit), result: true, tone: tone(t.profit) },
    ]
    case "profit_pct": return [{ label: "Profit", value: eur2(t.profit), open: "profit" }, { sign: "÷", label: "Revenue", value: eur2(t.revenue), open: "revenue" }, t.revenue ? { sign: "=", label: "Profit %", value: pct(t.profit / t.revenue), result: true, tone: tone(t.profit) } : { ...none, label: "Profit %" }]
    default: return []
  }
}
// Fees per store: the share and the exact amount it is taken of. mbBase = ad spend of the days the media buyer fee counts,
// per share (the share can change with its start date inside a period).
export function feeParts(stores: { store: string; revenue: number; txnFee: number; mbFee: number; txnRate: number; mbBase: { rate: number; spend: number }[] }[]): Part[] {
  const many = stores.length > 1, name = (s: string) => (many ? `${storeLabel(s)}: ` : "")
  const parts: Part[] = []
  for (const s of stores) {
    if (s.txnFee) parts.push({ sign: "+", label: `${name(s.store)}transaction fee`, value: eur2(s.txnFee), note: `${+(s.txnRate * 100).toFixed(2)}% of ${eur2(s.revenue)} revenue` })
    for (const b of s.mbBase) if (b.rate) parts.push({ sign: "+", label: `${name(s.store)}media buyer fee`, value: eur2(b.rate * b.spend), note: `${+(b.rate * 100).toFixed(2)}% of ${eur2(b.spend)} ad spend` })
  }
  if (parts[0]) parts[0].sign = undefined
  return [...parts, { sign: "=", label: "Fees", value: eur2(stores.reduce((a, s) => a + s.txnFee + s.mbFee, 0)), result: true }]
}
// Ad results: the counted numbers and what is worked out of them. saved = this store and platform in the store table
export type AdRow = { store: string; channel: string; spend: number; clicks: number; impressions: number }
export function adParts(rows: AdRow[], saved: number): Part[] {
  const sum = (k: "spend" | "clicks" | "impressions") => rows.reduce((a, r) => a + r[k], 0)
  const spend = sum("spend"), clicks = sum("clicks"), shows = sum("impressions")
  const accounts = Object.entries(WINDSOR_ACCOUNT_MAP).filter(([, m]) => rows.length === 1 && m.store === rows[0].store && m.channel === rows[0].channel).map(([name]) => `"${name}"`)
  return [
    { label: "Spend", value: eur2(spend), note: Math.abs(spend - saved) >= 0.05 ? `the store table has ${eur2(saved)}: it is saved at another moment than these ad results` : undefined },
    { label: "Clicks", value: clicks.toLocaleString("en-IE") },
    { label: "Impressions", value: shows.toLocaleString("en-IE"), note: accounts.length ? `all three from ad account ${accounts.join(", ")}` : undefined },
    { sign: "=", label: "CTR: clicks ÷ impressions", value: shows ? pct(clicks / shows, 2) : "—", result: true },
    { sign: "=", label: "CPC: spend ÷ clicks", value: clicks ? eur2(spend / clicks) : "—", result: true },
  ]
}
// The ECB rates used in these rows, said once above the list; more than 3 = on hover per amount
export function ratesText(rows: DetailRow[]): string | null {
  const all = Array.from(new Set(rows.map((r) => r.rate).filter(Boolean) as string[]))
  return !all.length ? null : all.length > 3 ? "Every amount is converted with the ECB rate of its own day (point at an amount to see it)" : `Converted at ${all.join(" and ")}`
}
