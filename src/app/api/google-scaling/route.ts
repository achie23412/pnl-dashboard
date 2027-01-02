import { NextRequest, NextResponse } from "next/server"
import { buildScaling, type ScalingData } from "@/lib/google-scaling"
import { markScaling } from "@/lib/scaling-marks-server"
import { excludeList } from "@/lib/scaling-marks"
import { getServiceClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const KEY = "google-scaling-last-good-v2" // v2: unread Shopify sales are unknown, not 0 (audit, 22 Dec 2026)

// Read-only: the Google Ads scaling to-do per Google store (OAK Media × Ascend SOP). The numbers are kept; photos, the
// Shopify status and what is excluded already are put on every answer (markScaling). Exclude: ./exclude/route.ts.
// Every good answer is kept; when Windsor fails (owner, 14 Dec 2026: "Timeout connecting to server" left the page
// empty) the last good answer is shown with its time and the error, never made-up numbers.
// Opening the page (owner, 17 Dec 2026: it waited ~8.5 s on every open): the copy the hourly job built (max 70 minutes
// old, with saved_at) comes back at once; the page then asks ?fresh=1 in the background and swaps the new numbers in.
// ?fresh=1 (the hourly job and that background ask) always builds it again from Windsor.
export async function GET(req: NextRequest) {
  const db = getServiceClient()
  // ?list=exclude: only the Exclude list, for Product Actions. Always from the saved copy, so that page never waits for
  // Google; what is excluded or offline by now is left out (markScaling)
  if (new URL(req.url).searchParams.get("list") === "exclude") {
    const { data: last, error } = await db.from("sync_status").select("ran_at,result").eq("key", KEY).maybeSingle()
    if (error) return NextResponse.json({ items: [], errors: [error.message] })
    const saved = last?.result as ScalingData | undefined
    // Without Re-check: this list never waits for Google when there is no colour to exclude
    return NextResponse.json(excludeList(saved ? await markScaling({ ...saved, stores: (saved.stores || []).map((s) => ({ ...s, recheck: [] })) }) : null, last?.ran_at || null))
  }
  // Built at most every 3 hours (owner, 18 Dec 2026: fewer Google Ads reads so the daily limit lasts the whole day, about
  // 20 reads a build); in between the saved copy comes back, also for ?fresh=1 (the hourly job, the page's background ask)
  {
    const { data: last } = await db.from("sync_status").select("ran_at,result").eq("key", KEY).maybeSingle()
    // 2 h 45 min, so the hourly job (:20) rebuilds every 3rd hour instead of every 4th (review, 18 Dec 2026). A copy
    // without some store's Shopify sales or Google account: 55 minutes, so the next hourly job tries again (audit, 22 Dec 2026)
    const half = last?.result as { salesUnread?: string[]; googleUnread?: string[] } | null
    const keep = half?.salesUnread?.length || half?.googleUnread?.length ? 55 : 165
    if (last?.result && last.ran_at && Date.now() - Date.parse(last.ran_at) < keep * 60_000) return NextResponse.json({ ...(await markScaling(last.result as ScalingData)), saved_at: last.ran_at })
  }
  try {
    const data = await buildScaling()
    if (!data.error && data.stores.length) {
      await db.from("sync_status").upsert({ key: KEY, ran_at: new Date().toISOString(), ok: true, result: data }, { onConflict: "key" }).then(() => null, () => null)
    }
    return NextResponse.json(await markScaling(data))
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    const { data: last } = await db.from("sync_status").select("ran_at,result").eq("key", KEY).maybeSingle()
    if (last?.result) return NextResponse.json({ ...(await markScaling(last.result as ScalingData)), error: undefined, stale: { at: last.ran_at, error } })
    return NextResponse.json({ stores: [], error }, { status: 200 })
  }
}
