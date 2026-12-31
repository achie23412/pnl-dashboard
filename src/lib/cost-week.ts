// One list with lower prices per supplier per week (server only; text: cost-week-text.ts). Owner, 31 Dec 2026: 54 of the 70
// messages with one product each got no answer, so no lower price is asked one by one any more (slack-cases.ts onWeekList):
// 20 or 60 sold, cost too high, the old supplier was cheaper, cheaper on 1688. The 10 that sold most in the last 30 days go
// on the list; what didn't sell isn't asked. Posted on Monday in the supplier's morning (until Wednesday if Monday was
// missed). Lines without an answer come back the next Monday.
// The supplier answers in the thread per line ("1. 34.10", "2 can't, fabric price"): each answer goes to that product's
// case like an answer in its own thread. An answer without line numbers goes on Keano's To-do. No answer at all after 3
// days: one To-do line, no reminder in Slack. The pause stops it all.
import { getServiceClient } from "./supabase"
import { slackApi, slackPaused } from "./coach-report"
import { openCases, patchCase, setCaseData, claim, unclaim, applyReplyTo, parseWords, parseReply, knowPeople, sideOf, topicChannel, onWeekList, SUPPLIER_NAME, tagSupplier, type Case, type Supplier } from "./slack-cases"
import { isPersonMsg } from "./slack-channel-read"
import { weekText, numberedAnswers, isoWeek, WEEK_MAX, type WeekLine } from "./cost-week-text"
import { LINK_FIELD } from "./cheaper-rules"
import { chinaDay, mayPost } from "./slack-nudge"
import { priceUnits } from "./price-slack"
import { normTitle } from "./slack-words"

const db = () => getServiceClient()
const brand = (s: string | null) => (s === "LUMEGLASSES" ? "Lumé" : s === "Helen Downey" ? "Maeve & Shelby" : s || "")
const field = (c: Case, k: string) => c.fields.find((f) => f.k === k)?.v || ""
const money = (v: string) => v.match(/\$\s?\d+(?:\.\d+)?/)?.[0].replace(/\s/g, "") || ""

type Sent = { week: string; channel: string; ts: string; items: { n: number; id: number }[]; read_until?: string; loose?: { ts: string; text: string; link: string }[]; answered?: boolean }
type State = { current?: Sent; previous?: Sent }
const key = (s: Supplier) => `cost-week:${s}`

export async function loadCostWeek(s: Supplier): Promise<State> {
  const { data } = await db().from("sync_status").select("result").eq("key", key(s)).maybeSingle()
  return (data?.result as State | null) || {}
}
const save = (s: Supplier, st: State) => db().from("sync_status").upsert({ key: key(s), ran_at: new Date().toISOString(), ok: true, result: st }, { onConflict: "key" })

// One product can have two cases (60 sold and too expensive): one line, and an answer counts for both. Best sellers first
type Pick1 = { ids: number[]; line: WeekLine }
export function weekLines(cases: Case[], units: { store: string; title: string; product_id: string; qty: number }[]): Pick1[] {
  const sold = new Map<string, number>()
  for (const u of units) { sold.set(`${u.store}|t:${normTitle(u.title)}`, u.qty); if (u.product_id) sold.set(`${u.store}|id:${u.product_id}`, u.qty) }
  const by = new Map<string, Case[]>()
  for (const c of cases) { const k = `${c.store}|${normTitle(c.product || c.title.split(" — ")[0])}`; by.set(k, [...(by.get(k) || []), c]) }
  return Array.from(by.values()).flatMap((list) => {
    const cost = list.find((c) => c.kind === "cost"), c = cost || list[0]
    const id = list.map((x) => field(x, "Product ID") || String(x.data.product_id || "")).find(Boolean)
    const product = c.product || c.title.replace(/\s*\([^)]*\) — .*$/, "")
    const n = (id && sold.get(`${c.store}|id:${id}`)) || sold.get(`${c.store}|t:${normTitle(product)}`) || 0
    if (n < 1) return []
    const of = (k: string) => list.map((x) => field(x, k)).find(Boolean) || ""
    const line: WeekLine = { product, store: brand(c.store), sold: n, price: money(of("We pay") || of("We pay now")), target: money(of("Needs")) || undefined, old: money(of("ShipGoods quoted")) || undefined, link: of(LINK_FIELD) || undefined }
    return [{ ids: list.map((x) => x.id), line }]
  }).sort((a, b) => b.line.sold - a.line.sold || a.line.product.localeCompare(b.line.product)).slice(0, WEEK_MAX)
}

