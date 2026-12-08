import { NextRequest, NextResponse } from "next/server"
import { sendCoachReport, sendStoreChannelReports } from "@/lib/coach-report-send"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// Daily (09:00 Amsterdam, after the 07:00 data refresh): post the Day by day P&L image per
// Google store to the coach's Slack channel, and the Walsh & Farley image to the OAK Media channel. Does nothing until the Slack env vars are set.
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    // Coach channel and the store channels shared with media buyers, side by side
    const [coach, storeChannels] = await Promise.allSettled([sendCoachReport(), sendStoreChannelReports()])
    const out = (r: PromiseSettledResult<unknown>) => (r.status === "fulfilled" ? r.value : { error: r.reason instanceof Error ? r.reason.message : String(r.reason) })
    return NextResponse.json({ coach: out(coach), storeChannels: out(storeChannels) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
