import { NextRequest, NextResponse } from "next/server"
import { runQcTrigger } from "@/lib/qc-trigger"
import { runCasesQuick } from "@/lib/case-run"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// 7 a day: products that reached 5 sales get a quality check row + a Slack message (SLACK_QC_CHANNEL); then the Slack
// threads are read back into the dashboard (replies, ✅, USAdrop Issues replies onto the page)
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    const qc = await runQcTrigger()
    // Same runs (7 a day, between the Slack posting runs): read every bot thread back into the dashboard (src/lib/slack-sync.ts)
    const slack = await runCasesQuick(req.nextUrl.origin).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    return NextResponse.json({ ...qc, slack })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
