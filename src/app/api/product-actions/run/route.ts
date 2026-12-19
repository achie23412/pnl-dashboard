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
import { RECRAWL_REASON } from "@/lib/backcheck-rules"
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
  const [runs, changed, chartRows] = await Promise.all([
    db.from("sync_status").select("key,ran_at,result").like("key", "apply-run:%"),
    db.from("feed_changes").select("store,product_id,title,kind,old_value,new_value,reason,applied_at,created_by").eq("status", "applied").eq("planned_for", amsterdamDay()).order("applied_at", { ascending: false }).limit(1000),
    db.from("sync_status").select("key,result").like("key", "charts-applied:%"),
  ])
  const now = Date.now()
  const active: RunState[] = []
  for (const r of runs.data || []) {
    const s = r.result as RunState | null
    const age = now - new Date(s?.updated_at || r.ran_at).getTime()
    if (!s || age > KEEP_MS) continue
    // Finished runs of today stay in the list (finished: true), so their results keep showing (also for Lumé,
    // whose changes aren't in feed_changes); the item payloads stay on the server
    if (s.finished && amsterdamDay(new Date(s.updated_at)) !== amsterdamDay()) continue
    const { items: _items, ...rest } = s as RunState & { items?: unknown }
    void _items
    active.push({ ...rest, stale: !s.finished && age > STALE_MS })
  }
  const byStore: Record<string, ChangedRow[]> = {}
  for (const c of changed.data || []) (byStore[c.store] ||= []).push({ product_id: c.product_id, title: c.title, kind: c.kind, old_value: c.old_value, new_value: c.new_value, reason: c.reason, applied_at: c.applied_at, by: c.created_by })
  // Size chart label fixes applied today per store (they aren't feed changes; capped per day in planToday)
  const charts: Record<string, number> = {}
  for (const r of chartRows.data || []) {
    const v = r.result as { day?: string; n?: number } | null
    if (v?.day === amsterdamDay()) charts[r.key.replace("charts-applied:", "")] = v.n || 0
  }
  return NextResponse.json({ runs: active, changed: byStore, charts })
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Only the owner" }, { status: 403 })
  const b = await req.json().catch(() => null) as (Partial<RunState> & { backfill?: string }) | null
  // ONE-OFF, remove after 19 Dec 2026: the "Fix listing" re-crawls applied today before they were logged (Walsh &
  // Farley, 4 at 09:31) go into today's feed log once, from the finished run's own items and results
  if (b?.backfill === "fix-listing") {
    const db = getServiceClient()
    const today = amsterdamDay()
    const [{ data: runs }, { data: have }] = await Promise.all([
      db.from("sync_status").select("key,result").like("key", "apply-run:%"),
      db.from("feed_changes").select("store,product_id").eq("planned_for", today).like("reason", `${RECRAWL_REASON}%`),
    ])
    const done = new Set((have || []).map((r) => `${r.store}|${r.product_id}`))
    const added: string[] = []
    for (const r of runs || []) {
      const j = r.result as (RunState & { items?: ApplyItem[] }) | null
      if (!j?.items || amsterdamDay(new Date(j.updated_at)) !== today) continue
      for (const it of j.items) {
        const pid = it.product_ids?.[0]
        if (it.kind !== "recheck" || !pid || !j.results?.[it.id]?.ok || done.has(`${j.store}|${pid}`)) continue
        const { error } = await db.from("feed_changes").insert({
          store: j.store, product_id: pid, title: it.product, kind: "settings", old_value: "page unavailable in Google",
          new_value: "sent to Google again (re-crawl)", reason: `${RECRAWL_REASON}${it.rule || "Re-check product page with Google"}`,
          status: "applied", planned_for: today, applied_at: j.updated_at, created_by: "Product Actions (approved)",
        })
        if (error) return NextResponse.json({ error: error.message, added }, { status: 500 })
        done.add(`${j.store}|${pid}`); added.push(`${j.store}: ${it.product}`)
      }
    }
    return NextResponse.json({ ok: true, added })
  }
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
