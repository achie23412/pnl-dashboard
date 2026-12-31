// Slack Overview, the overall view (owner, 31 Dec 2026: "more like overall view, not each chat … stats, insights, what we can
// improve … optimize faster responses"). Pure, and made from the same lines as the tabs, so every number here opens exactly
// those lines. The limits for a tip (10 messages, 60% silent, twice as slow) are the dashboard's own, not a rule of the owner.
import { DAY, supOf, type Channel, type MoneyLine, type Row, type Supplier, type Tab } from "./slack-overview-rules"
import { askLine } from "./slack-words"

export const SUPPLIERS: Supplier[] = ["usadrop", "shipgoods"]
export const SUP: Record<Supplier, string> = { usadrop: "USAdrop", shipgoods: "ShipGoods" }
// Who the ready-made message is for, and the chat where the dashboard reads the answers per order (owner, 31 Dec 2026: "what supplier")
export const WHO: Record<Supplier, string> = { usadrop: "Celine and Becky", shipgoods: "Cici" }
export const ASK_CHAT: Record<Supplier, string> = { usadrop: "usadrop-open-orders", shipgoods: "open-orders" }
export type Share = { yes: number; of: number }
export const pct = (s: Share) => (s.of ? Math.round((s.yes / s.of) * 100) : null)
export const took = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`)
const middle = (list: number[]) => { const l = list.slice().sort((a, b) => a - b), m = Math.floor(l.length / 2); return !l.length ? null : l.length % 2 ? l[m] : (l[m - 1] + l[m]) / 2 }
const plural = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`

// What we asked them. Their own questions to us aren't in here
export const asked = (rows: Row[]) => rows.filter((r) => !r.id.startsWith("them|"))
// No answer, but it says nothing about them: Slack didn't give the thread, never posted, or asked in the last 24 hours
export const tooSoon = (r: Row, now: number) => r.tab === "none" && (r.label === "Not read yet" || (!r.url && !r.channel) || now - Date.parse(r.at) < DAY)
const fair = (rows: Row[], now: number) => asked(rows).filter((r) => !tooSoon(r, now))
const share = (list: Row[]): Share => ({ yes: list.filter((r) => r.tab !== "none").length, of: list.length })
const times = (list: Row[]) => list.flatMap((r) => (r.hours == null ? [] : [r.hours]))

export type Score = { asked: number; month: Share; week: Share; before: Share; hours: number | null; timed: number; quiet: number; working: number; none: number; us: number; open: number }
export function score(rows: Row[], now = Date.now()): Score {
  const all = asked(rows), f = fair(rows, now), age = (r: Row) => (now - Date.parse(r.at)) / DAY, t = times(all), n = (tab: Tab) => rows.filter((r) => r.tab === tab).length
  return {
    asked: all.length, month: share(f), week: share(f.filter((r) => age(r) < 7)), before: share(f.filter((r) => age(r) >= 7 && age(r) < 14)), hours: middle(t), timed: t.length,
    quiet: all.filter((r) => r.tab !== "none" && !r.said).length, working: all.filter((r) => r.working).length, none: n("none"), us: n("us"), open: n("open"),
  }
}
// The last 7 days when we asked 5 or more things in them, else the 30 days
export function verdict(s: Score): { label: string; tone: Row["tone"]; share: Share; over: string } {
  const week = s.week.of >= 5, x = week ? s.week : s.month, p = pct(x), over = `${x.yes} of ${x.of} in the last ${week ? 7 : 30} days`
  if (p == null) return { label: s.asked ? "Too new to say" : "Nothing asked", tone: "grey", share: x, over: s.asked ? "Everything was asked in the last 24 hours" : "Nothing asked in the last 30 days" }
  return { label: p >= 80 ? "Replying" : p >= 40 ? "Replies to some" : "Mostly silent", tone: p >= 80 ? "green" : p >= 40 ? "amber" : "red", share: x, over }
}

// ---- Per subject ----
export type Cell = { share: Share; hours: number | null; timed: number; none: string[] } // none = the lines without an answer
export type Subject = { kind: string; of: number; cells: Record<Supplier, Cell> }
export function subjects(rows: Row[], now = Date.now()): Subject[] {
  const f = fair(rows, now)
  return Array.from(new Set(f.map((r) => r.kind))).map((kind) => {
    const cell = (s: Supplier): Cell => { const l = f.filter((r) => r.kind === kind && r.supplier === s), t = times(l); return { share: share(l), hours: middle(t), timed: t.length, none: l.filter((r) => r.tab === "none").map((r) => r.id) } }
    return { kind, of: f.filter((r) => r.kind === kind).length, cells: { usadrop: cell("usadrop"), shipgoods: cell("shipgoods") } }
  }).sort((a, b) => b.of - a.of || a.kind.localeCompare(b.kind))
}

