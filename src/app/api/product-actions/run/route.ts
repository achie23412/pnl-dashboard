// Approve and apply progress that every tab and device sees (owner, 11 Dec 2026: "these are still being done, also show
// that in the dashboard"). The page that runs the batch posts its progress here after each group of 5; any other open
// Product Actions page polls it and shows the same bar and row states. Also returns what really changed in Shopify
// today (feed_changes, the same rows the 15% room counts), so the green "applied today" list doesn't depend on one browser.
// Storage: sync_status (key "apply-run:<store>"). A run not updated for 3 minutes counts as stopped.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { amsterdamDay } from "@/lib/gmc-health"

export const dynamic = "force-dynamic"
const STALE_MS = 3 * 60 * 1000

export type RunState = { store: string; total: number; ok: number; failed: number; busy: string[]; queued: string[]; results: Record<string, { ok: boolean; msg: string }>; finished: boolean; updated_at: string }
export type ChangedRow = { product_id: string; title: string | null; kind: string; old_value: string | null; new_value: string | null; reason: string | null; applied_at: string | null; by: string | null }

export async function GET() {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  const db = getServiceClient()
  const [runs, changed] = await Promise.all([
    db.from("sync_status").select("key,ran_at,result").like("key", "apply-run:%"),
    db.from("feed_changes").select("store,product_id,title,kind,old_value,new_value,reason,applied_at,created_by").eq("status", "applied").eq("planned_for", amsterdamDay()).order("applied_at", { ascending: false }).limit(1000),
  ])
  const now = Date.now()
  const active: RunState[] = []
  for (const r of runs.data || []) {
    const s = r.result as RunState | null
    if (!s || s.finished || now - new Date(s.updated_at || r.ran_at).getTime() > STALE_MS) continue
    active.push(s)
  }
  const byStore: Record<string, ChangedRow[]> = {}
  for (const c of changed.data || []) (byStore[c.store] ||= []).push({ product_id: c.product_id, title: c.title, kind: c.kind, old_value: c.old_value, new_value: c.new_value, reason: c.reason, applied_at: c.applied_at, by: c.created_by })
  return NextResponse.json({ runs: active, changed: byStore })
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Only the owner" }, { status: 403 })
  const b = await req.json().catch(() => null) as Partial<RunState> | null
  if (!b?.store || typeof b.total !== "number") return NextResponse.json({ error: "store and total needed" }, { status: 400 })
  const state: RunState = {
    store: b.store, total: b.total, ok: Number(b.ok) || 0, failed: Number(b.failed) || 0,
    busy: (b.busy || []).slice(0, 50), queued: (b.queued || []).slice(0, 200), results: b.results || {},
    finished: !!b.finished, updated_at: new Date().toISOString(),
  }
  const { error } = await getServiceClient().from("sync_status").upsert({ key: `apply-run:${b.store}`, ran_at: state.updated_at, ok: !state.failed, result: state }, { onConflict: "key" })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
