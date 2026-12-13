import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { slackApi, setSlackPaused, slackPaused } from "@/lib/coach-report"
import { TOPICS, TEAM_CHANNELS, channelId, channelName, type Supplier } from "@/lib/slack-channels"
import { loadThreads, saveThreads } from "@/lib/tracking-slack"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// Owner, 13 Dec 2026: "redo all old templates in our new format … clean up the chats fully" (and Kevin: don't send too
// many messages, keep it clear). Every bot post in the supplier chats and #cs-angel that is NOT in the new 3-line format
// (no 👉 line) and NOT the pinned post is handled here:
//   - someone replied in it        → left alone (answers are never deleted), listed
//   - nobody replied               → deleted (with the bot's own replies under it), and what it was about is reset so the
//                                    normal bots post it ONCE more in the new format, only if it is still open:
//       open order / stuck parcel / address error / refund post → its thread and claim are cleared
//       USAdrop Issue                → its thread and claim are cleared
//       quality check (5 sales)      → back to "waiting to send"
//       volume price request         → the request row is removed (asked again at the same tier)
//       COGS price request           → removed for good (COGS asks are stopped since 13 Dec)
//       payments (paid too much)     → claims cleared, so ONE new combined post per channel follows
//       anything else old            → deleted
// GET = dry run. POST ?apply=1 = delete + reset (max 70 deletions per call, run again until 0 left).
// POST ?run=1 = post what's still open now, in the new format (same as the 2-hourly runs).
// ?all=1 (owner, 13 Dec 2026: "delete all first"): EVERY bot post goes, new format too (pinned posts stay, threads
// people answered in stay). Apply with all=1 also PAUSES bot posting in these chats until POST ?pause=0.
const DAYS = 60

type Msg = { ts: string; pinned_to?: string[]; text?: string; bot_id?: string; subtype?: string; thread_ts?: string; reply_count?: number; reply_users?: string[]; blocks?: { text?: { text?: string } }[] }
type Ref =
  | { kind: "order"; key: string; store: string; order: string; issue: string }
  | { kind: "issue"; id: string }
  | { kind: "dispute"; key: string }
  | { kind: "qc"; store: string; title: string }
  | { kind: "price"; store: string; title: string; cogs: boolean }
type Item = { channel: string; name: string; ts: string; first: string; what: string; ref: Ref | null; replied: boolean }

const textOf = (m: Msg) => [m.text || "", ...(m.blocks || []).map((b) => b.text?.text || "")].join("\n")

async function refs(): Promise<{ map: Map<string, Ref>; pinned: Set<string> }> {
  const db = getServiceClient()
  const map = new Map<string, Ref>()
  const pinned = new Set<string>()
  const orders = await loadThreads()
  for (const [key, t] of Object.entries(orders)) map.set(t.ts, { kind: "order", key, store: t.store, order: t.order, issue: t.issue })
  const kv = await db.from("sync_status").select("key,result").in("key", ["supplier-issue-threads", "dispute-threads", "slack-pinned"])
  for (const r of kv.data || []) {
    const res = r.result as { threads?: Record<string, { ts: string }>; posts?: Record<string, { ts: string }> } | null
    if (r.key === "supplier-issue-threads") for (const [id, t] of Object.entries(res?.threads || {})) map.set(t.ts, { kind: "issue", id })
    if (r.key === "dispute-threads") for (const [k, t] of Object.entries(res?.threads || {})) map.set(t.ts, { kind: "dispute", key: k })
    if (r.key === "slack-pinned") for (const t of Object.values(res?.posts || {})) pinned.add(t.ts)
  }
  const flags = await db.from("cs_product_flags").select("kind,store,product_title,data").in("kind", ["qc", "price"])
  for (const f of (flags.data || []) as { kind: string; store: string; product_title: string; data: { slack_ts?: string; reason?: string } | null }[]) {
    if (!f.data?.slack_ts) continue
    map.set(f.data.slack_ts, f.kind === "qc" ? { kind: "qc", store: f.store, title: f.product_title } : { kind: "price", store: f.store, title: f.product_title, cogs: f.data.reason === "cogs" })
  }
  return { map, pinned }
}

async function botIds(): Promise<{ bot: string; user: string }> {
  const j = await slackApi("auth.test", {}, false) as { bot_id?: string; user_id?: string }
  if (!j.bot_id) throw new Error("auth.test gave no bot_id")
  return { bot: j.bot_id, user: j.user_id || "" }
}

