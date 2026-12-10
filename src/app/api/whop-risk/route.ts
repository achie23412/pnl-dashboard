// Whop reserve risk per Whop account (Disputes page): disputes, dispute alerts, fraud warnings and refunds vs paid
// orders, plus the reserve held. See lib/whop-risk.ts.
import { NextResponse } from "next/server"
import { whopRiskAll } from "@/lib/whop-risk"
import { whopConfigured } from "@/lib/whop"

export const maxDuration = 60

export async function GET() {
  if (!whopConfigured()) return NextResponse.json({ accounts: [], error: "Whop isn't connected (WHOP_API_KEY)" })
  try {
    return NextResponse.json({ accounts: await whopRiskAll(), checked_at: new Date().toISOString() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
