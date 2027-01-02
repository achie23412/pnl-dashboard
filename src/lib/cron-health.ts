// Automation health (owner, 17 Dec 2026: "Yes, start 3 to 6"). Every scheduled job (vercel.json crons) records when
// it last ran and whether that run worked, in sync_status (key "cron:<job>"). A job that failed, didn't finish
// (Vercel stopped it) or hasn't run when it should have shows in the sidebar and as a to-do. Before, only the
// competitor scan kept a "last run"; a failed GMC run or Price Ladder step showed nowhere.
import type { NextRequest } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { stepError } from "@/lib/cron-step-error"

// maxGapH: longest normal time between two finished runs (+ margin), so overnight pauses don't count as late.
// mac: a scheduled task in the Claude app on the owner's Mac (not Vercel); it reports its own result (POST /api/automations).
// fix / lateFix: the to-do's "what to do" for that job, when the general text doesn't fit.
export const CRON_JOBS: { key: string; label: string; when: string; href: string; maxGapH: number; todo: boolean; mac?: boolean; fix?: string; lateFix?: string }[] = [
  { key: "refresh", label: "Data refresh", when: "every hour", href: "/", maxGapH: 2.5, todo: false }, // own to-do (refresh_log)
  { key: "warm", label: "Pre-load slow pages", when: "every hour", href: "/product-actions", maxGapH: 2.5, todo: true },
  { key: "gmc-sync", label: "GMC approvals", when: "every hour", href: "/gmc-health", maxGapH: 2.5, todo: true },
  {
    key: "gmc", label: "GMC run + approved feed changes", when: "07:55", href: "/gmc-health", maxGapH: 26, todo: true,
    fix: "Feed changes that failed: open GMC Health, tab Change log, for the reason of each one. A failed change isn't tried again by itself, so approve it again once the reason is solved. Any other error: ask Claude to look at it.",
  },
  { key: "opportunities", label: "Competitor scan + Product Ideas", when: "06:30", href: "/opportunities", maxGapH: 26, todo: true },
  { key: "drafting-products", label: "Drafting list", when: "07:15", href: "/drafting-system", maxGapH: 26, todo: true },
  // The owner's own drafts against what he kept (owner, 1 Jan 2027: "keep learning"); runs inside the Drafting list's run
  { key: "draft-pattern", label: "Learning how you draft", when: "07:15, with the Drafting list", href: "/product-actions", maxGapH: 26, todo: true },
  { key: "price-advance", label: "Price Ladder steps", when: "07:45", href: "/price-ladder", maxGapH: 26, todo: true },
  { key: "refund-check", label: "Refund check", when: "08:00", href: "/refunds", maxGapH: 26, todo: true },
  { key: "qc-check", label: "QC check", when: "every 2 h, 08:30-20:30", href: "/quality-checks", maxGapH: 14, todo: true },
  { key: "coach-report", label: "Coach report", when: "09:00-09:54", href: "/coach-report", maxGapH: 26, todo: true },
  // Yesterday against the same weekday of the 4 weeks before (lib/unusual-check.ts), with the coach report's last runs
  { key: "unusual", label: "Unusual yesterday (To-do)", when: "09:42", href: "/todos", maxGapH: 26, todo: true },
  { key: "price-deductions", label: "Supplier cases + USAdrop quote sheet", when: "every 2 h, 09:45-19:45", href: "/supplier-cases", maxGapH: 16, todo: true },
  // The 15-minute supplier case run (Supabase scheduler job pnl-slack-cases → /api/cases/run): the supplier's answers,
  // the one reminder, Slack edits and new case messages. A stopped or failing run showed nowhere (audit, 20 Dec 2026).
  {
    key: "cases-quick", label: "Supplier cases in Slack (answers, reminders, new posts)", when: "every 15 minutes", href: "/supplier-cases", maxGapH: 1, todo: true,
    lateFix: "Supabase's scheduler (job pnl-slack-cases) stopped calling the case run. In Supabase open the SQL editor and run supabase/slack-cases.sql again (safe to run again). Until then the suppliers' answers, reminders and new case messages wait.",
  },
  { key: "competitor-visits", label: "Competitor visits", when: "every 15 min, 05:00-10:45", href: "/competitors", maxGapH: 21, todo: true },
  // Which competitors run Google ads (owner, 1 Jan 2027: "confirm all competitors are google advertisers"); same cron
  { key: "competitor-google-ads", label: "Google ads check (Competitors)", when: "every 15 min, 11:00-04:45", href: "/competitors", maxGapH: 9, todo: true },
  // Approved listings get their Shopify draft (owner, 17 Dec 2026: "do all of it")
  { key: "listing-drafts", label: "Shopify drafts, their quote price and collections", when: "every hour at :35", href: "/product-launch", maxGapH: 2.5, todo: true },
  // Every live product's sizes against the product it was copied from (owner, 19 Dec 2026: "make it so this never goes wrong again")
  { key: "size-check", label: "Size check (right shoe numbers)", when: "every hour at :25", href: "/product-actions", maxGapH: 2.5, todo: true },
  // Full process from Product Launch (owner, 17 Dec 2026): a run whose round was cut off carries on (idle runs return at once)
  { key: "pipeline", label: "Full process (Product Launch) watchdog", when: "every 10 minutes", href: "/product-launch", maxGapH: 1, todo: true },
  // What a product without a USAdrop quote will probably cost: looked up on 1688 (owner, 26 Dec 2026)
  { key: "launch-costs", label: "Estimated COGS on Product Launch (1688)", when: "every 10 minutes", href: "/product-launch", maxGapH: 1, todo: true },
  // Every ShipGoods bill against the parcel, their price list and the P&L (owner, 30 Dec 2026: "so its standard and shown automatic")
  { key: "shipgoods-check", label: "ShipGoods check (COGS Invoices)", when: "every hour at :50", href: "/cogs-invoices", maxGapH: 2.5, todo: true },
  // The Claude API key, checked by the hourly warm-up (lib/claude-key.ts). Anthropic mailed on 18 Dec 2026 that the key
  // "pnl-dashboard" expires on 25 Dec 2026; a dead key only showed as errors inside the tools that use it.
  {
    key: "claude-key", label: "Claude API key (listings, size charts, disputes, text fixes)", when: "checked every hour", href: "/product-launch", maxGapH: 3, todo: true,
    fix: "Make a new key at console.anthropic.com (Settings, API keys; no expiry date if it offers one). In Vercel open the pnl-dashboard project, Settings, Environment Variables, edit ANTHROPIC_API_KEY, paste the new key, save, and redeploy. Until then new listings, size charts, dispute letters and text fixes don't work.",
    lateFix: "The hourly warm-up didn't check the key (it checks every hour with the data warm-up). Nothing to do unless this stays.",
  },
  // The live Google spend sync (/api/live-sync, every 10 min) on the Google Ads API: Google's daily limit on reads ran out
  // on 18 Dec 2026 and nothing showed it ("Automations OK" while Google numbers failed on three pages)
  {
    key: "google-ads-api", label: "Google Ads live spend (Google Ads API)", when: "every 15 minutes", href: "/daily-report", maxGapH: 12, todo: false,
    fix: "Google's daily limit on API reads is used up or the Google Ads connection failed (the error says which). A used-up limit comes back by itself at the time the error gives; Google spend comes in through Windsor until then. If the connection failed, reconnect Google Ads on Store Settings.",
    lateFix: "The live Google spend sync hasn't run for 12 hours (it runs while the dashboard is open and on Supabase's schedule). Nothing to do unless this stays.",
  },
  // (The Mac task "USAdrop paid orders to COGS" was removed on 18 Dec 2026, owner: "REMOVE THIS AUTOMATION IT DOESNT
  // WORK". USAdrop logged it out; COGS for USAdrop orders comes from the daily invoice upload and the quotes.)
]

