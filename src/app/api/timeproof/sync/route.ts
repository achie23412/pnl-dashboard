// The "Timeproof sync" Chrome extension sends each worker's OnlineJobs.ph Timeproof page here
// (the page text, as Cmd+A / Cmd+C would copy it) once a day, and whenever the Owner opens one.
// POST {text, url?}  Authorization: Bearer <Timeproof sync key>
// GET  (Owner, logged in): the key, so Team Hub can hand it to the extension.
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { parseTimeproof } from "@/lib/timeproof"
import { isTimeproofSyncKey, timeproofSyncKey } from "@/lib/timeproof-sync"

export const dynamic = "force-dynamic"

const amsterdamToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date())

export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Only the Owner" }, { status: 403 })
  const key = timeproofSyncKey()
  if (!key) return NextResponse.json({ error: "CRON_SECRET is not set" }, { status: 500 })
  return NextResponse.json({ key })
}

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization") || ""
  if (!isTimeproofSyncKey(auth.replace(/^Bearer\s+/i, ""))) return NextResponse.json({ error: "Wrong or missing Timeproof sync key" }, { status: 401 })

  const b = await req.json().catch(() => ({}))
  const text = String(b.text || "")
  if (!text.trim()) return NextResponse.json({ error: "Empty page" }, { status: 400 })
  if (text.length > 200000) return NextResponse.json({ error: "Page text too long" }, { status: 400 })

  const parsed = parseTimeproof(text, { today: amsterdamToday() })
  const worker = (parsed.worker || "").trim().slice(0, 80)
  if (!worker) return NextResponse.json({ error: "This isn't a worker's Timeproof page (no \"…'s Timeproof\" title found)" }, { status: 422 })
  if (!parsed.days.length) return NextResponse.json({ error: parsed.warnings[0] || "No days found on the page", worker }, { status: 422 })

  const now = new Date().toISOString()
  const { error } = await getServiceClient().from("timeproof_hours")
    .upsert(parsed.days.map((d) => ({ worker, work_date: d.date, minutes: d.minutes, imported_at: now })), { onConflict: "worker,work_date" })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, worker, month: parsed.month, saved: parsed.days.length, total_minutes: parsed.parsedTotal, oj_month_total: parsed.ojMonthTotal, warnings: parsed.warnings })
}
