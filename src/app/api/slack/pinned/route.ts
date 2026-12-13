import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { postText, slackApi } from "@/lib/coach-report"
import { TOPICS, TEAM_CHANNELS, channelId, channelName, type Supplier } from "@/lib/slack-channels"
import { pinnedText, pinnedTextAngel } from "@/lib/slack-format"

export const dynamic = "force-dynamic"
export const maxDuration = 120

// Owner, 13 Dec 2026: every channel's pinned post explains the one bot format. POST (owner): posts the explanation in all
// 16 supplier channels + #cs-angel and pins it. The bot's own pinned post is remembered (sync_status "slack-pinned"), so
// running it again EDITS that post (chat.update) instead of posting a new one. Old pins by people are left alone.
const KV = "slack-pinned"

export async function POST() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  if (!process.env.SLACK_BOT_TOKEN) return NextResponse.json({ error: "SLACK_BOT_TOKEN not set in Vercel" }, { status: 500 })
  const db = getServiceClient()
  const kv = await db.from("sync_status").select("result").eq("key", KV).maybeSingle()
  const saved: Record<string, { channel: string; ts: string }> = ((kv.data?.result as { posts?: Record<string, { channel: string; ts: string }> } | null)?.posts || {})

  const jobs: { name: string; text: string }[] = []
  for (const topic of TOPICS) {
    for (const sup of ["shipgoods", "usadrop"] as Supplier[]) {
      jobs.push({ name: channelName(topic, sup), text: pinnedText(topic, sup === "usadrop" ? "USAdrop" : "ShipGoods") })
    }
  }
  for (const name of TEAM_CHANNELS) if (name === "cs-angel") jobs.push({ name, text: pinnedTextAngel() })

  const results: { channel: string; action: string; error?: string }[] = []
  for (const j of jobs) {
    try {
      const channel = await channelId(j.name)
      const prev = saved[j.name]
      let ts = ""
      let action = "posted"
      if (prev?.ts) {
        try {
          await slackApi("chat.update", { channel: prev.channel, ts: prev.ts, text: j.text }, true)
          ts = prev.ts
          action = "updated"
        } catch (e) {
          if (!/message_not_found|cant_update_message/.test(String(e))) throw e
        }
      }
      if (!ts) {
        ts = await postText(channel, j.text)
        if (!ts) throw new Error("Slack returned no message id")
        saved[j.name] = { channel, ts }
      }
      try {
        await slackApi("pins.add", { channel, timestamp: ts }, true)
        action += " + pinned"
      } catch (e) {
        const m = String(e instanceof Error ? e.message : e)
        if (/already_pinned/.test(m)) action += " (already pinned)"
        else results.push({ channel: j.name, action: `${action}, NOT pinned`, error: /pins:write/.test(m) ? "the app needs the pins:write scope (api.slack.com → your app → OAuth & Permissions → add pins:write → reinstall)" : m })
        if (!/already_pinned/.test(m)) continue
      }
      results.push({ channel: j.name, action })
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e)
      results.push({ channel: j.name, action: "failed", error: /not_in_channel|channel_not_found/.test(m) ? `${m}: add the PnL Coach Report app to #${j.name}` : m })
    }
  }
  const { error } = await db.from("sync_status").upsert({ key: KV, ran_at: new Date().toISOString(), ok: true, result: { posts: saved } }, { onConflict: "key" })
  return NextResponse.json({ results, saveError: error?.message || null })
}
