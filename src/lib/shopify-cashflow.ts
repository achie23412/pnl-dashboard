// Cashflow data straight from each store's Shopify app (no Windsor): orders with their payment
// gateways, Shopify Payments payouts and balance transactions. Read-only. Server only.
// Rows come back in the same shape as Windsor's "shopify" rows, so cashflow.ts uses them unchanged.
// Payouts and balance transactions need the app scope read_shopify_payments_payouts; a store whose
// app lacks it (or doesn't use Shopify Payments) is reported in `failed` and filled from Windsor.
import { SHOPIFY_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { gql } from "./shopify-direct"
import { paidForOrder } from "./finance-guards"
import { withTimeLimit } from "./time-limit"

const API = "2025-07"
type Row = Record<string, unknown>
export type ShopifyCashflowKind = "orders" | "payouts" | "balance"

// Shopify's "too many requests" (429) is a wait, not a failure: up to 5 tries. Without it one busy moment dropped a
// store's money from Cashflow (audit, 22 Dec 2026)
async function shopGet(url: string, token: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { "X-Shopify-Access-Token": token }, cache: "no-store", signal: AbortSignal.timeout(15000) })
    if (res.status !== 429 || attempt >= 4) return res
    await new Promise((r) => setTimeout(r, (Number(res.headers.get("retry-after")) || 1.5 * (attempt + 1)) * 1000))
  }
}

