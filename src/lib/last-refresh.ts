// Which data refresh the "Data refresh failed / stale" to-do and the Advisor card judge by (audit, 20 Dec 2026).
// The newest refresh_log row is often a run that is still going (status "running", no completed_at): refresh-now starts
// one every 10 minutes while the dashboard is open, for 20-60 s each. The to-do then said "Data refresh stale (3h+),
// no completed run found" and Home made it the next best action. A running row is skipped while it can still be
// running; one older than RUNNING_MAX_MS never finished (Vercel stopped it, max run 60 s) and counts as failed.
export type RefreshLogRow = { status: string; error: string | null; started_at?: string | null; completed_at: string | null }

export const RUNNING_MAX_MS = 5 * 60_000

// rows: newest first
export function lastRefreshRun<T extends RefreshLogRow>(rows: T[], now = Date.now()): T | null {
  for (const r of rows) {
    if (r.status !== "running") return r
    const started = r.started_at ? Date.parse(r.started_at) : NaN
    if (Number.isFinite(started) && now - started > RUNNING_MAX_MS) {
      return { ...r, status: "error", error: r.error || "The run didn't finish: Vercel stopped it (too slow or crashed)", completed_at: r.completed_at || r.started_at || null }
    }
  }
  return null
}
