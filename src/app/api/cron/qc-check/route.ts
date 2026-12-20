import { NextRequest, NextResponse } from "next/server"
import { runQcTrigger } from "@/lib/qc-trigger"
import { cronLogged } from "@/lib/cron-health"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// 7 a day: products that reached 5 sales get a quality check row + a Slack message (SLACK_QC_CHANNEL). Reading the Slack
// threads back (replies, ✅, USAdrop Issues replies onto the page) is the 15-minute case run's job (/api/cases/run); it
// ran here too and overlapped that run at :30 (audit, 20 Dec 2026)
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    const qc = await runQcTrigger()
    return NextResponse.json(qc)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("qc-check", run)
