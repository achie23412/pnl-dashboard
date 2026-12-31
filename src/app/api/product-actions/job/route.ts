// Approve and apply as a background job (owner, 11 Dec 2026: "make this able to run in the background, and able to
// select more stores at the same time"). The page hands the ticked fixes to the server and can then be refreshed or
// closed: the server works through them, a few at a time, and saves progress after every item in sync_status
// ("apply-run:<store>", the same record every open page and the feed bar read). One job per store; stores run side
// by side. A worker runs up to ~4 minutes, then starts the next worker for the rest (Vercel's 5-minute limit).
//   POST { store, items }   owner: start a job        POST { store, stop: true }  owner: stop after the current item
//   PUT  ?store=            worker (CRON_SECRET bearer only)
import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { applyOne, type ApplyItem } from "@/lib/apply-items"
import { runQueue } from "@/lib/apply-queue"
import { excluder } from "@/lib/exclude-apply"

export const maxDuration = 300
export const dynamic = "force-dynamic"

type Job = {
  store: string; total: number; ok: number; failed: number; busy: string[]; queued: string[]
  results: Record<string, { ok: boolean; msg: string }>; finished: boolean; updated_at: string
  items: ApplyItem[]; server: true; stop?: boolean; started_at: string; tries?: Record<string, number>
}
const key = (store: string) => `apply-run:${store}`
const BUDGET_MS = 230_000 // leave room inside the 300 s limit
const SLOW_MS = 200_000 // a duplicate (2-3 minutes) only starts with this much time left

// Both throw when the database doesn't answer: "no job" would start a second one next to it, and an unsaved step runs
// twice (audit, 22 Dec 2026)
async function load(store: string): Promise<Job | null> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", key(store)).maybeSingle()
  if (error) throw new Error(`job not read: ${error.message}`)
  return (data?.result as Job) || null
}
async function save(j: Job) {
  j.updated_at = new Date().toISOString()
  const { error } = await getServiceClient().from("sync_status").upsert({ key: key(j.store), ran_at: j.updated_at, ok: !j.failed, result: j }, { onConflict: "key" })
  if (error) throw new Error(`job not saved: ${error.message}`)
}
// Start a worker without waiting for it (the call is received, then we let go)
function kick(origin: string, store: string) {
  const secret = process.env.CRON_SECRET
  if (!secret) return Promise.resolve()
  return fetch(`${origin}/api/product-actions/job?store=${encodeURIComponent(store)}`, {
    method: "PUT", headers: { authorization: `Bearer ${secret}` }, cache: "no-store", signal: AbortSignal.timeout(2500),
  }).then(() => undefined, () => undefined)
}

export async function POST(req: NextRequest) {
  try { return await start(req) }
  catch (e) { return NextResponse.json({ error: `Could not start or stop, nothing new was applied (${e instanceof Error ? e.message : String(e)}). Try again.` }, { status: 500 }) }
}
async function start(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "CRON_SECRET is not set in Vercel, so background jobs can't start" }, { status: 500 })
  const b = await req.json().catch(() => null) as { store?: string; items?: ApplyItem[]; stop?: boolean } | null
  if (!b?.store) return NextResponse.json({ error: "store needed" }, { status: 400 })
  const cur = await load(b.store)
  const alive = cur && !cur.finished && Date.now() - new Date(cur.updated_at).getTime() < 4 * 60_000
  if (b.stop) {
    if (cur && !cur.finished) { cur.stop = true; cur.queued = []; if (!cur.busy.length) cur.finished = true; await save(cur) }
    return NextResponse.json({ ok: true })
  }
  if (alive) return NextResponse.json({ error: `${b.store} is already applying (${cur!.ok + cur!.failed} of ${cur!.total}). Wait until it's done.` }, { status: 409 })
  const items = (b.items || []).filter((x) => x && x.id && x.store === b.store).slice(0, 200)
  if (!items.length) return NextResponse.json({ error: "Nothing selected" }, { status: 400 })
  // Slow duplicates last, so the quick fixes are done first
  items.sort((x, y) => (x.kind === "duplicate" ? 1 : 0) - (y.kind === "duplicate" ? 1 : 0))
  const now = new Date().toISOString()
  const job: Job = { store: b.store, total: items.length, ok: 0, failed: 0, busy: [], queued: items.map((x) => x.id), results: {}, finished: false, updated_at: now, items, server: true, started_at: now }
  await save(job)
  await kick(req.nextUrl.origin, b.store)
  return NextResponse.json({ ok: true, total: items.length })
}

export async function PUT(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Not allowed" }, { status: 401 })
  const store = req.nextUrl.searchParams.get("store") || ""
  const t0 = Date.now()
  const ctx = { origin: req.nextUrl.origin, auth: { authorization: `Bearer ${secret}` } }
  // Exclusions in Google Ads: all that this job still has to do, in one request
  const exclude = excluder()
  let now: Job | null = null
  const open = () => (now?.items || []).filter((x) => now!.queued.includes(x.id))
  const { job, error } = await runQueue<ApplyItem, Job>({
    load: async () => (now = await load(store)), save,
    apply: (it) => (it.kind === "exclude" ? exclude(it, open()) : applyOne(ctx, it)),
    room: (it) => { const left = BUDGET_MS - (Date.now() - t0); return left > 0 && !(it.kind === "duplicate" && left < SLOW_MS) },
    // Fresh store data on the next load, so an applied fix doesn't show up again as "To apply"
    done: () => revalidateTag("listings"),
    pause: () => new Promise((r) => setTimeout(r, 1500)),
  }).catch((e: unknown) => ({ job: null, error: e instanceof Error ? e.message : String(e) }))
  // Progress not saved: no next worker. The page shows where it stopped, with "Continue … not confirmed"
  if (error) return NextResponse.json({ error }, { status: 500 })
  if (job && !job.finished && job.queued.length) await kick(req.nextUrl.origin, store) // next worker does the rest
  return NextResponse.json({ ok: true, done: job?.ok ?? 0, failed: job?.failed ?? 0, left: job?.queued.length ?? 0 })
}
