import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { TOPICS, TEAM_CHANNELS, channelName } from "@/lib/slack-channels"
import { readSlackChats } from "@/lib/slack-history"

export const dynamic = "force-dynamic"
export const maxDuration = 120

// Read-only (owner, 17 Dec 2026: "read our slack channels, what can we improve from there"). Every supplier chat and
// #cs-angel the bot is in: the messages of the last ?days= (default 14, max 30) with their thread replies, who wrote
// them (team / supplier / bot) and when. Nothing is posted, edited or marked; owner only. `unread` = Slack didn't give that
// thread (too many reads at once): ask again with ?channel=.
export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const days = Math.min(30, Math.max(1, Number(req.nextUrl.searchParams.get("days")) || 14))
  const only = req.nextUrl.searchParams.get("channel")
  const names = only ? [only] : [...TOPICS.flatMap((t) => [channelName(t, "shipgoods"), channelName(t, "usadrop")]), ...TEAM_CHANNELS]
  const { channels, unread } = await readSlackChats({ names, days })
  return NextResponse.json({ days, read_at: new Date().toISOString(), unread, channels: channels.map((c) => ({ ...c, count: c.messages.length })) })
}
