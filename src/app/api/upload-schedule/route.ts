// Upload schedule (owner, 16 Dec 2026: "make me choose the days myself and you then spread it over when what goes
// live"). The Product Ideas planner spreads a batch over the publishing days the owner picks (max 10 per store per
// day, Ascend Drafting SOP) and saves here which idea should go live on which day. The Product Importer shows that
// day on each listing. Nothing is published by this: going live is still the owner's Publish click.
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { loadSchedule, SCHEDULE_KV as KV, type ScheduleItem } from "@/lib/upload-schedule"
import { selectAll } from "@/lib/opportunity-db"

export const dynamic = "force-dynamic"

const norm = (u: string | null | undefined) => (u || "").trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "")
// Not read = said, never an empty schedule or "no listings" (audit, 22 Dec 2026)
const readError = (e: unknown) => NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
const amsDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())

// GET → { items, short }. short (owner, 17 Dec 2026: "2 products failed so add a refill button that adds the rest till we
// have enough for the batches we wanted"): per store, the planned products (go-live day today or later) that dropped
// out of the batch: the idea failed or was rejected (gone at every competitor), or its listing errored or was rejected
// in the Product Importer. The Product Importer's Refill button replaces exactly these.
export async function GET() {
  let items: ScheduleItem[]
  try { items = await loadSchedule() } catch (e) { return readError(e) }
  const today = amsDay()
  const ahead = items.filter((i) => i.date >= today)
  const short: Record<string, { wanted: number; items: { opp_id: number; title: string; date: string; why: string }[] }> = {}
  if (ahead.length) {
    const db = getServiceClient()
    const ids = Array.from(new Set(ahead.map((i) => i.opp_id)))
    // Every listing, page by page (a plain read stops at 1,000), oldest first
    const [opps, jobs] = await Promise.all([
      db.from("opportunities").select("id,status,source_url,target_store").in("id", ids),
      selectAll<{ id: number; store: string; source_url: string; status: string }>(db, "listing_jobs", "id,store,source_url,status", undefined, "id").catch((e) => (e instanceof Error ? e : new Error(String(e)))),
    ])
    if (opps.error) return NextResponse.json({ error: opps.error.message }, { status: 500 })
    if (jobs instanceof Error) return readError(jobs)
    const opp = new Map((opps.data || []).map((o) => [Number(o.id), o]))
    const job = new Map<string, string>()
    for (const j of jobs) job.set(`${j.store}|${norm(j.source_url)}`, j.status) // the newest one stays
    for (const i of ahead) {
      const s = (short[i.store] ||= { wanted: 0, items: [] })
      s.wanted++
      const o = opp.get(i.opp_id)
      const js = o ? job.get(`${i.store}|${norm(o.source_url)}`) : undefined
      // The idea's own status is about its own store; in another store it's listed in (shared), only the job counts
      const own = !!o && (!o.target_store || o.target_store === i.store)
      const why = !o ? "the idea is gone" : own && o.status === "failed" ? "the import failed" : o.status === "rejected" ? "rejected (gone at the competitor or by hand)"
        : js === "error" ? "error in the Product Importer" : js === "rejected" ? "rejected in the Product Importer" : ""
      if (why) s.items.push({ opp_id: i.opp_id, title: i.title, date: i.date, why })
    }
  }
  return NextResponse.json({ items, short })
}

// POST { store, items: [{ opp_id, title, date }] }: these ideas get these days in this store (an idea planned before in
// this store is moved). Per store: one idea can be listed in several stores (Full process, 18 Dec 2026), each with its
// own day.
export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  // remove: ideas taken out of the batch (Refill puts the new picks on their days)
  const body = await req.json().catch(() => null) as { store?: string; items?: { opp_id: number; title: string; date: string }[]; remove?: number[] } | null
  if (!body?.store || !Array.isArray(body.items)) return NextResponse.json({ error: "store and items required" }, { status: 400 })
  const now = new Date().toISOString()
  const fresh = body.items
    .filter((i) => Number(i.opp_id) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(i.date)))
    .map((i) => ({ store: body.store!, opp_id: Number(i.opp_id), title: String(i.title || "").slice(0, 200), date: i.date, planned_at: now }))
  const ids = new Set([...fresh.map((i) => i.opp_id), ...(body.remove || []).map(Number)])
  const cutoff = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  let saved: ScheduleItem[]
  try { saved = await loadSchedule() } catch (e) { return readError(e) } // nothing is saved over days that weren't read
  const items = [...saved.filter((i) => !(i.store === body.store && ids.has(i.opp_id)) && i.date >= cutoff), ...fresh]
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KV, ran_at: now, ok: true, result: { items } }, { onConflict: "key" })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, saved: fresh.length })
}
