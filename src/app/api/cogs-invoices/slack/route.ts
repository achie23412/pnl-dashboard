import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { casesNow } from "@/lib/case-run"

export const dynamic = "force-dynamic"
export const maxDuration = 120

// POST: put the above-quote orders on this week's "Supplier credits" message now (owner only; same as the 2-hourly run)
export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try {
    return NextResponse.json(await casesNow("credits", req.nextUrl.origin, { cookie: req.headers.get("cookie") || "" }))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
