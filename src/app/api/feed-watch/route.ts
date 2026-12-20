// GET → the facts every recommendation needs: each product's Shopify status (active / draft /
// archived) and the room left today under the 15% feed-change rule per Google store.
// ?sync=1 first re-checks Shopify when the last check is over 10 minutes old (the hourly cron also does it).
import { NextRequest, NextResponse } from "next/server"
import { watchAllStores, lastWatch, productStatusMap } from "@/lib/feed-watch"
import { feedRoomToday, amsterdamDay, feedLogToday } from "@/lib/gmc-health"
import { getServiceClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"

// When the last change was read back from Shopify (every dashboard change is, right after it's made)
const lastReadBack = () => getServiceClient().from("sync_status").select("ran_at").eq("key", "feed-readback").maybeSingle()
  .then((r) => (r.data?.ran_at ? String(r.data.ran_at) : null), () => null)
export const maxDuration = 60

// One Shopify product read at a time (audit, 20 Dec 2026): Product Actions' To do and its feed bar (and every other open
// tab) each started a full read of all four stores, which doubled the Shopify reads (more 429s) and logged the same
// "outside" change twice. The first ask claims this row; others within 3 minutes answer from the last check.
const LOCK = "feed-watch-running"
const LOCK_MS = 3 * 60_000
async function claimWatch(): Promise<boolean> {
  const db = getServiceClient()
  const now = new Date().toISOString()
  // Only the ask that moves an old lock on wins (two asks in the same second: Postgres lets one update through)
  const { data, error } = await db.from("sync_status").update({ ran_at: now, ok: true }).eq("key", LOCK).lt("ran_at", new Date(Date.now() - LOCK_MS).toISOString()).select("key")
  if (error) return true // the lock can't be read: check anyway rather than show old facts
  if (data?.length) return true
  const { error: e2 } = await db.from("sync_status").insert({ key: LOCK, ran_at: now, ok: true }) // first time ever
  return !e2
}
const releaseWatch = () => getServiceClient().from("sync_status").update({ ran_at: new Date(0).toISOString() }).eq("key", LOCK).then(() => undefined, () => undefined)

export async function GET(req: NextRequest) {
  // ?v=1 → a tiny "did anything change?" stamp (today's feed changes + last Shopify check). The feed bar asks this
  // every few seconds and only reloads the full numbers when it changes (owner, 11 Dec 2026: "always sync, direct").
  if (req.nextUrl.searchParams.get("v")) {
    // Also moves when a read-back right after a change finds it missing (the row stops counting)
    const db = getServiceClient()
    const [c, f, last, rb] = await Promise.all([
      db.from("feed_changes").select("id", { count: "exact", head: true }).eq("planned_for", amsterdamDay()),
      db.from("feed_changes").select("id", { count: "exact", head: true }).eq("planned_for", amsterdamDay()).eq("status", "failed"),
      lastWatch().catch(() => null),
      lastReadBack(),
    ])
    return NextResponse.json({ v: `${c.count ?? 0}|${f.count ?? 0}|${last || ""}|${rb || ""}` })
  }
  // ?log=1 → what changed today per store, one row per product (the feed bar's day list)
  if (req.nextUrl.searchParams.get("log")) {
    try { return NextResponse.json({ log: await feedLogToday() }) }
    catch (e) { return NextResponse.json({ log: {}, error: e instanceof Error ? e.message : String(e) }) }
  }
  try {
    let synced: unknown = null
    const sync = req.nextUrl.searchParams.get("sync")
    if (sync) {
      // sync=fast (feed bar while a page is open): re-read Shopify when the last check is over 2 minutes old,
      // so changes made in Shopify itself show quickly; sync=1: over 10 minutes old
      const maxAge = sync === "fast" ? 2 * 60 * 1000 : 10 * 60 * 1000
      const last = await lastWatch().catch(() => null)
      if ((!last || Date.now() - Date.parse(last) > maxAge) && await claimWatch()) {
        try { synced = await watchAllStores() } finally { await releaseWatch() }
      }
    }
    const [statuses, room, last, rb] = await Promise.all([productStatusMap(), feedRoomToday().catch(() => ({})), lastWatch(), lastReadBack()])
    return NextResponse.json({ statuses, room, checked_at: last, read_back_at: rb, synced })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const missing = /feed_snapshot/.test(msg) && /not find|does not exist|schema cache/i.test(msg)
    return NextResponse.json({ statuses: {}, room: {}, error: missing ? "Run supabase/feed-watch.sql in Supabase first." : msg }, { status: 200 })
  }
}
