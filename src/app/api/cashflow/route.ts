import { NextResponse } from "next/server"
import { unstable_cache } from "next/cache"
import { buildCashflow, buildCashflowComplete, CashflowPartial } from "@/lib/cashflow"

export const maxDuration = 60
export const dynamic = "force-dynamic"

// Cached 30 minutes: Windsor + Supabase reads take a few seconds. The tag clears it when costs change (cron/cogs). An
// answer without a store's sales or on backup exchange rates is never kept, only shown once with its note (audit, 22 Dec 2026).
const getCashflow = unstable_cache(buildCashflowComplete, ["cashflow-v2"], { revalidate: 1800, tags: ["cashflow"] })

export async function GET(req: Request) {
  try {
    const fresh = new URL(req.url).searchParams.get("fresh") === "1"
    const data = fresh ? await buildCashflow() : await getCashflow()
    return NextResponse.json(data)
  } catch (e: unknown) {
    if (e instanceof CashflowPartial) return NextResponse.json(e.data)
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
