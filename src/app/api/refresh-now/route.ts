// "Refresh now" button: runs the same data refresh as the hourly job (Shopify, Google Ads, Meta,
// TikTok, ShipGoods, sessions) right away. Owner and Coach only; at most once every 2 minutes.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not available for this login" }, { status: 403 })

  const { data } = await getServiceClient().from("refresh_log").select("started_at,status").order("started_at", { ascending: false }).limit(1)
  const last = data?.[0] as { started_at: string; status: string } | undefined
  if (last && Date.now() - Date.parse(last.started_at) < 2 * 60_000) {
    return NextResponse.json({ error: last.status === "running" ? "A refresh is already running" : "Refreshed less than 2 minutes ago" }, { status: 429 })
  }

  const res = await fetch(new URL("/api/cron/refresh", req.url), {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    cache: "no-store",
    signal: AbortSignal.timeout(58000),
  }).catch((e) => ({ ok: false, status: 504, json: async () => ({ error: e instanceof Error ? e.message : String(e) }) }) as unknown as Response)
  const json = await res.json().catch(() => ({}))
  if (!res.ok) return NextResponse.json({ error: json?.error || `Refresh failed (${res.status})` }, { status: 502 })
  return NextResponse.json({ ok: true, errors: json?.errors || null })
}