// ---- When do they write? ----
export type Wrote = Record<Supplier, { hours: number[]; last: string | null }> // hours: their messages per hour of the day, our time
export const hourOf = (iso: string) => Number(new Date(iso).toLocaleString("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Europe/Amsterdam" }))
export function wroteAt(channels: Channel[]): Wrote {
  const out: Wrote = { usadrop: { hours: Array(24).fill(0), last: null }, shipgoods: { hours: Array(24).fill(0), last: null } }
  for (const c of channels) for (const m of c.messages) for (const x of [m, ...(m.replies || [])]) if (x.side === "supplier" && (!x.subtype || x.subtype === "file_share")) {
    const o = out[supOf(c.name)]
    o.hours[hourOf(x.at)]++
    if (!o.last || x.at > o.last) o.last = x.at
  }
  return out
}
// The shortest part of the day with 90% of their messages. to = the hour it ends
export function awake(hours: number[]): { from: number; to: number } | null {
  const all = hours.reduce((a, b) => a + b, 0)
  if (all < 20) return null
  for (let len = 1; len <= 24; len++) {
    const sums = hours.map((_, from) => Array.from({ length: len }, (_x, i) => hours[(from + i) % 24]).reduce((a, b) => a + b, 0)), best = Math.max(...sums)
    if (best >= all * 0.9) return { from: sums.indexOf(best), to: (sums.indexOf(best) + len) % 24 }
  }
  return null
}
export const clock = (h: number) => `${String(h).padStart(2, "0")}:00`

