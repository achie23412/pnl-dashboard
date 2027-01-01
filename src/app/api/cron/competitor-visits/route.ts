import { NextRequest, NextResponse } from "next/server"
import { snapshotCompetitorVisits } from "@/lib/competitor-visits"
import { checkCompetitorGoogleAds } from "@/lib/competitor-google-check"
import { cronLogged } from "@/lib/cron-health"

export const maxDuration = 120 // a run stops starting stores after 45-50 seconds; the last ones may be slow
export const dynamic = "force-dynamic"

// One cron, two jobs (vercel.json allows 100 crons and has 99): the visits from 04:00 to 09:45 UTC, the Google ads check
// (owner, 1 Jan 2027) in the other hours, so the two never ask TrendTrack at the same time.
const visitHours = () => { const h = new Date().getUTCHours(); return h >= 4 && h < 10 }

// Every morning (every 15 minutes 04:00–09:45 UTC), owner 14 Dec 2026: free lookup for every store once a day
// (ads + visits), paid traffic data only for stores still missing the new month (src/lib/competitor-visits.ts).
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    // Waited for before the answer goes out: Vercel stops a run as soon as it has answered (1 Jan 2027: the first run did nothing)
    const result = visitHours() ? await snapshotCompetitorVisits({ budgetMs: 50000 }) : await checkCompetitorGoogleAds()
    return NextResponse.json(result)
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged(() => (visitHours() ? "competitor-visits" : "competitor-google-ads"), run)
