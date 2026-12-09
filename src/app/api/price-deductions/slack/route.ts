import { NextRequest, NextResponse } from "next/server"
import { postPriceAsks, sendPriceAsk, syncPriceSlack } from "@/lib/price-slack"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// GET: read the supplier's replies back from the Slack threads (Price Deductions page, on load).
export async function GET() {
  try {
    return NextResponse.json(await syncPriceSlack())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// POST { store, product_title }: post that one product now ("Send to Slack" on a row).
// POST without a body: post the next products now (same as the cron).
export async function POST(req: NextRequest) {
  try {
    const b = await req.json().catch(() => null)
    if (b?.store && b?.product_title) return NextResponse.json(await sendPriceAsk(String(b.store), String(b.product_title)))
    return NextResponse.json(await postPriceAsks())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
