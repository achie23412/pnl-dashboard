// Weekly HIGH COST message (server only). Owner, 20 Dec 2026, Slack read-back: #usadrop-price-deductions had ≈35 HIGH COST
// posts (one per product) and 0 replies. Now one message per supplier per week (text: cost-week-text.ts) with every open
// HIGH COST product as a numbered line. Posted Monday from 09:00 Amsterdam (any later day of the week if Monday was
// missed); lines still open come back the next Monday. A HIGH COST product is no longer posted on its own
// (slack-cases.ts syncToSlack); products posted on their own before keep their old thread too.
// The supplier answers in the thread per line ("1. 34.10", "2 can't, fabric price"): each answer goes to that product's
// case like an answer in its own thread. An answer without line numbers goes on Keano's To-do. No answer at all after 3
// days: one "Still waiting" in the thread, then (a day later) a To-do line for Keano. The pause stops it all.
import { getServiceClient } from "./supabase"
import { slackApi, slackPaused } from "./coach-report"
import { openCases, patchCase, setCaseData, claim, unclaim, applyReplyTo, parseWords, parseReply, knowPeople, sideOf, topicChannel, SUPPLIER_NAME, NEW_SLACK_MESSAGES, tagSupplier, type Case, type Supplier } from "./slack-cases"
import { isPersonMsg } from "./slack-channel-read"
import { weekText, numberedAnswers, isoWeek, weekReminder, WEEK_REMIND_HOURS, type WeekLine } from "./cost-week-text"
import { COST_LIMIT_PCT } from "./case-costs"

const db = () => getServiceClient()
const MAX_LINES = 60
const brand = (s: string | null) => (s === "LUMEGLASSES" ? "Lumé" : s || "")
const field = (c: Case, k: string) => c.fields.find((f) => f.k === k)?.v || ""
export const isWeeklyCost = (c: Pick<Case, "kind" | "fields">) => c.kind === "cost" && c.fields.some((f) => f.k === "Mode" && f.v === "high")

type Sent = { week: string; channel: string; ts: string; items: { n: number; id: number }[]; read_until?: string; loose?: { ts: string; text: string; link: string }[]; answered?: boolean; reminded_at?: string }
type State = { current?: Sent; previous?: Sent }
const key = (s: Supplier) => `cost-week:${s}`

export async function loadCostWeek(s: Supplier): Promise<State> {
  const { data } = await db().from("sync_status").select("result").eq("key", key(s)).maybeSingle()
  return (data?.result as State | null) || {}
}
const save = (s: Supplier, st: State) => db().from("sync_status").upsert({ key: key(s), ran_at: new Date().toISOString(), ok: true, result: st }, { onConflict: "key" })

// Monday 09:00 Amsterdam or later in the same week
function dueThisWeek(now: Date): boolean {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]))
  return parts.weekday !== "Mon" || Number(parts.hour) >= 9
}

