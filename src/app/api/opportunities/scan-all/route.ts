// "Scan all competitors now" (owner, 16 Dec 2026: "make a button that does it right now when I click it").
// POST starts the same full scan as the daily 06:30 run (api/cron/opportunities: ~4-minute rounds that chain
// themselves until every tracked competitor has been read in the last 24 h, then the rebuild). It runs on the
// server, so the page can be closed. GET = progress for the button.
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { resumeStalledScan } from "@/lib/scan-watchdog"

export const dynamic = "force-dynamic"
const KEY = "competitor-scan-daily"
type State = { round?: number; running?: boolean; run_started?: string; started?: string; scanned?: number; remaining?: number | null; finished?: boolean; finished_at?: string | null; error?: string; rebuilding?: boolean; queue_total?: number | null }

async function state() {
  const { data } = await getServiceClient().from("sync_status").select("ran_at,ok,result").eq("key", KEY).maybeSingle()
  const r = (data?.result || {}) as State
  // Running until the scan says it's finished: between batches (or when one was cut off and the watchdog restarts
  // it after 8 minutes) the panel stays up instead of flashing away. No word for 15 minutes = it stopped.
  const age = data?.ran_at ? Date.now() - Date.parse(data.ran_at) : Infinity
  const running = !r.finished && !!r.run_started && (!!r.running || !!r.rebuilding || !!r.error) && age < 15 * 60000
  const waiting = running && age > 5 * 60000
  // Live counts: stores read since this scan began (saved 8 at a time during a round) and how many are tracked
  const db = getServiceClient()
  const since = r.run_started || null
  const [readR, okR, totalR] = await Promise.all([
    since ? db.from("competitor_scan_state").select("domain", { count: "exact", head: true }).gte("last_scanned", since) : Promise.resolve({ count: null }),
    since ? db.from("competitor_scan_state").select("domain", { count: "exact", head: true }).gte("last_scanned", since).eq("last_ok", true) : Promise.resolve({ count: null }),
    db.from("competitors").select("id", { count: "exact", head: true }).or("status.is.null,status.neq.dead"),
  ])
  return { ran_at: data?.ran_at || null, ok: data?.ok ?? null, ...r, running, waiting, read: readR.count ?? null, read_ok: okR.count ?? null, tracked: totalR.count ?? null }
}

export async function GET(req: NextRequest) {
  // A scan whose round was cut off carries on by itself as soon as the page checks on it
  const resumed = await resumeStalledScan(getServiceClient(), req.nextUrl.origin).catch(() => null)
  return NextResponse.json({ ...(await state()), ...(resumed ? { resumed, running: true } : {}) })
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: "CRON_SECRET is not set" }, { status: 500 })
  const now = await state()
  if (now.running) return NextResponse.json({ error: `A scan is already running (round ${now.round})`, ...now }, { status: 409 })
  // Start round 1; only the start is awaited, it keeps running on the server
  await fetch(`${req.nextUrl.origin}/api/cron/opportunities?round=1&manual=1`, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, cache: "no-store", signal: AbortSignal.timeout(4000) }).catch(() => null)
  return NextResponse.json({ ok: true, started: true })
}
