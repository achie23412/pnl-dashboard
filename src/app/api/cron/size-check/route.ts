import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { cronLogged } from "@/lib/cron-health"
import { runSizeCheck } from "@/lib/size-check"

export const maxDuration = 300
export const dynamic = "force-dynamic"

// Every hour: each live product's sizes against the product it was copied from (lib/size-check.ts). Read-only in Shopify;
// what it finds shows on Product Actions. The owner can open it too, to run it now.
async function run(req: NextRequest) {
  const cron = !!process.env.CRON_SECRET && req.headers.get("authorization") === `Bearer ${process.env.CRON_SECRET}`
  if (!cron && (await getRole()) !== "owner") return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  try {
    const r = await runSizeCheck()
    const bad = Object.entries(r.stores).filter(([, s]) => s.error).map(([, s]) => s.error)
    return NextResponse.json({ ok: !bad.length, ...(bad.length ? { error: bad.join(" · ") } : {}), at: r.at, stores: r.stores, found: r.found })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

export const GET = cronLogged("size-check", run)
