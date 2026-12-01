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
  const tries: string[] = []
  let token: string | null = null
  for (let i = 0; i < 3; i++) {
    const t = await getShopifyToken(domain, envKey)
    if (!t) return NextResponse.json({ error: "no token" })
    const r = await fetch(`https://${domain}/admin/api/2026-10/graphql.json`, { method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": t }, body: JSON.stringify({ query: "{ shop { id } }" }), cache: "no-store" })
    tries.push(`try ${i + 1}: ${r.status} token ${t.slice(0, 6)}… len ${t.length}`)
    if (r.ok) { token = t; break }
  }
  if (!token) return NextResponse.json({ tries })
  try {
    const d = await gql<{ orders: { nodes: Record<string, unknown>[] } }>(domain, token, Q, {})
    const out = d.orders.nodes.map((o) => {
      const tx = (o.transactions as Record<string, unknown>[]).map((t) => {
        let receipt: Record<string, unknown> = {}
        try { receipt = JSON.parse(String(t.receiptJson || "{}")) } catch { /* not json */ }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const pus = (receipt.purchase_units as any[]) || []
        const pick = pus.map((u) => ({
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          captures: ((u?.payments?.captures as any[]) || []).map((c) => ({ status: c.status, amount: c.amount, breakdown: c.seller_receivable_breakdown, time: c.create_time })),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          refunds: ((u?.payments?.refunds as any[]) || []).map((r) => ({ status: r.status, amount: r.amount, breakdown: r.seller_payable_breakdown })),
          payment_keys: Object.keys(u?.payments || {}),
        }))
        return { gateway: t.gateway, kind: t.kind, status: t.status, processedAt: t.processedAt, amountSet: t.amountSet, fees: t.fees, receipt_keys: Object.keys(receipt), receipt_money: pick }
      })
      return { createdAt: o.createdAt, status: o.displayFinancialStatus, gateways: o.paymentGatewayNames, total: o.totalPriceSet, refunds: o.refunds, tx }
    })
    return NextResponse.json({ tries, out })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) })
  }
}
