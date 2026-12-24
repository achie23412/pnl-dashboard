// Questions in Slack that wait for OUR answer (server only). Owner, 20 Dec 2026, Slack read-back: 12 supplier questions
// ("please confirm", "can we send out size 45", "which store is it?") waited 3–10 days, and 6 of Angel's questions in
// #cs-angel got no reply. Idea taken from escalation bots (written here ourselves): a question nobody of us answered goes
// on the To-do, and leaves it by itself once one of us replies in that thread or puts ✅ on the message.
//
//   - the supplier asks (any supplier chat) and none of us replied for 12 hours → To-do. Order chats: for Angel;
//     prices, payments and discussions: for Keano
//   - Angel asks in #cs-angel and nobody replied for 24 hours → To-do for Keano
//   - only questions of the last 7 days, also in a thread that started up to 30 days ago (audit, 22 Dec 2026)
//   - a thread of an open case that already waits on us (Keano, customer service, the customer) is left out: that case
//     has its own To-do
//
// Reading only: nothing is posted. Runs in the 15-minute case run; a thread is read again only when it has new replies.
import { getServiceClient } from "./supabase"
import { slackApi } from "./coach-report"
import { channelId, TOPICS, channelName, TEAM_CHANNELS } from "./slack-channels"
import { knowPeople, sideOf, ANGEL } from "./slack-cases"
import { isPersonMsg } from "./slack-channel-read"
import { asksUs } from "./slack-words"
import { hasNews, keepChat } from "./case-rules"

const KV = "slack-asks"
const DAYS = 7
const THREAD_DAYS = 30 // Slack lists a thread by its first message, not by its newest reply
const MAX_PAGES = 5 // of 200 messages, per chat
const WAIT_SUPPLIER_H = 12
const WAIT_ANGEL_H = 24
const MAX_THREAD_READS = 30 // per run, all chats together (Slack allows ~50 a minute); the rest next run
const DONE = ["white_check_mark", "heavy_check_mark", "ballot_box_with_check"]
// Chats where Angel answers (orders, sizes, quality); the rest (prices, payments, discussions) are Keano's
const ANGEL_TOPICS = ["address-errors", "open-orders", "order-updates", "quality-check", "sizing"]

type Msg = {
  ts: string; user?: string; bot_id?: string; subtype?: string; text?: string; thread_ts?: string; reply_count?: number; latest_reply?: string
  team?: string; user_team?: string; user_profile?: { display_name?: string; real_name?: string; name?: string; team?: string; is_restricted?: boolean; is_ultra_restricted?: boolean }
  reactions?: { name: string; users?: string[] }[]
}
// The last message a person wrote in a thread (or the message itself when it has no replies)
type Last = { ts: string; user: string; text: string; ticked: boolean }
type State = { threads: Record<string, { latest: string; last: Last | null }>; asks: Ask[]; errors?: string[] }
export type Ask = {
  key: string; channel: string; chat: string; thread_ts: string; ts: string; at: string; link: string
  from: "USAdrop" | "ShipGoods" | "Angel"; text: string; forWho: "Angel" | "Keano"
}

const db = () => getServiceClient()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ticked = (m: Msg) => (m.reactions || []).some((r) => DONE.includes(r.name))
const lastPerson = (msgs: Msg[]): Last | null => {
  const p = msgs.filter(isPersonMsg).sort((a, b) => Number(a.ts) - Number(b.ts)).pop()
  return p && p.user ? { ts: p.ts, user: p.user, text: (p.text || "").slice(0, 1500), ticked: ticked(p) } : null
}

export async function loadAsks(): Promise<Ask[] | null> {
  const { data, error } = await db().from("sync_status").select("result").eq("key", KV).maybeSingle()
  if (error) return null
  return ((data?.result as State | null)?.asks) || []
}