function what(i: { ref: Ref | null; name: string; first: string }): string {
  const r = i.ref
  if (!r) return /PRICE REQUEST|COGS/i.test(i.first) ? "COGS price request (stopped)" : /supplier-payments/.test(i.name) ? "payments (paid too much)" : "other old post"
  if (r.kind === "order") return r.issue === "no_tracking" ? "open order" : r.issue === "stuck" ? "stuck parcel" : r.issue === "address_error" ? "address error" : `refund post (${r.issue.replace(/_/g, " ")})`
  if (r.kind === "price") return r.cogs ? "COGS price request (stopped)" : "volume price request"
  return r.kind === "qc" ? "quality check" : r.kind === "issue" ? "USAdrop Issue" : "dispute"
}

async function scan(all = false) {
  const { bot, user } = await botIds()
  const { map, pinned } = await refs()
  const names: string[] = []
  for (const t of TOPICS) for (const s of ["shipgoods", "usadrop"] as Supplier[]) names.push(channelName(t, s))
  names.push(...TEAM_CHANNELS)
  const oldest = String(Math.floor(Date.now() / 1000 - DAYS * 86400))
  const items: Item[] = []
  const errors: string[] = []
  for (const name of names) {
    let channel: string
    try { channel = await channelId(name) } catch (e) { errors.push(String(e)); continue }
    let cursor: string | undefined
    try {
      for (let page = 0; page < 5; page++) {
        const j = await slackApi("conversations.history", { channel, limit: 200, oldest, ...(cursor ? { cursor } : {}) }, false) as { messages?: Msg[]; response_metadata?: { next_cursor?: string } }
        for (const m of j.messages || []) {
          // Pins are never deleted: our saved list, Slack's own pinned mark, or a pin's text (13 Dec: the saved list alone missed some)
          if (m.bot_id !== bot || (m.thread_ts && m.thread_ts !== m.ts) || pinned.has(m.ts) || (m.pinned_to || []).length) continue
          const text = textOf(m)
          if ((!all && text.includes(":point_right:")) || /Pinned · how this channel works|HOW THIS CHANNEL WORKS|What this chat is for|\*Rules:\*/i.test(text)) continue
          // someone other than the bot itself answered in the thread
          const replied = (m.reply_count || 0) > 0 && (m.reply_users || []).some((u) => u !== user)
          const ref = map.get(m.ts) || null
          const it = { channel, name, ts: m.ts, first: text.split("\n")[0].slice(0, 140), ref, replied, what: "" }
          it.what = what(it)
          items.push(it)
        }
        cursor = j.response_metadata?.next_cursor || undefined
        if (!cursor) break
      }
    } catch (e) { errors.push(`#${name}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { items, errors, bot }
}

const summary = (items: Item[]) => {
  const del = items.filter((i) => !i.replied)
  const by: Record<string, Record<string, number>> = {}
  for (const i of del) { by[i.name] = by[i.name] || {}; by[i.name][i.what] = (by[i.name][i.what] || 0) + 1 }
  return { old_posts: items.length, to_delete: del.length, kept_because_people_replied: items.filter((i) => i.replied).map((i) => `#${i.name}: ${i.first}`), per_channel: by }
}

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const { items, errors } = await scan(req.nextUrl.searchParams.get("all") === "1")
  return NextResponse.json({ dry_run: true, paused: await slackPaused(), ...summary(items), errors, examples: items.filter((i) => !i.replied).slice(0, 15).map((i) => `#${i.name} [${i.what}] ${i.first}`) })
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const sp = req.nextUrl.searchParams
  if (sp.get("pause") === "0" || sp.get("pause") === "1") {
    await setSlackPaused(sp.get("pause") === "1")
    return NextResponse.json({ paused: sp.get("pause") === "1" })
  }
  if (sp.get("run") === "1") {
    // Post what is still open, in the new format: the same runs the crons do
    const headers = { Authorization: `Bearer ${process.env.CRON_SECRET}` }
    const origin = req.nextUrl.origin
    const [a, b] = await Promise.all([
      fetch(`${origin}/api/cron/price-deductions?run=tidy`, { headers, cache: "no-store" }).then((r) => r.json()).catch((e) => ({ error: String(e) })),
      fetch(`${origin}/api/cron/qc-check`, { headers, cache: "no-store" }).then((r) => r.json()).catch((e) => ({ error: String(e) })),
    ])
    return NextResponse.json({ slack_runs: a, quality_checks: b })
  }
  if (sp.get("apply") !== "1") return NextResponse.json({ error: "Add ?apply=1 (or ?run=1)" }, { status: 400 })
  const all = sp.get("all") === "1"
  if (all) await setSlackPaused(true) // nothing new gets posted while (and after) everything is deleted
  const { items, errors, bot } = await scan(all)
  const db = getServiceClient()
  const threads = await loadThreads()
  const todo = items.filter((i) => !i.replied)
  // Payments: only re-post when no payment post in that channel has answers (else the same orders would be asked twice)
  const payChannels = new Set(todo.filter((i) => /supplier-payments/.test(i.name)).map((i) => i.name))
  const payReplied = new Set(items.filter((i) => i.replied && /supplier-payments/.test(i.name)).map((i) => i.name))
  const firstPay = Math.min(...todo.filter((i) => /supplier-payments/.test(i.name)).map((i) => Number(i.ts)), Infinity)
  let deleted = 0
  for (const i of todo) {
    if (deleted >= 70) break
    try {
      // the bot's own replies under it first, then the post
      const th = await slackApi("conversations.replies", { channel: i.channel, ts: i.ts, limit: 200 }, false).catch(() => ({ messages: [] })) as { messages?: Msg[] }
      for (const m of th.messages || []) if (m.ts !== i.ts && m.bot_id === bot) await slackApi("chat.delete", { channel: i.channel, ts: m.ts }, true).catch(() => null)
      await slackApi("chat.delete", { channel: i.channel, ts: i.ts }, true)
      deleted++
      const r = i.ref
      if (r?.kind === "order") {
        delete threads[r.key]
        await saveThreads(threads)
        const keys = [`slack:openorder:${r.store}:${r.order}:${r.issue}`, `slack:address:${r.store}:${r.order}`]
        await db.from("todos").delete().in("auto_key", keys)
        // refund posts of this order
        const [rf, cr] = await Promise.all([
          db.from("cs_refunds").select("id,order_number").eq("store", r.store),
          db.from("cs_store_credits").select("id,order_number").eq("store", r.store),
        ])
        const same = (x: { order_number: string | null }) => String(x.order_number || "").replace(/\D/g, "") === r.order
        const ck = [...(rf.data || []).filter(same).map((x) => `slack:cs:refund:${x.id}`), ...(cr.data || []).filter(same).map((x) => `slack:cs:credit:${x.id}`)]
        if (ck.length) await db.from("todos").delete().in("auto_key", ck)
      } else if (r?.kind === "issue") {
        const kv = await db.from("sync_status").select("result").eq("key", "supplier-issue-threads").maybeSingle()
        const t = { ...(((kv.data?.result as { threads?: Record<string, unknown> } | null)?.threads) || {}) }
        delete t[r.id]
        await db.from("sync_status").upsert({ key: "supplier-issue-threads", ran_at: new Date().toISOString(), ok: true, result: { threads: t } }, { onConflict: "key" })
        await db.from("todos").delete().eq("auto_key", `slack:issue:${r.id}:new`)
      } else if (r?.kind === "dispute") {
        const kv = await db.from("sync_status").select("result").eq("key", "dispute-threads").maybeSingle()
        const t = { ...(((kv.data?.result as { threads?: Record<string, unknown> } | null)?.threads) || {}) }
        delete t[r.key]
        await db.from("sync_status").upsert({ key: "dispute-threads", ran_at: new Date().toISOString(), ok: true, result: { threads: t } }, { onConflict: "key" })
        await db.from("todos").delete().like("auto_key", `slack:dispute:${r.key}:%`)
      } else if (r?.kind === "qc") {
        const f = await db.from("cs_product_flags").select("data").eq("kind", "qc").eq("store", r.store).eq("product_title", r.title).maybeSingle()
        const d = { ...((f.data?.data as Record<string, unknown>) || {}) }
        for (const k of ["slack_channel", "slack_ts", "requested_at", "replies", "reminders", "last_reminder_at", "last_reply", "last_reply_at"]) delete d[k]
        await db.from("cs_product_flags").update({ status: "open", data: d, updated_at: new Date().toISOString() }).eq("kind", "qc").eq("store", r.store).eq("product_title", r.title)
      } else if (r?.kind === "price") {
        await db.from("cs_product_flags").delete().eq("kind", "price").eq("store", r.store).eq("product_title", r.title)
      }
      await new Promise((res) => setTimeout(res, 600))
    } catch (e) {
      errors.push(`#${i.name} ${i.first.slice(0, 60)}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  // Payments: one new combined post per channel next run (claims since the first old post are cleared)
  let payCleared = 0
  if (Number.isFinite(firstPay)) {
    const since = new Date((firstPay - 600) * 1000).toISOString()
    const prefixes = [
      ...(payChannels.has("supplier-payments") && !payReplied.has("supplier-payments") ? ["slack:overcharge:%"] : []),
      ...(payChannels.has("usadrop-supplier-payments") && !payReplied.has("usadrop-supplier-payments") ? ["slack:agreed:%"] : []),
    ]
    for (const p of prefixes) {
      const { data } = await db.from("todos").delete().like("auto_key", p).gte("done_at", since).select("auto_key")
      payCleared += (data || []).length
    }
  }
  const left = todo.length - deleted
  return NextResponse.json({ deleted, left, paused: await slackPaused(), payment_claims_cleared: payCleared, kept_because_people_replied: summary(items).kept_because_people_replied, errors, next: left ? "POST ?apply=1 again" : "POST ?run=1 to post what's still open" })
}
