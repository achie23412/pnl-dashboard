import { NextRequest, NextResponse } from "next/server"
import { sendNextPart } from "@/lib/coach-report-send"
import { cronLogged } from "@/lib/cron-health"
import { checkUnusualOnce } from "@/lib/unusual-check"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// "Unusual yesterday" (lib/unusual-check.ts) runs with the last runs of the morning, 09:42-09:54, once a day
const UNUSUAL_FROM_RUN = 8

// Daily coach post. vercel.json runs this 10 times between 09:00 and 10:00 Amsterdam (after the
// 07:00 data refresh); each run posts the next image that hasn't gone out yet, in order:
// Main Hub, one image per Google store, then Walsh & Farley to OAK Media (when set up).
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const runNo = Number(req.nextUrl.searchParams.get("run")) || 1
  let body: Record<string, unknown>
  let status = 200
  try {
    body = await sendNextPart(runNo)
  } catch (e) {
    body = { error: e instanceof Error ? e.message : String(e) }
    status = 500
  }
  // After the post, and never in its way: its own result is kept under "unusual" (its own Automations line)
  if (runNo >= UNUSUAL_FROM_RUN) {
    body.unusual = await checkUnusualOnce().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
  }
  return NextResponse.json(body, { status })
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("coach-report", run)
