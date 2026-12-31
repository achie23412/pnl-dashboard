// One page of Shopify orders, with patience: "too many requests" (429), a Shopify error (5xx) or a timeout waits and tries
// again. Owner, 19 Dec 2026: seven sales windows read the same orders at once, Shopify answered 429, and the dashboard
// quietly used older ShipGoods sales: 16 clogs sold showed as 2, and Product Actions wanted to draft a good seller.
import type { ApiOrder, PaidFacts } from "./store-sales"

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export async function shopifyOrdersPage(
  url: string, token: string, deadline: number,
  opt: { fetcher?: FetchLike; sleep?: (ms: number) => Promise<void>; now?: () => number; tries?: number } = {},
): Promise<Response> {
  const get = opt.fetcher || (fetch as FetchLike)
  const sleep = opt.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = opt.now || Date.now
  for (let attempt = 1; ; attempt++) {
    let res: Response | null = null
    let why = ""
    try {
      res = await get(url, { headers: { "X-Shopify-Access-Token": token }, cache: "no-store", signal: AbortSignal.timeout(Math.min(15000, Math.max(4000, deadline - now() + 4000))) })
      if (res.ok) return res
      why = `HTTP ${res.status}`
    } catch (e) {
      why = e instanceof Error ? e.message : String(e)
    }
    const again = !res || res.status === 429 || res.status >= 500
    const wait = Math.min(Number(res?.headers.get("retry-after")) || attempt * 1.5, 8) * 1000 + Math.round(Math.random() * 400)
    if (!again || attempt >= (opt.tries || 7) || now() + wait > deadline) throw new Error(`Shopify orders ${why}`)
    await sleep(wait)
  }
}

// What was really received on an order, and what each refund was in the shop's own currency
const Q_PAID = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { legacyResourceId totalReceivedSet { shopMoney { amount } }
  refunds { legacyResourceId totalRefundedSet { shopMoney { amount } } } } } }`
type Money = { shopMoney: { amount: string } } | null
type PaidNode = { legacyResourceId: string; totalReceivedSet: Money; refunds: { legacyResourceId: string; totalRefundedSet: Money }[] } | null
const amountOf = (m: Money) => parseFloat(m?.shopMoney.amount || "") || 0

/** Orders as the order list gives them (with id, currency, total_price and refunds), without the items the customer never
 *  paid (paidOnly in store-sales.ts). Only the few orders with an item taken off, or a refund in another currency, are
 *  asked about. Shopify not answering is an error: half the truth is never an answer. */
export async function paidOrders(orders: ApiOrder[], domain: string, token: string, deadline: number, opt: { sleep?: (ms: number) => Promise<void> } = {}): Promise<ApiOrder[]> {
  // Loaded here, not at the top: the tests of the page reader above load this file on its own
  const { needsPaid, paidOnly } = await import("./store-sales")
  const ids = Array.from(new Set(orders.filter(needsPaid).map((o) => String(o.id))))
  if (!ids.length) return orders
  const { gql } = await import("./shopify-direct")
  const { withTimeLimit } = await import("./time-limit")
  const sleep = opt.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const facts = new Map<string, PaidFacts>()
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50)
    for (let attempt = 1; ; attempt++) {
      try {
        const j = await withTimeLimit(gql<{ nodes: PaidNode[] }>(domain, token, Q_PAID, { ids: part.map((id) => `gid://shopify/Order/${id}`) }), Math.min(15000, Math.max(4000, deadline - Date.now())))
        for (const n of j.nodes || []) if (n) facts.set(n.legacyResourceId, { received: amountOf(n.totalReceivedSet), refunds: Object.fromEntries((n.refunds || []).map((r) => [r.legacyResourceId, amountOf(r.totalRefundedSet)])) })
        const missing = part.filter((id) => !facts.has(id))
        if (missing.length) throw new Error(`not complete: no payments given for ${missing.length} order${missing.length === 1 ? "" : "s"}`)
        break
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        if (attempt >= 3 || /^HTTP 4(?!29)/.test(why) || Date.now() + attempt * 1000 > deadline) throw new Error(`Shopify orders ${why}`) // no access stays no access
        await sleep(attempt * 1000)
      }
    }
  }
  return orders.map((o) => (needsPaid(o) ? paidOnly(o, facts.get(String(o.id))!) : o))
}
