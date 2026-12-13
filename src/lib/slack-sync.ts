// Slack → dashboard (server only). Owner, 13 Dec 2026: "the dashboard and slack channels should work in sync … one living
// thing for all the chats". The bot already posts dashboard events INTO Slack; this reads every bot thread BACK:
//   - ✅ on the post (done), how many people replied, the last reply and when
//   - saved in sync_status "slack-thread-state", shown on Workflows (all) and on USAdrop's Issues page (usadrop- only)
//   - USAdrop Issues threads: every human reply in Slack is added to the issue's messages on the page, and ✅ in Slack
//     marks the issue "done by supplier". Each reply is CLAIMED with the same key the Slack poster uses
//     ("slack:issue:<id>:msg:<at>"), so it is never posted back into Slack (no echo, no duplicate).
// ShipGoods has no dashboard login: their channels are one way (our info → ShipGoods); their replies and ✅ only show
// here for us. Price requests and quality checks keep their own sync (Price Deductions, Quality Checks pages).
import { getServiceClient } from "./supabase"
import { slackApi } from "./coach-report"
import { channelNameOf } from "./slack-channels"
import { loadThreads } from "./tracking-slack"

const KV = "slack-thread-state"
const DONE = ["white_check_mark", "heavy_check_mark", "ballot_box_with_check"]
const MAX_READS = 80 // per run (Slack allows ~50 thread reads a minute; spaced below)
const KEEP_DAYS = 45

export type ThreadState = {
  key: string
  kind: "order" | "issue" | "dispute"
  channel: string
  channel_name: string | null
  ts: string
  label: string // "#1145 | Walsh & Farley" or "Issue #12: …" or "Dispute …"
  topic: string // what the thread is about (issue / reason)
  opened_at: string | null
  done: boolean // ✅ on the post
  replies: number // human replies
  last_reply: string | null
  last_reply_at: string | null
  checked_at: string | null
  url: string
}

type Msg = { ts: string; user?: string; bot_id?: string; subtype?: string; text?: string; reactions?: { name: string }[] }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const iso = (ts: string) => new Date(Number(ts) * 1000).toISOString()
const team = () => process.env.SLACK_TEAM_ID || "T0CF6LFUYQH"
const threadUrl = (channel: string, ts: string) => `https://app.slack.com/client/${team()}/${channel}/thread/${channel}-${ts}`

export async function loadThreadState(): Promise<ThreadState[]> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", KV).maybeSingle()
  return ((data?.result as { threads?: ThreadState[] } | null)?.threads || [])
}

