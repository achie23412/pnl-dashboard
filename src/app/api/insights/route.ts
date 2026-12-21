// Insights page (our own version of Adgain's Insights, owner 21 Dec 2026): one store's sizes and colours for a period
// (?store=&from=&to=), Shopify's names of one product's sizes and colours (?view=names&store=&product=), or every Google store's sizes the Drafting SOP takes out, for Product Actions (?view=sizes).
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { storeInsights, sizeOuts, variantNames, INSIGHT_STORES } from "@/lib/insights-server"

export const dynamic = "force-dynamic"
export const maxDuration = 120

const DAY = /^\d{4}-\d{2}-\d{2}$/

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const q = req.nextUrl.searchParams
  try {
    if (q.get("view") === "sizes") return NextResponse.json(await sizeOuts())
    const store = q.get("store") || ""
    if (q.get("view") === "names") {
      const product = q.get("product") || ""
      if (!INSIGHT_STORES.includes(store) || !/^\d+$/.test(product)) return NextResponse.json({ error: "Give a Google store and a product id" }, { status: 400 })
      return NextResponse.json({ names: await variantNames(store, product) })
    }
    const from = q.get("from") || "", to = q.get("to") || ""
    if (!INSIGHT_STORES.includes(store)) return NextResponse.json({ error: `Pick a Google store: ${INSIGHT_STORES.join(", ")}` }, { status: 400 })
    if (!DAY.test(from) || !DAY.test(to) || from > to) return NextResponse.json({ error: "from and to must be days (YYYY-MM-DD), from first" }, { status: 400 })
    return NextResponse.json(await storeInsights(store, from, to))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
