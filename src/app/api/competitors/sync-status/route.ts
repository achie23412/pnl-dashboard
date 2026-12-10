import { NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { hasTrendTrackKey } from "@/lib/trendtrack"
import { lastFullMonth } from "@/lib/competitor-visits"

export const dynamic = "force-dynamic"

// Competitors page: the last TrendTrack re-check (time, ok, error, how many stores it did) and the
// month the numbers should be for now, so a missed or failing monthly update is visible.
export async function GET() {
  const { data } = await getServiceClient().from("sync_status").select("ran_at,ok,result").eq("key", "competitor-visits").maybeSingle()
  return NextResponse.json({ month: lastFullMonth().slice(0, 7), hasKey: hasTrendTrackKey(), last: data || null })
}
