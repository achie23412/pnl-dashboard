import { NextRequest, NextResponse } from "next/server"
import { sendNextPart } from "@/lib/coach-report-send"
import { cronLogged } from "@/lib/cron-health"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// Daily coach post. vercel.json runs this 10 times between 09:00 and 10:00 Amsterdam (after the
// 07:00 data refresh); each run posts the next image that hasn't gone out yet, in order:
// Main Hub, one image per Google store, then Walsh & Farley to OAK Media (when set up).
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    return NextResponse.json(await sendNextPart(Number(req.nextUrl.searchParams.get("run")) || 1))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("coach-report", run)
