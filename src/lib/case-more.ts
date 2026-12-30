// W9 quote requests, W12 supplier questions (USAdrop Issues page ⇄ Slack), W13 announcements + supplier holidays (server only).
// All through the case engine (slack-cases.ts): one message per case, edited, news as thread lines.
import { getServiceClient } from "./supabase"
import { slackApi, slackPaused } from "./coach-report"
import { channelId } from "./slack-channels"
import { openCase, patchCase, getCase, openCases, setCaseData, claim as claimOrThrow, loadHolidays, saveHolidays, channelNameFor, SUPPLIER_NAME, isInternal, sideOf, knowPeople, CLOSED, type Case, type Supplier, type Holiday } from "./slack-cases"
import { brand } from "./case-sources"
import { joinSameClick } from "./case-rules"
import { forUsadrop } from "./issue-chart"

const now = () => new Date().toISOString()
const db = () => getServiceClient()
async function claim(key: string, label: string): Promise<boolean> {
  const t = now()
  const { error } = await db().from("todos").insert({ auto_key: key.slice(0, 250), label: label.slice(0, 300), source: "auto", date: t.slice(0, 10), done: true, done_at: t })
  return !error
}

// ======================= W12: USAdrop Issues page ⇄ #usadrop-supplier-discussions =======================
type Issue = {
  id: number; created_at: string; store: string; product_name: string; variant: string | null; order_number: string | null
  problem: string; details: string | null; alt_link: string | null; decision: string; status: string; supplier_done: boolean
  messages: { by: string; text: string; at: string }[] | null; created_by: string | null; updated_at?: string | null
}
const SINCE = "2026-12-13T00:00:00Z"

