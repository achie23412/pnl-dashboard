// "Scan all competitors now" (owner, 16 Dec 2026: "make a button that does it right now when I click it").
// POST starts the same full scan as the daily 06:30 run (api/cron/opportunities: ~4-minute rounds that chain
// themselves until every tracked competitor has been read in the last 24 h, then the rebuild). It runs on the
// server, so the page can be closed. GET = progress for the button.
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"

export const dynamic = "force-dynamic"
const KEY = "competitor-scan-daily"
type State = { round?: number; running?: boolean; started?: string; scanned?: number; remaining?: number; finished?: boolean; error?: string }

async function state() {
  const { data } = await getServiceClient().from("sync_status").select("ran_at,ok,result").eq("key", KEY).maybeSingle()
  const r = (data?.result || {}) as State
  // A round takes ~4 minutes; a "running" state older than 7 minutes means it stopped
  const running = !!r.running && !!data?.ran_at && Date.now() - Date.parse(data.ran_at) < 7 * 60000
  return { ran_at: data?.ran_at || null, ok: data?.ok ?? null, ...r, running }
}

export async function GET() {
  return NextResponse.json(await state())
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
