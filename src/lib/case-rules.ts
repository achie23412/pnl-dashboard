// Small decisions about supplier cases, kept apart so plain node can test them (tests/case-rules.test.mjs). No imports by
// value here. Each one was a bug found in the audit of 22 Dec 2026; the callers are named per rule.
import type { Field, Kind, Status } from "./slack-cases"

// Everything was given back. "partially_refunded" is a live order the customer still waits for (case-sources.ts)
export const fullyRefunded = (financialStatus: string | null | undefined) => /^(refunded|voided)$/i.test(String(financialStatus || ""))

// Partly refunded, but every product on it: only shipping or an extra was kept, so nothing has to be sent any more
type RefundedOrder = { line_items?: { id?: number; title: string; quantity: number }[]; refunds?: { refund_line_items?: { line_item_id: number; quantity: number }[] }[] }
export function allItemsRefunded(o: RefundedOrder): boolean {
  const back = new Map<number, number>()
  for (const l of (o.refunds || []).flatMap((r) => r.refund_line_items || [])) back.set(l.line_item_id, (back.get(l.line_item_id) || 0) + (Number(l.quantity) || 0))
  const products = (o.line_items || []).filter((l) => !/insurance|protection|shipping|\btip\b/i.test(l.title))
  return products.length > 0 && products.every((l) => l.id != null && (back.get(l.id) || 0) >= l.quantity)
}

// A stuck parcel moves again only when the carrier was really read for it this run: no answer from 17TRACK isn't good
// news (case-sources.ts syncOrderCases)
export const movingAgain = (o: { issue: string | null; tracking: string | null; judged?: boolean } | undefined, status: Status) =>
  !!o && !!o.judged && o.issue !== "stuck" && !!o.tracking && status !== "waiting_cs"

// The numbers in a case's Tracking field ("YunExpress YT123, 4PX LP456"): the last word of each part. "-" or empty = none
export const trackingNumbers = (field: string | null | undefined): string[] =>
  String(field || "").split(",").map((p) => p.trim().split(/\s+/).pop() || "").filter((n) => n && n !== "-")

// Delivered only when the carrier says so for every number; a number without carrier data = not known
export const allDelivered = (numbers: string[], tracks: Map<string, { status: string }>) =>
  numbers.length > 0 && numbers.every((n) => tracks.get(n)?.status === "Delivered")

// Address error, day 5 without an answer → refund. Not when the customer did reply (the new address is still to be typed in)
export const noAnswerDay5 = (x: { days: number; status: Status; gotAddress: boolean; repliedAt: unknown }) =>
  !x.gotAddress && !x.repliedAt && x.days >= 5 && x.status !== "waiting_cs"
// The reply came after day 5: the case no longer says "no answer, refund and cancel"
export const lateReply = (note: unknown): { status: Status; note: null } | Record<string, never> =>
  String(note || "").startsWith("day 5") ? { status: "waiting_customer", note: null } : {}

// Weekly credits: the overpaid part is back on an invoice. Done only when no refund line (no amount known) is still open
export function creditState(items: { key: string; amount: number | null }[], seen: number, owed: number): { covered: boolean; done: boolean } {
  const covered = seen >= owed - 0.5
  return { covered, done: covered && !items.some((i) => /^(refund|cogpart):/.test(i.key) && i.amount == null) }
}

// The latest of some times (any ISO form); the first one is always given
export const latest = (first: string, ...more: unknown[]): string =>
  more.reduce<string>((m, x) => (typeof x === "string" && Date.parse(x) > Date.parse(m) ? x : m), first)

// A ✅ on a Slack message counts once: the message keeps its old ticks when the case is opened again for new lines.
// ticks = how many are on it now (null = the message wasn't in the answer), used = how many were counted before.
export function tickStep(ticks: number | null, used: number, closed: boolean): { close: boolean; used: number } {
  if (ticks === null) return { close: false, used }
  return { close: ticks > used && !closed, used: ticks }
}
// How many were counted before. A case closed by a ✅ before this was kept: the ticks on it now are those old ones
export const ticksUsed = (saved: unknown, ticks: number | null, history: { by: string }[] | null | undefined): number =>
  saved === undefined && (history || []).some((h) => h.by === "Slack tick") ? ticks ?? 0 : Number(saved || 0)

// "price 23.50" is a resend fee for the customer only when a resend is what we talk about. On an order without a quote it
// is the quote itself, and a not-shipped case of that same order gets the same message (slack-cases.ts applyReplyTo)
export const priceIsResendFee = (kind: Kind, fields: Field[]) =>
  kind !== "order_quote" && (kind !== "not_shipped" || fields.some((f) => f.k === "Fix" && f.v === "Resend"))

// Lines saved by one click on USAdrop Issues have the same time and writer: one thread line, so none is lost (case-more.ts)
export function joinSameClick<M extends { by: string; text: string; at: string }>(messages: M[]): M[] {
  const out: M[] = []
  for (const m of messages) {
    const same = out.find((x) => x.at === m.at && x.by === m.by)
    if (same) same.text = `${same.text}\n${m.text}`
    else out.push({ ...m })
  }
  return out
}

