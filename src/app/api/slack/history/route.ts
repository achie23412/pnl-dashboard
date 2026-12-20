import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { slackApi } from "@/lib/coach-report"
import { channelId, TOPICS, TEAM_CHANNELS, channelName } from "@/lib/slack-channels"
import { knowPeople, sideOf } from "@/lib/slack-cases"

export const dynamic = "force-dynamic"
export const maxDuration = 120

// Read-only (owner, 17 Dec 2026: "read our slack channels, what can we improve from there"). Every supplier chat and
// #cs-angel the bot is in: the messages of the last ?days= (default 14, max 30) with their thread replies, who wrote
// them (team / supplier / bot) and when. Nothing is posted, edited or marked; owner only. New writers are looked up
// (users.info) and remembered in the bot's people list.
type Msg = {
  ts: string; user?: string; bot_id?: string; subtype?: string; text?: string; reply_count?: number; thread_ts?: string
  username?: string; bot_profile?: { name?: string }; user_profile?: { display_name?: string; real_name?: string }
  files?: { name?: string; filetype?: string }[]
}
type Person = { id: string; name: string; side: "team" | "supplier" }

const at = (ts: string) => new Date(Number(ts) * 1000).toISOString()

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const days = Math.min(30, Math.max(1, Number(req.nextUrl.searchParams.get("days")) || 14))
  const only = req.nextUrl.searchParams.get("channel")
  const oldest = String(Math.floor(Date.now() / 1000 - days * 86400))
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", "slack-people").maybeSingle()
  const people = new Map(((data?.result as { people?: Person[] } | null)?.people || []).map((p) => [p.id, p]))
  const who = (m: Msg) => {
    if (m.bot_id || m.subtype === "bot_message") return { who: m.bot_profile?.name || m.username || "bot", side: "bot" }
    const p = m.user ? people.get(m.user) : undefined
    // team / supplier as the bot itself sees it (Angel is team; new writers are looked up first, below)
    return { who: p?.name || m.user_profile?.display_name || m.user_profile?.real_name || m.user || "?", side: sideOf(m.user) }
  }
  const row = (m: Msg) => ({ ts: m.ts, at: at(m.ts), ...who(m), subtype: m.subtype || undefined, text: (m.text || "").slice(0, 1500), files: (m.files || []).map((f) => f.name || f.filetype || "file") })

  const names = only ? [only] : [...TOPICS.flatMap((t) => [channelName(t, "shipgoods"), channelName(t, "usadrop")]), ...TEAM_CHANNELS]
  const channels = await Promise.all(names.map(async (name) => {
    try {
      const id = await channelId(name)
      const msgs: Msg[] = []
      let cursor = ""
      for (let page = 0; page < 10; page++) {
        const j = (await slackApi("conversations.history", { channel: id, oldest, limit: 200, ...(cursor ? { cursor } : {}) }, false)) as { messages?: Msg[]; response_metadata?: { next_cursor?: string } }
        msgs.push(...(j.messages || []))
        cursor = j.response_metadata?.next_cursor || ""
        if (!cursor) break
      }
      const threads = new Map<string, Msg[]>()
      for (const m of msgs) if ((m.reply_count || 0) > 0) {
        const r = (await slackApi("conversations.replies", { channel: id, ts: m.ts, limit: 200 }, false).catch(() => ({ messages: [] }))) as { messages?: Msg[] }
        threads.set(m.ts, (r.messages || []).filter((x) => x.ts !== m.ts))
      }
      // Who wrote it: every writer is looked up first, like the bot does (owner, 20 Dec 2026: Kevin, Becky and Angel showed
      // as "unknown" here). This can add people to the bot's list (sync_status "slack-people"); nothing is posted.
      await knowPeople([...msgs, ...Array.from(threads.values()).flat()]).catch(() => null)
      const out = []
      for (const m of msgs.sort((a, b) => a.ts.localeCompare(b.ts))) {
        out.push({ ...row(m), reply_count: m.reply_count || 0, replies: (threads.get(m.ts) || []).map(row) })
      }
      return { name, id, count: out.length, messages: out }
    } catch (e) {
      return { name, error: e instanceof Error ? e.message : String(e), count: 0, messages: [] }
    }
  }))
  return NextResponse.json({ days, read_at: new Date().toISOString(), channels })
}
