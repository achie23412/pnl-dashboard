// GET ?from=&to= → USAdrop order costs, products sold without a USAdrop quote, and the quote sheet link.
// GET ?products=1 (&from=&to=, default last 30 days) → units and cost per product on USAdrop orders
// (orders ShipGoods billed anyway are left out: they're in the ShipGoods data). Used by Price Deductions.
import { NextRequest, NextResponse } from "next/server"
import { usadropOrderCosts, usadropProductUnits, usadropSheetUrl } from "@/lib/usadrop-cogs"
import { loadUsadropSwitch } from "@/lib/usadrop-switch"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  const u = new URL(req.url)
  const today = new Date().toISOString().slice(0, 10)
  const to = u.searchParams.get("to") || today
  const from = u.searchParams.get("from") || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  try {
    if (u.searchParams.get("products")) {
      const [data, sw] = await Promise.all([usadropProductUnits(from, to), loadUsadropSwitch()])
      return NextResponse.json({ switch: sw, stores: Object.keys(sw), from, to, ...data })
    }
    const [data, sw] = await Promise.all([usadropOrderCosts(from, to), loadUsadropSwitch()])
    // line items stay server-side (same answer size as before)
    const orders = data.orders.map((o) => ({ store: o.store, date: o.date, order: o.order, cogs_usd: o.cogs_usd, quoted: o.quoted, unquoted: o.unquoted, invoiced: !!o.invoiced, quote_order: !!o.quote_order, paid_quote: !!o.paid_quote, estimate_usd: o.estimate_usd ?? null, shipped: !!o.shipped, fulfillment: o.fulfillment || null, needs_quote: !!o.needs_quote, ...(o.supplier_cancelled ? { supplier_cancelled: true, financial: o.financial || null, shopify_id: o.shopify_id } : {}) }))
    return NextResponse.json({ switch: sw, stores: Object.keys(sw), sheet: usadropSheetUrl(), ...data, orders })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
