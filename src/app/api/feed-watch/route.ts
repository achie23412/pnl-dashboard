// GET → the facts every recommendation needs: each product's Shopify status (active / draft /
// archived) and the room left today under the 15% feed-change rule per Google store.
// ?sync=1 first re-checks Shopify when the last check is over 10 minutes old (the hourly cron also does it).
import { NextRequest, NextResponse } from "next/server"
import { watchAllStores, lastWatch, productStatusMap } from "@/lib/feed-watch"
import { feedRoomToday, amsterdamDay, feedLogToday } from "@/lib/gmc-health"
import { getServiceClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  // ?v=1 → a tiny "did anything change?" stamp (today's feed changes + last Shopify check). The feed bar asks this
  // every few seconds and only reloads the full numbers when it changes (owner, 11 Dec 2026: "always sync, direct").
  if (req.nextUrl.searchParams.get("v")) {
    const db = getServiceClient()
    const [c, last] = await Promise.all([
      db.from("feed_changes").select("id", { count: "exact", head: true }).eq("planned_for", amsterdamDay()),
      lastWatch().catch(() => null),
    ])
    return NextResponse.json({ v: `${c.count ?? 0}|${last || ""}` })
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
      if (!last || Date.now() - Date.parse(last) > maxAge) synced = await watchAllStores()
    }
    const [statuses, room, last] = await Promise.all([productStatusMap(), feedRoomToday().catch(() => ({})), lastWatch()])
    return NextResponse.json({ statuses, room, checked_at: last, synced })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const missing = /feed_snapshot/.test(msg) && /not find|does not exist|schema cache/i.test(msg)
    return NextResponse.json({ statuses: {}, room: {}, error: missing ? "Run supabase/feed-watch.sql in Supabase first." : msg }, { status: 200 })
  }
}
