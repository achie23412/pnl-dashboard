// Revenue, orders and refunds straight from each store's Shopify Admin API (GraphQL), so the
// P&L doesn't depend on Windsor for sales. Dates are the store's own calendar day (its Shopify
// timezone), like Shopify admin. Amounts are in the store's currency (shopMoney).
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { paidForOrder } from "./finance-guards"
import { withTimeLimit } from "./time-limit"

const API = "2026-10"

export interface RevenueRow { date: string; store: string; revenue: number; orders: number }
// When each counted order came in, for "today against the same time yesterday" on Home (owner, 19 Dec 2026)
export interface OrderTimes { tz: string; at: string; orders: [minute: number, amount: number][] } // minute = minutes since 1970
export interface RefundRow { date: string; store: string; order_id: string; refund_id: string; amount: number; pending?: boolean }

type Gql<T> = { data?: T; errors?: { message: string; extensions?: { code?: string } }[] }

export async function gql<T>(domain: string, token: string, query: string, variables: Record<string, unknown>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://${domain}/admin/api/${API}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    })
    if (res.status === 429 && attempt < 5) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 160)}`)
    const json = (await res.json()) as Gql<T>
    if (json.errors?.some((e) => e.extensions?.code === "THROTTLED") && attempt < 5) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue }
    if (json.errors?.length) throw new Error(json.errors[0].message)
    return json.data as T
  }
}

const ORDERS_Q = `query($q: String!, $after: String) {
  orders(first: 40, query: $q, after: $after, sortKey: UPDATED_AT) {
    nodes {
      legacyResourceId createdAt test cancelledAt displayFinancialStatus
      totalPriceSet { shopMoney { amount } }
      totalReceivedSet { shopMoney { amount } }
      refunds(first: 5) { legacyResourceId createdAt totalRefundedSet { shopMoney { amount } } transactions(first: 2) { nodes { kind status amountSet { shopMoney { amount } } } } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

type OrderNode = {
  legacyResourceId: string
  createdAt: string
  test: boolean
  cancelledAt: string | null
  displayFinancialStatus: string | null
  totalPriceSet: { shopMoney: { amount: string } }
  totalReceivedSet: { shopMoney: { amount: string } } | null
  refunds: {
    legacyResourceId: string; createdAt: string; totalRefundedSet: { shopMoney: { amount: string } }
    transactions?: { nodes: { kind: string; status: string; amountSet: { shopMoney: { amount: string } } }[] }
  }[]
}
type Page<N> = { orders: { nodes: N[]; pageInfo: { hasNextPage: boolean; endCursor: string } } }

const round = (n: number) => Math.round(n * 100) / 100
const shiftDay = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10)

// Which orders count as a sale and for how much: one rule for the revenue on every page and for the orders behind it
// (lib/report-lines.ts). A cancelled order that was never paid isn't a sale; a paid one counts and its refund is its own line.
type SaleFields = Pick<OrderNode, "test" | "cancelledAt" | "displayFinancialStatus" | "totalPriceSet" | "totalReceivedSet">
export const isSale = (o: SaleFields): boolean => !o.test && !(o.cancelledAt && /VOIDED|EXPIRED|PENDING|AUTHORIZED/.test(o.displayFinancialStatus || ""))
export const saleAmount = (o: SaleFields): number => paidForOrder(Number(o.totalPriceSet.shopMoney.amount) || 0, Number(o.totalReceivedSet?.shopMoney.amount) || 0)

async function storeData(store: string, domain: string, envKey: string, dateFrom: string, dateTo: string) {
  const token = await getShopifyToken(domain, envKey)
  if (!token) throw new Error("no Shopify credentials")
  const { shop } = await gql<{ shop: { ianaTimezone: string } }>(domain, token, "query { shop { ianaTimezone } }", {})
  const localDay = new Intl.DateTimeFormat("en-CA", { timeZone: shop.ianaTimezone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" })
  const dayOf = (iso: string) => localDay.format(new Date(iso)) // en-CA gives YYYY-MM-DD
  const inRange = (d: string) => d >= dateFrom && d <= dateTo

  // Every order created or refunded in the window was updated in it; a day of margin covers the
  // timezone difference, then dates are checked exactly below.
  const q = `updated_at:>=${shiftDay(dateFrom, -1)}`
  const byDate = new Map<string, { revenue: number; orders: number }>()
  const refunds: RefundRow[] = []
  const times: OrderTimes = { tz: shop.ianaTimezone || "UTC", at: new Date().toISOString(), orders: [] }
  const keepFrom = Date.now() - 60 * 3600_000 // today, yesterday and the 24 hours before the last 24
  // By order id, the last copy wins: the list is sorted by update time, so an order that changes while it is being read
  // comes back on a later page and used to count twice, its refund too (audit, 22 Dec 2026)
  const orders = new Map<string, OrderNode>()
  let after: string | null = null
  for (let page = 0; ; page++) {
    // Never half of a store as if it were everything (audit, 22 Dec 2026)
    if (page >= 120) throw new Error("more orders than one read can take (4,800)")
    const data: Page<OrderNode> = await gql<Page<OrderNode>>(domain, token, ORDERS_Q, { q, after })
    for (const o of data.orders.nodes) orders.set(o.legacyResourceId, o)
    if (!data.orders.pageInfo.hasNextPage) break
    after = data.orders.pageInfo.endCursor
  }
  for (const o of Array.from(orders.values())) {
    if (o.test) continue
    const created = dayOf(o.createdAt)
    const sale = isSale(o)
    const paid = saleAmount(o)
    if (sale && Date.parse(o.createdAt) >= keepFrom) times.orders.push([Math.floor(Date.parse(o.createdAt) / 60000), round(paid)])
    if (inRange(created) && sale) {
      const e = byDate.get(created) || { revenue: 0, orders: 0 }
      e.revenue += paid
      e.orders += 1
      byDate.set(created, e)
    }
    for (const r of o.refunds || []) {
      const d = dayOf(r.createdAt)
      const done = Number(r.totalRefundedSet.shopMoney.amount) || 0
      // "Refund pending" in Shopify (e.g. a Whop refund still processing): Shopify's refunded total is
      // still 0, but the refund is made, so the P&L counts it on the day it was made
      const pending = done > 0 ? 0 : (r.transactions?.nodes || [])
        .filter((t) => t.kind === "REFUND" && t.status === "PENDING")
        .reduce((a, t) => a + (Number(t.amountSet.shopMoney.amount) || 0), 0)
      const amount = done || pending
      if (inRange(d) && amount > 0) refunds.push({ date: d, store, order_id: o.legacyResourceId, refund_id: r.legacyResourceId, amount: round(amount), ...(pending > 0 ? { pending: true } : {}) })
    }
  }
  const revenue: RevenueRow[] = Array.from(byDate.entries()).map(([date, v]) => ({ date, store, revenue: round(v.revenue), orders: v.orders }))
  return { revenue, refunds, times, shown: Array.from(orders.keys()) }
}

// All stores in parallel. A store that fails is listed in `failed` and left out, so the caller can
// keep that store's existing rows (or use another source) instead of overwriting them.
// A stopped store (Blinky) is left out once its last day is before the window, so losing access to it can't mark every
// run as failed (audit, 22 Dec 2026). limitMs: a store that takes longer counts as failed, the others still come back.
// readStores: the stores that answered with at least one order. Only their saved days may be cleaned up: an order that was
// made or refunded in the window is always in the answer, so an answer without any order never clears saved days.
// shown: every order id each of these stores gave. An order of more than 60 days ago is never in it, also when it was
// refunded in the window: its saved refund stays (refundsSavePlan).
export async function fetchShopifyDirect(dateFrom: string, dateTo: string, limitMs?: number): Promise<{
  revenue: RevenueRow[]; refunds: RefundRow[]; times: Record<string, OrderTimes>; okStores: string[]; readStores: string[]; shown: Record<string, string[]>; failed: { store: string; error: string }[]
}> {
  const stores = Object.entries(SHOPIFY_STORES).filter(([store]) => !(STOPPED_STORES[store] && STOPPED_STORES[store] <= dateFrom))
  const results = await Promise.all(stores.map(async ([store, cfg]) => {
    try {
      const read = storeData(store, cfg.domain, cfg.envKey, dateFrom, dateTo)
      return { store, ...(await (limitMs ? withTimeLimit(read, limitMs) : read)), error: null as string | null }
    } catch (e) { return { store, revenue: [] as RevenueRow[], refunds: [] as RefundRow[], times: null as OrderTimes | null, shown: [] as string[], error: e instanceof Error ? e.message : String(e) } }
  }))
  const ok = results.filter((r) => !r.error)
  return {
    revenue: ok.flatMap((r) => r.revenue),
    refunds: ok.flatMap((r) => r.refunds),
    times: Object.fromEntries(ok.filter((r) => r.times).map((r) => [r.store, r.times as OrderTimes])),
    okStores: ok.map((r) => r.store),
    readStores: ok.filter((r) => r.shown.length).map((r) => r.store),
    shown: Object.fromEntries(ok.map((r) => [r.store, r.shown])),
    failed: results.filter((r) => r.error).map((r) => ({ store: r.store, error: String(r.error) })),
  }
}
