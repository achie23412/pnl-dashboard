import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { slackApi } from "@/lib/coach-report"
import { channelId } from "@/lib/slack-channels"
import { CASE_TOPICS, channelNameFor, type Supplier } from "@/lib/slack-cases"
import { casePin, quotationsPin } from "@/lib/slack-pins"

export const dynamic = "force-dynamic"
export const maxDuration = 120

// Owner, 13 Dec 2026: every channel's pinned post explains the one bot format. POST (owner): posts the explanation in all
// 16 supplier channels + #cs-angel and pins it. The bot's own pinned post is remembered (sync_status "slack-pinned"), so
// running it again EDITS that post (chat.update) instead of posting a new one. Old pins by people are left alone.
const KV = "slack-pinned"

// Old pins: messages in the channel's recent history that are pinned (Slack marks them with pinned_to) and are not the
// bot's current pinned post. Read with groups:history, removed with pins:write. ?unpin_old=1 only.
async function unpinOld(channel: string, keepTs: string): Promise<number> {
  let removed = 0
  let cursor: string | undefined
  for (let page = 0; page < 10; page++) {
    const j = await slackApi("conversations.history", { channel, limit: 200, ...(cursor ? { cursor } : {}) }, false) as { messages?: { ts: string; pinned_to?: string[] }[]; response_metadata?: { next_cursor?: string } }
    for (const m of j.messages || []) {
      if (m.ts === keepTs || !(m.pinned_to || []).includes(channel)) continue
      await slackApi("pins.remove", { channel, timestamp: m.ts }, true)
      removed++
    }
    cursor = j.response_metadata?.next_cursor || undefined
    if (!cursor) break
  }
  return removed
}

// GET (owner): the pin texts, nothing posted (show them first)
export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  return NextResponse.json({ pins: CASE_TOPICS.flatMap((t) => (["shipgoods", "usadrop"] as Supplier[]).map((s) => ({ channel: channelNameFor(t, s), text: casePin(t, s) }))).concat([{ channel: "usadrop-quotations", text: quotationsPin() }]) })
}

export async function POST(req: Request) {
  const doUnpin = new URL(req.url).searchParams.get("unpin_old") === "1"
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  if (!process.env.SLACK_BOT_TOKEN) return NextResponse.json({ error: "SLACK_BOT_TOKEN not set in Vercel" }, { status: 500 })
  const db = getServiceClient()
  const kv = await db.from("sync_status").select("result").eq("key", KV).maybeSingle()
  const saved: Record<string, { channel: string; ts: string }> = ((kv.data?.result as { posts?: Record<string, { channel: string; ts: string }> } | null)?.posts || {})

  const jobs: { name: string; text: string }[] = []
  // The case chats (slack-cases.ts). #order-status is the renamed #open-orders: its saved pin is edited, not re-posted.
  // #cs-angel keeps its pin as it is (chargebacks stay on the Disputes page, owner 13 Dec 2026).
  for (const topic of CASE_TOPICS) {
    for (const sup of ["shipgoods", "usadrop"] as Supplier[]) {
      const name = channelNameFor(topic, sup)
      if (!saved[name] && topic === "order-status") { const old = saved[sup === "usadrop" ? "usadrop-open-orders" : "open-orders"]; if (old) saved[name] = old }
      jobs.push({ name, text: casePin(topic, sup) })
    }
  }
  // Coach Kevin's quotation chat (USAdrop only)
  jobs.push({ name: "usadrop-quotations", text: quotationsPin() })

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
        // Pinned posts go out even while the pause switch is on (owner 13 Dec 2026: "push only the pinned messages first");
        // the pause keeps holding back the issue messages.
        ts = String((await slackApi("chat.postMessage", { channel, text: j.text, unfurl_links: false, unfurl_media: false }, true)).ts || "")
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
      if (doUnpin) {
        try { const n = await unpinOld(channel, ts); action += ` · ${n} old pin${n === 1 ? "" : "s"} removed` } catch (e) { results.push({ channel: j.name, action, error: `unpin old: ${e instanceof Error ? e.message : String(e)}` }); continue }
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
