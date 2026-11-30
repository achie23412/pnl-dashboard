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

  const run = (path: string) => fetch(new URL(path, req.url), {
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    cache: "no-store",
    signal: AbortSignal.timeout(58000),
  }).catch((e) => ({ ok: false, status: 504, json: async () => ({ error: e instanceof Error ? e.message : String(e) }) }) as unknown as Response)
  // GMC approvals/disapprovals refresh alongside (read-only: never applies queued feed changes)
  const [res, gmc] = await Promise.all([run("/api/cron/refresh"), run("/api/cron/gmc?sync=only")])
  const json = await res.json().catch(() => ({}))
  if (!res.ok) return NextResponse.json({ error: json?.error || `Refresh failed (${res.status})` }, { status: 502 })
  const errors: unknown[] = Array.isArray(json?.errors) ? [...json.errors] : []
  const g = await gmc.json().catch(() => ({}))
  if (!gmc.ok) errors.push(`GMC sync: ${g?.error || gmc.status}`)
  else for (const s of (Array.isArray(g?.sync) ? g.sync : []) as { store: string; error?: string }[]) if (s.error) errors.push(`GMC ${s.store}: ${s.error}`)
  return NextResponse.json({ ok: true, errors: errors.length ? errors : null })
}
