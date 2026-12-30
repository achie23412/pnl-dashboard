import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { runShipgoodsCheck, shipgoodsMonth, shipgoodsView } from "@/lib/shipgoods-check"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// The ShipGoods check on COGS Invoices. GET = the saved check; ?month=2026-12 = every order billed that month; ?refresh=1 (owner)
// reads ShipGoods, Shopify and Slack again first. It posts nothing.
export async function GET(req: NextRequest) {
  const role = await getRole(), q = req.nextUrl.searchParams, month = q.get("month")
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not available" }, { status: 403 })
  if (q.get("refresh") && role !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try {
    if (month) return /^\d{4}-\d{2}$/.test(month) ? NextResponse.json({ orders: await shipgoodsMonth(month) }) : NextResponse.json({ error: "month=YYYY-MM" }, { status: 400 })
    if (q.get("refresh")) await runShipgoodsCheck()
    return NextResponse.json({ check: await shipgoodsView() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
