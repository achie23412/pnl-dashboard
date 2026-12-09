import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { runOverchargeSlack } from "@/lib/overcharge-slack"

export const dynamic = "force-dynamic"
export const maxDuration = 120

// POST: post the above-quote orders not posted yet, now (owner only; same as the daily cron)
export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try {
    return NextResponse.json(await runOverchargeSlack(req.nextUrl.origin, { cookie: req.headers.get("cookie") || "" }))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