export async function syncCostWeek(): Promise<{ posted: string[]; answers: number; errors: string[] }> {
  const posted: string[] = [], errors: string[] = []
  let answers = 0
  if (await slackPaused()) return { posted, answers, errors }
  const wk = isoWeek(new Date()), at = Date.now()
  const due = mayPost("price", false, at) && chinaDay(at) <= 3 // Monday to Wednesday, 09:00-19:00 in China
  const all = (await openCases(["cost", "price"])).filter((c) => onWeekList(c) && c.status === "waiting_supplier")
  let units: Awaited<ReturnType<typeof priceUnits>> | null = null
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) {
    try {
      const st = await loadCostWeek(s)
      // 1) This week's list
      if (due && st.current?.week !== wk.key) {
        const cases = all.filter((c) => c.supplier === s)
        // Units of the last 30 days, read fresh. A source that can't be read = no list this run, never half a list
        if (cases.length && !units) units = await priceUnits(true)
        const list = cases.length ? weekLines(cases, units!) : []
        // Once per supplier per week, also when two runs get here at the same moment (audit, 20 Dec 2026)
        const weekKey = `slack:cost-week:${s}:${wk.key}`
        if (list.length && (await claim(weekKey, `${SUPPLIER_NAME[s]} weekly price list (${wk.key})`))) {
          const channel = await topicChannel({ kind: "cost", supplier: s })
          const text = weekText(wk.week, list.map((x) => x.line), s === "usadrop")
          const j = (await slackApi("chat.postMessage", { channel, text: `${text}\n${tagSupplier(s)}`.trim(), unfurl_links: false, unfurl_media: false }, true).catch(async (e) => { await unclaim(weekKey); throw e })) as { ts?: string }
          if (!j.ts) { await unclaim(weekKey); throw new Error("Slack returned no message id") }
          const sent: Sent = { week: wk.key, channel, ts: j.ts, items: list.flatMap((x, i) => x.ids.map((id) => ({ n: i + 1, id }))), read_until: j.ts }
          st.previous = st.current
          st.current = sent
          await save(s, st)
          // Lines written for a message of its own ("Answer in this thread…") don't follow on the list
          for (const it of sent.items) await setCaseData(it.id, { week: { key: wk.key, channel, ts: j.ts, n: it.n }, outbox: [] })
          posted.push(`${SUPPLIER_NAME[s]}: ${list.length} lines`)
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
          const { answers: got, loose } = numberedAnswers(m.text || "", Math.max(...sent.items.map((x) => x.n)))
          for (const a of got) for (const { id } of sent.items.filter((x) => x.n === a.n)) {
            const c = all.find((x) => x.id === id) || ((await db().from("slack_cases").select("*").eq("id", id).maybeSingle()).data as Case | null)
            if (!c || c.closed_at) continue
            const p = applyReplyTo(c, { ...parseWords(a.text), ...parseReply(a.text), raw: a.text }, true, undefined)
            // No "thanks, please put it in your dashboard" per line: the list says it once
            await patchCase(c, { ...(p ? { ...p, line: undefined } : { needs_look: true }), by: SUPPLIER_NAME[s], log: `${SUPPLIER_NAME[s]} (weekly list, line ${a.n}): ${a.text.slice(0, 300)}`, supplier_replied_at: new Date(Number(m.ts) * 1000).toISOString(), overdue: false })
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
    } catch (e) { errors.push(`${SUPPLIER_NAME[s]}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { posted, answers, errors }
}
