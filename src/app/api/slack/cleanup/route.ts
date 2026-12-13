import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { postText, slackApi } from "@/lib/coach-report"
import { TOPICS, TEAM_CHANNELS, channelId, channelName, type Supplier } from "@/lib/slack-channels"
import { update } from "@/lib/slack-format"

export const dynamic = "force-dynamic"
export const maxDuration = 300

// Owner, 13 Dec 2026: "clean up the slack channel threads, no duplicates". Finds the bot's top-level posts that are about
// the SAME order (or product) in the same channel. Per order/product ONE thread stays: the one the dashboard follows
// (its thread id is saved), else the oldest. Each extra post:
//   - has human replies → left alone and reported (people's answers are never deleted)
//   - is about a different issue than the kept thread → its text is first copied into the kept thread as a reply
//   - then the extra post and the bot's own replies under it are deleted (chat.delete: the bot can only delete its own)
// GET = dry run (what would happen). POST ?apply=1 = do it (max 80 deletions per call; run again for the rest).
const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey", "Lumé", "LUMEGLASSES"]
const DAYS = 60

type Msg = { ts: string; text?: string; bot_id?: string; subtype?: string; reply_count?: number; reply_users?: string[]; thread_ts?: string }
type Item = { ts: string; text: string; replies: number; humanReplies: boolean; key: string; issue: string }

