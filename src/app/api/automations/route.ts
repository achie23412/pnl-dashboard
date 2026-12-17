import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { cronHealth } from "@/lib/cron-health"

export const dynamic = "force-dynamic"

// GET /api/automations: the sidebar "Automations" line: last run and OK / failed / late per scheduled job (lib/cron-health)
export async function GET() {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  try {
    return NextResponse.json({ jobs: await cronHealth() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