// Orders with what the customer really paid (paidForOrder, the same rule as the P&L), on the shop's own day. REST only has
// the order total: W&F #1274 counted €128.06 here and €64.35 on the P&L (audit, 22 Dec 2026)
const ORDERS_Q = `query($q: String!, $after: String) {
  orders(first: 100, query: $q, after: $after, sortKey: CREATED_AT) {
    nodes { legacyResourceId createdAt test displayFinancialStatus paymentGatewayNames totalPriceSet { shopMoney { amount } } totalReceivedSet { shopMoney { amount } } }
    pageInfo { hasNextPage endCursor }
  }
}`
type OrderNode = {
  legacyResourceId: string; createdAt: string; test: boolean; displayFinancialStatus: string | null; paymentGatewayNames: string[]
  totalPriceSet: { shopMoney: { amount: string } }; totalReceivedSet: { shopMoney: { amount: string } } | null
}
type OrderPage = { orders: { nodes: OrderNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }
const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

async function orderRows(domain: string, token: string, from: string, to: string): Promise<Row[]> {
  const { shop } = await gql<{ shop: { ianaTimezone: string } }>(domain, token, "query { shop { ianaTimezone } }", {})
  const local = new Intl.DateTimeFormat("en-CA", { timeZone: shop.ianaTimezone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" })
  const q = `created_at:>=${shiftDay(from, -1)} created_at:<=${shiftDay(to, 2)}` // a day of margin for the time zone, checked below
  const out: Row[] = []
  let after: string | null = null
  for (let page = 0; page < 100; page++) {
    const data: OrderPage = await gql<OrderPage>(domain, token, ORDERS_Q, { q, after })
    for (const o of data.orders.nodes) {
      const date = local.format(new Date(o.createdAt))
      if (date < from || date > to) continue
      out.push({
        date,
        account_name: domain,
        order_id: o.legacyResourceId,
        order_total_price: paidForOrder(Number(o.totalPriceSet.shopMoney.amount) || 0, Number(o.totalReceivedSet?.shopMoney.amount) || 0),
        order_payment_gateways: (o.paymentGatewayNames || []).join(","),
        order_refund_id: null,
        order_financial_status: String(o.displayFinancialStatus || "").toLowerCase(),
        order_test: o.test ? "1" : "",
      })
    }
    if (!data.orders.pageInfo.hasNextPage) break
    after = data.orders.pageInfo.endCursor
  }
  return out
}

async function getAll(domain: string, token: string, path: string, key: string, stop?: (item: Row) => boolean): Promise<Row[]> {
  const out: Row[] = []
  let url: string | null = `https://${domain}/admin/api/${API}/${path}`
  for (let page = 0; url && page < 40; page++) {
    const res: Response = await shopGet(url, token)
    if (!res.ok) throw new Error(`${path.split("?")[0]} ${res.status}`)
    const items = (((await res.json()) as Record<string, Row[]>)[key] || []) as Row[]
    out.push(...items)
    if (stop && items.some(stop)) break
    const link: string = res.headers.get("link") || ""
    const next: RegExpMatchArray | null = link.match(/<([^>]+)>;\s*rel="next"/)
    url = next ? next[1] : null
  }
  return out
}

// One kind of rows for all stores. `failed` lists the account names (myshopify domains) that
// couldn't be read, so the caller can take only those from Windsor.
export async function shopifyCashflowRows(kind: ShopifyCashflowKind, from: string, to: string): Promise<{ rows: Row[]; failed: string[] }> {
  const rows: Row[] = []
  const failed: string[] = []
  await Promise.all(
    Object.values(SHOPIFY_STORES).map(async ({ domain, envKey }) => {
      try {
        const token = await getShopifyToken(domain, envKey)
        if (!token) throw new Error("no token")
        if (kind === "orders") {
          // gql has no time limit of its own: one store that hangs would take the whole page with it (audit, 22 Dec 2026)
          rows.push(...(await withTimeLimit(orderRows(domain, token, from, to), 25_000)))
        } else if (kind === "payouts") {
          const list = await getAll(domain, token, `shopify_payments/payouts.json?date_min=${from}&date_max=${to}&limit=250`, "payouts")
          for (const p of list) {
            rows.push({ account_name: domain, payout_id: p.id, payout_date: p.date, payout_amount: p.amount, payout_currency: p.currency, payout_status: String(p.status || "").toUpperCase() })
          }
        } else {
          // Newest first; stop once a page reaches transactions older than `from`
          const list = await getAll(domain, token, `shopify_payments/balance/transactions.json?limit=250`, "transactions", (t) => String(t.processed_at || "").slice(0, 10) < from)
          for (const t of list) {
            const date = String(t.processed_at || "").slice(0, 10)
            if (date < from || date > to) continue
            rows.push({
              date,
              account_name: domain,
              // REST calls a payout to the bank "payout"; Windsor (GraphQL) calls it TRANSFER
              balance_transaction_type: String(t.type || "").toLowerCase() === "payout" ? "TRANSFER" : String(t.type || "").toUpperCase(),
              balance_transaction_net: t.net,
              balance_transaction_fee: t.fee,
              balance_transaction_currency: t.currency,
              balance_transaction_payout_status: String(t.payout_status || "").toUpperCase(),
            })
          }
        }
      } catch (e) {
        console.error(`Shopify cashflow ${kind} ${domain}:`, e instanceof Error ? e.message : String(e))
        failed.push(domain)
      }
    }),
  )
  return { rows, failed }
}

// Shopify Payments right now, per store: the account balance (money not yet in a payout, no
// 30-day limit) and the payouts already created but not in the bank yet (scheduled / in transit),
// plus the latest paid payout ever. `error` is set when the store couldn't be read (no token,
// missing read_shopify_payments_payouts scope, or Shopify Payments not set up).
export interface PaymentsNow {
  domain: string
  balance: { currency: string; amount: number }[]
  upcoming: { date: string; amount: number; currency: string; status: string }[]
  last_paid: { date: string; amount: number; currency: string } | null
  error: string | null
}

async function getJson(domain: string, token: string, path: string): Promise<Row> {
  const res = await shopGet(`https://${domain}/admin/api/${API}/${path}`, token)
  if (!res.ok) throw new Error(`${path.split("?")[0]} ${res.status}`)
  return (await res.json()) as Row
}

export async function shopifyPaymentsNow(): Promise<PaymentsNow[]> {
  return Promise.all(
    Object.values(SHOPIFY_STORES).map(async ({ domain, envKey }): Promise<PaymentsNow> => {
      const out: PaymentsNow = { domain, balance: [], upcoming: [], last_paid: null, error: null }
      try {
        const token = await getShopifyToken(domain, envKey)
        if (!token) throw new Error("no Shopify token")
        const [bal, scheduled, transit, paid] = await Promise.all([
          getJson(domain, token, "shopify_payments/balance.json"),
          getJson(domain, token, "shopify_payments/payouts.json?status=scheduled&limit=50"),
          getJson(domain, token, "shopify_payments/payouts.json?status=in_transit&limit=50"),
          getJson(domain, token, "shopify_payments/payouts.json?status=paid&limit=1"),
        ])
        out.balance = ((bal.balance as Row[]) || []).map((b) => ({ currency: String(b.currency), amount: Number(b.amount) || 0 }))
        for (const p of [...((scheduled.payouts as Row[]) || []), ...((transit.payouts as Row[]) || [])]) {
          out.upcoming.push({ date: String(p.date), amount: Number(p.amount) || 0, currency: String(p.currency), status: String(p.status) })
        }
        const lp = ((paid.payouts as Row[]) || [])[0]
        if (lp) out.last_paid = { date: String(lp.date), amount: Number(lp.amount) || 0, currency: String(lp.currency) }
      } catch (e) {
        out.error = e instanceof Error ? e.message : String(e)
        // Some stores' apps may only use the GraphQL Admin API (REST answers 401): read it there
        if (/ 40[13]$/.test(out.error)) {
          try {
            const token = await getShopifyToken(domain, envKey)
            if (token) {
              const g = await paymentsViaGraphql(domain, token)
              return { ...g, domain, error: null }
            }
          } catch (e2) {
            out.error += ` · GraphQL: ${e2 instanceof Error ? e2.message.slice(0, 120) : String(e2)}`
          }
        }
      }
      return out
    }),
  )
}

type Money = { amount: string; currencyCode: string }
const PAYMENTS_Q = `query {
  shopifyPaymentsAccount {
    balance { amount currencyCode }
    payouts(first: 50, reverse: true) { nodes { issuedAt status net { amount currencyCode } } }
  }
}`

async function paymentsViaGraphql(domain: string, token: string): Promise<Omit<PaymentsNow, "domain" | "error">> {
  const d = await gql<{ shopifyPaymentsAccount: { balance: Money[]; payouts: { nodes: { issuedAt: string; status: string; net: Money }[] } } | null }>(domain, token, PAYMENTS_Q, {})
  const acc = d.shopifyPaymentsAccount
  if (!acc) throw new Error("no Shopify Payments account")
  const upcoming: PaymentsNow["upcoming"] = []
  let last: PaymentsNow["last_paid"] = null
  for (const p of acc.payouts.nodes) {
    const row = { date: String(p.issuedAt).slice(0, 10), amount: Number(p.net.amount) || 0, currency: p.net.currencyCode }
    const st = p.status.toUpperCase()
    if (st === "SCHEDULED" || st === "IN_TRANSIT") upcoming.push({ ...row, status: st.toLowerCase() })
    else if (st === "PAID" && (!last || row.date > last.date)) last = row
  }
  return { balance: acc.balance.map((b) => ({ currency: b.currencyCode, amount: Number(b.amount) || 0 })), upcoming, last_paid: last }
}
