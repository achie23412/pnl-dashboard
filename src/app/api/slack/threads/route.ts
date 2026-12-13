import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { loadThreadState } from "@/lib/slack-sync"

export const dynamic = "force-dynamic"

// The bot's Slack threads as the dashboard last read them (src/lib/slack-sync.ts, 7 times a day).
// USAdrop's login sees only the usadrop- channels; the owner and the team see all.
export async function GET() {
  const role = await getRole()
  if (!role) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
  let threads = await loadThreadState()
  if (role === "supplier") threads = threads.filter((t) => (t.channel_name || "").startsWith("usadrop-"))
  threads.sort((a, b) => Number(a.done) - Number(b.done) || (b.opened_at || "").localeCompare(a.opened_at || ""))
  return NextResponse.json({ threads, role })
}
