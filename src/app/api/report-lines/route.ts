import { NextRequest, NextResponse } from "next/server"
import { saleLines, refundLines } from "@/lib/report-lines"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// Daily Report, click on a number: the exact rows behind it, for one store. Read only.
// GET ?what=orders&store=&from=&to=  → the Shopify orders that make up the revenue
// GET ?what=refunds&store=&from=&to= → order, products, note and maker of the refunds the P&L counts
export async function GET(req: NextRequest) {
  const sp = new URL(req.url).searchParams
  const store = sp.get("store") || "", from = sp.get("from") || "", to = sp.get("to") || from
  const ok = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)
  if (!store || !ok(from) || !ok(to) || to < from) return NextResponse.json({ error: "store, from and to needed" }, { status: 400 })
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 31) return NextResponse.json({ error: "max 31 days" }, { status: 400 })
  try {
    if (sp.get("what") === "refunds") return NextResponse.json(await refundLines(store, from, to))
    return NextResponse.json({ orders: await saleLines(store, from, to) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 })
  }
}