// ---- What we can do better ----
export type Tip = { id: string; tone: Row["tone"]; fact: string; todo: string; show?: { tab: Tab; ids: string[]; label: string } | { tab: "money" } }
const usd = (n: number) => `$${n.toFixed(2)}`
const WHAT: Record<string, string> = { "Lower price": "lower price requests", "Quality check": "quality checks", "Not shipped": "questions about late orders", Question: "loose questions", "Out of stock": "out of stock questions", Address: "address problems", Tracking: "tracking questions" }
const INSTEAD: Record<string, string> = {
  "Lower price": "They go out as one list a week now, best sellers first. The open ones come back on Monday's list.",
  "Quality check": "Ask it only for products that sell now, a few at a time, with a date.",
}
const both = (part: (s: Supplier) => string | null) => SUPPLIERS.map(part).filter(Boolean).join(" · ")
export function tips(rows: Row[], money: MoneyLine[], now = Date.now()): Tip[] {
  const out: Tip[] = [], f = fair(rows, now), orders = f.filter((r) => r.topic === "Orders")
  // They can't go on before we answer
  const us = rows.filter((r) => r.tab === "us"), oldest = us.map((r) => r.at).sort()[0]
  if (us.length) {
    const d = Math.floor((now - Date.parse(oldest)) / DAY)
    out.push({ id: "us", tone: "red", fact: `${plural(us.length, "thing waits", "things wait")} for us${d > 0 ? `, the oldest ${plural(d, "day")}` : ""}`, todo: "Do these first: nothing moves before we answer.", show: { tab: "us", ids: us.map((r) => r.id), label: "waiting for us" } })
  }
  // A kind of message they mostly ignore
  for (const s of subjects(rows, now)) {
    const none = SUPPLIERS.flatMap((x) => s.cells[x].none)
    if (s.of < 10 || none.length / s.of < 0.6) continue
    out.push({ id: `silent|${s.kind}`, tone: "red", fact: `${none.length} of ${s.of} ${WHAT[s.kind] || s.kind.toLowerCase()} got no answer`, todo: INSTEAD[s.kind] || "Put them together in one message, with a date.", show: { tab: "none", ids: none, label: `${s.kind.toLowerCase()} without an answer` } })
  }
  // Who asks, and when: only the order messages, so a price request doesn't count against the dashboard. When and with a tag:
  // only between people's own messages, or it would be the same difference again
  const pair = (s: Supplier, a: (r: Row) => boolean, of: Row[]): [number, number] | null => {
    const l = of.filter((r) => r.supplier === s), x = times(l.filter(a)), y = times(l.filter((r) => !a(r))), quick = middle(x), slow = middle(y)
    return x.length >= 8 && y.length >= 8 && slow! >= quick! * 1.5 && slow! - quick! >= 2 ? [quick!, slow!] : null
  }
  const people = orders.filter((r) => r.first.person)
  const line = (a: (r: Row) => boolean, x: string, y: string, of = people) => both((s) => { const p = pair(s, a, of); return p && `${SUP[s]} ${took(p[0])} ${x}, ${took(p[1])} ${y}` })
  const person = line((r) => r.first.person, "for a person", "for the dashboard", orders)
  if (person) out.push({ id: "person", tone: "amber", fact: `A person gets an answer faster: ${person}`, todo: "Something urgent? Write it yourself. The list below is ready to copy." })
  const early = line((r) => hourOf(r.first.at) < 12, "before 12:00", "after")
  if (early) out.push({ id: "early", tone: "amber", fact: `Asking in the morning is faster: ${early}`, todo: "Ask before 12:00 our time, while they're at work." })
  const tag = line((r) => r.first.tag, "with a name tagged", "without")
  if (tag) out.push({ id: "tag", tone: "amber", fact: `Tagging a name is faster: ${tag}`, todo: "Always tag somebody of the supplier in the message." })
  // Yes said, nothing done
  const late = rows.filter((r) => r.tab === "open" && r.label === "Promised, not done" && r.said && now - Date.parse(r.said.at) >= 3 * DAY)
  if (late.length) out.push({ id: "late", tone: "amber", fact: `${plural(late.length, "promise")} of 3 days or older ${late.length === 1 ? "isn't" : "aren't"} done`, todo: "Ask on which day, or for a picture as proof.", show: { tab: "open", ids: late.map((r) => r.id), label: "promised, not done" } })
  const owed = (s: Supplier) => money.filter((m) => m.supplier === s && m.state !== "back").reduce((a, m) => a + Math.max(0, (m.asked || 0) - m.back), 0)
  const no = money.filter((m) => m.state === "refused"), refused = no.reduce((a, m) => a + Math.max(0, (m.asked || 0) - m.back), 0)
  if (no.length && refused >= 1) out.push({ id: "money", tone: "amber", fact: `They said no to ${usd(refused)} of the ${usd(owed("usadrop") + owed("shipgoods"))} we asked back`, todo: "Send proof once more, or let it go. The rest is under Money back.", show: { tab: "money" } })
  // Better or worse than the week before
  for (const s of SUPPLIERS) {
    const x = score(rows.filter((r) => r.supplier === s), now), a = pct(x.week), b = pct(x.before)
    if (x.week.of < 10 || x.before.of < 10 || a == null || b == null || Math.abs(a - b) < 10) continue
    out.push({ id: `week|${s}`, tone: a > b ? "green" : "amber", fact: `${SUP[s]} handles ${a > b ? "more" : "less"}: ${a}% of what we asked this week, ${b}% the week before`, todo: a > b ? "Keep asking the way you did this week." : "Ask them what changed." })
  }
  const rank = { red: 0, amber: 1, green: 2, grey: 3 }
  return out.sort((a, b) => rank[a.tone] - rank[b.tone])
}

// ---- Ask these first ----
// Only what a customer or our money waits for. Lower prices and quality checks can wait, and the bot asks out of stock again by itself
const shipped = (r: Row) => /\bShipped\b/.test(r.fact)
const FIRST: Record<string, (r: Row) => number> = {
  Cancel: () => 0, "Not shipped": () => 1, Address: (r) => (shipped(r) ? 5 : 1), Change: (r) => (shipped(r) ? 5 : 1), "Wrong item": () => 2, Tracking: () => 3, Credits: () => 4,
}
export type First = { row: Row; ask: string }
export function askFirst(rows: Row[], now = Date.now()): First[] {
  return fair(rows, now).filter((r) => r.tab === "none" && FIRST[r.kind]).sort((a, b) => FIRST[a.kind](a) - FIRST[b.kind](b) || a.first.at.localeCompare(b.first.at))
    .map((row) => ({ row, ask: askLine(row.kind, row.what.slice(row.kind.length + 3), shipped(row)) }))
}
