// Approve and apply progress that every tab and device sees (owner, 11 Dec 2026: "these are still being done, also show
// that in the dashboard"). The page that runs the batch posts its progress here after each group of 5; any other open
// Product Actions page polls it and shows the same bar and row states. Also returns what really changed in Shopify
// today (feed_changes, the same rows the 15% room counts), so the green "applied today" list doesn't depend on one browser.
// Storage: sync_status (key "apply-run:<store>"). A running page posts at least every 20 seconds; a run not updated
// for 60 seconds counts as stopped (page refreshed or closed): it comes back with stale: true for 12 hours, so the
// page can offer "Continue N not confirmed".
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { amsterdamDay } from "@/lib/gmc-health"
import type { ApplyItem } from "@/lib/apply-items"

export const dynamic = "force-dynamic"
const STALE_MS = 4 * 60 * 1000 // the background job saves after every item; one item (a duplicate) can take ~3 minutes
const KEEP_MS = 12 * 60 * 60 * 1000

export type RunState = { store: string; total: number; ok: number; failed: number; busy: string[]; queued: string[]; results: Record<string, { ok: boolean; msg: string }>; finished: boolean; updated_at: string; stale?: boolean }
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
  // Prices set on drafts and exclusions in Google Ads today: no feed change, so not in feed_changes; from the job's own results, read back
  const drafts: Record<string, ChangedRow[]> = {}
  for (const r of runs.data || []) {
    const s = r.result as RunState | null
    const age = now - new Date(s?.updated_at || r.ran_at).getTime()
    if (!s || age > KEEP_MS) continue
    // Finished runs of today stay in the list (finished: true), so their results keep showing (also for Lumé,
    // whose changes aren't in feed_changes); the item payloads stay on the server
    if (s.finished && amsterdamDay(new Date(s.updated_at)) !== amsterdamDay()) continue
    const { items, ...rest } = s as RunState & { items?: ApplyItem[] }
    for (const it of items || []) if ((it.kind === "draft_price" || it.kind === "exclude") && s.results?.[it.id]?.ok && amsterdamDay(new Date(s.updated_at)) === amsterdamDay()) {
      (drafts[it.store] ||= []).push({ product_id: it.product_ids[0], title: it.product, kind: it.kind, old_value: null, new_value: it.kind === "exclude" ? null : Number(it.new_price).toFixed(2), reason: s.results[it.id].msg, applied_at: s.updated_at, by: null })
    }
    active.push({ ...rest, stale: !s.finished && age > STALE_MS })
  }
  const byStore: Record<string, ChangedRow[]> = {}
  for (const c of changed.data || []) (byStore[c.store] ||= []).push({ product_id: c.product_id, title: c.title, kind: c.kind, old_value: c.old_value, new_value: c.new_value, reason: c.reason, applied_at: c.applied_at, by: c.created_by })
  return NextResponse.json({ runs: active, changed: byStore, drafts })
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
