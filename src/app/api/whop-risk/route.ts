// Whop reserve risk per Whop account (Disputes page): disputes, dispute alerts, fraud warnings and refunds vs paid
// orders, plus the reserve held. See lib/whop-risk.ts.
import { NextResponse } from "next/server"
import { whopRiskAll } from "@/lib/whop-risk"
import { whopConfigured } from "@/lib/whop"

// Live on every call (audit, 20 Dec 2026): without this, Next built the GET (it reads no request) once at deploy time and
// served that answer until the next deploy, so a new chargeback never showed in the reserve risk panel
export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET() {
  if (!whopConfigured()) return NextResponse.json({ accounts: [], error: "Whop isn't connected (WHOP_API_KEY)" })
  try {
    return NextResponse.json({ accounts: await whopRiskAll(), checked_at: new Date().toISOString() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
