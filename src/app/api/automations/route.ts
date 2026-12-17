import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { cronHealth, recordRun, CRON_JOBS } from "@/lib/cron-health"

export const dynamic = "force-dynamic"

// GET /api/automations: the sidebar "Automations" line: last run and OK / failed / late per scheduled job (lib/cron-health)
export async function GET() {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  try {
    return NextResponse.json({ jobs: await cronHealth() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// POST { job, ok, error?, note? }: a scheduled task on the owner's Mac (Claude app) reports how its run went, so a
// failure (e.g. USAdrop logged out, 17 Dec 2026) shows in the sidebar and as a to-do instead of only in the task's chat
export async function POST(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  const b = (await req.json().catch(() => null)) as { job?: string; ok?: boolean; error?: string; note?: string } | null
  const job = CRON_JOBS.find((j) => j.mac && j.key === b?.job)
  if (!job || typeof b?.ok !== "boolean") return NextResponse.json({ error: "Send { job, ok } with a Mac task's key" }, { status: 400 })
  await recordRun(job.key, b.ok, b.error ? String(b.error).slice(0, 300) : null, b.note ? String(b.note).slice(0, 300) : null)
  return NextResponse.json({ ok: true, job: job.key })
}