const KEY = (job: string) => `cron:${job}`
// Started this long ago without finishing = Vercel stopped it: no job runs longer than 5 min (maxDuration 300). Was 15 min;
// pipeline, refresh, gmc-sync and competitor-visits start again within 15 min, so a stopped run never showed (audit, 20 Dec 2026)
const STUCK_MS = 6 * 60_000
const DIDNT_FINISH = "didn't finish: Vercel stopped it (too slow or crashed)"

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

// export const GET = cronLogged("job", run): records the start, then the end (OK, or the error) of each scheduled run.
// opts.scheduler: another caller that counts as the scheduler (the Supabase scheduler's own key, /api/cases/run)
export function cronLogged<R extends NextRequest>(job: string | ((req: R) => string), handler: (req: R) => Promise<Response>, opts: { scheduler?: (req: R) => Promise<boolean> } = {}) {
  return async (req: R): Promise<Response> => {
    if (!fromScheduler(req) && !(opts.scheduler && (await opts.scheduler(req).catch(() => false)))) return handler(req)
    const name = typeof job === "function" ? job(req) : job
    const t = Date.now()
    let prev = await read(name).catch(() => null)
    // The run before this one started and never finished (Vercel stopped it): save it as a failed run before this start
    // overwrites its start, else a job that runs again soon (pipeline every 10 min) never shows it (audit, 20 Dec 2026)
    const prevStart = prev?.result?.started_at ? Date.parse(prev.result.started_at) : 0
    const prevEnd = prev?.ran_at ? Date.parse(prev.ran_at) : 0
    if (prev && prevStart > prevEnd && t - prevStart > STUCK_MS) {
      prev = { ...prev, ran_at: prev.result!.started_at!, ok: false, result: { ...prev.result, ms: undefined, error: DIDNT_FINISH, last_error_at: new Date(t).toISOString() } }
    }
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
        // A step that failed one level down (lib/cron-step-error.ts); steps with their own line here are left to it
        else if (j && !error) error = stepError(j, CRON_JOBS.map((c) => c.key))?.slice(0, 300) || null
      }
      await finish(error)
      return res
    } catch (e) {
      await finish((e instanceof Error ? e.message : String(e)).slice(0, 300))
      throw e
    }
  }
}

