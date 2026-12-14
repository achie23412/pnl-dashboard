import { NextResponse } from "next/server"
import { buildScaling } from "@/lib/google-scaling"
import { getServiceClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const KEY = "google-scaling-last-good"

// Read-only: the Google Ads scaling to-do per Google store (OAK Media × Ascend SOP).
// Every good answer is kept; when Windsor fails (owner, 14 Dec 2026: "Timeout connecting to server" left the page
// empty) the last good answer is shown with its time and the error, never made-up numbers.
export async function GET() {
  const db = getServiceClient()
  try {
    const data = await buildScaling()
    if (!data.error && data.stores.length) {
      await db.from("sync_status").upsert({ key: KEY, ran_at: new Date().toISOString(), ok: true, result: data }, { onConflict: "key" }).then(() => null, () => null)
    }
    return NextResponse.json(data)
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    const { data: last } = await db.from("sync_status").select("ran_at,result").eq("key", KEY).maybeSingle()
    if (last?.result) return NextResponse.json({ ...(last.result as object), error: undefined, stale: { at: last.ran_at, error } })
    return NextResponse.json({ stores: [], error }, { status: 200 })
  }
}
