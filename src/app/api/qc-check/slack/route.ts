import { NextResponse } from "next/server"
import { runQcTrigger, syncQcSlack } from "@/lib/qc-trigger"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// GET: read the supplier's replies (and ✅ = done) back from the Slack threads, for the Quality Checks page.
export async function GET() {
  try {
    return NextResponse.json(await syncQcSlack())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// POST ("Send to Slack now"): same as the daily cron: new 5-sales rows, post the next batch, sync replies.
export async function POST() {
  try {
    return NextResponse.json(await runQcTrigger())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
