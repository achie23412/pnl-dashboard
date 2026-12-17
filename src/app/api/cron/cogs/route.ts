import { NextRequest, NextResponse } from "next/server"
import { refreshDailyCogs } from "@/lib/pnl-refresh"

// Costs-only rebuild of daily_cogs (Profit & Loss, Cashflow, Real Results) right after a cost change: invoice upload,
// quote, own/agreed USAdrop price, "not ours" (see lib/pnl-refresh.ts). Not scheduled: the hourly refresh does it too.
export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    const r = await refreshDailyCogs()
    return NextResponse.json({ ok: r.errors.length === 0, cogs: r.rows, errors: r.errors.length ? r.errors : undefined, at: new Date().toISOString() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
