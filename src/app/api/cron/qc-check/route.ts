import { NextRequest, NextResponse } from "next/server"
import { runQcTrigger } from "@/lib/qc-trigger"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// Daily: products that reached 5 sales get a quality check row + a Slack message (SLACK_QC_CHANNEL)
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    return NextResponse.json(await runQcTrigger())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
