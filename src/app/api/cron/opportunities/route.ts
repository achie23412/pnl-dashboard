import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { runAutoScan } from "@/lib/opportunity-autoscan"
import { revalidateTag } from "next/cache"
import { cronLogged } from "@/lib/cron-health"
import { IDEA_RULE } from "@/lib/competitor-rules"
import { TooFewRead } from "@/lib/opportunity-db"

export const maxDuration = 300
export const dynamic = "force-dynamic"

// Daily at 06:30 Amsterdam (vercel.json): scan the competitors, refresh our own catalogues and rebuild the
// opportunities so season timing stays current.
// Owner, 16 Dec 2026: "make competitors scanned daily also automatic". One 60-second run read only ~170 of the
// ~6,000 tracked stores a day (each store came round once a month) and the rebuild ran out of time, so the page
// kept saying "Last scan 2026-12-11". Now each run scans for ~4 minutes (oldest-scanned first) and, while stores
// that weren't read in the last 24 h are left, starts the next round itself (?round=2, 3 … max 15). The last round
// rebuilds the opportunities and the "Last scan" summary.
const MAX_ROUNDS = 15
// A rebuild that keeps failing stops after this many tries and the page says why. Before, it was started again every 8
// minutes and the page kept saying "Scanning, 0 still to read" (owner's picture, 22 Dec 2026)
const MAX_REBUILDS = 3
const SCAN_MS = 150_000 // leaves ~150 s of the 300 for saving and the next-round call; 200 s ran out of time when the database was slow (round 4, 16 Dec 2026)