// ---- Questions in Slack that wait for our answer (slack-asks.ts) ----
// A message or thread with something new since `sinceSec` (Slack's "oldest" looks at a thread's first message only)
export const hasNews = (m: { ts: string; latest_reply?: string }, sinceSec: number) => Number(m.latest_reply || m.ts) >= sinceSec

// A chat that couldn't be read this run keeps what the last run knew, so its questions don't drop off the To-do
export function keepChat<T, A extends { key: string; channel: string }>(id: string, prev: { threads: Record<string, T>; asks: A[] }, now: { threads: Record<string, T>; asks: A[] }): void {
  for (const [k, v] of Object.entries(prev.threads || {})) if (k.startsWith(`${id}:`) && !(k in now.threads)) now.threads[k] = v
  for (const a of prev.asks || []) if (a.channel === id && !now.asks.some((x) => x.key === a.key)) now.asks.push(a)
}

// One order = one time its whole cost asked back (23 Dec 2026: refunded orders are cancelled at the supplier by themselves,
// so "never received" in the refund log and the cancel can be the same order). "refund:" = a refund that was the supplier's
// fault, "cancel:" = cancelled; the cancel wins, it has the exact billed amount. already = orders on an earlier message.
// "cogpart:" = one product of the order was refunded, also with the exact billed amount: it wins from "refund:", and the rest
// of the order can still be asked later (minus that amount). partly = orders with such a line on an earlier message.
export function oneClaimPerOrder<I extends { key: string; order?: string }>(items: I[], already: Set<string>, partly = new Set<string>()): I[] {
  const whole = (i: I) => !!i.order && /^(refund|cancel|cogpart):/.test(i.key)
  const exact = new Set(items.filter((i) => /^(cancel|cogpart):/.test(i.key)).map((i) => i.order))
  const taken = new Set(already)
  return items.filter((i) => {
    if (!whole(i)) return true
    if (taken.has(i.order!) || (i.key.startsWith("refund:") && (exact.has(i.order) || partly.has(i.order!)))) return false
    taken.add(i.order!)
    return true
  })
}

// The products on a credit line, as the supplier knows them: "Chromen black/silver ×2 + Flare red" (owner, 22 Dec 2026,
// after ShipGoods asked "Which product is it?" about "#120510 (Lumé): Not as described"). The same item twice is counted
// once with ×2; "- LOW STOCK" is our own shop text. Nothing known = "" (the line then goes without, never a guess).
export function productList(lines: { title?: string | null; variant?: string | null; qty?: number | null }[] | null | undefined): string {
  const count = new Map<string, number>()
  for (const l of lines || []) {
    const title = String(l.title || "").split(/\s+[–—-]\s+/)[0].trim().slice(0, 70)
    if (!title) continue
    const variant = String(l.variant || "").replace(/\s*-\s*low stock\s*$/i, "").trim()
    const name = variant && !/^(default title|-)$/i.test(variant) ? `${title} ${variant}` : title
    count.set(name, (count.get(name) || 0) + (l.qty && l.qty > 0 ? l.qty : 1))
  }
  const all = Array.from(count.entries()).map(([name, n]) => (n > 1 ? `${name} ×${n}` : name))
  return all.length > 5 ? `${all.slice(0, 5).join(" + ")} and ${all.length - 5} more` : all.join(" + ")
}

// Which products of the order a refund was about: the ones the refund log names ("Chromen (black/silver); Flare"), or the
// whole order when the log names none (a cashback has no items) or names something that isn't on the order
export function refundedLines<L extends { title: string; variant_title?: string | null }>(lines: L[], logged: string): L[] {
  const names = logged.split(/;\s+/).map((x) => x.trim().toLowerCase()).filter((x) => x && x !== "-")
  const full = (l: L) => `${l.title}${l.variant_title ? ` (${l.variant_title})` : ""}`.toLowerCase()
  const exact = lines.filter((l) => names.includes(full(l)))
  const byTitle = exact.length ? exact : lines.filter((l) => names.some((n) => n === l.title.toLowerCase() || n.startsWith(`${l.title.toLowerCase()} (`)))
  return byTitle.length ? byTitle : lines
}

// ---- The tabs on Supplier Chats (owner, 2 Jan 2027: "go fix all") ----
// 49 of the 66 lines on "Overdue at supplier" were requests for a lower price, with the 12 customer orders hidden between
// them. Lower prices are asked on one list a week (cost-week.ts), nobody chases them one by one: they are one line on the
// page and not in the tab's number. The To-do list counts the same cases: its database read (api/todos/issues) asks for
// open + overdue + waiting_supplier and leaves the lower prices out with isLowerPrice.
export const isLowerPrice = (c: { kind: string }): boolean => c.kind === "price" || c.kind === "cost"
export const overdueAtSupplier = (c: { kind: string; status: string; overdue: boolean; closed_at?: string | null }): boolean =>
  c.overdue && c.status === "waiting_supplier" && !c.closed_at && !isLowerPrice(c)
