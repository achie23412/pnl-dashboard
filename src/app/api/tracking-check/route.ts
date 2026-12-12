import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { ordersWithoutTracking } from "@/lib/tracking-slack"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// Read only: paid orders 48 h+ without a tracking number (what the 2-hourly Slack post in #open-orders /
// #usadrop-open-orders is built from). Posts nothing.
export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  return NextResponse.json(await ordersWithoutTracking())
}
