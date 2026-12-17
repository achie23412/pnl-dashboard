import { NextRequest, NextResponse } from "next/server"
import { snapshotCompetitorVisits } from "@/lib/competitor-visits"
import { cronLogged } from "@/lib/cron-health"

export const maxDuration = 60
export const dynamic = "force-dynamic"

// Every morning (every 15 minutes 04:00–09:45 UTC, vercel.json), owner 14 Dec 2026: free lookup for every store once a day
// (ads + visits), paid traffic data only for stores still missing the new month (src/lib/competitor-visits.ts).
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    return NextResponse.json(await snapshotCompetitorVisits({ budgetMs: 50000 }))
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("competitor-visits", run)
