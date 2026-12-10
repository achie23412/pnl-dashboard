import { NextRequest, NextResponse } from "next/server"
import { snapshotCompetitorVisits } from "@/lib/competitor-visits"

export const maxDuration = 60
export const dynamic = "force-dynamic"

// Every morning (hourly 04:40–09:40 UTC). Each run looks up the stores that are due (free lookups):
// from the 1st every store daily until TrendTrack has switched it to the new month, after that
// weekly for the latest visits and ads. Also copies traffic history (25 a day, paid, first run only).
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    // Runs hourly 04:40–09:40 UTC so all ~1,400 stores get the new month within a day or two;
    // only the first run of the day copies (paid) traffic histories, like before.
    const first = new Date().getUTCHours() <= 4
    return NextResponse.json(await snapshotCompetitorVisits({ budgetMs: 50000, historyLimit: first ? 25 : 0 }))
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
