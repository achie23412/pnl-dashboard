import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { runCasesQuick, runCasesFull } from "@/lib/case-run"
import { cronLogged } from "@/lib/cron-health"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// The Supabase scheduler's own key (app_secrets "live-sync-key", supabase/live-sync-schedule.sql)
async function schedulerKey(req: NextRequest): Promise<boolean> {
  const auth = req.headers.get("authorization") || ""
  if (!auth.startsWith("Bearer ") || auth.length <= 30) return false
  const { data } = await getServiceClient().from("app_secrets").select("value").eq("key", "live-sync-key").maybeSingle()
  return !!data?.value && data.value.length >= 32 && auth === `Bearer ${data.value}`
}

// The 15-minute case run (supabase/slack-cases.sql schedules it with the scheduler key from app_secrets), or the owner's
// "Run now" on Workflows. ?full=1 also reads every source (Shopify, 17TRACK, ShipGoods, CS log, invoices).
async function run(req: NextRequest) {
  const t0 = Date.now()
  const auth = req.headers.get("authorization") || ""
  const ok = (!!process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`) || (await schedulerKey(req))
  if (!ok && (await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try {
    const origin = req.nextUrl.origin
    if (req.nextUrl.searchParams.get("full") === "1") {
      const headers: Record<string, string> = process.env.CRON_SECRET ? { authorization: `Bearer ${process.env.CRON_SECRET}` } : { cookie: req.headers.get("cookie") || "" }
      const full = await runCasesFull(origin, headers)
      return NextResponse.json({ ...full, ...(await runCasesQuick(origin, true, t0)) })
    }
    return NextResponse.json(await runCasesQuick(origin, true, t0)) // the 15-minute run: the only one that posts new messages
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// Each scheduled run is recorded (sidebar Automations + a to-do when it fails, is stopped or doesn't run). The Supabase
// scheduler's key counts as the scheduler (audit, 20 Dec 2026: a stopped or failing 15-minute run showed nowhere).
export const POST = cronLogged((req: NextRequest) => (req.nextUrl.searchParams.get("full") === "1" ? "cases-full" : "cases-quick"), run, { scheduler: schedulerKey })
