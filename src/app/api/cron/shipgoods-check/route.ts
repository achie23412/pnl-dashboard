import { NextRequest, NextResponse } from "next/server"
import { cronLogged } from "@/lib/cron-health"
import { runShipgoodsCheck } from "@/lib/shipgoods-check"

export const maxDuration = 300
export const dynamic = "force-dynamic"

// Every hour at :50, just before the data refresh: the ShipGoods check on COGS Invoices (lib/shipgoods-check.ts). Errors of one
// part (Slack, the price list) are in the answer and on the page; the run itself then still worked.
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    const r = await runShipgoodsCheck()
    return NextResponse.json(r.errors.length ? { ...r, ok: false, error: r.errors.join(" · ") } : r)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

export const GET = cronLogged("shipgoods-check", run)
