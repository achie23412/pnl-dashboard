import { NextRequest, NextResponse } from "next/server"
import { linkAndMergeRefunds } from "@/lib/refund-link"
import { checkRefunds } from "@/lib/refund-control"
import { importShopifyRefunds } from "@/lib/refund-import"
import { refreshRecentRefunds } from "@/lib/refund-pnl"
import { cronLogged } from "@/lib/cron-health"

export const maxDuration = 60
export const dynamic = "force-dynamic"

// Daily: copy Shopify refunds CS didn't log into the refund log, then compare logged refunds
// with Shopify even if nobody opens the Refunds page.
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    const imported = await importShopifyRefunds().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    const pnl = await refreshRecentRefunds().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    const link = await linkAndMergeRefunds(60).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    return NextResponse.json({ imported, pnl, link, ...(await checkRefunds(200)) })
  } catch (e: unknown) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("refund-check", run)
