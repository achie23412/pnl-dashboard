// PayPal money tracked from the stores' own PayPal orders (no PayPal API keys needed). Server only.
// Shopify keeps PayPal's receipt on every PayPal transaction; each capture has PayPal's exact
// breakdown: gross, PayPal fee, net and (when PayPal converted it) the amount received in EUR.
// Refunds are taken from the order's PayPal refund transactions.
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { gql } from "./shopify-direct"

export interface PaypalMove {
  store: string
  at: string // ISO time PayPal processed it
  kind: "sale" | "refund"
  currency: string // currency the amounts below are in
  gross: number
  fee: number
  net: number // what lands in the PayPal balance (sale) / leaves it (refund), in `currency`
}

type Money = { currency_code?: string; value?: string } | undefined
const val = (m: Money) => Number(m?.value) || 0

const Q = `query($q: String!, $after: String) {
  orders(first: 100, after: $after, query: $q) {
    pageInfo { hasNextPage endCursor }
    nodes {
      transactions { gateway kind status processedAt amountSet { presentmentMoney { amount currencyCode } } receiptJson }
    }
  }
}`

type Tx = { gateway: string; kind: string; status: string; processedAt: string; amountSet: { presentmentMoney: { amount: string; currencyCode: string } }; receiptJson: string | null }

// Every PayPal sale and refund processed since `fromIso` (orders created up to 60 days earlier are
// read too, so a refund on an older order is still caught).
export async function paypalMoves(fromIso: string): Promise<{ moves: PaypalMove[]; errors: string[] }> {
  const moves: PaypalMove[] = []
  const errors: string[] = []
  const orderFrom = new Date(Date.parse(fromIso) - 60 * 86400000).toISOString().slice(0, 10)
  await Promise.all(
    Object.entries(SHOPIFY_STORES)
      .filter(([store]) => !STOPPED_STORES[store])
      .map(async ([store, { domain, envKey }]) => {
        try {
          const token = await getShopifyToken(domain, envKey)
          if (!token) return
          let after: string | null = null
          for (let page = 0; page < 20; page++) {
            const d: { orders: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { transactions: Tx[] }[] } } = await gql(domain, token, Q, { q: `gateway:paypal created_at:>=${orderFrom}`, after })
            for (const o of d.orders.nodes) {
              for (const t of o.transactions) {
                if (!/paypal/i.test(t.gateway) || t.status !== "SUCCESS" || t.processedAt < fromIso) continue
                const kind = t.kind.toUpperCase()
                if (kind === "SALE" || kind === "CAPTURE") {
                  let receipt: { purchase_units?: { payments?: { captures?: { status?: string; seller_receivable_breakdown?: { gross_amount?: Money; paypal_fee?: Money; net_amount?: Money; receivable_amount?: Money } }[] } }[] } = {}
                  try { receipt = JSON.parse(t.receiptJson || "{}") } catch { /* no receipt */ }
                  const caps = (receipt.purchase_units || []).flatMap((u) => u.payments?.captures || []).filter((c) => !c.status || c.status === "COMPLETED")
                  if (caps.length) {
                    for (const c of caps) {
                      const b = c.seller_receivable_breakdown || {}
                      if (b.receivable_amount) {
                        // PayPal converted it: the EUR (or other) amount that landed is receivable_amount
                        const rate = val(b.receivable_amount) / (val(b.net_amount) || 1)
                        moves.push({ store, at: t.processedAt, kind: "sale", currency: String(b.receivable_amount.currency_code), gross: val(b.gross_amount) * rate, fee: val(b.paypal_fee) * rate, net: val(b.receivable_amount) })
                      } else {
                        moves.push({ store, at: t.processedAt, kind: "sale", currency: String(b.gross_amount?.currency_code || t.amountSet.presentmentMoney.currencyCode), gross: val(b.gross_amount), fee: val(b.paypal_fee), net: val(b.net_amount) || val(b.gross_amount) - val(b.paypal_fee) })
                      }
                    }
                  } else {
                    // No PayPal breakdown on the receipt: gross only, fee unknown
                    const amt = Number(t.amountSet.presentmentMoney.amount) || 0
                    moves.push({ store, at: t.processedAt, kind: "sale", currency: t.amountSet.presentmentMoney.currencyCode, gross: amt, fee: 0, net: amt })
                  }
                } else if (kind === "REFUND") {
                  const amt = Number(t.amountSet.presentmentMoney.amount) || 0
                  moves.push({ store, at: t.processedAt, kind: "refund", currency: t.amountSet.presentmentMoney.currencyCode, gross: amt, fee: 0, net: amt })
                }
              }
            }
            if (!d.orders.pageInfo.hasNextPage) break
            after = d.orders.pageInfo.endCursor
          }
        } catch (e) {
          errors.push(`${store}: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`)
        }
      }),
  )
  return { moves, errors }
}