export async function syncCostWeek(): Promise<{ posted: string[]; answers: number; errors: string[] }> {
  const posted: string[] = [], errors: string[] = []
  let answers = 0
  if (!NEW_SLACK_MESSAGES) return { posted, answers, errors } // waits for Keano's OK on the text (slack-cases.ts)
  if (await slackPaused()) return { posted, answers, errors }
  const wk = isoWeek(new Date())
  const all = (await openCases(["cost"])).filter((c) => isWeeklyCost(c) && c.status === "waiting_supplier")
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) {
    try {
      const st = await loadCostWeek(s)
      // 1) This week's message
      if (st.current?.week !== wk.key && dueThisWeek(new Date())) {
        const cases = all.filter((c) => c.supplier === s)
          .sort((a, b) => parseFloat(field(b, "Cost share")) - parseFloat(field(a, "Cost share")))
          .slice(0, MAX_LINES)
        // Once per supplier per week, also when two runs get here at the same moment (audit, 20 Dec 2026)
        const weekKey = `slack:cost-week:${s}:${wk.key}`
        if (cases.length && (await claim(weekKey, `${SUPPLIER_NAME[s]} weekly HIGH COST message (${wk.key})`))) {
          const lines: WeekLine[] = cases.map((c) => ({ product: c.product || c.title.replace(/\s*\(.*$/, ""), store: brand(c.store), quotation: field(c, "We pay"), canDo: field(c, "Needs") || "a lower price" }))
          const channel = await topicChannel({ kind: "cost", supplier: s })
          const text = weekText(s === "usadrop" ? SUPPLIER_NAME[s] : null, wk.week, lines, COST_LIMIT_PCT)
          const j = (await slackApi("chat.postMessage", { channel, text: `${text}\n${tagSupplier(s)}`.trim(), unfurl_links: false, unfurl_media: false }, true).catch(async (e) => { await unclaim(weekKey); throw e })) as { ts?: string }
          if (!j.ts) { await unclaim(weekKey); throw new Error("Slack returned no message id") }
          const sent: Sent = { week: wk.key, channel, ts: j.ts, items: cases.map((c, i) => ({ n: i + 1, id: c.id })), read_until: j.ts }
          st.previous = st.current
          st.current = sent
          await save(s, st)
          for (let i = 0; i < cases.length; i++) {
            const c = cases[i]
            await setCaseData(c.id, { week: { key: wk.key, channel, ts: j.ts, n: i + 1 } })
          }
          posted.push(`${SUPPLIER_NAME[s]}: ${cases.length} lines`)
        }
      }
      // 2) Answers in this week's and last week's thread
      for (const which of ["current", "previous"] as const) {
        const sent = st[which]
        if (!sent) continue
        type Msg = Parameters<typeof knowPeople>[0][number] & { ts: string; user?: string; text?: string; bot_id?: string; subtype?: string }
        const r = (await slackApi("conversations.replies", { channel: sent.channel, ts: sent.ts, oldest: sent.read_until || sent.ts, limit: 200 }, false)) as { messages?: Msg[] }
        const msgs = (r.messages || []).filter((m) => m.ts !== sent.ts && Number(m.ts) > Number(sent.read_until || sent.ts) && isPersonMsg(m))
        if (!msgs.length) continue
        await knowPeople(msgs).catch(() => null)
        let until = sent.read_until || sent.ts
        for (const m of msgs.sort((a, b) => Number(a.ts) - Number(b.ts))) {
          const side = sideOf(m.user)
          if (side === "unknown") break // read again next run, once Slack tells us who wrote it
          until = m.ts
          if (side !== "supplier") continue // our own notes in the thread
          sent.answered = true
          const { answers: got, loose } = numberedAnswers(m.text || "", sent.items.length)
          for (const a of got) {
            const id = sent.items.find((x) => x.n === a.n)?.id
            const c = id ? all.find((x) => x.id === id) || (await db().from("slack_cases").select("*").eq("id", id).maybeSingle()).data as Case | null : null
            if (!c || c.closed_at) continue
            const p = applyReplyTo(c, { ...parseWords(a.text), ...parseReply(a.text), raw: a.text }, true, undefined)
            await patchCase(c, { ...(p || { needs_look: true }), by: SUPPLIER_NAME[s], log: `${SUPPLIER_NAME[s]} (weekly list, line ${a.n}): ${a.text.slice(0, 300)}`, supplier_replied_at: new Date(Number(m.ts) * 1000).toISOString(), overdue: false })
            answers++
          }
          if (loose && !got.length) {
            const link = `https://slack.com/archives/${sent.channel}/p${m.ts.replace(".", "")}?thread_ts=${sent.ts}&cid=${sent.channel}`
            sent.loose = [...(sent.loose || []), { ts: m.ts, text: loose.slice(0, 300), link }].slice(-20)
          }
        }
        sent.read_until = until
        await save(s, st)
      }
      // 3) No answer at all after 3 days: one "Still waiting" in the thread; a day later it goes on Keano's To-do
      const cur = st.current
      const remindKey = `slack:cost-week:${s}:${cur?.week}:reminder`
      if (cur && !cur.answered && !cur.reminded_at && Date.now() - Number(cur.ts) * 1000 > WEEK_REMIND_HOURS * 3600e3 && (await claim(remindKey, `${SUPPLIER_NAME[s]} weekly HIGH COST reminder (${cur.week})`))) {
        await slackApi("chat.postMessage", { channel: cur.channel, thread_ts: cur.ts, text: weekReminder(cur.items.length), unfurl_links: false }, true).catch(async (e) => { await unclaim(remindKey); throw e })
        cur.reminded_at = new Date().toISOString()
        await save(s, st)
      }
    } catch (e) { errors.push(`${SUPPLIER_NAME[s]}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { posted, answers, errors }
}
