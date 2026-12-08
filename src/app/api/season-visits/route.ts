import { NextResponse } from "next/server"
import { revalidateTag, unstable_cache } from "next/cache"
import { seasonVisits, snapshotCompetitorVisits } from "@/lib/competitor-visits"
import { getRole } from "@/lib/auth-role"

export const maxDuration = 60
export const dynamic = "force-dynamic"

// GET → competitor visitor lines per market + category and the "Peak starting" alerts
// (Season Board and Main Hub). Kept 10 minutes in the shared server cache (every server
// instance, not just the one that built it); "Read TrendTrack now" clears it.
const TAG = "season-visits"
const cachedSeasonVisits = unstable_cache(() => seasonVisits(), ["season-visits-v1"], { revalidate: 600, tags: [TAG] })

export async function GET() {
  try {
    return NextResponse.json(await cachedSeasonVisits())
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e), lines: [], alerts: [] }, { status: 500 })
  }
}

// POST → read TrendTrack now (Owner): same as the monthly re-check; ?force=1 re-reads every store.
export async function POST(req: Request) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Only the Owner can do this" }, { status: 403 })
  try {
    const r = await snapshotCompetitorVisits({ budgetMs: 45000, force: new URL(req.url).searchParams.get("force") === "1" })
    revalidateTag(TAG)
    return NextResponse.json(r)
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
