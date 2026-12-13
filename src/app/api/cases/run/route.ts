import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { runCasesQuick, runCasesFull } from "@/lib/case-run"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// The 15-minute case run (supabase/slack-cases.sql schedules it with the scheduler key from app_secrets), or the owner's
// "Run now" on Workflows. ?full=1 also reads every source (Shopify, 17TRACK, ShipGoods, CS log, invoices).
export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") || ""
  let ok = !!process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`
  if (!ok && auth.startsWith("Bearer ") && auth.length > 30) {
    const { data } = await getServiceClient().from("app_secrets").select("value").eq("key", "live-sync-key").maybeSingle()
    ok = !!data?.value && data.value.length >= 32 && auth === `Bearer ${data.value}`
  }
  if (!ok && (await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try {
    const origin = req.nextUrl.origin
    if (req.nextUrl.searchParams.get("full") === "1") {
      const headers: Record<string, string> = process.env.CRON_SECRET ? { authorization: `Bearer ${process.env.CRON_SECRET}` } : { cookie: req.headers.get("cookie") || "" }
      return NextResponse.json(await runCasesFull(origin, headers, true))
    }
    return NextResponse.json(await runCasesQuick(origin, true)) // the 15-minute run: the only one that posts new messages
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