export async function findAsks(): Promise<{ asks: number; read: number; errors: string[] }> {
  const errors: string[] = []
  const last = await db().from("sync_status").select("result").eq("key", KV).maybeSingle()
  const prev = (last.data?.result as State | null) || { threads: {}, asks: [] }
  const threads: State["threads"] = {}
  const asks: Ask[] = []
  const oldest = String(Math.floor(Date.now() / 1000 - THREAD_DAYS * 86400))
  const recent = Date.now() / 1000 - DAYS * 86400
  let reads = 0
  // Threads of open cases that already wait on us have their own To-do
  const { data: waiting, error: waitError } = await db().from("slack_cases").select("channel,ts,data").is("closed_at", null).in("status", ["waiting_keano", "waiting_cs", "waiting_customer"]).limit(1000)
  // One of the two not read: nothing is saved over the last list, or open questions dropped off the To-do (audit, 22 Dec 2026)
  const notRead = last.error || waitError
  if (notRead) return { asks: prev.asks.length, read: 0, errors: [`not checked: ${notRead.message}`] }
  const skip = new Set((waiting || []).flatMap((c) => {
    const th = (c.data as { thread?: { channel?: string; ts?: string } } | null)?.thread
    return [`${c.channel}:${c.ts}`, ...(th?.channel && th.ts ? [`${th.channel}:${th.ts}`] : [])]
  }))
  // Our out-of-stock messages: an answer the automation handled (the case closed after it) or that is on Supplier chats to
  // be read isn't a question for the To-do. Any other question in those threads is.
  const { data: stock } = await db().from("slack_cases").select("channel,ts,needs_look,closed_at").eq("kind", "stock").limit(1000)
  const stockBy = new Map(((stock || []) as { channel: string | null; ts: string | null; needs_look: boolean | null; closed_at: string | null }[]).map((c) => [`${c.channel}:${c.ts}`, c]))
  const handled = (key: string, last: string) => { const c = stockBy.get(key); return !!c && (!!c.needs_look || (!!c.closed_at && Date.parse(c.closed_at) >= Number(last) * 1000)) }
  const chats = [
    ...TOPICS.flatMap((t) => (["usadrop", "shipgoods"] as const).map((s) => ({ name: channelName(t, s), topic: t as string, supplier: s }))),
    ...TEAM_CHANNELS.map((name) => ({ name, topic: name, supplier: null })),
  ]
  for (const ch of chats) {
    let id: string
    try { id = await channelId(ch.name) } catch { continue } // the bot isn't in this chat: the channel check reports that
    try {
      const all: Msg[] = []
      let cursor: string | undefined
      for (let page = 0; page < MAX_PAGES; page++) {
        if (page) await sleep(1100) // Slack allows about 50 reads a minute
        const r = await slackApi("conversations.history", { channel: id, oldest, limit: 200, ...(cursor ? { cursor } : {}) }, false)
        all.push(...((r.messages || []) as Msg[]))
        cursor = (r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || undefined
        if (!cursor) break
      }
      const hist = all.filter((m) => hasNews(m, recent))
      const found: { root: Msg; last: Last }[] = []
      const writers: Msg[] = []
      const open = (l: Last | null | undefined) => !!l && !l.ticked && !!asksUs(l.text)
      // Threads to read: new replies since last time, or still an open question (a ✅ on a reply doesn't change
      // latest_reply). Open questions first, so a ✅ clears the To-do in the next run even on a busy day.
      const toRead = hist.filter((m) => (m.reply_count || 0) > 0)
        .filter((m) => { const was = prev.threads[`${id}:${m.ts}`]; return !was || was.latest !== m.latest_reply || open(was.last) })
        .sort((a, b) => Number(open(prev.threads[`${id}:${b.ts}`]?.last)) - Number(open(prev.threads[`${id}:${a.ts}`]?.last)))
      const fresh = new Map<string, Last | null>()
      for (const m of toRead) {
        if (reads >= MAX_THREAD_READS) break
        reads++
        const rep = ((await slackApi("conversations.replies", { channel: id, ts: m.ts, limit: 200 }, false)).messages || []) as Msg[]
        writers.push(...rep)
        fresh.set(m.ts, lastPerson(rep))
      }
      for (const m of hist) {
        if (m.subtype && !isPersonMsg(m) && !m.bot_id) continue // joins, topic changes
        const key = `${id}:${m.ts}`
        let last: Last | null
        if ((m.reply_count || 0) > 0) {
          const was = prev.threads[key]
          if (fresh.has(m.ts)) last = fresh.get(m.ts) || null
          else if (was) last = was.last
          else continue // not read yet: next run
          threads[key] = { latest: fresh.has(m.ts) ? m.latest_reply || m.ts : was!.latest, last }
        } else {
          writers.push(m)
          last = lastPerson([m])
        }
        // A bot reminder is news in the thread, but the question under it can be older than 7 days
        if (last && Number(last.ts) >= recent && !skip.has(key)) found.push({ root: m, last })
      }
      await knowPeople(writers as Parameters<typeof knowPeople>[0]).catch(() => null)
      for (const { root, last } of found) {
        if (last.ticked || handled(`${id}:${root.ts}`, last.ts)) continue
        const hours = (Date.now() / 1000 - Number(last.ts)) / 3600
        const q = asksUs(last.text)
        if (!q) continue
        const link = `https://slack.com/archives/${id}/p${last.ts.replace(".", "")}${root.ts !== last.ts ? `?thread_ts=${root.ts}&cid=${id}` : ""}`
        const base = { key: `slack-ask:${id}:${last.ts}`, channel: id, chat: ch.name, thread_ts: root.ts, ts: last.ts, at: new Date(Number(last.ts) * 1000).toISOString(), link, text: q }
        if (ch.supplier) {
          // The supplier asked (never a writer we don't know: that one waits until Slack tells us who it is)
          if (sideOf(last.user) !== "supplier" || hours < WAIT_SUPPLIER_H) continue
          asks.push({ ...base, from: ch.supplier === "usadrop" ? "USAdrop" : "ShipGoods", forWho: ANGEL_TOPICS.includes(ch.topic) ? "Angel" : "Keano" })
        } else if (last.user === ANGEL && hours >= WAIT_ANGEL_H) {
          asks.push({ ...base, from: "Angel", forWho: "Keano" })
        }
      }
    } catch (e) {
      errors.push(`#${ch.name}: ${e instanceof Error ? e.message : String(e)}`)
      keepChat(id, prev, { threads, asks }) // this chat couldn't be read now: its open questions stay on the To-do
    }
  }
  asks.sort((a, b) => a.at.localeCompare(b.at))
  await db().from("sync_status").upsert({ key: KV, ran_at: new Date().toISOString(), ok: !errors.length, result: { threads, asks, ...(errors.length ? { errors } : {}) } }, { onConflict: "key" })
  return { asks: asks.length, read: reads, errors }
}
