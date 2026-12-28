import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { buildOverview, savedOverview } from "@/lib/slack-overview"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// Slack Overview: what we asked the suppliers in Slack, their answers, and what is really done. Read-only: it posts nothing.
// GET = the saved overview; ?refresh=1 reads Slack, Shopify and the bills again.
export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not available" }, { status: 403 })
  try {
    return NextResponse.json({ overview: req.nextUrl.searchParams.get("refresh") ? await buildOverview() : await savedOverview() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
