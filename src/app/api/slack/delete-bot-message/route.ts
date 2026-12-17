// Delete ONE of the bot's own messages in a thread (owner, 17 Dec 2026: "Yes, delete both", for two wrong "Day 5. Please
// ship today." reminders sent on out-of-stock orders that the team had told USAdrop not to ship).
// Owner only. The message is read back first: it must be in that thread and written by our bot, or nothing is deleted
// (Slack only lets the bot delete its own messages anyway). Then it is read back again to confirm it is gone.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { slackApi } from "@/lib/coach-report"

export const dynamic = "force-dynamic"

type Msg = { ts: string; text?: string; bot_id?: string }
const find = async (channel: string, thread: string, ts: string) => {
  const r = await slackApi("conversations.replies", { channel, ts: thread, limit: 200 }, false)
  return ((r.messages || []) as Msg[]).find((m) => m.ts === ts) || null
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = (await req.json().catch(() => null)) as { channel?: string; thread_ts?: string; ts?: string } | null
  const channel = String(b?.channel || ""), thread = String(b?.thread_ts || ""), ts = String(b?.ts || "")
  if (!/^[CG][A-Z0-9]+$/.test(channel) || !/^\d+\.\d+$/.test(thread) || !/^\d+\.\d+$/.test(ts) || ts === thread)
    return NextResponse.json({ error: "Give channel, thread_ts and the ts of a reply in that thread" }, { status: 400 })
  try {
    const me = await slackApi("auth.test", {}, false)
    const m = await find(channel, thread, ts)
    if (!m) return NextResponse.json({ error: "Not found in that thread (already deleted?)" }, { status: 404 })
    if (!m.bot_id || m.bot_id !== me.bot_id) return NextResponse.json({ error: "Not our bot's message: not deleted" }, { status: 409 })
    await slackApi("chat.delete", { channel, ts }, true)
    const gone = !(await find(channel, thread, ts))
    return NextResponse.json({ ok: true, deleted: ts, text: String(m.text || "").slice(0, 120), gone })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
