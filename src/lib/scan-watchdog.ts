// Resumes the full competitor scan when a round was cut off before it started the next one.
// Dashboard check, 16 Dec 2026: round 4 hit the server's time limit while the database was slow, so round 5 and the
// rebuild never started; 301 stores stayed unread and no new product ideas reached To review. Called by the hourly
// refresh and by the Product Ideas progress check, so a stalled scan carries on by itself.
// It also rebuilds the ideas once when the rule for what becomes an idea changed (IDEA_RULE): after an update the list
// kept showing what the old rule had picked until the next morning (owner, 22 Dec 2026: "is the product ideas clear now??").
import type { SupabaseClient } from "@supabase/supabase-js"
import { IDEA_RULE } from "@/lib/competitor-rules"

const STALE_MS = 8 * 60_000 // a round takes ~4-5 minutes; no word for 8 minutes = it stopped
const MAX_RESUMES = 4 // per stall (8 minutes apart), so a scan that keeps failing doesn't loop forever
const MAX_ROUNDS = 15
const RULE_DAYS = 3 // the bestseller places of the last scan still count (RANK_DAYS in opportunity-db.ts is 4)

type ScanState = { round?: number; running?: boolean; rebuilding?: boolean; run_started?: string; remaining?: number | null; finished?: boolean; finished_at?: string | null; rule?: string }

export async function resumeStalledScan(db: SupabaseClient, origin: string): Promise<string | null> {
  if (!process.env.CRON_SECRET) return null
  // Pause switch (sync_status "competitor-scan-pause" with result.paused = true): no automatic restarts while the
  // database is overloaded (owner, 16 Dec 2026: "everything every page loads superslow")
  const { data: pause } = await db.from("sync_status").select("result").eq("key", "competitor-scan-pause").maybeSingle()
  if ((pause?.result as { paused?: boolean } | null)?.paused) return null
  const { data } = await db.from("sync_status").select("result,ran_at").eq("key", "competitor-scan-daily").maybeSingle()
  const r = (data?.result || {}) as ScanState
  if (!data?.ran_at || !r.run_started) return null
  // A rebuild writes its rule when it starts, so one that fails isn't started again and again for this
  const oldRule = !!r.finished && r.rule !== IDEA_RULE && !!r.finished_at && Date.now() - Date.parse(r.finished_at) < RULE_DAYS * 86400_000
  if (r.finished && !oldRule) return null
  if (!oldRule && Date.now() - Date.parse(data.ran_at) < STALE_MS) return null // still running
  if (!oldRule && Date.now() - Date.parse(r.run_started) > 20 * 3600_000) return null // an old run: the next daily scan starts fresh
  const { data: wd } = await db.from("sync_status").select("result,ran_at").eq("key", "competitor-scan-watchdog").maybeSingle()
  const w = (wd?.result || {}) as { run_started?: string; stalled_at?: string; resumes?: number; last_at?: string }
  // Count retries per stall: once the scan writes new progress (ran_at changes) the count starts again. And wait
  // 8 minutes between retries: the page checks every 5 s, which used up all retries in 30 s (16 Dec 2026).
  const sameStall = w.run_started === r.run_started && w.stalled_at === data.ran_at
  const resumes = sameStall ? w.resumes || 0 : 0
  if (resumes >= MAX_RESUMES) return null
  if (sameStall && w.last_at && Date.now() - Date.parse(w.last_at) < STALE_MS) return null
  // Claim this restart: only the check that moves the watchdog row on from the value it read starts a run. Two open
  // Product Ideas pages checking in the same second each started a rebuild (16 Dec 2026).
  const now = new Date().toISOString()
  const result = { run_started: r.run_started, stalled_at: data.ran_at, resumes: resumes + 1, last_at: now }
  if (wd?.ran_at) {
    const { data: won } = await db.from("sync_status").update({ ran_at: now, ok: true, result }).eq("key", "competitor-scan-watchdog").eq("ran_at", wd.ran_at).select("key")
    if (!won?.length) return null
  } else {
    const { error } = await db.from("sync_status").insert({ key: "competitor-scan-watchdog", ran_at: now, ok: true, result })
    if (error) return null
  }
  const round = r.round || 1
  const rebuild = oldRule || r.rebuilding || r.remaining === 0 || round >= MAX_ROUNDS
  const url = `${origin}/api/cron/opportunities?${rebuild ? "rebuild=1" : `round=${round + 1}`}`
  await fetch(url, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, cache: "no-store", signal: AbortSignal.timeout(4000) }).catch(() => null)
  return rebuild ? "rebuild" : `round ${round + 1}`
}
