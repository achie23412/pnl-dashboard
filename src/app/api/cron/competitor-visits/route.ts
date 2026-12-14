import { NextRequest, NextResponse } from "next/server"
import { snapshotCompetitorVisits } from "@/lib/competitor-visits"

export const maxDuration = 60
export const dynamic = "force-dynamic"

// On the 1st of each month only (every 15 minutes, all day; vercel.json), owner 14 Dec 2026: each store not on the new
// month yet gets a free lookup + one paid traffic lookup (src/lib/competitor-visits.ts). Other days it does nothing.
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  if (new Date().getUTCDate() !== 1) return NextResponse.json({ skipped: "only on the 1st of the month" })
  try {
    return NextResponse.json(await snapshotCompetitorVisits({ budgetMs: 50000 }))
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
