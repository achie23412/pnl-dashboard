import { NextRequest, NextResponse } from "next/server"
import { cronLogged } from "@/lib/cron-health"
import { loadRun, isStalled, workRound } from "@/lib/pipeline-run"

export const maxDuration = 300
export const dynamic = "force-dynamic"

// Every 10 minutes: a full-process run (Product Launch) whose round was cut off carries on, even with the page closed.
// Nothing to do (no run, or a round is busy) = returns at once.
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const r = await loadRun()
  if (!isStalled(r)) return NextResponse.json({ ok: true, idle: true, phase: r?.phase || "none" })
  return NextResponse.json({ ok: true, ...(await workRound(req.nextUrl.origin, `Bearer ${process.env.CRON_SECRET}`)) })
}

export const GET = cronLogged("pipeline", run)
