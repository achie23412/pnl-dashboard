import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { WORKFLOW_STORES } from "@/lib/listing-workflow"
import { loadRun, saveRun, workRound, kick, isActive, isStalled, retryFailed, type PipelineRun } from "@/lib/pipeline-run"
import { claudeKeyProblem, plainClaudeError } from "@/lib/claude-key"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// Full process from Product Launch (src/lib/pipeline-run.ts). GET = the run and its progress (a round that was cut off
// is started again from here). POST (owner): start / stop / retry (the failed ones). POST ?work=1 with the cron secret
// = one round on the server.
const cronAuth = () => (process.env.CRON_SECRET ? `Bearer ${process.env.CRON_SECRET}` : "")

// The run not read = said on the page, never "no run" (audit, 22 Dec 2026)
const readError = (e: unknown) => NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })

export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  let run: PipelineRun | null
  try { run = await loadRun() } catch (e) { return readError(e) }
  let resumed = false
  if (isStalled(run) && cronAuth()) { await kick(req.nextUrl.origin, cronAuth()); resumed = true }
  if (run) for (const i of run.items) if (i.note) i.note = plainClaudeError(i.note)
  return NextResponse.json({ run, active: isActive(run), resumed })
}

export async function POST(req: NextRequest) {
  const origin = req.nextUrl.origin
  if (req.nextUrl.searchParams.get("work")) {
    if (!cronAuth() || req.headers.get("authorization") !== cronAuth()) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    return workRound(origin, cronAuth()).then((r) => NextResponse.json(r), readError)
  }
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = (await req.json().catch(() => null)) as { action?: string; stores?: string[]; batches?: number; coming?: Record<string, number> } | null
  try {
    const cur = await loadRun()
    switch (b?.action) {
      case "start": {
        // One run at a time; one that stopped answering (no round for 6 minutes) can be replaced
        if (isActive(cur) && !isStalled(cur))
          return NextResponse.json({ error: "A full process is already running: wait for it to finish or stop it first.", run: cur }, { status: 409 })
        const stores = (b.stores || []).filter((s) => WORKFLOW_STORES.includes(s))
        const batches = b.batches === 0 ? 0 : Math.max(1, Math.min(14, Number(b.batches) || 1)) // 0 = Round up only
        if (!stores.length) return NextResponse.json({ error: "Pick at least one store" }, { status: 400 })
        // What is on its way per store, as the page shows it: the number of new products follows from it
        if (!stores.every((s) => Number.isInteger(b.coming?.[s]) && b.coming![s] >= 0)) return NextResponse.json({ error: "This page is from before an update of the dashboard. Reload it and click Run again; nothing was started." }, { status: 400 })
        if (!cronAuth()) return NextResponse.json({ error: "CRON_SECRET is not set: the run can't start on the server" }, { status: 500 })
        const problem = await claudeKeyProblem()
        if (problem) return NextResponse.json({ error: problem }, { status: 503 })
        const at = new Date().toISOString()
        const run: PipelineRun = { id: at, started_at: at, stores, batches, coming: Object.fromEntries(stores.map((s) => [s, b.coming![s]])), phase: "planning", items: [], plan: {}, heartbeat: at }
        await saveRun(run)
        await kick(origin, cronAuth())
        return NextResponse.json({ ok: true, run })
      }
      case "retry": {
        if (!cur || isActive(cur)) return NextResponse.json({ error: cur ? "The full process is still running" : "There is no run to try again" }, { status: 409 })
        if (!cronAuth()) return NextResponse.json({ error: "CRON_SECRET is not set: the run can't start on the server" }, { status: 500 })
        const problem = await claudeKeyProblem()
        if (problem) return NextResponse.json({ error: problem }, { status: 503 })
        const again = await retryFailed(cur)
        if (!again) return NextResponse.json({ error: "Nothing failed in this run" }, { status: 400 })
        await kick(origin, cronAuth())
        return NextResponse.json({ ok: true, again, run: cur })
      }
      case "stop": {
        if (!cur || !isActive(cur)) return NextResponse.json({ ok: true, run: cur })
        cur.phase = "stopped"
        cur.finished_at = new Date().toISOString()
        await saveRun(cur)
        return NextResponse.json({ ok: true, run: cur })
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 })
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
