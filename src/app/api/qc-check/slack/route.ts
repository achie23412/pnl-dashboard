import { NextResponse } from "next/server"
import { NextRequest } from "next/server"
import { runQcTrigger, sendOneToSlack, syncQcSlack } from "@/lib/qc-trigger"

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

// POST with { store, product_title, ... }: post that one product now ("Send" on a row).
// POST without a body ("Send to Slack now"): same as the cron: new 5-sales rows, next batch, sync replies.
export async function POST(req: NextRequest) {
  try {
    const b = await req.json().catch(() => null)
    if (b?.store && b?.product_title) return NextResponse.json(await sendOneToSlack(b))
    return NextResponse.json(await runQcTrigger())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