// A Mac scheduled task's own report of one run (POST /api/automations): same record as a Vercel run
export async function recordRun(job: string, ok: boolean, error: string | null, note?: string | null) {
  const now = new Date().toISOString()
  const before = await read(job).catch(() => null)
  const r: Saved & { note?: string | null } = { ...(before?.result || {}), started_at: now, ms: 0, error: ok ? null : error || "failed" }
  if (ok) r.last_ok_at = now
  else r.last_error_at = now
  if (note !== undefined) r.note = note
  await save(job, { ran_at: now, ok, result: r })
}

export type CronState = {
  key: string
  mac?: boolean
  fix?: string
  lateFix?: string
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
    const base = { key: j.key, mac: j.mac, fix: j.fix, lateFix: j.lateFix, label: j.label, when: j.when, href: j.href, todo: j.todo, ran_at: r?.ran_at ?? null, started_at: res.started_at ?? null, error: res.error ?? null, last_ok_at: res.last_ok_at ?? null, seconds: res.ms != null ? Math.round(res.ms / 1000) : null }
    if (!r) return { ...base, state: "never" as const }
    const started = res.started_at ? Date.parse(res.started_at) : 0
    const finished = r.ran_at ? Date.parse(r.ran_at) : 0
    if (started > finished) {
      // A job that starts again every 15 minutes always looks "running" when every run is stopped: once no run has
      // finished for longer than its normal gap, that shows (audit, 20 Dec 2026)
      const noneFinished = finished > 0 && now - finished > j.maxGapH * 3_600_000
      if (now - started < STUCK_MS && !noneFinished) return { ...base, state: "running" as const }
      return { ...base, state: "failed" as const, error: noneFinished && now - started < STUCK_MS ? `no run finished in the last ${j.maxGapH} h (runs start but are stopped before the end, or one is still running)` : DIDNT_FINISH }
    }
    if (r.ok === false) return { ...base, state: "failed" as const }
    if (finished && now - finished > j.maxGapH * 3_600_000) return { ...base, state: "late" as const }
    return { ...base, state: "ok" as const }
  })
}
