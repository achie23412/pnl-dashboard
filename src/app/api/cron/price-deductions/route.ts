import { NextRequest, NextResponse } from "next/server"
import { runPriceSlack } from "@/lib/price-slack"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// Every 2 hours in the day: read the supplier's replies in #price-deductions (one reminder after 48 h),
// then post products that reached 20 (or 60) units in 30 days. See src/lib/price-slack.ts.
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    return NextResponse.json(await runPriceSlack())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
