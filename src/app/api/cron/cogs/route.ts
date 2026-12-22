import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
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
    // The new costs show on Cashflow at once, and Supplier Costs is read again in its own run (only the start is waited
    // for, as in cron/refresh). After the costs, not next to them: both read ShipGoods (audit, 22 Dec 2026).
    revalidateTag("cashflow")
    await fetch(`${req.nextUrl.origin}/api/supplier-data?fresh=1`, { headers: { authorization: req.headers.get("authorization") || "" }, cache: "no-store", signal: AbortSignal.timeout(3000) }).catch(() => null)
    return NextResponse.json({ ok: r.errors.length === 0, cogs: r.rows, errors: r.errors.length ? r.errors : undefined, at: new Date().toISOString() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
