import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { runAutoScan } from "@/lib/opportunity-autoscan"
import { revalidateTag } from "next/cache"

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
const SCAN_MS = 200_000 // leaves ~100 s of the 300 for saving, the next-round call and (last round) the rebuild

export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization")
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const round = Math.max(1, Math.min(MAX_ROUNDS, Number(req.nextUrl.searchParams.get("round")) || 1))
  const db = getServiceClient()
  // Progress for the "Scan all competitors now" button. run_started = when round 1 began (kept by later rounds), so
  // the button can count every store read since then.
  const prev = round > 1 ? ((await db.from("sync_status").select("result").eq("key", "competitor-scan-daily").maybeSingle()).data?.result as { run_started?: string; remaining?: number } | null) : null
  const run_started = prev?.run_started || new Date().toISOString()
  await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: true, result: { round, running: true, run_started, started: new Date().toISOString(), remaining: prev?.remaining ?? null } }, { onConflict: "key" })
  try {
    // Scan only (no rebuild) first; rebuild in the round that finishes the queue or the last allowed round
    const result = await runAutoScan(db, { budgetMs: SCAN_MS, recompute: false })
    const last = result.remaining === 0 || round >= MAX_ROUNDS
    let recompute = null
    if (last) {
      recompute = (await runAutoScan(db, { budgetMs: 0, recompute: true })).recompute
      revalidateTag("opportunity-patterns") // refresh the cached patterns panel
      revalidateTag("competitor-finder") // Find Competitors builds (cached 24 h): rebuilt from today's scan
    } else {
      // Next round as its own run. Only the start is awaited (a few seconds); it keeps running on its own.
      const next = new URL(req.url)
      next.searchParams.set("round", String(round + 1))
      await fetch(next.toString(), { headers: { authorization: auth }, cache: "no-store", signal: AbortSignal.timeout(4000) }).catch(() => null)
    }
    await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: true, result: { round, running: !last, run_started, finished_at: last ? new Date().toISOString() : null, scanned: result.scanned, failed: result.failed.length, remaining: result.remaining, finished: last } }, { onConflict: "key" })
    return NextResponse.json({ ok: true, round, ...result, recompute, next_round: last ? null : round + 1 })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    await db.from("sync_status").upsert({ key: "competitor-scan-daily", ran_at: new Date().toISOString(), ok: false, result: { round, run_started, error: msg } }, { onConflict: "key" })
    return NextResponse.json({ error: msg, round }, { status: 500 })
  }
}