// Every bot thread we know of (orders, address errors, refunds, tracking; USAdrop issues; disputes)
async function knownThreads(): Promise<Omit<ThreadState, "done" | "replies" | "last_reply" | "last_reply_at" | "checked_at">[]> {
  const db = getServiceClient()
  const out: Omit<ThreadState, "done" | "replies" | "last_reply" | "last_reply_at" | "checked_at">[] = []
  const orders = await loadThreads()
  for (const [k, t] of Object.entries(orders)) {
    out.push({ key: `order:${k}`, kind: "order", channel: t.channel, channel_name: channelNameOf(t.channel), ts: t.ts, label: `#${t.order} | ${t.store}`, topic: String(t.issue || "").replace(/_/g, " "), opened_at: t.opened_at || null, url: threadUrl(t.channel, t.ts) })
  }
  const kv = await db.from("sync_status").select("key,result").in("key", ["supplier-issue-threads", "dispute-threads"])
  const issues = ((kv.data || []).find((r) => r.key === "supplier-issue-threads")?.result as { threads?: Record<string, { channel: string; ts: string }> } | null)?.threads || {}
  const ids = Object.keys(issues).map(Number).filter(Boolean)
  const info = new Map<string, { problem: string; product_name: string; order_number: string | null; created_at: string }>()
  if (ids.length) {
    const r = await db.from("supplier_issues").select("id,problem,product_name,order_number,created_at").in("id", ids)
    for (const x of (r.data || []) as { id: number; problem: string; product_name: string; order_number: string | null; created_at: string }[]) info.set(String(x.id), x)
  }
  for (const [id, t] of Object.entries(issues)) {
    const i = info.get(id)
    out.push({ key: `issue:${id}`, kind: "issue", channel: t.channel, channel_name: channelNameOf(t.channel), ts: t.ts, label: `Issue #${id}${i?.order_number ? ` · #${String(i.order_number).replace(/^#/, "")}` : ""}${i ? ` · ${i.product_name.slice(0, 60)}` : ""}`, topic: i?.problem || "issue", opened_at: i?.created_at || null, url: threadUrl(t.channel, t.ts) })
  }
  const disputes = ((kv.data || []).find((r) => r.key === "dispute-threads")?.result as { threads?: Record<string, { channel: string; ts: string; opened_at: string }> } | null)?.threads || {}
  for (const [k, t] of Object.entries(disputes)) {
    out.push({ key: `dispute:${k}`, kind: "dispute", channel: t.channel, channel_name: channelNameOf(t.channel), ts: t.ts, label: `Dispute · ${k.split(":")[0]}`, topic: "dispute", opened_at: t.opened_at || null, url: threadUrl(t.channel, t.ts) })
  }
  return out
}

export async function syncSlackThreads(): Promise<{ read: number; issueReplies: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { read: 0, issueReplies: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const db = getServiceClient()
  const errors: string[] = []
  const prev = new Map((await loadThreadState()).map((t) => [t.key, t]))
  const cutoff = Date.now() - KEEP_DAYS * 86400000
  const all = (await knownThreads()).filter((t) => !t.opened_at || Date.parse(t.opened_at) >= cutoff)
  const merged: ThreadState[] = all.map((t) => ({ done: false, replies: 0, last_reply: null, last_reply_at: null, checked_at: null, ...(prev.get(t.key) || {}), ...t }))
  // Read the open ones, least recently checked first (done threads are read again once a day, in case ✅ was removed)
  const due = merged
    .filter((t) => !t.done || !t.checked_at || Date.now() - Date.parse(t.checked_at) > 86400000)
    .sort((a, b) => (a.checked_at || "").localeCompare(b.checked_at || ""))
    .slice(0, MAX_READS)
  let read = 0, issueReplies = 0
  for (const t of due) {
    const r = await readThread(t, errors)
    if (r === "ratelimited") break
    if (r === "error") continue
    read++
    issueReplies += r
    await sleep(1100)
  }
  const { error } = await db.from("sync_status").upsert({ key: KV, ran_at: new Date().toISOString(), ok: true, result: { threads: merged } }, { onConflict: "key" })
  if (error) errors.push(error.message)
  return { read, issueReplies, errors }
}

// Read one thread from Slack into its state (✅, replies, last reply); USAdrop Issues: replies and ✅ onto the page.
// Returns how many Slack replies were added to an issue, or "error" / "ratelimited".
async function readThread(t: ThreadState, errors: string[]): Promise<number | "error" | "ratelimited"> {
  const db = getServiceClient()
  let added = 0
    let msgs: Msg[]
    try {
      msgs = ((await slackApi("conversations.replies", { channel: t.channel, ts: t.ts, limit: 200 }, false)).messages || []) as Msg[]
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e)
      if (/ratelimited/.test(m)) return "ratelimited"
      errors.push(`${t.label}: ${m}`)
      return "error"
    }
    const root = msgs.find((m) => m.ts === t.ts)
    const humans = msgs.filter((m) => m.ts !== t.ts && !m.bot_id && !m.subtype && m.user)
    const last = humans[humans.length - 1]
    t.done = (root?.reactions || []).some((r) => DONE.includes(r.name))
    t.replies = humans.length
    t.last_reply = last?.text ? last.text.slice(0, 300) : null
    t.last_reply_at = last ? iso(last.ts) : null
    t.checked_at = new Date().toISOString()

    // USAdrop Issues: Slack replies and ✅ go into the issue on the page
    if (t.kind === "issue") {
      const id = t.key.slice("issue:".length)
      const add: { by: string; text: string; at: string }[] = []
      for (const m of humans) {
        const at = iso(m.ts)
        const { error } = await db.from("todos").insert({ auto_key: `slack:issue:${id}:msg:${at}`.slice(0, 250), label: `USAdrop issue #${id}: Slack reply added to the page`, source: "auto", date: at.slice(0, 10), done: true, done_at: new Date().toISOString() })
        if (!error) add.push({ by: "Slack", text: String(m.text || "").slice(0, 2000), at })
      }
      let doneNow = false
      if (t.done) {
        const { error } = await db.from("todos").insert({ auto_key: `slack:issue:${id}:slackdone`, label: `USAdrop issue #${id}: ✅ in Slack`, source: "auto", date: new Date().toISOString().slice(0, 10), done: true, done_at: new Date().toISOString() })
        doneNow = !error
      }
      if (add.length || doneNow) {
        const cur = await db.from("supplier_issues").select("messages,status").eq("id", Number(id)).maybeSingle()
        if (cur.data) {
          const msgsNow = [...((cur.data.messages as { by: string; text: string; at: string }[] | null) || []), ...add, ...(doneNow ? [{ by: "Slack", text: "✅ marked done in Slack", at: new Date().toISOString() }] : [])]
          // claim the "done" note too, so the Slack poster doesn't post it back
          if (doneNow) await db.from("todos").insert({ auto_key: `slack:issue:${id}:msg:${msgsNow[msgsNow.length - 1].at}`.slice(0, 250), label: `USAdrop issue #${id}: ✅ note (from Slack)`, source: "auto", date: new Date().toISOString().slice(0, 10), done: true, done_at: new Date().toISOString() })
          const patch: Record<string, unknown> = { messages: msgsNow }
          if (doneNow) { patch.supplier_done = true; if (cur.data.status !== "resolved") patch.status = "waiting_owner" }
          const up = await db.from("supplier_issues").update(patch).eq("id", Number(id))
          if (up.error) errors.push(`issue #${id}: ${up.error.message}`)
          else added = add.length
        }
      }
    }
  return added
}

// Slack events (src/app/api/slack/events): a reply or ✅ in one thread → read that thread now, save its state
export async function syncOneThread(channel: string, threadTs: string): Promise<{ found: boolean; added?: number; errors: string[] }> {
  const errors: string[] = []
  const known = (await knownThreads()).find((t) => t.channel === channel && t.ts === threadTs)
  if (!known) return { found: false, errors }
  const state = await loadThreadState()
  const i = state.findIndex((t) => t.key === known.key)
  const t: ThreadState = { done: false, replies: 0, last_reply: null, last_reply_at: null, checked_at: null, ...(i >= 0 ? state[i] : {}), ...known }
  const r = await readThread(t, errors)
  if (typeof r !== "number") return { found: true, errors }
  // Save on top of the latest copy (another event may have written in between)
  const fresh = await loadThreadState()
  const j = fresh.findIndex((x) => x.key === t.key)
  if (j >= 0) fresh[j] = t
  else fresh.push(t)
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KV, ran_at: new Date().toISOString(), ok: true, result: { threads: fresh } }, { onConflict: "key" })
  if (error) errors.push(error.message)
  return { found: true, added: r, errors }
}
