// USAdrop's order list with quotes for orders not paid yet (pasted from USAdrop's Orders page). POST (owner):
// { text, preview? }. preview only reads it; otherwise each order's exact quoted amount becomes its COGS until its
// invoice is uploaded, and each product gets its USAdrop price (highest variant). See lib/usadrop-order-quotes.ts.
import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
import { kickPnl } from "@/lib/pnl-refresh"
import { getRole } from "@/lib/auth-role"
import { parseOrderQuotes, saveOrderQuotes, markQuotesPaid, ordersFromUsadrop, type UsadropApiOrder } from "@/lib/usadrop-order-quotes"
import { casesNow } from "@/lib/case-run"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  // { mark_paid: "all" | ["Store|1234", ...] }: quoted orders paid at the quoted amount (an invoice still replaces it)
  if (body.mark_paid) {
    try {
      const marked = await markQuotesPaid(body.mark_paid === "all" ? "all" : (Array.isArray(body.mark_paid) ? body.mark_paid.map(String) : []))
      revalidateTag("product-catalog"); await kickPnl(req)
      return NextResponse.json({ ok: true, marked })
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
    }
  }
  // { usadrop_orders: [...] }: the orders as USAdrop's own order data gives them (Shopify product id per line and the
  // ship-to country), so store and product are exact; paid: true = USAdrop shows the order as paid, so it is marked paid
  // at the quoted amount (owner, 17 Dec 2026). Otherwise { text }: the order list pasted from USAdrop's page
  const apiOrders = Array.isArray(body.usadrop_orders) ? (body.usadrop_orders as UsadropApiOrder[]) : null
  const text = String(body.text || "")
  if (!apiOrders && !text.trim()) return NextResponse.json({ error: "Paste USAdrop's order list first" }, { status: 400 })
  try {
    const { orders, problems } = apiOrders ? await ordersFromUsadrop(apiOrders) : await parseOrderQuotes(text)
    if (body.preview) return NextResponse.json({ preview: true, orders, problems })
    const saved = await saveOrderQuotes(orders)
    revalidateTag("product-catalog"); revalidateTag("price-suggestions"); await kickPnl(req)
    // Every overpay goes to #usadrop-supplier-payments right away (owner, 12 Dec 2026), once per finding
    const slack = await casesNow("credits", req.nextUrl.origin, { cookie: req.headers.get("cookie") || "" }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    return NextResponse.json({ ok: true, ...saved, slack, orders, problems })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
