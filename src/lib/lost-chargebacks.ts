// Lost chargebacks on Profit & Loss (owner, 2 Jan 2027: "go fix all"): what the bank took back for good, in euros on the day
// the dispute was closed. Its own line under profit: the profit number itself stays the same as on Home, Daily Report and the
// picture for Kevin. A dispute without an amount, currency or closing day is named as not known, never counted as 0.
import { toEur, type Currency, type EurRates } from "@/lib/currency"
import { dropStopped, STOPPED_STORES, storeLabel } from "@/lib/constants"
import { unreadDisputeStores } from "@/lib/dispute-rules"

export type DisputeIn = { store: string; type: string; status: string; amount: number | null; currency: string | null; initiated_at: string | null; finalized_on: string | null; order_id: string | null }
export type DisputeStore = { store: string; source: string | null; error: string | null }
export type OrderRefund = { store: string; order_id: string | null; amount: number | string }
// eur = what was lost on top of refunds, refunded = the part that was already refunded on that order (it is in Refunds)
type Lost = { store: string; date: string; eur: number; refunded: number; noOrder: boolean }
export type LostChargebacks = {
  rows: Lost[]
  unknown: { store: string; from: string }[] // no amount, currency or closing day; from = not closed before this day
  early: string[] // the store of each one closed before the first day this page has numbers for
  unread: string[] // stores whose disputes couldn't (all) be read
  only90: string[] // stores where only the orders of the last 90 days can be read
}

const day = (s: string | null) => String(s || "").slice(0, 10)
const orderNo = (id: string | null) => String(id || "").split("/").pop() || "" // the dispute has Shopify's long id, the refunds the number
const known = (c: string | null): c is Currency => c === "EUR" || c === "USD" || c === "GBP" || c === "AUD"
const lost = (list: DisputeIn[]) => list.filter((d) => /^chargeback$/i.test(d.type) && /^lost$/i.test(d.status))

// The orders whose refunds are needed for the sum below
export const lostOrderIds = (list: DisputeIn[], first: string): string[] =>
  Array.from(new Set(lost(list).filter((d) => !d.finalized_on || day(d.finalized_on) >= first).map((d) => orderNo(d.order_id)).filter(Boolean)))

export function lostChargebacks(x: { disputes: DisputeIn[]; stores: DisputeStore[]; refunds: OrderRefund[]; currencyOf: Record<string, Currency>; rates: EurRates; first: string }): LostChargebacks {
  const out: LostChargebacks = { rows: [], unknown: [], early: [], unread: unreadDisputeStores(x.stores, Object.keys(STOPPED_STORES)), only90: x.stores.filter((s) => s.source === "orders" && !(s.store in STOPPED_STORES)).map((s) => s.store) }
  // What was refunded per order, in the store's currency; each euro is taken off once, also with two disputes on one order
  const back = new Map<string, number>()
  for (const r of x.refunds) { const k = `${r.store}|${r.order_id}`; back.set(k, (back.get(k) || 0) + (Number(r.amount) || 0)) }
  const list = lost(x.disputes).map((d) => ({ ...d, date: day(d.finalized_on) || null })).sort((a, b) => (a.date || "").localeCompare(b.date || ""))
  // A stopped store drops out from its stop date, like its other numbers on this page
  for (const d of [...dropStopped(list.filter((d) => d.date)), ...list.filter((d) => !d.date && !(d.store in STOPPED_STORES))]) {
    if (d.date && d.date < x.first) { out.early.push(d.store); continue }
    if (!d.date || d.amount == null || !known(d.currency)) { out.unknown.push({ store: d.store, from: d.date || day(d.initiated_at) }); continue }
    const full = toEur(Math.abs(d.amount), d.currency, d.date, x.rates), k = `${d.store}|${orderNo(d.order_id)}`
    const perEur = toEur(1, x.currencyOf[d.store] || "EUR", d.date, x.rates) // 1 in the store's currency, in euros that day
    const refunded = Math.min(full, (back.get(k) || 0) * perEur)
    if (refunded) back.set(k, (back.get(k) || 0) - refunded / perEur)
    out.rows.push({ store: d.store, date: d.date, eur: full - refunded, refunded, noOrder: !orderNo(d.order_id) })
  }
  return out
}

export const lostIn = (l: LostChargebacks | null, stores: string[], inDate: (d: string) => boolean): number =>
  (l?.rows || []).filter((r) => stores.includes(r.store) && inDate(r.date)).reduce((a, r) => a + r.eur, 0)

// The line under the profit for the chosen stores and days. null = nothing lost and nothing missing: no line at all
export function lostLine(l: LostChargebacks, stores: string[], from: string, to: string, first: string): { eur: number; note: string | null; title: string } | null {
  const rows = l.rows.filter((r) => stores.includes(r.store) && r.date >= from && r.date <= to && r.eur > 0.005)
  const eur = rows.reduce((a, r) => a + r.eur, 0)
  const open = l.unknown.filter((u) => stores.includes(u.store) && u.from <= to).length
  const names = (list: string[]) => list.filter((s) => stores.includes(s)).map(storeLabel).join(", ")
  const unread = names(l.unread)
  if (!rows.length && !open && !unread) return null
  const money = (n: number) => `€${n.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const per = stores.map((s) => ({ s, mine: rows.filter((r) => r.store === s) })).filter((x) => x.mine.length).map((x) => `${storeLabel(x.s)} ${money(x.mine.reduce((a, r) => a + r.eur, 0))} (${x.mine.length})`)
  const refunded = l.rows.filter((r) => stores.includes(r.store) && r.date >= from && r.date <= to).reduce((a, r) => a + r.refunded, 0)
  const noOrder = rows.filter((r) => r.noOrder).length
  const early = from < first ? l.early.filter((s) => stores.includes(s)).length : 0
  const title = [
    per.length && `Lost at the bank, on the day the dispute was closed, at that day's ECB rate: ${per.join(", ")}.`,
    refunded > 0.005 && `${money(refunded)} was already refunded on these orders. That part is in Refunds, not here.`,
    noOrder > 0 && `${noOrder} without an order in Shopify, so a refund on it can't be checked.`,
    early > 0 && `${early} closed before ${new Date(first + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}, the first day on this page, not counted.`,
    names(l.only90) && `${names(l.only90)}: only orders of the last 90 days could be read.`,
    "Not in it: the bank's dispute fee and Whop disputes. The profit above and ROAS don't change.",
  ].filter(Boolean).join(" ")
  const note = [unread && `Lost chargebacks not read: ${unread}`, open > 0 && `${open} lost chargeback${open === 1 ? "" : "s"} without an amount or closing day yet`].filter(Boolean).join(" · ") || null
  return { eur, note, title }
}
