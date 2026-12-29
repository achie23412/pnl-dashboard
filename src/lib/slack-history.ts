// Reads the supplier chats in Slack, never posts (server only). Used by Slack Overview and /api/slack/history.
// Slack allows about 50 thread reads a minute. A thread it refuses used to come back as "no replies", so an answered message
// looked unanswered (29 Dec 2026: 45 of 325 threads). Now: wait and try again, reuse a thread that hasn't changed, and what
// still couldn't be read in time is marked `unread`, never "no answer".
import { getServiceClient } from "@/lib/supabase"
import { slackApi } from "@/lib/coach-report"
import { channelId } from "@/lib/slack-channels"
import { knowPeople, sideOf } from "@/lib/slack-cases"
import type { Channel, Msg } from "@/lib/slack-overview-rules"

type Raw = {
  ts: string; user?: string; bot_id?: string; subtype?: string; text?: string; reply_count?: number; latest_reply?: string
  username?: string; bot_profile?: { name?: string }; user_profile?: { display_name?: string; real_name?: string }
  files?: { name?: string; filetype?: string }[]; reactions?: { name: string; users?: string[] }[]
}
type Person = { id: string; name: string }
export type SavedThreads = Record<string, { n: number; last: string; replies: Msg[] }>
const EYES = "eyes" // 👀 from the supplier = they are working on it (owner, 29 Dec 2026)
const LOOK_AGAIN = 25 // the newest ones only, and without waiting: the other Slack jobs need the same read limit
const TICKS = ["white_check_mark", "heavy_check_mark", "ballot_box_with_check"]
const SECRET = /passw(or|oo)r?d|wachtwoord|\blog\s?in\s*:/i
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function readSlackChats({ names, days, saved = {}, budgetMs = 90_000, wait = 10_000 }: { names: string[]; days: number; saved?: SavedThreads; budgetMs?: number; wait?: number }): Promise<{ channels: Channel[]; threads: SavedThreads; unread: number }> {
  const stop = Date.now() + budgetMs
  const oldest = String(Math.floor(Date.now() / 1000 - days * 86400))
  const call = async <T,>(method: string, body: Record<string, unknown>): Promise<T> => {
    for (;;) {
      try { return (await slackApi(method, body, false)) as T } catch (e) {
        if (!/ratelimited/.test(errText(e)) || Date.now() + wait > stop) throw e
        await sleep(wait)
      }
    }
  }
  const roots = new Map<string, Raw[]>()
  const out: Channel[] = await Promise.all(names.map(async (name) => {
    try {
      const id = await channelId(name), msgs: Raw[] = []
      let cursor = ""
      for (let page = 0; page < 10; page++) {
        const j = await call<{ messages?: Raw[]; response_metadata?: { next_cursor?: string } }>("conversations.history", { channel: id, oldest, limit: 200, ...(cursor ? { cursor } : {}) })
        msgs.push(...(j.messages || []))
        cursor = j.response_metadata?.next_cursor || ""
        if (!cursor) break
      }
      roots.set(name, msgs.sort((a, b) => a.ts.localeCompare(b.ts)))
      return { name, id, messages: [] }
    } catch (e) {
      return { name, id: "", messages: [], error: errText(e) }
    }
  }))

  // The threads, newest first, four at a time
  const threads: SavedThreads = {}, raw = new Map<string, Raw[]>(), failed = new Set<string>()
  const todo: { key: string; id: string; m: Raw; look?: boolean }[] = [], again: typeof todo = []
  for (const c of out) for (const m of roots.get(c.name) || []) if ((m.reply_count || 0) > 0) {
    const key = `${c.id}|${m.ts}`, old = saved[key]
    if (old && old.n === m.reply_count && old.last === (m.latest_reply || "")) {
      threads[key] = old
      // Nothing new was written, but they can have put 👀 or a tick on our last question in it: looked at again, after the rest
      if (old.replies.length && old.replies[old.replies.length - 1].side !== "supplier") again.push({ key, id: c.id, m, look: true })
    } else todo.push({ key, id: c.id, m })
  }
  for (const l of [todo, again]) l.sort((a, b) => b.m.ts.localeCompare(a.m.ts))
  todo.push(...again.slice(0, LOOK_AGAIN))
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let t = todo.shift(); t; t = todo.shift()) {
      try {
        const ask = { channel: t.id, ts: t.m.ts, limit: 200 }
        const r = t.look ? ((await slackApi("conversations.replies", ask, false)) as { messages?: Raw[] }) : await call<{ messages?: Raw[] }>("conversations.replies", ask)
        raw.set(t.key, (r.messages || []).filter((x) => x.ts !== t!.m.ts))
      } catch { if (!threads[t.key]) failed.add(t.key) } // read before = that copy stays
    }
  }))

  // Who wrote it: every writer is looked up first, like the bot does (owner, 20 Dec 2026: Kevin, Becky and Angel showed as
  // "unknown" here). This can add people to the bot's list (sync_status "slack-people")
  await knowPeople([...Array.from(roots.values()).flat(), ...Array.from(raw.values()).flat()]).catch(() => null)
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", "slack-people").maybeSingle()
  const people = new Map(((data?.result as { people?: Person[] } | null)?.people || []).map((p) => [p.id, p.name]))
  const theirs = (m: Raw, names: string[]) => (m.reactions || []).some((r) => names.includes(r.name) && (r.users || []).some((u) => sideOf(u) === "supplier")) || undefined
  const row = (m: Raw): Msg => {
    const bot = !!m.bot_id || m.subtype === "bot_message", text = (m.text || "").slice(0, 1500)
    return {
      ts: m.ts, at: new Date(Number(m.ts) * 1000).toISOString(), subtype: m.subtype || undefined,
      who: bot ? m.bot_profile?.name || m.username || "bot" : people.get(m.user || "") || m.user_profile?.display_name || m.user_profile?.real_name || m.user || "?",
      side: bot ? "bot" : sideOf(m.user), text: SECRET.test(text) ? "(login details, not shown here)" : text, files: (m.files || []).map((f) => f.name || f.filetype || "file"),
      tick: theirs(m, TICKS), eyes: theirs(m, [EYES]),
    }
  }
  for (const c of out) for (const m of roots.get(c.name) || []) {
    const key = `${c.id}|${m.ts}`, got = raw.get(key)
    if (got) threads[key] = { n: m.reply_count || 0, last: m.latest_reply || "", replies: got.map(row) }
    c.messages.push({ ...row(m), reply_count: m.reply_count || 0, replies: threads[key]?.replies || [], unread: failed.has(key) || undefined })
  }
  return { channels: out, threads, unread: failed.size }
}