const clean = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
function keyOf(raw: string): string | null {
  const t = clean(raw)
  if (/HOW THIS CHANNEL WORKS|Pinned · how this channel works/i.test(t)) return null
  const p = t.match(/^(?:Price deduction|Volume price request|Quality check): (.+) \(([^()]+)\)(?:,|$)/m)
  if (p) return `product|${p[2].trim()}|${p[1].trim().toLowerCase()}`
  // new 4-line format: "emoji *ISSUE* · `Product title | Store`" (orders use "`#1145 | Store | date`", handled below)
  const k = t.match(/`([^`#|][^`|]*) \| ([^`|]+)`/)
  if (k && STORES.includes(k[2].trim())) return `product|${k[2].trim()}|${k[1].trim().toLowerCase()}`
  // 3-line format (13 Dec 2026): ":mag: <url|Wool Coat> (Walsh & Farley) sold 5 times…" (no order number in the line)
  const first = t.split("\n")[0]
  if (!/#\d{3,6}\b/.test(first)) {
    const q = first.match(/^:[a-z_]+: (?:We sold )?(?:<[^|>]+\|([^>]+)>|([^(]+?)) \(([^()]+)\)/)
    const store = q?.[3]?.trim()
    if (q && store && STORES.concat(["Lumé"]).includes(store)) return `product|${store}|${(q[1] || q[2] || "").trim().toLowerCase()}`
  }
  const orders = Array.from(new Set(Array.from(t.matchAll(/#(\d{3,6})\b/g)).map((x) => x[1])))
  if (orders.length !== 1) return null // batch posts (several orders) are not one order's thread
  const store = STORES.find((s) => t.includes(s))
  return store ? `order|${store === "LUMEGLASSES" ? "Lumé" : store}|${orders[0]}` : null
}
// What the post is about: new format "*NO TRACKING*", old format "#1 | Store | date | Issue | …", else the first words
function issueOf(raw: string): string {
  const t = clean(raw)
  const n = t.match(/\*([A-Z][A-Z0-9 ,'&\-/]{2,60})\*/)
  const o = t.split("|")
  const s = n ? n[1] : o.length >= 4 ? o[3] : t.slice(0, 40)
  return s.toLowerCase().replace(/after \d+ (days|h)/, "").replace(/[0-9]/g, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim()
}

async function knownTs(): Promise<Set<string>> {
  const db = getServiceClient()
  const out = new Set<string>()
  const kv = await db.from("sync_status").select("key,result").in("key", ["open-order-threads", "supplier-issue-threads", "dispute-threads", "slack-pinned"])
  for (const r of kv.data || []) {
    const res = r.result as { threads?: Record<string, { ts: string }>; posts?: Record<string, { ts: string }> } | null
    for (const t of Object.values(res?.threads || {})) if (t?.ts) out.add(t.ts)
    for (const t of Object.values(res?.posts || {})) if (t?.ts) out.add(t.ts)
  }
  const flags = await db.from("cs_product_flags").select("data").in("kind", ["qc", "price"])
  for (const f of (flags.data || []) as { data: { slack_ts?: string } | null }[]) if (f.data?.slack_ts) out.add(f.data.slack_ts)
  return out
}

async function scan(botId: string) {
  const names: string[] = []
  for (const t of TOPICS) for (const s of ["shipgoods", "usadrop"] as Supplier[]) names.push(channelName(t, s))
  names.push(...TEAM_CHANNELS)
  const known = await knownTs()
  const oldest = String(Math.floor(Date.now() / 1000 - DAYS * 86400))
  const plan: { channel: string; name: string; key: string; keep: Item; remove: (Item & { move: boolean })[]; kept_with_replies: Item[] }[] = []
  const errors: string[] = []
  for (const name of names) {
    let channel: string
    try { channel = await channelId(name) } catch (e) { errors.push(String(e)); continue }
    const msgs: Msg[] = []
    let cursor: string | undefined
    try {
      for (let page = 0; page < 5; page++) {
        const j = await slackApi("conversations.history", { channel, limit: 200, oldest, ...(cursor ? { cursor } : {}) }, false) as { messages?: Msg[]; response_metadata?: { next_cursor?: string } }
        msgs.push(...(j.messages || []))
        cursor = j.response_metadata?.next_cursor || undefined
        if (!cursor) break
      }
    } catch (e) { errors.push(`#${name}: ${e instanceof Error ? e.message : String(e)}`); continue }
    const groups = new Map<string, Item[]>()
    for (const m of msgs) {
      if (m.bot_id !== botId || m.subtype === "thread_broadcast" || (m.thread_ts && m.thread_ts !== m.ts)) continue
      const key = keyOf(m.text || "")
      if (!key) continue
      const humanReplies = (m.reply_users || []).some((u) => u !== botId) && (m.reply_count || 0) > 0
      const it: Item = { ts: m.ts, text: m.text || "", replies: m.reply_count || 0, humanReplies, key, issue: issueOf(m.text || "") }
      groups.set(key, [...(groups.get(key) || []), it])
    }
    for (const [key, items] of Array.from(groups)) {
      if (items.length < 2) continue
      items.sort((a, b) => Number(a.ts) - Number(b.ts))
      const keep = items.find((i) => known.has(i.ts)) || items.find((i) => i.humanReplies) || items[0]
      const rest = items.filter((i) => i !== keep)
      plan.push({
        channel, name, key, keep,
        remove: rest.filter((i) => !i.humanReplies).map((i) => ({ ...i, move: i.issue !== keep.issue })),
        kept_with_replies: rest.filter((i) => i.humanReplies),
      })
    }
  }
  return { plan, errors }
}

async function botId(): Promise<string> {
  const j = await slackApi("auth.test", {}, false) as { bot_id?: string }
  if (!j.bot_id) throw new Error("auth.test gave no bot_id")
  return j.bot_id
}

const summary = (plan: Awaited<ReturnType<typeof scan>>["plan"]) => ({
  groups: plan.length,
  to_delete: plan.reduce((s, g) => s + g.remove.length, 0),
  to_move_first: plan.reduce((s, g) => s + g.remove.filter((r) => r.move).length, 0),
  kept_because_people_replied: plan.reduce((s, g) => s + g.kept_with_replies.length, 0),
  per_channel: Object.fromEntries(Array.from(new Set(plan.map((g) => g.name))).map((n) => [n, plan.filter((g) => g.name === n).reduce((s, g) => s + g.remove.length, 0)])),
})

export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const { plan, errors } = await scan(await botId())
  return NextResponse.json({
    dry_run: true, ...summary(plan), errors,
    examples: plan.slice(0, 30).map((g) => ({ channel: g.name, key: g.key, keep: g.keep.text.slice(0, 120), remove: g.remove.map((r) => `${r.move ? "[move+delete] " : "[delete] "}${r.text.slice(0, 120)}`), people_replied: g.kept_with_replies.length })),
  })
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  if (req.nextUrl.searchParams.get("apply") !== "1") return NextResponse.json({ error: "Add ?apply=1" }, { status: 400 })
  const bot = await botId()
  const { plan, errors } = await scan(bot)
  let deleted = 0, moved = 0
  outer: for (const g of plan) {
    for (const r of g.remove) {
      if (deleted >= 80) break outer
      try {
        if (r.move) {
          await postText(g.channel, update(`(moved here from a second post of ${new Date(Number(r.ts) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" })})\n${r.text}`), false, undefined, g.keep.ts)
          moved++
        }
        // the bot's own replies under the extra post first, then the post itself
        if (r.replies) {
          const th = await slackApi("conversations.replies", { channel: g.channel, ts: r.ts, limit: 200 }, false) as { messages?: Msg[] }
          for (const m of th.messages || []) if (m.ts !== r.ts && m.bot_id === bot) await slackApi("chat.delete", { channel: g.channel, ts: m.ts }, true)
        }
        await slackApi("chat.delete", { channel: g.channel, ts: r.ts }, true)
        deleted++
        await new Promise((res) => setTimeout(res, 700))
      } catch (e) {
        errors.push(`#${g.name} ${r.ts}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
  const left = summary(plan).to_delete - deleted
  return NextResponse.json({ deleted, moved, left, errors })
}
