import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { slackApi } from "@/lib/coach-report"
import { loadThreads, saveThreads, openOrderIssues, runTrackingSlack } from "@/lib/tracking-slack"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// Owner, 13 Dec 2026: re-post the open "no tracking" / "stuck" orders that were posted in the OLD long format, in the new
// 3-line format. Per thread: only when the order still has that problem, the post is in the old format (no 👉 line) and
// nobody replied in it. Then the old post (and the bot's own replies under it) is deleted, its thread and its claim are
// cleared, and the tracking bot posts it again right away in the new format. Threads people replied in stay as they are.
// GET = dry run, POST ?apply=1 = do it.
type Msg = { ts: string; text?: string; bot_id?: string; subtype?: string; user?: string }

async function plan() {
  const threads = await loadThreads()
  const { orders } = await openOrderIssues(false)
  const open = new Map(orders.filter((o) => o.issue).map((o) => [`${o.store}|${o.order}`, o.issue as string]))
  const todo: { key: string; store: string; order: string; issue: string; channel: string; ts: string; botReplies: string[] }[] = []
  const kept: string[] = []
  const errors: string[] = []
  for (const [key, t] of Object.entries(threads)) {
    if (t.issue !== "no_tracking" && t.issue !== "stuck") continue
    if (key !== `${t.store}|${t.order}` && key !== `${t.store}|${t.order}|order-updates`) continue
    if (open.get(`${t.store}|${t.order}`) !== t.issue) continue // solved meanwhile, or another problem now
    let msgs: Msg[]
    try {
      msgs = ((await slackApi("conversations.replies", { channel: t.channel, ts: t.ts, limit: 200 }, false)).messages || []) as Msg[]
    } catch (e) { errors.push(`#${t.order}: ${e instanceof Error ? e.message : String(e)}`); continue }
    const root = msgs.find((m) => m.ts === t.ts)
    if (!root) continue
    if ((root.text || "").includes(":point_right:")) continue // already the new format
    if (msgs.some((m) => m.ts !== t.ts && !m.bot_id && m.user)) { kept.push(`#${t.order} (${t.store})`); continue }
    todo.push({ key, store: t.store, order: t.order, issue: t.issue, channel: t.channel, ts: t.ts, botReplies: msgs.filter((m) => m.ts !== t.ts && m.bot_id).map((m) => m.ts) })
    await new Promise((r) => setTimeout(r, 300))
  }
  return { todo, kept, errors }
}

export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const { todo, kept, errors } = await plan()
  return NextResponse.json({ dry_run: true, to_repost: todo.length, orders: todo.map((t) => `#${t.order} (${t.store}, ${t.issue})`), kept_because_people_replied: kept, errors })
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  if (req.nextUrl.searchParams.get("apply") !== "1") return NextResponse.json({ error: "Add ?apply=1" }, { status: 400 })
  const { todo, kept, errors } = await plan()
  const db = getServiceClient()
  const threads = await loadThreads()
  let deleted = 0
  for (const t of todo) {
    try {
      for (const ts of t.botReplies) await slackApi("chat.delete", { channel: t.channel, ts }, true)
      await slackApi("chat.delete", { channel: t.channel, ts: t.ts }, true)
      delete threads[t.key]
      await db.from("todos").delete().eq("auto_key", `slack:openorder:${t.store}:${t.order}:${t.issue}`)
      deleted++
    } catch (e) { errors.push(`#${t.order}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  await saveThreads(threads)
  // Post them again now, in the new format (reminders already passed stay claimed, so no reminder burst follows)
  const run = deleted ? await runTrackingSlack().catch((e) => ({ threads: 0, replies: 0, errors: [String(e)] })) : null
  return NextResponse.json({ deleted, reposted: run?.threads ?? 0, kept_because_people_replied: kept, errors: [...errors, ...(run?.errors || [])] })
}
