// Temporary diagnostic: what Shopify records on Lumé's PayPal orders (amounts, fees, receipt keys).
// Returns no customer data.
import { NextResponse } from "next/server"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { gql } from "@/lib/shopify-direct"

export const dynamic = "force-dynamic"

const Q = `query {
  orders(first: 5, reverse: true, query: "gateway:paypal") {
    nodes {
      createdAt displayFinancialStatus paymentGatewayNames
      totalPriceSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
      transactions { gateway kind status processedAt
        amountSet { shopMoney { amount currencyCode } presentmentMoney { amount currencyCode } }
        fees { amount { amount currencyCode } type }
        receiptJson }
      refunds { createdAt totalRefundedSet { shopMoney { amount currencyCode } } }
    }
  }
}`

export async function GET() {
  const { domain, envKey } = SHOPIFY_STORES.LUMEGLASSES
  const token = await getShopifyToken(domain, envKey)
  if (!token) return NextResponse.json({ error: "no token" })
  try {
    const d = await gql<{ orders: { nodes: Record<string, unknown>[] } }>(domain, token, Q, {})
    const out = d.orders.nodes.map((o) => {
      const tx = (o.transactions as Record<string, unknown>[]).map((t) => {
        let receipt: Record<string, unknown> = {}
        try { receipt = JSON.parse(String(t.receiptJson || "{}")) } catch { /* not json */ }
        const pick: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(receipt)) if (/fee|amount|currency|settle|net|status|type/i.test(k) && typeof v !== "object") pick[k] = v
        return { gateway: t.gateway, kind: t.kind, status: t.status, processedAt: t.processedAt, amountSet: t.amountSet, fees: t.fees, receipt_keys: Object.keys(receipt), receipt_money: pick }
      })
      return { createdAt: o.createdAt, status: o.displayFinancialStatus, gateways: o.paymentGatewayNames, total: o.totalPriceSet, refunds: o.refunds, tx }
    })
    return NextResponse.json(out)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) })
  }
}
