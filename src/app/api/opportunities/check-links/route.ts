import { NextRequest, NextResponse } from "next/server"
import { checkIdeaLinks } from "@/lib/opportunity-links"
import { usdRates } from "@/lib/product-quotes"
import { STORE_CURRENCY } from "@/lib/currency"

// POST {ids}: the upload planner checks every product it picks before showing the batch (owner, 17 Dec 2026: two
// products in a batch were gone at the competitor). Per idea: the first live link; an idea whose every link is gone
// is set to Rejected with the reason, and the planner picks the next one instead. With a store: price = the competitor's
// price in that store's currency at today's ECB rate, null when the price or the rate isn't known (never a guess).
export const dynamic = "force-dynamic"
export const maxDuration = 120

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { ids?: number[]; store?: string } | null
  const ids = (body?.ids || []).map(Number).filter((n) => n > 0)
  if (!ids.length) return NextResponse.json({ error: "ids required" }, { status: 400 })
  if (ids.length > 300) return NextResponse.json({ error: "Up to 300 products per check" }, { status: 400 })
  try {
    const to = STORE_CURRENCY[body?.store || ""]
    const [results, rates] = await Promise.all([checkIdeaLinks(ids, { budgetMs: 100000 }), to ? usdRates().then((r) => r.all, () => null) : null])
    const here = (p: { amount: number; currency: string } | null | undefined) =>
      p && rates && to && rates[p.currency] > 0 && rates[to] > 0 ? Math.round((p.amount / rates[p.currency]) * rates[to] * 100) / 100 : null
    return NextResponse.json({ results: results.map((r) => ({ ...r, price: here(r.price) })) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
