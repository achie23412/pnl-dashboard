import { NextRequest, NextResponse } from "next/server"
import { checkIdeaLinks } from "@/lib/opportunity-links"

// POST {ids}: the upload planner checks every product it picks before showing the batch (owner, 17 Dec 2026: two
// products in a batch were gone at the competitor). Per idea: the first live link; an idea whose every link is gone
// is set to Rejected with the reason, and the planner picks the next one instead.
export const dynamic = "force-dynamic"
export const maxDuration = 120

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { ids?: number[] } | null
  const ids = (body?.ids || []).map(Number).filter((n) => n > 0)
  if (!ids.length) return NextResponse.json({ error: "ids required" }, { status: 400 })
  if (ids.length > 300) return NextResponse.json({ error: "Up to 300 products per check" }, { status: 400 })
  try {
    return NextResponse.json({ results: await checkIdeaLinks(ids, { budgetMs: 100000 }) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
