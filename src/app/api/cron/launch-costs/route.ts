import { NextRequest, NextResponse } from "next/server"
import { cronLogged } from "@/lib/cron-health"
import { findLaunchCosts } from "@/lib/launch-costs"

export const maxDuration = 300
export const dynamic = "force-dynamic"

// Every 10 minutes: the products that wait to go live without a USAdrop quote are looked up on 1688, for the estimated COGS
// on Product Launch (lib/launch-costs.ts). Nothing to look up = returns at once.
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  return NextResponse.json(await findLaunchCosts())
}

export const GET = cronLogged("launch-costs", run)
