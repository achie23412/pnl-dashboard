// GET → the facts every recommendation needs: each product's Shopify status (active / draft /
// archived) and the room left today under the 15% feed-change rule per Google store.
// ?sync=1 first re-checks Shopify when the last check is over 10 minutes old (the hourly cron also does it).
import { NextRequest, NextResponse } from "next/server"
import { watchAllStores, lastWatch, productStatusMap } from "@/lib/feed-watch"
import { feedRoomToday } from "@/lib/gmc-health"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  try {
    let synced: unknown = null
    if (req.nextUrl.searchParams.get("sync") === "1") {
      const last = await lastWatch().catch(() => null)
      if (!last || Date.now() - Date.parse(last) > 10 * 60 * 1000) synced = await watchAllStores()
    }
    const [statuses, room, last] = await Promise.all([productStatusMap(), feedRoomToday().catch(() => ({})), lastWatch()])
    return NextResponse.json({ statuses, room, checked_at: last, synced })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const missing = /feed_snapshot/.test(msg) && /not find|does not exist|schema cache/i.test(msg)
    return NextResponse.json({ statuses: {}, room: {}, error: missing ? "Run supabase/feed-watch.sql in Supabase first." : msg }, { status: 200 })
  }
}
