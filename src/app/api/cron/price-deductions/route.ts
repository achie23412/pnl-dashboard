import { NextRequest, NextResponse } from "next/server"
import { runPriceSlack } from "@/lib/price-slack"
import { runCasesFull } from "@/lib/case-run"
import { cronLogged } from "@/lib/cron-health"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// Every 2 hours (08:45–18:45): new volume-price asks (W8), then the full supplier-case run (slack-workflows.md): every
// source (Shopify, 17TRACK, ShipGoods, CS log, invoices, USAdrop Issues) → cases; the 15-minute case run brings Slack in
// line. Chargebacks are NOT posted in Slack any more (owner, 13 Dec 2026: done on the Disputes page).
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    const price = await runPriceSlack()
    const cases = await runCasesFull(req.nextUrl.origin, { authorization: `Bearer ${process.env.CRON_SECRET}` })
    // The address checks' own line one level down, so a failed check shows on Automations (cron-step-error.ts)
    const address = cases.address as { check?: { error?: string }; error?: string } | undefined
    // The same for the credits step: what it couldn't read is in its errors list (audit, 22 Dec 2026)
    const credits = cases.credits as { errors?: string[]; error?: string } | undefined
    const creditsError = credits?.error || (credits?.errors || []).join("; ")
    return NextResponse.json({
      price, cases, address_check: address?.check || (address?.error ? { error: address.error } : null),
      credits_check: creditsError ? { error: creditsError } : null,
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("price-deductions", run)
