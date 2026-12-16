// Upload schedule (owner, 16 Dec 2026: "make me choose the days myself and you then spread it over when what goes
// live"). The Product Ideas planner spreads a batch over the publishing days the owner picks (max 10 per store per
// day, Ascend Drafting SOP) and saves here which idea should go live on which day. The Product Importer shows that
// day on each listing. Nothing is published by this: going live is still the owner's Publish click.
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { loadSchedule, SCHEDULE_KV as KV } from "@/lib/upload-schedule"

export const dynamic = "force-dynamic"
export async function GET() {
  return NextResponse.json({ items: await loadSchedule() })
}

// POST { store, items: [{ opp_id, title, date }] }: these ideas get these days (an idea planned before is moved)
export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const body = await req.json().catch(() => null) as { store?: string; items?: { opp_id: number; title: string; date: string }[] } | null
  if (!body?.store || !Array.isArray(body.items)) return NextResponse.json({ error: "store and items required" }, { status: 400 })
  const now = new Date().toISOString()
  const fresh = body.items
    .filter((i) => Number(i.opp_id) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(i.date)))
    .map((i) => ({ store: body.store!, opp_id: Number(i.opp_id), title: String(i.title || "").slice(0, 200), date: i.date, planned_at: now }))
  const ids = new Set(fresh.map((i) => i.opp_id))
  const cutoff = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  const items = [...(await loadSchedule()).filter((i) => !ids.has(i.opp_id) && i.date >= cutoff), ...fresh]
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KV, ran_at: now, ok: true, result: { items } }, { onConflict: "key" })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, saved: fresh.length })
}