async function run(req: NextRequest) {
  const auth = req.headers.get("authorization")
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const round = Math.max(1, Math.min(MAX_ROUNDS, Number(req.nextUrl.searchParams.get("round")) || 1))
  const db = getServiceClient()
  // ?rebuild=1: the step after the last scan round, in its own run so it gets the full 300 s. Rebuilding the ideas reads
  // every competitor product (~75k); squeezed into the ~100 s left after a scan round it could be cut off (16 Dec 2026).
  if (req.nextUrl.searchParams.get("rebuild")) {
    const prevR = ((await db.from("sync_status").select("result").eq("key", "competitor-scan-daily").maybeSingle()).data?.result || {}) as Record<string, unknown>
    // finished: false while it runs, also when only the rule changed after a finished scan (lib/scan-watchdog.ts)
    const tries = (Number(prevR.tries) || 0) + 1 // counted at the start, so a try Vercel stopped counts too
    const stopped = { running: false, rebuilding: false, rule: IDEA_RULE, finished: true, finished_at: new Date().toISOString() }
    if (tries > MAX_REBUILDS && !prevR.finished) {
      const error = String(prevR.last_error || `Building the product ideas took too long, ${MAX_REBUILDS} times`)
      await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: false, result: { ...prevR, ...stopped, error } }, { onConflict: "key" })
      return NextResponse.json({ error }, { status: 500 })
    }
    const busy = { error: null, running: true, rebuilding: true, finished: false, rule: IDEA_RULE, tries: prevR.finished ? 1 : tries }
    await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: true, result: { ...prevR, ...busy } }, { onConflict: "key" })
    try {
      const onPhase = async (phase: string) => {
        await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: true, result: { ...prevR, ...busy, phase } }, { onConflict: "key" })
      }
      const recompute = (await runAutoScan(db, { budgetMs: 0, recompute: true, onPhase })).recompute
      revalidateTag("opportunity-patterns")
      revalidateTag("competitor-finder")
      // Build the 4 markets' keyword lists now, each in its own run, so To-dos and Product Ideas find them ready.
      // Built on a page load instead, they read every competitor product on each visit and never finished (16 Dec 2026).
      for (const mk of ["US", "UK", "IE", "AU"]) {
        await fetch(`${req.nextUrl.origin}/api/competitor-finder?market=${mk}&view=domains`, { headers: { authorization: auth || "" }, cache: "no-store", signal: AbortSignal.timeout(3000) }).catch(() => null)
      }
      await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: true, result: { ...prevR, error: null, running: false, rebuilding: false, rule: IDEA_RULE, finished: true, finished_at: new Date().toISOString(), tries: 0, last_error: null, recompute } }, { onConflict: "key" })
      return NextResponse.json({ ok: true, rebuild: true, recompute })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      // Too few bestsellers read: read those stores now, once per scan, instead of trying the same rebuild again
      if (e instanceof TooFewRead && (!prevR.reread || prevR.finished)) {
        const n = Math.min(MAX_ROUNDS, (Number(prevR.round) || 1) + 1)
        await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: true, result: { ...prevR, error: null, running: true, rebuilding: false, finished: false, rule: IDEA_RULE, tries: 0, reread: true, remaining: null, queue_total: null } }, { onConflict: "key" })
        await fetch(`${req.nextUrl.origin}/api/cron/opportunities?round=${n}`, { headers: { authorization: auth }, cache: "no-store", signal: AbortSignal.timeout(4000) }).catch(() => null)
        return NextResponse.json({ ok: true, rebuild: false, reread: msg, next: n })
      }
      const error = `Building the product ideas failed: ${msg}`
      const end = e instanceof TooFewRead || busy.tries >= MAX_REBUILDS
      await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: false, result: { ...prevR, ...busy, running: false, rebuilding: false, error, last_error: error, ...(end ? stopped : {}) } }, { onConflict: "key" })
      return NextResponse.json({ error: msg }, { status: 500 })
    }
  }
  // Progress for the "Scan all competitors now" button. run_started = when round 1 began (kept by later rounds), so
  // the button can count every store read since then.
  const prev = round > 1 ? ((await db.from("sync_status").select("result").eq("key", "competitor-scan-daily").maybeSingle()).data?.result as { run_started?: string; remaining?: number; queue_total?: number | null; reread?: boolean } | null) : null
  const run_started = prev?.run_started || new Date().toISOString()
  const again = prev?.reread ? { reread: true } : {} // the stores are read a second time only once per scan
  await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: true, result: { ...again, round, running: true, run_started, started: new Date().toISOString(), remaining: prev?.remaining ?? null, queue_total: prev?.queue_total ?? null } }, { onConflict: "key" })
  try {
    // Scan only (no rebuild) first; rebuild in the round that finishes the queue or the last allowed round
    const result = await runAutoScan(db, { budgetMs: SCAN_MS, recompute: false, ownMs: 30_000 })
    const last = result.remaining === 0 || round >= MAX_ROUNDS
    // Every store this scan has to read = read since it began + still left; set once, after the first batch, so the
    // progress bar has a fixed end (it jumped between 301 and 4,203 when it was worked out on each poll)
    let queue_total = prev?.queue_total ?? null
    if (queue_total == null) {
      const { count } = await db.from("competitor_scan_state").select("domain", { count: "exact", head: true }).gte("last_scanned", run_started)
      if (count != null) queue_total = count + result.remaining
    }
    // Save this round's state first, then start the next run (another scan round, or the rebuild after the last one).
    // Only the start is awaited (a few seconds); it keeps running on its own.
    await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: true, result: { ...again, round, running: true, rebuilding: last, run_started, queue_total, finished_at: null, scanned: result.scanned, failed: result.failed.length, remaining: result.remaining, finished: false } }, { onConflict: "key" })
    const next = new URL(req.url)
    if (last) next.searchParams.set("rebuild", "1")
    else next.searchParams.set("round", String(round + 1))
    await fetch(next.toString(), { headers: { authorization: auth }, cache: "no-store", signal: AbortSignal.timeout(4000) }).catch(() => null)
    return NextResponse.json({ ok: true, round, ...result, next: last ? "rebuild" : round + 1 })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: false, result: { ...again, round, run_started, queue_total: prev?.queue_total ?? null, error: msg } }, { onConflict: "key" })
    return NextResponse.json({ error: msg, round }, { status: 500 })
  }
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("opportunities", run)