// onlyId: one issue was just saved on the page: only that one (casesNow). ids: the cases looked at (for pushAll).
export async function syncIssueCases(origin: string, onlyId?: number): Promise<{ opened: number; lines: number; copied: number; errors: string[]; ids: number[] }> {
  const errors: string[] = []
  const ids: number[] = []
  // Open issues and the ones closed in the last 14 days, newest first (audit, 20 Dec 2026): oldest first with a limit of
  // 300, the newest issues would never get a case or their Slack replies once 300 had been touched since 13 Dec
  const recent = new Date(Date.now() - 14 * 86400000).toISOString()
  let q = db().from("supplier_issues").select("id,created_at,store,product_name,variant,order_number,problem,details,alt_link,decision,status,supplier_done,messages,created_by,updated_at").gte("updated_at", SINCE)
  q = onlyId ? q.eq("id", onlyId) : q.or(`status.neq.resolved,updated_at.gte.${recent}`)
  const { data, error } = await q.order("updated_at", { ascending: false }).limit(500)
  if (error) return { opened: 0, lines: 0, copied: 0, errors: [/exist|schema cache/.test(error.message) ? "supplier_issues table not set up" : error.message], ids }
  let opened = 0, lines = 0, copied = 0
  for (const it of (data || []) as Issue[]) {
    const key = `issue:${it.id}`
    try {
      const order = String(it.order_number || "").replace(/\D/g, "")
      const fromUsadrop = it.created_by === "USAdrop"
      // Owner, 14 Dec 2026: "no need to post this in Slack again, I can reply directly via the dashboard". A question
      // USAdrop asks on USAdrop Issues stays on the dashboard; a case already in Slack is closed once (no new lines).
      if (fromUsadrop) {
        const prev = await getCase("question", key)
        if (prev && !prev.closed_at) await patchCase(prev, { status: "resolved", note: "answered on the dashboard (USAdrop Issues)" })
        if (prev) ids.push(prev.id)
        continue
      }
      const r = await openCase({
        kind: "question", key, supplier: "usadrop", store: it.store, order_number: order || null, product: it.product_name,
        title: `${order ? `Order #${order} · ` : ""}${it.product_name.slice(0, 100)}${it.variant ? ` (${it.variant})` : ""} (${brand(it.store)}) — ${it.problem}`.slice(0, 250),
        fields: [
          { k: "Question or idea", v: (it.details || it.problem).replace(/\s+/g, " ").trim().slice(0, 300) },
          ...(it.alt_link ? [{ k: "Option", v: it.alt_link }] : []),
          { k: "Asked by", v: fromUsadrop ? "USAdrop" : "Keano" },
          { k: "Answer", v: it.decision === "approved" ? "Yes: go ahead" : it.decision === "rejected" ? "No: suggest something else, or we refund" : "-" },
          { k: "Also on", v: `<${origin}/supplier-issues|USAdrop Issues>` },
        ],
        status: it.status === "resolved" ? "resolved" : it.status === "waiting_customer" ? "waiting_customer" : fromUsadrop && it.decision === "pending" ? "waiting_keano" : "waiting_supplier",
        data: { issue_id: it.id },
      })
      ids.push(r.case.id)
      if (r.created) {
        opened++
        // messages already on the page are part of the first post
        for (const m of it.messages || []) await claim(`slack:issue:${it.id}:msg:${m.at}`, `USAdrop issue #${it.id} message (in first post)`)
        continue
      }
      let c = r.case
      // Page → Slack: new page messages (not the ones that came from Slack), the decision, resolved
      // One click can save more lines at the same time (Rejected + the link + your reason): together in one thread line,
      // before only the first of them was posted (audit, 22 Dec 2026)
      for (const m of joinSameClick(it.messages || [])) {
        if (m.by === "Slack") continue
        if (m.by === "Dashboard" && !forUsadrop(m.text)) continue
        if (await claim(`slack:issue:${it.id}:msg:${m.at}`, `USAdrop issue #${it.id} message`)) { c = await patchCase(c, { line: `${m.by}: ${m.text}`, status: m.by === "USAdrop" ? "waiting_keano" : "waiting_supplier" }); lines++ }
      }
      const ans = it.decision === "approved" ? "Yes: go ahead" : it.decision === "rejected" ? "No: suggest something else, or we refund" : "-"
      if (c.fields.find((f) => f.k === "Answer")?.v !== ans) c = await patchCase(c, { set: { Answer: ans }, ...(ans !== "-" ? { status: "waiting_supplier", line: ans === "Yes: go ahead" ? ":+1: Yes: go ahead and ship." : ":-1: No: suggest something else, or we refund." } : {}) })
      if (it.status === "resolved" && !c.closed_at) c = await patchCase(c, { status: "resolved", note: "solved on the dashboard" })
      // Slack → page: replies the case engine read (history "USAdrop: …" / "team: …") become issue messages, each once.
      // Like a message typed on the page, it hands the issue to the other side (audit, 20 Dec 2026: USAdrop's answer in
      // Slack left the issue on "waiting for USAdrop", so Keano's count and badge never showed it). Lines looked at in
      // an earlier run are skipped (issue_copied_until), so old lines aren't claimed again every run.
      const until = String(c.data.issue_copied_until || "")
      let seen = until
      for (const h of c.history || []) {
        if (until && h.at <= until) continue
        if (h.at > seen) seen = h.at
        const m = h.text.match(/^(USAdrop|ShipGoods|team): ([\s\S]+)$/)
        if (!m || h.by === "bot") continue
        // (a database error stops here, so the line isn't passed over: tried again next run)
        if (!(await claimOrThrow(`slack:issue:${it.id}:msg:${h.at}`, `USAdrop issue #${it.id}: Slack reply added to the page`))) continue
        const cur = await db().from("supplier_issues").select("messages,status").eq("id", it.id).maybeSingle()
        const msgs = [...((cur.data?.messages as Issue["messages"]) || []), { by: "Slack", text: m[2].slice(0, 2000), at: h.at }]
        const patch: Record<string, unknown> = { messages: msgs, updated_at: now() }
        if (cur.data?.status !== "resolved") patch.status = m[1] === "team" ? "waiting_supplier" : "waiting_owner"
        await db().from("supplier_issues").update(patch).eq("id", it.id)
        copied++
      }
      // ✅ in Slack (the case resolved there, also without a new reply): USAdrop's part is done and the issue waits for
      // Keano to close it. Only when the case closed after the issue's last change (an issue Keano reopened or changed
      // later isn't pulled back), once per closing.
      const closedAfter = !!c.closed_at && (!it.updated_at || Date.parse(c.closed_at) >= Date.parse(it.updated_at))
      if (c.status === "resolved" && closedAfter && (await claimOrThrow(`slack:issue:${it.id}:resolved:${c.closed_at}`, `USAdrop issue #${it.id}: resolved in Slack`))) {
        const cur = await db().from("supplier_issues").select("status").eq("id", it.id).maybeSingle()
        if (cur.data && cur.data.status !== "resolved") await db().from("supplier_issues").update({ supplier_done: true, status: "waiting_owner", updated_at: now() }).eq("id", it.id)
      }
      if (seen > until) await setCaseData(c.id, { issue_copied_until: seen })
    } catch (e) { errors.push(`issue #${it.id}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { opened, lines, copied, errors, ids }
}

// ======================= W9: quote request (one message per batch) =======================
export async function openQuoteCase(origin: string, p: { waiting: { store: string; title: string; link?: string | null }[]; live: number }): Promise<Case> {
  const stores = Array.from(new Set(p.waiting.map((q) => q.store))).map((s) => `${brand(s)}: ${p.waiting.filter((q) => q.store === s).length}`).join(" · ")
  const total = p.waiting.length + p.live
  const key = `usadrop|${new Date().toISOString().slice(0, 10)}`
  const list = p.waiting.slice(0, 60).map((q) => `• ${q.title.slice(0, 120)} (${brand(q.store)})${q.link ? ` ${q.link}` : ""}`).join("\n")
  const fields = [
    { k: "Products", v: String(total) }, ...(stores ? [{ k: "New listings", v: stores }] : []), ...(p.live ? [{ k: "Live products without a price", v: String(p.live) }] : []),
    { k: "Where", v: `<${origin}/quotations|Ready for quotation> on your dashboard` },
    { k: "Action required", v: "USAdrop, fill in per product: price per item incl. shipping (USD) and in stock yes/no" },
  ]
  const prev = await getCase("quote", key)
  if (prev) return patchCase(prev, { fields, status: "waiting_supplier", note: null, line: `${total} products waiting now.` })
  return (await openCase({ kind: "quote", key, supplier: "usadrop", title: `Quote request: ${total} product${total === 1 ? "" : "s"}`, fields, firstLines: list ? [list] : [] })).case
}
// Close quote cases when nothing waits for a quote any more
export async function closeQuoteCases(waiting: number) {
  if (waiting > 0) return
  for (const c of await openCases(["quote"])) await patchCase(c, { status: "resolved", note: "all quoted" })
}

// ======================= W13: announcements + supplier holidays =======================
export type Announcement = { supplier: Supplier | "all"; what: string; from?: string; to?: string; which?: string; what_we_do?: string; holiday?: boolean; by: string }
export async function announce(a: Announcement): Promise<Case[]> {
  const out: Case[] = []
  const sups: Supplier[] = a.supplier === "all" ? ["usadrop", "shipgoods"] : [a.supplier]
  const stamp = Date.now()
  for (const s of sups) {
    const fields = [
      { k: "What", v: a.what }, ...(a.from ? [{ k: "When", v: `${a.from}${a.to ? ` – ${a.to}` : ""}` }] : []),
      ...(a.which ? [{ k: "Which orders", v: a.which }] : []), ...(a.what_we_do ? [{ k: "What happens", v: a.what_we_do }] : []),
    ]
    out.push((await openCase({ kind: "announcement", key: `${s}|${stamp}`, supplier: s, title: a.holiday ? "Holiday" : "Announcement", fields, status: "resolved", data: { holiday: !!a.holiday }, by: a.by })).case)
  }
  if (a.holiday && a.from) await addHoliday({ supplier: a.supplier, from: a.from, to: a.to || a.from, note: a.what })
  return out
}
export async function addHoliday(h: Holiday) {
  const list = (await loadHolidays()).filter((x) => !(x.supplier === h.supplier && x.from === h.from && x.to === h.to))
  await saveHolidays([...list, h].filter((x) => x.to >= new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10)))
}

// Supplier posts in #announcements ("What changes: … / From – to: 10 Feb – 17 Feb"): a holiday or delay → the dates pause
// that supplier's deadlines and show as a banner on the dashboard. Each post is read once.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
function parseDay(s: string): string | null {
  const t = s.trim().toLowerCase()
  const iso = t.match(/(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const m = t.match(/(\d{1,2})\s*([a-z]{3})[a-z]*\.?\s*(\d{4})?/) || null
  if (m && MONTHS.includes(m[2])) {
    const y = m[3] ? Number(m[3]) : new Date().getFullYear()
    const d = new Date(Date.UTC(y, MONTHS.indexOf(m[2]), Number(m[1])))
    if (!m[3] && d.getTime() < Date.now() - 60 * 86400000) d.setUTCFullYear(y + 1)
    return d.toISOString().slice(0, 10)
  }
  const dm = t.match(/(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?/)
  if (dm) { const y = dm[3] ? (dm[3].length === 2 ? 2000 + Number(dm[3]) : Number(dm[3])) : new Date().getFullYear(); return new Date(Date.UTC(y, Number(dm[2]) - 1, Number(dm[1]))).toISOString().slice(0, 10) }
  return null
}
export async function readSupplierAnnouncements(): Promise<{ holidays: number; errors: string[] }> {
  const errors: string[] = []
  let holidays = 0
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) {
    let channel: string
    try { channel = await channelId(channelNameFor("announcements", s)) } catch { continue } // channel not made yet
    try {
      const j = await slackApi("conversations.history", { channel, limit: 50, oldest: String(Math.floor(Date.now() / 1000 - 14 * 86400)) }, false) as { messages?: { ts: string; user?: string; bot_id?: string; subtype?: string; text?: string }[] }
      // Look every writer up first: a holiday note from our own team is not the supplier's holiday (owner, 20 Dec 2026)
      await knowPeople((j.messages || []) as Parameters<typeof knowPeople>[0]).catch(() => null)
      for (const m of j.messages || []) {
        if (m.bot_id || m.subtype || !m.user || sideOf(m.user) !== "supplier") continue
        // announcements share #supplier-discussions now (owner 13 Dec 2026): only a holiday / closed message counts
        if (!/holiday|closed|new year|festival|day off|days off|not working/i.test(m.text || "")) continue
        const ft = (m.text || "").match(/(?:from\s*[–-]\s*to|when)\s*:\s*(.+)/i)?.[1] || (m.text || "").match(/from\s*:?\s*(.+?)\s+(?:to|till|until|[–-])\s+(.+)/i)?.slice(1).join(" – ")
        if (!ft) continue
        const [a, b] = ft.split(/\s+(?:–|-|to|till|until)\s+/i)
        const from = a ? parseDay(a) : null, to = b ? parseDay(b) : from
        if (!from || !to) continue
        if (await slackPaused()) return { holidays, errors }
        if (!(await claim(`slack:announce:${channel}:${m.ts}`, `${SUPPLIER_NAME[s]} holiday read from Slack`))) continue
        await addHoliday({ supplier: s, from, to, note: (m.text || "").replace(/\s+/g, " ").slice(0, 200) })
        await slackApi("chat.postMessage", { channel, thread_ts: m.ts, text: `Saved: ${from} – ${to}. These days don't count for your deadlines.` }, true).catch(() => null)
        holidays++
      }
    } catch (e) { errors.push(`#${channelNameFor("announcements", s)}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { holidays, errors }
}

export { CLOSED }
