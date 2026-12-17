// Automation health (owner, 17 Dec 2026: "Yes, start 3 to 6"). Every scheduled job (vercel.json crons) records when
// it last ran and whether that run worked, in sync_status (key "cron:<job>"). A job that failed, didn't finish
// (Vercel stopped it) or hasn't run when it should have shows in the sidebar and as a to-do. Before, only the
// competitor scan kept a "last run"; a failed GMC run or Price Ladder step showed nowhere.
import type { NextRequest } from "next/server"
import { getServiceClient } from "@/lib/supabase"

// maxGapH: longest normal time between two finished runs (+ margin), so overnight pauses don't count as late
export const CRON_JOBS: { key: string; label: string; when: string; href: string; maxGapH: number; todo: boolean }[] = [
  { key: "refresh", label: "Data refresh", when: "every hour", href: "/", maxGapH: 2.5, todo: false }, // own to-do (refresh_log)
  { key: "warm", label: "Pre-load slow pages", when: "every hour", href: "/product-actions", maxGapH: 2.5, todo: true },
  { key: "gmc-sync", label: "GMC approvals", when: "every hour", href: "/gmc-health", maxGapH: 2.5, todo: true },
  { key: "gmc", label: "GMC run + approved feed changes", when: "07:40", href: "/gmc-health", maxGapH: 26, todo: true },
  { key: "opportunities", label: "Competitor scan + Product Ideas", when: "06:30", href: "/opportunities", maxGapH: 26, todo: true },
  { key: "drafting-products", label: "Drafting list", when: "07:15", href: "/drafting-system", maxGapH: 26, todo: true },
  { key: "price-advance", label: "Price Ladder steps", when: "07:45", href: "/price-ladder", maxGapH: 26, todo: true },
  { key: "refund-check", label: "Refund check", when: "08:00", href: "/refunds", maxGapH: 26, todo: true },
  { key: "qc-check", label: "QC check", when: "every 2 h, 08:30-20:30", href: "/quality-checks", maxGapH: 14, todo: true },
  { key: "coach-report", label: "Coach report", when: "09:00-09:54", href: "/coach-report", maxGapH: 26, todo: true },
  { key: "price-deductions", label: "Supplier cases + USAdrop quote sheet", when: "every 2 h, 09:45-19:45", href: "/supplier-cases", maxGapH: 16, todo: true },
  { key: "competitor-visits", label: "Competitor visits", when: "every 15 min, 05:00-10:45", href: "/competitors", maxGapH: 21, todo: true },
]

const KEY = (job: string) => `cron:${job}`
const STUCK_MS = 15 * 60_000 // started this long ago without finishing = Vercel stopped it (max run is 5 min)

type Saved = { started_at?: string; ms?: number; error?: string | null; last_ok_at?: string; last_error_at?: string }
type Row = { key: string; ran_at: string | null; ok: boolean | null; result: Saved | null }

async function read(job: string): Promise<Row | null> {
  const { data } = await getServiceClient().from("sync_status").select("key,ran_at,ok,result").eq("key", KEY(job)).maybeSingle()
  return (data as Row | null) || null
}

async function save(job: string, row: { ran_at: string | null; ok: boolean | null; result: Saved }) {
  await getServiceClient().from("sync_status").upsert({ key: KEY(job), ...row }, { onConflict: "key" })
}

// Only runs started by Vercel's scheduler are recorded (the same routes are sometimes opened by hand)
function fromScheduler(req: NextRequest | Request): boolean {
  const h = req.headers
  if ((h.get("user-agent") || "").toLowerCase().includes("vercel-cron")) return true
  return !!process.env.CRON_SECRET && h.get("authorization") === `Bearer ${process.env.CRON_SECRET}`
}

// export const GET = cronLogged("job", run): records the start, then the end (OK, or the error) of each scheduled run
export function cronLogged<R extends NextRequest>(job: string | ((req: R) => string), handler: (req: R) => Promise<Response>) {
  return async (req: R): Promise<Response> => {
    if (!fromScheduler(req)) return handler(req)
    const name = typeof job === "function" ? job(req) : job
    const t = Date.now()
    const prev = await read(name).catch(() => null)
    await save(name, { ran_at: prev?.ran_at ?? null, ok: prev?.ok ?? null, result: { ...(prev?.result || {}), started_at: new Date(t).toISOString() } }).catch(() => {})
    const finish = async (error: string | null) => {
      const now = new Date().toISOString()
      const before = await read(name).catch(() => null)
      const r = { ...(before?.result || {}), started_at: new Date(t).toISOString(), ms: Date.now() - t, error }
      if (error) r.last_error_at = now
      else r.last_ok_at = now
      await save(name, { ran_at: now, ok: !error, result: r }).catch(() => {})
    }
    try {
      const res = await handler(req)
      // 401 = not the scheduler's secret: nothing ran
      if (res.status === 401) return res
      let error: string | null = res.status >= 400 ? `HTTP ${res.status}` : null
      if ((res.headers.get("content-type") || "").includes("application/json")) {
        const j = (await res.clone().json().catch(() => null)) as { error?: unknown; ok?: unknown } | null
        if (j && typeof j.error === "string" && j.error) error = j.error.slice(0, 300)
        else if (j && j.ok === false && !error) error = "the run said it did not work (ok: false)"
      }
      await finish(error)
      return res
    } catch (e) {
      await finish((e instanceof Error ? e.message : String(e)).slice(0, 300))
      throw e
    }
  }
}

export type CronState = {
  key: string
  label: string
  when: string
  href: string
  todo: boolean
  state: "ok" | "failed" | "late" | "running" | "never"
  ran_at: string | null // last finished run
  started_at: string | null
  error: string | null
  last_ok_at: string | null
  seconds: number | null
}

export async function cronHealth(): Promise<CronState[]> {
  const { data } = await getServiceClient().from("sync_status").select("key,ran_at,ok,result").like("key", "cron:%")
  const rows = new Map(((data || []) as Row[]).map((r) => [r.key, r]))
  const now = Date.now()
  return CRON_JOBS.map((j) => {
    const r = rows.get(KEY(j.key))
    const res = r?.result || {}
    const base = { key: j.key, label: j.label, when: j.when, href: j.href, todo: j.todo, ran_at: r?.ran_at ?? null, started_at: res.started_at ?? null, error: res.error ?? null, last_ok_at: res.last_ok_at ?? null, seconds: res.ms != null ? Math.round(res.ms / 1000) : null }
    if (!r) return { ...base, state: "never" as const }
    const started = res.started_at ? Date.parse(res.started_at) : 0
    const finished = r.ran_at ? Date.parse(r.ran_at) : 0
    if (started > finished) {
      if (now - started < STUCK_MS) return { ...base, state: "running" as const }
      return { ...base, state: "failed" as const, error: "didn't finish: Vercel stopped it (too slow or crashed)" }
    }
    if (r.ok === false) return { ...base, state: "failed" as const }
    if (finished && now - finished > j.maxGapH * 3_600_000) return { ...base, state: "late" as const }
    return { ...base, state: "ok" as const }
  })
}
