// Supplier cases (server only). Owner, 13 Dec 2026: "make the Slack channels fully sync with our dashboard, so our
// dashboard communicates with our fulfilment centre via Slack" + "go do all" (slack-workflows.md, improvements 1–9).
// Format and rules from the TSA back-end course (BACK_END.md §7.3 Teamstructuur, SA-SCM-01):
//
//   ONE CASE = ONE ROW (table slack_cases, unique kind+key). Plain text, no emojis (owner, 13 Dec: "emojis are cluttery").
//   Order problems (not shipped, stuck, address, change, bad item) are LINES in a daily list per chat (slack-lists.ts):
//     1145 · Walsh & Farley – ordered 10 Dec, day 3
//   Product-level cases (quality check, sizing, price, quote, credits, question, announcement) are one message each:
//     *PRICE REQUEST* · Wool Coat (Walsh & Farley)
//     Sold last 30 days: 24
//     Status: waiting for USAdrop
//   - the dashboard posts it once, then only EDITS it (fields + Status line), never a second message
//   - news about the case = one line in its thread (outbox, so nothing is lost while posting is paused)
//   - the supplier replies with fill-in lines ("Tracking: YT…"), read back here (Slack events + the 15-min read)
//   - at most 1 reminder (owner, 20 Dec 2026; Not shipped keeps Day 7 until NEW_SLACK_MESSAGES), only on real deadlines;
//     after it the case goes on Keano's To-do (Overdue)
//   - supplier holidays (#announcements / Workflows) don't count towards deadlines
//   - max 15 new messages per chat per day; more = one "More cases today" message with the list in its thread
// The pause switch (sync_status "slack-paused") stops every Slack write; the next run catches up from the table.
import { getServiceClient } from "./supabase"
import { slackApi, slackPaused } from "./coach-report"
import { channelId } from "./slack-channels"
import { costLines, priceSaid, LINK_FIELD } from "./cheaper-rules"
import { emojiFrom, parseWords, replyWords, plainQuote, supplierCost, withTags, addressAnswer, holdAnswer, requestKind, orderNumbersIn, saidLater, asksUs, ANSWER_LINE } from "./slack-words"
import { refundedReply, cogAgreed, PARCEL_REMINDER } from "./refund-cancel-rules"
import { SUPPLIER_CONTACTS, tagSupplier } from "./slack-tags"
import { mergeFields, nextStamp } from "./case-merge"
import { latest, priceIsResendFee, tickStep, ticksUsed } from "./case-rules"
import { ASK_REMINDER, stockReply, type StockData } from "./stock-auto-rules"
import { ANGEL, addressEmailed, addressGo, addressLines, lateLine, orderKey, saysDone, saysMore } from "./address-rules"
import { answeredSince, chaseLine, chinaDayHours, inChinaDay, mayPost, mayStillShip, askAgain, openPromise, moneyBack, ONE_A_DAY, PROMISE_HOURS } from "./slack-nudge"
export { ANGEL }
export { parseWords, STOCK, SIZE_GONE, NOT_OURS } from "./slack-words"

export type Supplier = "usadrop" | "shipgoods"
export type Kind = "not_shipped" | "order_quote" | "stuck" | "address" | "change" | "qc" | "bad_item" | "sizing" | "price" | "quote" | "credits" | "question" | "announcement" | "overflow" | "list" | "cost" | "stock"
export type CaseKind = Exclude<Kind, "overflow" | "list">
export type Status = "waiting_supplier" | "waiting_customer" | "waiting_cs" | "waiting_keano" | "checking" | "resolved" | "refunded" | "cancelled" | "unverified"
export type Field = { k: string; v: string }
export type HistoryItem = { at: string; by: string; text: string }
export type Case = {
  id: number; kind: Kind; key: string; supplier: Supplier; store: string | null; order_number: string | null; product: string | null
  title: string; fields: Field[]; status: Status; channel: string | null; ts: string | null; opened_at: string
  reminders: number; last_reminder_at: string | null; supplier_replied_at: string | null; overdue: boolean; needs_look: boolean
  closed_at: string | null; data: CaseData; history: HistoryItem[]; updated_at: string
}
export type CaseData = {
  note?: string | null // shown after the status: "done (shipped, YT…)"
  base_at?: string // the deadline clock starts here (order date for orders); default opened_at
  outbox?: string[] // thread lines still to post
  rendered?: string // the text Slack shows now (edit only when it changes)
  read_until?: string // last thread reply read
  overflow_of?: number // case id of the "More cases today" message this case is listed in
  links?: Record<string, string>
  week?: { key: string; channel: string; ts: string; n: number } // the weekly price list it is on, and its line there (cost-week.ts)
  single?: boolean // a lower price Keano sent on its own with the button on Price Deductions
  chased?: string // when the bot asked about a promise that wasn't done
  [k: string]: unknown
}

const T = "slack_cases"
const db = () => getServiceClient()
const now = () => new Date().toISOString()
export const SUPPLIER_NAME: Record<Supplier, string> = { usadrop: "USAdrop", shipgoods: "ShipGoods" }
// The supplier's people (Celine and Becky, Cici) are tagged in every message: slack-tags.ts. Slack findings, 17 Dec 2026:
// 0 replies on 21 best-seller checks and 7 price requests of the bot, while they did answer when a person tagged them.
export { SUPPLIER_CONTACTS, tagSupplier }
const DAY = 86400000

// ---- Which chat, emoji, deadlines per kind ----
export type Topic = "order-status" | "order-updates" | "address-errors" | "order-changes" | "quality-check" | "sizing" | "price-deductions" | "supplier-payments" | "supplier-discussions" | "announcements"
// Owner 13 Dec 2026: order updates and sizing stay their own chats ("still each their own chat")
export const CASE_TOPICS: Topic[] = ["order-status", "order-updates", "address-errors", "order-changes", "quality-check", "sizing", "price-deductions", "supplier-payments", "supplier-discussions", "announcements"]
// Owner 13 Dec 2026: only the 16 existing channels, no new ones. Cancel/change goes in #open-orders (not shipped yet),
// announcements in #supplier-discussions. Order status = the existing #open-orders.
export const CHANNEL_OF: Partial<Record<Topic, string>> = { "order-status": "open-orders", "order-changes": "open-orders", announcements: "supplier-discussions" }
export const channelNameFor = (topic: Topic, s: Supplier) => { const ch = CHANNEL_OF[topic] || topic; return s === "usadrop" ? `usadrop-${ch}` : ch }

type Reminder = { hours: number; text: string } // working hours after base_at (weekends and holidays not counted)
type KindMeta = { topic: Topic; label: string; reminders: Reminder[]; overdueAfterHours?: number; calendar?: boolean }
// Order kinds are lines in the daily list: their reminder is the list's one "Still no answer today" line (slack-lists.ts),
// so their own reminder texts are never posted; the hours still decide the Overdue list.
// The new Slack messages of 20 Dec 2026 wait for Keano's OK on their exact texts ("not yet", 20 Dec). Off = Slack works
// as before: no "already has a thread" reply (lower prices go out as one list a week since 31 Dec, cost-week.ts),
// and the bot doesn't join a person's order thread. On = all of it at once.
export const NEW_SLACK_MESSAGES = false

export const KIND: Record<CaseKind, KindMeta> = {
  // W1 (SA-SCM-01: ship within 5 days, never unfulfilled > 7 days). base_at = order date. Calendar days: the customer waits.
  // Owner, 20 Dec 2026: one "still waiting" per case, never two (the Day 7 line went too); day 7 = on Keano's To-do
  not_shipped: { topic: "order-status", label: "Not shipped", reminders: [{ hours: 120, text: "Day 5. Please ship today." }], overdueAfterHours: 168, calendar: true },
  // Owner, 14 Dec 2026: a USAdrop order still without a quote 3 days after it was placed (items without a USAdrop price,
  // no order quote, no invoice). USAdrop ships nothing until it's quoted and paid. base_at = order date.
  order_quote: { topic: "order-status", label: "No quote", reminders: [{ hours: 120, text: "Day 5. Please send the quote for this order today." }], overdueAfterHours: 168, calendar: true },
  // W2
  stuck: { topic: "order-updates", label: "Tracking stuck", reminders: [{ hours: 24, text: "Please check with the delivery company." }], overdueAfterHours: 72 },
  // W3 (day 5 no answer = refund). base_at = when the error was found
  address: { topic: "address-errors", label: "Address problem", reminders: [], overdueAfterHours: 120, calendar: true },
  // W4 (urgent: the order may ship soon)
  change: { topic: "order-changes", label: "Change", reminders: [{ hours: 2, text: "Can you still change this order?" }], overdueAfterHours: 12, calendar: true },
  // W5 / W6 / W7 (2 working days)
  qc: { topic: "quality-check", label: "Best seller check", reminders: [{ hours: 48, text: "Still waiting for the photos, the video and the 5 answers." }], overdueAfterHours: 72 },
  bad_item: { topic: "quality-check", label: "Bad item", reminders: [{ hours: 48, text: "Please answer: resend or not?" }], overdueAfterHours: 72 },
  // Owner 13 Dec 2026: sizing is its own chat again
  sizing: { topic: "sizing", label: "Sizing", reminders: [{ hours: 48, text: "Still waiting for the real measurements." }], overdueAfterHours: 72 },
  // W8 / W9 (2 working days)
  // No reminder (owner, 24 Dec 2026: "keep it clean and lean"): 10 were sent in 12 days, 0 answers. Then Keano's list
  // Owner, 31 Dec 2026: lower prices go on one list a week (cost-week.ts). Its answer is awaited as one list, not per product
  price: { topic: "price-deductions", label: "Price request", reminders: [] },
  // Daily PRICES list (case-costs.ts, Arthur & Bryan): cost share above the limit, or 5+ sold in 7 days without a quotation
  cost: { topic: "price-deductions", label: "Prices", reminders: [] },
  quote: { topic: "price-deductions", label: "New quotes", reminders: [{ hours: 48, text: "Still waiting for the quotes." }], overdueAfterHours: 96 },
  // W10 + W11 (one message per week; reminder on Thursday)
  credits: { topic: "supplier-payments", label: "Credits", reminders: [{ hours: 72, text: "Please confirm the credit." }], overdueAfterHours: 120 },
  // W12 / W13
  question: { topic: "supplier-discussions", label: "Question", reminders: [] },
  announcement: { topic: "announcements", label: "Announcement", reminders: [] },
  // Turned off by itself, asked again later (owner, 24 Dec 2026; stock-auto.ts). base_at = the day we asked
  stock: { topic: "supplier-discussions", label: "Out of stock", reminders: [{ hours: 48, text: ASK_REMINDER }], overdueAfterHours: 96 },
}
// Owner 13 Dec 2026 (late): "always a loose thread so we know per order, get replies per order, and can check per order".
// No daily lists any more: every case is its own message with its own thread (bot updates, supplier answers, customer
// service actions). slack-lists.ts stays for reading old list threads only.
export const LIST_KIND: CaseKind[] = []
// Orders (the customer is waiting): always posted right away, never held back by the daily cap
export const ORDER_KINDS: CaseKind[] = ["not_shipped", "order_quote", "stuck", "address", "change", "bad_item"]
export const isOrderKind = (k: Kind) => (ORDER_KINDS as Kind[]).includes(k)
export const isListKind = (k: Kind) => (LIST_KIND as Kind[]).includes(k)

export const STATUS_LABEL: Record<Status, string> = {
  waiting_supplier: "waiting for {S}", waiting_customer: "waiting for the customer", waiting_cs: "waiting for customer service",
  waiting_keano: "waiting for Keano", checking: "checking", resolved: "done", refunded: "refunded", cancelled: "cancelled",
  unverified: "no answer, not checked",
}
export const CLOSED: Status[] = ["resolved", "refunded", "cancelled", "unverified"]
// Out of stock: the note is the whole status ("off in our store. We ask you again on 31 Dec. …"); it has "offs"
export const statusText = (c: Pick<Case, "status" | "supplier" | "data">) =>
  c.data?.offs && c.data.note ? c.data.note : `${STATUS_LABEL[c.status].replace("{S}", SUPPLIER_NAME[c.supplier])}${c.data?.note ? ` (${c.data.note})` : ""}`

// The message as Slack shows it (product-level cases): "*PRICE REQUEST* · Wool Coat (Walsh & Farley)", the lines, Status
export function render(c: Pick<Case, "kind" | "title" | "fields" | "status" | "supplier" | "data"> & Partial<Pick<Case, "closed_at">>): string {
  if (c.kind === "list") return String(c.data.rendered || "")
  const fv = (k: string) => c.fields.find((f) => f.k === k)?.v || ""
  const name = c.kind === "overflow" ? "MORE TODAY"
    : c.kind === "cost" ? (fv("Agreed") ? "AGREED – UPDATE YOUR QUOTATION SHEET" : fv("Mode") === "shipgoods" ? "OLD SUPPLIER QUOTED LESS" : fv("Mode") === "1688" ? "CHEAPER ON 1688" : "HIGH COST")
    : KIND[c.kind].label.toUpperCase()
  const what = c.title.split(" — ")[0]
  const head = c.kind === "announcement" || c.kind === "overflow" || c.kind === "credits" || c.kind === "quote" ? `*${c.title.toUpperCase()}*` : `*${name}* · ${what}`
  // the video's words on price lines (Price / Quotation / COGS); internal fields stay off Slack
  const SHOW: Record<string, string> = c.kind === "cost" ? { "Sells for": "Price", "We pay": "Quotation", "Cost share": "COGS", Needs: "Can you do", "ShipGoods quoted": "Our old supplier quoted" } : {}
  if (c.kind === "cost" && fv(LINK_FIELD)) SHOW.Link = "Product link" // two links in one message: say which one is ours (owner, 26 Dec 2026)
  // Nothing to read = no line: "Photos: 0" and "Video: 0" on a best-seller check, the sale price on an unshipped order
  const HIDE = new Set(["Mode", ...(c.kind === "not_shipped" ? ["Price"] : [])])
  const lines = [head, ...(c.kind === "cost" ? costLines(c.fields) : c.fields).filter((f) => f.v !== "" && f.v !== "-" && !(c.kind === "qc" && f.v === "0") && !HIDE.has(f.k)).map((f) => (c.kind === "cost" && f.k === "Question" ? f.v : `${SHOW[f.k] || f.k}: ${f.v}`))]
  // Address problem: what the supplier and Angel do now (address-rules.ts); nothing once it is closed
  if (c.kind === "address" && !CLOSED.includes(c.status)) for (const [who, text] of addressLines(c)) lines.push(`${who}: ${text}`)
  // Not shipped: Angel emails the customer
  const late = c.kind === "not_shipped" ? lateLine(c) : null
  if (late) lines.push(`Angel: ${late}`)
  if (c.kind !== "announcement") lines.push(`Status: ${statusText(c)}`)
  if (c.status === "waiting_supplier" && c.kind !== "announcement" && c.kind !== "overflow" && !c.closed_at) lines.push(ANSWER)
  // Slack shows "#120684" (6 digits = a hex colour) with a colour swatch: order numbers go without "#" in Slack
  return lines.join("\n").replace(/(^|[\s(·])#(\d{3,8})\b/g, "$1$2")
}

const ANSWER = ANSWER_LINE
// The supplier's people tagged in the message as Slack gets it (owner, 21 and 22 Dec 2026: "tag them in each message you
// sent"). Only in what is sent: the saved text (data.rendered) stays without the tags, so this edits no message by itself.
// A new post pings them; an edit keeps the tags visible without a second ping.
// An address problem has a line for the supplier and one for Angel (owner, 24 Dec 2026: "these should tag angel"): their
// names become the tags there, and nobody is tagged twice. NOT SHIPPED has the line for Angel too.
export function slackText(c: Pick<Case, "supplier"> & Partial<Pick<Case, "kind">>, text: string): string {
  const angel = c.kind === "address" || c.kind === "not_shipped" ? text.replace(/^Angel: /m, `<@${ANGEL}> `) : text
  const t = c.kind === "address" ? angel.replace(/^(?:USAdrop|ShipGoods): /m, `${tagSupplier(c.supplier)} `) : angel
  return withTags(t, SUPPLIER_CONTACTS[c.supplier].filter((u) => !t.includes(`<@${u}>`)).map((u) => `<@${u}>`).join(" "))
}

// ---- Supplier holidays (W13): days in a holiday don't count towards that supplier's deadlines ----
export type Holiday = { supplier: Supplier | "all"; from: string; to: string; note: string; case_id?: number }
let holidayCache: { at: number; list: Holiday[] } | null = null
export async function loadHolidays(): Promise<Holiday[]> {
  if (holidayCache && Date.now() - holidayCache.at < 60000) return holidayCache.list
  const { data } = await db().from("sync_status").select("result").eq("key", "supplier-holidays").maybeSingle()
  const list = ((data?.result as { holidays?: Holiday[] } | null)?.holidays || [])
  holidayCache = { at: Date.now(), list }
  return list
}
export async function saveHolidays(list: Holiday[]) {
  await db().from("sync_status").upsert({ key: "supplier-holidays", ran_at: now(), ok: true, result: { holidays: list } }, { onConflict: "key" })
  holidayCache = { at: Date.now(), list }
}
// Hours from `fromIso` to now, minus the supplier's holiday hours and (unless calendar) their weekends: China time,
// Saturday and Sunday ("our team will process them on Monday")
const weekendHours = (a: number, b: number) => {
  let h = 0
  for (let t = a; t < b; t += 3600000) {
    const wd = new Date(t + 8 * 3600000).getUTCDay()
    if (wd === 0 || wd === 6) h += Math.min(3600000, b - t) / 3600000
  }
  return h
}
export function workHours(fromIso: string, s: Supplier, hol: Holiday[], calendar = false): number {
  const a = Date.parse(fromIso), b = Date.now()
  let h = (b - a) / 3600000 - (calendar ? 0 : weekendHours(a, b))
  for (const x of hol) {
    if (x.supplier !== "all" && x.supplier !== s) continue
    const hs = Date.parse(`${x.from}T00:00:00Z`), he = Date.parse(`${x.to}T23:59:59Z`)
    const o = Math.min(b, he) - Math.max(a, hs)
    if (o > 0) h -= o / 3600000
  }
  return Math.max(0, h)
}

// ---- Reading the table ----
export async function getCase(kind: Kind, key: string): Promise<Case | null> {
  const { data } = await db().from(T).select("*").eq("kind", kind).eq("key", key).maybeSingle()
  return (data as Case) || null
}
export async function getCaseById(id: number): Promise<Case | null> {
  const { data } = await db().from(T).select("*").eq("id", id).maybeSingle()
  return (data as Case) || null
}
export async function openCases(kinds?: Kind[]): Promise<Case[]> {
  let q = db().from(T).select("*").is("closed_at", null)
  if (kinds) q = q.in("kind", kinds)
  const { data, error } = await q.limit(2000)
  if (error) throw new Error(`${error.message}${/relation .* does not exist/.test(error.message) ? " (run supabase/slack-cases.sql in Supabase)" : ""}`)
  return (data || []) as Case[]
}

// The Shopify product ID (the number) right under the product link (Cici, ShipGoods, 17 Dec 2026: "can the robot
// extract the product ID for me"; owner: "go fix")
export const isProductId = (id: unknown): id is string => typeof id === "string" && /^\d{6,}$/.test(id)
export function withProductId(fields: Field[], id: string | number | null | undefined): Field[] {
  const v = id == null ? "" : String(id).split("/").pop() || ""
  if (!isProductId(v) || fields.some((f) => f.k === "Product ID")) return fields
  const out = fields.map((f) => ({ ...f }))
  const link = out.findIndex((f) => f.k === "Product" || f.k === "Link")
  const action = out.findIndex((f) => f.k === "Action required")
  out.splice(link >= 0 ? link + 1 : action >= 0 ? action : out.length, 0, { k: "Product ID", v })
  return out
}

// ---- Writing (the table first; Slack follows in sync()) ----
export type Open = { kind: CaseKind; key: string; supplier: Supplier; store?: string | null; order_number?: string | null; product?: string | null; title: string; fields: Field[]; status?: Status; data?: CaseData; firstLines?: string[]; by?: string }

// Opens a case once. Already there: the fields are refreshed (an open case only), nothing is posted twice.
export async function openCase(o: Open): Promise<{ case: Case; created: boolean }> {
  const prev = await getCase(o.kind, o.key)
  if (prev) {
    // Refresh from the source without wiping what the supplier filled in: a "-" never overwrites a value, fields are never dropped
    if (!prev.closed_at) {
      const merged = prev.fields.map((f) => ({ ...f }))
      for (const f of o.fields) {
        const m = merged.find((x) => x.k === f.k)
        if (!m) {
          const link = f.k === "Product ID" ? merged.findIndex((x) => x.k === "Product" || x.k === "Link") : -1
          const i = link >= 0 ? link + 1 : merged.findIndex((x) => x.k === "Action required")
          merged.splice(i < 0 ? merged.length : i, 0, { ...f })
        }
        else if (f.v !== "-" && m.v !== f.v) m.v = f.v
      }
      if (JSON.stringify(prev.fields) !== JSON.stringify(merged)) return { case: await patchCase(prev, { fields: merged }), created: false }
    }
    return { case: prev, created: false }
  }
  const row = {
    kind: o.kind, key: o.key, supplier: o.supplier, store: o.store ?? null, order_number: o.order_number ?? null, product: o.product ?? null,
    title: o.title, fields: o.fields, status: o.status || "waiting_supplier",
    data: { ...(o.data || {}), outbox: o.firstLines || [] }, history: [{ at: now(), by: o.by || "bot", text: "opened" }],
  }
  const { data, error } = await db().from(T).insert(row).select("*").single()
  if (error) {
    // a parallel run opened it a moment ago
    const again = await getCase(o.kind, o.key)
    if (again) return { case: again, created: false }
    throw new Error(`${error.message}${/relation .* does not exist/.test(error.message) ? " (run supabase/slack-cases.sql in Supabase)" : ""}`)
  }
  return { case: data as Case, created: true }
}

// Every write to a case row goes through here (audit, 20 Dec 2026). The change is worked out from the row as it is NOW and
// only lands if nobody wrote the row in between (same updated_at); otherwise the row is read again and the change worked
// out again. Before, a copy read minutes earlier (a long run, a Slack event at the same moment) wrote its old status,
// fields and thread lines back: a supplier's answer vanished from the dashboard, or a reminder line was posted twice.
// change returns the columns to write, or null for "nothing to write" (then the row as read comes back). first = the
// caller's own copy, tried first (no extra read when nothing changed meanwhile). force: the last try writes anyway.
export async function updateCase(id: number, change: (cur: Case) => Record<string, unknown> | null, opts: { first?: Case; force?: boolean } = {}): Promise<Case | null> {
  const tries = 5
  for (let i = 0; i < tries; i++) {
    const cur = i === 0 && opts.first?.updated_at ? opts.first : await getCaseById(id)
    if (!cur) return null
    const upd = change(cur)
    if (!upd) return cur
    const cas = !(opts.force !== false && i === tries - 1)
    let q = db().from(T).update({ ...upd, updated_at: nextStamp(cur.updated_at) }).eq("id", id)
    if (cas) q = q.eq("updated_at", cur.updated_at)
    const { data, error } = await q.select("*")
    if (error) throw new Error(error.message)
    if (data?.length) return data[0] as Case
  }
  return null
}

// A few keys of a case's data saved on the row as it is now (never a whole old copy of data); cols = other columns
export async function setCaseData(id: number, patch: Record<string, unknown>, cols: Record<string, unknown> = {}): Promise<Case | null> {
  return updateCase(id, (cur) => ({ ...cols, data: { ...cur.data, ...patch } }))
}

// A one-time mark (a done "auto" to-do with a unique auto_key, like case-more.ts / backend-slack.ts): true for the first
// caller only, so two runs at the same moment never handle the same thing twice. Any other database error is thrown
// (then nothing is marked and the thing is tried again next time).
export async function claim(key: string, label: string): Promise<boolean> {
  const t = now()
  const { error } = await db().from("todos").insert({ auto_key: key.slice(0, 250), label: label.slice(0, 300), source: "auto", date: t.slice(0, 10), done: true, done_at: t })
  if (!error) return true
  if (error.code === "23505") return false
  throw new Error(error.message)
}
export async function unclaim(key: string) {
  await db().from("todos").delete().eq("auto_key", key.slice(0, 250))
}

export type Patch = { fields?: Field[]; set?: Record<string, string>; status?: Status; note?: string | null; line?: string; by?: string; log?: string; data?: Partial<CaseData>; overdue?: boolean; needs_look?: boolean; supplier_replied_at?: string; title?: string; reminders?: number }
// Change a case: fields (whole list, or set single values), status (+ note), a thread line, data. Closing stamps closed_at.
// Applied to the row as it is now (updateCase): a thread line is added to the lines waiting now, a whole field list only
// changes the fields the caller changed (mergeFields).
export async function patchCase(c: Case, p: Patch): Promise<Case> {
  const row = await updateCase(c.id, (cur) => {
    const fields = (p.fields ? mergeFields(c.fields || [], p.fields, cur.fields || []) : cur.fields || []).map((f) => ({ ...f }))
    for (const [k, v] of Object.entries(p.set || {})) {
      const f = fields.find((x) => x.k === k)
      if (f) f.v = v
      else fields.push({ k, v })
    }
    const status = p.status || cur.status
    const data: CaseData = { ...cur.data, ...(p.data || {}) }
    if (p.note !== undefined) data.note = p.note
    // The newest supplier reply: "overdue" counts from here (supplier_replied_at keeps the first one, for the scorecard)
    if (p.supplier_replied_at) data.last_reply_at = latest(p.supplier_replied_at, cur.data.last_reply_at)
    // When the status last changed: the clock for "waiting for the customer / customer service" (tickDeadlines)
    if (status !== cur.status) { data.status_at = now(); delete data.customer_late }
    if (p.line) data.outbox = [...(data.outbox || []), p.line]
    const hist = [...(cur.history || [])]
    const logText = p.log || (p.status && p.status !== cur.status ? `status → ${STATUS_LABEL[p.status].replace("{S}", SUPPLIER_NAME[cur.supplier])}${p.note ? ` (${p.note})` : ""}` : p.line || "")
    if (logText) hist.push({ at: now(), by: p.by || "bot", text: logText.slice(0, 500) })
    const closing = CLOSED.includes(status) && !cur.closed_at
    const reopening = !CLOSED.includes(status) && !!cur.closed_at
    return {
      fields, status, data, history: hist.slice(-80),
      ...(p.title ? { title: p.title } : {}),
      ...(p.reminders !== undefined ? { reminders: p.reminders, last_reminder_at: null } : {}), // asked again: its reminder starts over
      ...(closing ? { closed_at: now(), overdue: false } : {}),
      ...(reopening ? { closed_at: null } : {}),
      ...(p.overdue !== undefined ? { overdue: p.overdue } : {}),
      ...(p.needs_look !== undefined ? { needs_look: p.needs_look } : {}),
      ...(p.supplier_replied_at && !cur.supplier_replied_at ? { supplier_replied_at: p.supplier_replied_at } : {}),
    }
  }, { first: c })
  if (!row) throw new Error(`Case ${c.id} not found`)
  return row
}

// ---- Slack: post / edit / thread lines (only here) ----
const CAP_PER_CHAT_PER_DAY = 15
const dayKey = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" })

async function postedToday(channel: string): Promise<number> {
  const since = new Date(Date.now() - DAY).toISOString()
  const { count } = await db().from(T).select("id", { count: "exact", head: true }).eq("channel", channel).gte("data->>posted_at", since).is("data->>overflow_of", null)
  return count || 0
}

// The chat's "More cases today" message (improvement 8): one per chat per day, cases listed in its thread
async function overflowCase(channel: string, s: Supplier): Promise<Case> {
  const key = `${channel}|${dayKey()}`
  const prev = await getCase("overflow", key)
  if (prev) return prev
  const { data, error } = await db().from(T).insert({ kind: "overflow", key, supplier: s, title: "More cases today", fields: [{ k: "Cases", v: "0" }, { k: "How to reply", v: "in the thread, start with the order number (Order #1145: …)" }], status: "waiting_supplier", channel, data: { outbox: [] }, history: [] }).select("*").single()
  if (error) { const again = await getCase("overflow", key); if (again) return again; throw new Error(error.message) }
  return data as Case
}

export async function topicChannel(c: Pick<Case, "kind" | "supplier">): Promise<string> {
  if (c.kind === "overflow" || c.kind === "list") throw new Error("overflow/list has its channel already")
  return channelId(channelNameFor(KIND[c.kind].topic, c.supplier))
}

const slackErr = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Every request for a lower price: 20 or 60 sold, cost too high, the old supplier was cheaper, cheaper on 1688
export const onWeekList = (c: Pick<Case, "kind" | "data">): boolean => (c.kind === "price" || c.kind === "cost") && !c.data.single

// Bring one case's Slack message in line with the table: post it (cap/overflow), edit it, post its thread lines
// click = Keano sends this one himself: it goes out at any hour
export async function syncToSlack(c: Case, click = false): Promise<{ posted?: boolean; edited?: boolean; lines?: number; error?: string }> {
  if (await slackPaused()) return {}
  if (c.kind === "list" || isListKind(c.kind)) return {} // the daily lists (slack-lists.ts syncLists)
  if (c.data.dashboard_only) {
    // Customer problems: Angel posts them in Slack herself (case-sources.ts). A request she posted herself
    // (slack-channel-read.ts trackRequest) gets the bot's reminders in her message's thread, nothing else.
    const th = c.data.thread as { channel?: string; ts?: string } | undefined
    if (th?.channel && th.ts && (c.data.outbox || []).length && !c.closed_at) {
      try { return { lines: await flushOutbox({ ...c, channel: th.channel, ts: th.ts }) } } catch (e) { return { error: `${c.title}: ${slackErr(e)}` } }
    }
    return {}
  }
  // A lower price is a line on the week's list, never a message of its own (owner, 31 Dec 2026: 54 of 70 messages with one
  // product each got no answer; before that, 21 Dec: "STOP SENDING SO MANY OF THESE"). "Agreed: $16.90" goes in that thread
  const week = onWeekList(c) ? c.data.week : undefined
  if (week && (c.data.outbox || []).length) {
    try {
      const lines = await flushOutbox({ ...c, channel: week.channel, ts: week.ts }, `${week.n}. ${c.product || c.title.split(" — ")[0]}: `)
      if (!c.ts) return { lines }
    } catch (e) { return { error: `${c.title}: ${slackErr(e)}` } }
  }
  if (!c.ts && onWeekList(c)) return {}
  try {
    // 1) Not posted yet (open cases only; a case closed before it was ever posted stays dashboard-only)
    if (!c.ts && !c.data.overflow_of) {
      if (c.closed_at) return {}
      if (!click && !mayPost(c.kind, isOrderKind(c.kind), Date.now())) return {} // waits for the supplier's morning
      const channel = c.channel || (await topicChannel(c))
      // Owner: every case its own thread, never bundled. Orders always post (the customer waits); product cases
      // (prices, best sellers, sizing, …) over 15 new a day in one chat wait for the next day, oldest first.
      if (!isOrderKind(c.kind) && c.kind !== "overflow" && c.kind !== "announcement" && (await postedToday(channel)) >= CAP_PER_CHAT_PER_DAY) return {}
      // Only one run posts a case's first message (audit, 20 Dec 2026): the case is marked first. A run that finds it
      // posted already, or marked by another run in the last 2 minutes, leaves it (no second thread for one case).
      const mark = now()
      const mine = await updateCase(c.id, (cur) => (!cur.ts && !cur.closed_at && !(cur.data.posting_at && Date.now() - Date.parse(String(cur.data.posting_at)) < 120000) ? { data: { ...cur.data, posting_at: mark } } : null), { force: false })
      if (!mine || mine.data.posting_at !== mark) return {}
      c = mine
      const text = render(c)
      const sent = slackText(c, text)
      // One thread per order (owner, 20 Dec 2026): a person already posted about this order in this chat → the bot's
      // message goes as a reply under that post, and the case follows that thread (like a request Angel posted herself)
      if (NEW_SLACK_MESSAGES && isOrderKind(c.kind) && c.order_number) {
        const { personPost } = await import("./slack-channel-read")
        const th = await personPost(channel, String(c.order_number).replace(/\D/g, "")).catch(() => null)
        if (th) {
          const data = { ...c.data, dashboard_only: true, thread: { channel, ts: th }, joined: "a person's post", outbox: [sent, ...(c.data.outbox || [])], rendered: text, posted_at: now() }
          await db().from(T).update({ channel, data }).eq("id", c.id)
          return { posted: true, lines: await flushOutbox({ ...c, channel, ts: th, data }) }
        }
      }
      const { caseBlocks } = await import("./slack-buttons")
      const bl = await caseBlocks(c, sent)
      const j = await slackApi("chat.postMessage", { channel, text: sent, ...bl, unfurl_links: false, unfurl_media: false }, true) as { ts?: string }
      if (!j.ts) throw new Error("Slack returned no message id")
      const posted = { rendered: text, posted_at: now(), posting_at: undefined, ...(bl.blocks ? { buttons: true } : {}) }
      c = (await setCaseData(c.id, posted, { channel, ts: j.ts })) || { ...c, channel, ts: j.ts, data: { ...c.data, ...posted } }
      const r = await flushOutbox(c)
      return { posted: true, lines: r }
    }
    // 2) Listed in a "More cases today" message: changes go as a line in that thread
    if (c.data.overflow_of) {
      const ov = await getCaseById(c.data.overflow_of)
      const text = render(c)
      const lines = c.data.outbox || []
      if (ov?.ts && (text !== c.data.rendered || lines.length)) {
        const changed = text !== c.data.rendered ? [`${c.title}: ${statusText(c)}`] : []
        for (const l of [...changed, ...lines]) await slackApi("chat.postMessage", { channel: ov.channel, thread_ts: ov.ts, text: l.startsWith(c.title) ? l : `${c.title}: ${l}`, unfurl_links: false }, true)
        await db().from(T).update({ data: { ...c.data, rendered: text, outbox: [] } }).eq("id", c.id)
      }
      return {}
    }
    // 3) Posted: edit when the text changed, then the thread lines
    const text = render(c)
    let edited = false
    if (text !== c.data.rendered) {
      const { caseBlocks } = await import("./slack-buttons")
      // A message that had buttons gets plain text blocks once the case no longer waits for the supplier (buttons off)
      const sent = slackText(c, text)
      const bl = await caseBlocks(c, sent)
      const blocks = bl.blocks || (c.data.buttons ? [{ type: "section", text: { type: "mrkdwn", text: sent.slice(0, 2900) } }] : undefined)
      await slackApi("chat.update", { channel: c.channel, ts: c.ts, text: sent, ...(blocks ? { blocks } : {}) }, true)
      const saved = { rendered: text, ...(bl.blocks && !c.data.buttons ? { buttons: true } : {}) }
      c = (await setCaseData(c.id, saved)) || { ...c, data: { ...c.data, ...saved } }
      edited = true
    }
    const lines = await flushOutbox(c)
    return { edited, lines }
  } catch (e) {
    const m = slackErr(e)
    if (/message_not_found|cant_update_message/.test(m)) {
      // The message was deleted in Slack: post it again on the next run (open cases only)
      await setCaseData(c.id, { rendered: null, posted_at: null }, { ts: null }).catch(() => null)
    }
    return { error: `${c.title}: ${m}` }
  }
}

// Thread lines one at a time (audit, 20 Dec 2026): a line comes off the outbox (saved) before it's posted, so two runs at
// the same moment never post the same line, and a run stopped halfway never posts it a second time. Before, every line
// was posted first and only then taken off. A post that fails puts its line back in front.
async function flushOutbox(c: Case, before = ""): Promise<number> {
  if (!(c.data.outbox || []).length || !c.ts || !c.channel) return 0
  let sent = 0
  for (let i = 0; i < 50; i++) {
    const took: { line: string | null } = { line: null }
    const row = await updateCase(c.id, (cur) => {
      const out = cur.data.outbox || []
      took.line = out.length ? out[0] : null
      return out.length ? { data: { ...cur.data, outbox: out.slice(1) } } : null
    }, { force: false })
    const line = took.line
    // nothing left, or the case kept changing under us: the rest goes next run
    if (!row || line === null) break
    try {
      await slackApi("chat.postMessage", { channel: c.channel, thread_ts: c.ts, text: `${before}${line}`, unfurl_links: false, unfurl_media: false }, true)
    } catch (e) {
      await updateCase(c.id, (cur) => ({ data: { ...cur.data, outbox: [line, ...(cur.data.outbox || [])] } })).catch(() => null)
      throw e
    }
    sent++
  }
  return sent
}

// ---- Deadlines (improvement 4 + 5 + 6): the "Days waiting" line edits itself, 1 reminder, then Overdue ----
// onHold = orders whose address isn't checked yet (address-rules.ts ordersOnHold) or that wait for a quote: never "please
// ship today" for those. nudged = supplier + topic that had a reminder today (nudgedToday); this adds to it.
export const nudgedToday = (cases: Pick<Case, "kind" | "supplier" | "last_reminder_at">[]): Set<string> =>
  new Set(cases.filter((c) => !isOrderKind(c.kind) && c.last_reminder_at && Date.now() - Date.parse(c.last_reminder_at) < ONE_A_DAY).map((c) => `${c.supplier}|${c.kind}`))
// Promises asked about in the last day, per supplier: at most CHASE_A_DAY, so twelve old ones never land in one minute
export const CHASE_A_DAY = 3
export const chasedToday = (cases: Pick<Case, "supplier" | "data">[]): Record<Supplier, number> => {
  const out: Record<Supplier, number> = { usadrop: 0, shipgoods: 0 }
  for (const c of cases) if (c.data.chased && Date.now() - Date.parse(c.data.chased) < ONE_A_DAY) out[c.supplier]++
  return out
}
// They promised it and the bot didn't ask about it yet, or did in the last 3 days. A quality check stays open that long:
// "we will provide it in the next two days" closed as "no answer" after 72 hours, five times in a week (31 Dec 2026)
export const promiseStands = (c: Pick<Case, "history" | "supplier" | "data">): boolean =>
  !!openPromise(c.history || [], SUPPLIER_NAME[c.supplier], saidLater, asksUs) && (!c.data.chased || Date.now() - Date.parse(c.data.chased) < 3 * DAY)
// Prices have the weekly list, out of stock has its own question every week
const CHASE: Kind[] = ["not_shipped", "order_quote", "stuck", "change", "bad_item", "qc", "sizing", "quote", "credits"]
const askedInSlack = (c: Case) => c.fields.find((f) => f.k === "Asked in Slack")?.v
export async function tickDeadlines(snap: Case, hol: Holiday[], onHold?: Set<string>, nudged?: Set<string>, chased?: Record<Supplier, number>, paid?: Set<string> | null): Promise<Case> {
  if (snap.closed_at || snap.kind === "overflow" || snap.kind === "list") return snap
  // The row as it is now, not the run's list from minutes ago (audit, 20 Dec 2026): a supplier answer that came in through
  // a Slack event meanwhile must stop the reminder, and its status must not be written back to "waiting"
  const c = await getCaseById(snap.id)
  if (!c || c.closed_at || c.kind === "overflow" || c.kind === "list") return c || snap
  // A line in a chat that was read as a request before the word list knew better: closed, nothing goes to Slack
  const asked = askedInSlack(c)
  if (asked && c.data.dashboard_only && !orderNumbersIn(asked).length && !requestKind(asked)) {
    return patchCase(c, { status: "resolved", note: "a chat message, not a request", needs_look: false, overdue: false, data: { outbox: [] } })
  }
  const meta = KIND[c.kind]
  // Nobody was asked yet (it waits for their morning): no clock
  if (!isOrderKind(c.kind) && !c.ts && !c.data.thread && !c.data.overflow_of) return c
  const base = c.data.base_at || (!isOrderKind(c.kind) && c.data.posted_at as string | undefined) || c.opened_at
  const h = workHours(base, c.supplier, hol, !!meta.calendar)
  let cur = c
  // Days waiting (orders, address): calendar days, edits the line, no new post
  if (cur.fields.some((f) => f.k === "Days waiting")) {
    const d = String(Math.floor(workHours(base, c.supplier, hol, true) / 24))
    if (cur.fields.find((f) => f.k === "Days waiting")?.v !== d) cur = await patchCase(cur, { set: { "Days waiting": d } })
  }
  // Waiting for the customer (owner, 17 Dec 2026, Slack findings: the chicken pajama orders #51037/#51066/#51071 and
  // #1071/#1076 waited days for a customer's answer with nobody chasing). 2 days (calendar: the customer waits) on
  // "waiting for the customer" or "waiting for customer service" = a to-do for Angel: follow up once more, or offer the
  // refund the policy says. Never refunded by itself.
  if (isOrderKind(cur.kind) && (cur.status === "waiting_customer" || cur.status === "waiting_cs") && !cur.data.customer_late) {
    // When the status last changed (older cases: the last "status →" line of the history; updated_at moves every day)
    const since = String(cur.data.status_at || [...(cur.history || [])].reverse().find((x) => x.text.startsWith("status →"))?.at || cur.opened_at)
    if (Date.now() - Date.parse(since) >= 2 * DAY) {
      cur = await patchCase(cur, { data: { customer_late: now() }, needs_look: true, log: `${cur.status === "waiting_customer" ? "the customer" : "customer service"} hasn't moved this in 2 days: on Angel's to-do` })
    }
  }
  // "Okay friend, will refunded" and it's back on their own bill: done, also when the bot already asked. #1095 (31 Dec 2026) was
  // asked about $20.72 that came back the same day they said it
  const word = isOrderKind(cur.kind) && ["waiting_supplier", "checking"].includes(cur.status) ? openPromise(cur.history || [], SUPPLIER_NAME[cur.supplier], saidLater, asksUs) : null
  const money = !!word && moneyBack(word.said)
  if (money && paid?.has(orderKey(cur.store, cur.order_number))) return patchCase(cur, { status: "resolved", note: "paid back on their bill", needs_look: false, overdue: false })
  const held = cur.kind === "not_shipped" && (!!cur.data.wait_quote || !!onHold?.has(orderKey(cur.store, cur.order_number)))
  // "Will resend it", "ships tomorrow", "let me check" and 3 working days later still open: asked once, in their own words
  // (owner, 31 Dec 2026: "Chase promises"). A credit they agreed to is followed on the next bill (case-sources.ts)
  if ((cur.status === "waiting_supplier" || (cur.status === "checking" && cur.kind !== "credits")) && CHASE.includes(cur.kind) && !cur.data.chased && !held && !(money && paid === null) && inChinaDay(Date.now()) && (chased?.[cur.supplier] || 0) < CHASE_A_DAY) {
    const p = openPromise(cur.history || [], SUPPLIER_NAME[cur.supplier], saidLater, asksUs)
    if (p && workHours(p.quiet, cur.supplier, hol, !!meta.calendar) >= PROMISE_HOURS) {
      const line = chaseLine(p, cur.kind)
      cur = await patchCase(cur, { line, log: `asked about their promise: ${line}`, data: { chased: now() } })
      if (chased) chased[cur.supplier]++
      return cur
    }
  }
  // Only while we wait for the supplier
  if (cur.status !== "waiting_supplier") return cur
  if (held) return cur
  // Out of stock: they answered, but not clearly. Keano reads it first, so no "please answer yes or no" meanwhile
  if (cur.kind === "stock" && cur.needs_look) return cur
  // An assistant, not a second voice (owner, 24 Dec 2026): one reminder, in the supplier's day, and none once they wrote
  // back after we asked (a person reads it) or in a teammate's thread about a parcel that already left. Those count as
  // sent, so nothing follows later; still no real answer = the Overdue list, as before.
  const waited = cur.kind === "change" ? chinaDayHours(Date.parse(base), Date.now()) : h
  const due = meta.reminders.filter((r) => waited >= r.hours)
  const topic = `${cur.supplier}|${cur.kind}`
  const said = [cur.supplier_replied_at, cur.data.last_reply_at].some((t) => answeredSince(latest(base, cur.data.status_at, cur.data.released_at), t as string | null | undefined))
  const theirs = askedInSlack(cur)
  if (!isListKind(cur.kind) && due.length > cur.reminders && (said || (theirs && !mayStillShip(theirs)))) {
    cur = await patchCase(cur, { log: said ? "no reminder: they answered" : "no reminder: this parcel already left" })
    await db().from(T).update({ reminders: due.length }).eq("id", cur.id)
    cur = { ...cur, reminders: due.length }
  } else if (!isListKind(cur.kind) && due.length > cur.reminders && inChinaDay(Date.now()) && (isOrderKind(cur.kind) || !nudged?.has(topic))) {
    nudged?.add(topic)
    const r = due[due.length - 1] // the latest deadline passed (never two at once)
    const tag = tagSupplier(cur.supplier)
    // "Day 5" is the real day: an order that was on hold gets its reminder later
    const text = cur.kind !== "change" ? r.text.replace(/^Day \d+/, `Day ${Math.floor(h / 24)}`) : cur.data.on_the_way ? PARCEL_REMINDER : askAgain(cur.fields.find((f) => f.k === "Request")?.v || "", cur.order_number)
    cur = await patchCase(cur, { line: `${tag ? `${tag} ` : ""}${text}`, log: `reminder: ${text}` })
    await db().from(T).update({ reminders: due.length, last_reminder_at: now() }).eq("id", cur.id)
    cur = { ...cur, reminders: due.length, last_reminder_at: now() }
  }
  // Overdue = this long without a word from the supplier: from their newest reply, not from the opening date (audit,
  // 22 Dec 2026: an answered case was put back on "hasn't answered" in the same run). The reminders still use h.
  const quiet = workHours(latest(base, cur.supplier_replied_at, cur.data.last_reply_at, cur.data.released_at), c.supplier, hol, !!meta.calendar)
  if (meta.overdueAfterHours && quiet >= meta.overdueAfterHours && !cur.overdue && !(cur.kind === "qc" && promiseStands(cur))) cur = await patchCase(cur, { overdue: true, log: "overdue at supplier: on Keano's list" })
  return cur
}

// ---- Replies: fill-in lines ----
// "Tracking: YT123" → { tracking: "YT123" }. Keys are matched without case/spaces; "Old | New | Valid from" also read.
const ALIASES: Record<string, string> = {
  tracking: "tracking", trackingnumber: "tracking", track: "tracking",
  shipdate: "ship_date", shippingdate: "ship_date", willship: "ship_date",
  problem: "problem", parcelstatus: "parcel_status", status: "parcel_status", nextstep: "next_step", proofofdelivery: "proof",
  customercontacted: "customer_contacted", correctaddress: "correct_address", newaddress: "correct_address",
  supplierconfirmed: "supplier_confirmed", confirmed: "supplier_confirmed",
  realstockphotos: "real_photos", realphotos: "real_photos", sizechartright: "size_chart_ok", goodtosell: "recommend",
  truetosize: "true_to_size", material: "material", fabric: "material", matchesourimage: "matches", matchesimage: "matches", matches: "matches", betterprice: "better_price", fit: "fit", lenswidth: "lens_width", bridge: "bridge", templelength: "temple_length", framewidth: "frame_width", rightframepacked: "right_size_packed", returns: "returns", refundsandreturns: "returns", returnsreason: "returns", sizechartcorrect: "size_chart_ok", yourecommenditforresale: "recommend", recommend: "recommend", recommendforresale: "recommend",
  whatwentwrong: "what_went_wrong", fix: "fix",
  size: "size", chest: "chest", length: "length", waist: "waist", rightsizepacked: "right_size_packed",
  oldprice: "old_price", newprice: "new_price", validfrom: "valid_from", from: "valid_from", price: "price", product: "product",
  credited: "credited", oninvoice: "on_invoice", notagreed: "not_agreed",
  question: "question", questionoridea: "question", idea: "question",
  evidencesubmitted: "evidence",
  whatchanges: "what_changes", fromto: "from_to", whichordersproducts: "which", whatwedo: "what_we_do",
}
export function parseReply(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  const clean = text.replace(/[*_`]/g, "")
  for (const raw of clean.split(/\n/)) {
    const line = raw.trim()
    const m = line.match(/^([A-Za-z][A-Za-z /?'-]{1,40}?)\s*[:=]\s*(.+)$/)
    if (m) {
      const k = ALIASES[m[1].toLowerCase().replace(/[^a-z]/g, "")]
      if (k && !out[k]) out[k] = m[2].trim()
      continue
    }
    // price one-liner "18.40 | 16.90 | 15 Dec"
    if (line.includes("|") && !out.new_price) {
      const p = line.split("|").map((x) => x.trim())
      const num = (s?: string) => (s && /\d/.test(s) ? (s.replace(/,/g, ".").match(/\d+(?:\.\d+)?/) || [""])[0] : "")
      if (p.length >= 2 && num(p[1]) && !/old\s*price/i.test(p[0])) {
        out.old_price = num(p[0]); out.new_price = num(p[1])
        if (p.length >= 3) out.valid_from = p[p.length - 1]
      }
    }
  }
  return out
}
const yes = (v?: string) => /^(y|yes|ja|ok|true|done)/i.test(String(v || "").trim())
const no = (v?: string) => /^(n|no|nee|false)\b/i.test(String(v || "").trim())

// Internal people (Keano, customer service) vs the supplier, for the scorecard. SLACK_INTERNAL_USERS = "U…,U…"
const INTERNAL = new Set([...(process.env.SLACK_INTERNAL_USERS || "").split(",").map((x) => x.trim()).filter(Boolean), ANGEL])
// Record first, then switch on once the list in sync_status "slack-people" is checked
const PEOPLE_ON = true // checked 17 Dec 2026: Celine-USAdrop (name) and Cici (other company) = supplier
export const isInternal = (user?: string) => !!user && (INTERNAL.has(user) || (PEOPLE_ON && PEOPLE.get(user)?.side === "team"))
// Who wrote it, as far as we KNOW (call knowPeople on the messages first). "unknown" = Slack couldn't tell us: such a
// message is left for the next run and never read as the supplier's answer (owner, 20 Dec 2026, Slack read-back:
// Kevin and Becky were unknown; an unknown writer used to count as the supplier).
export const sideOf = (user?: string): "team" | "supplier" | "unknown" =>
  !user ? "unknown" : INTERNAL.has(user) ? "team" : PEOPLE.get(user)?.side || "unknown"

// Who wrote a message in a supplier chat: our team or the supplier (owner, 17 Dec 2026: the owner's own "No dont ship
// this one!" and "Also look for a different supplier" were read as USAdrop's answers, because only Angel was known).
// Every person who writes is looked up once in Slack (users.info): a supplier is a guest, someone from another company
// (Slack Connect) or someone whose name says the supplier ("Celine-USAdrop"); a full member of our workspace is team.
// Saved in sync_status "slack-people", so it shows who is counted as what. Without the users:read scope nothing is
// learned and only SLACK_INTERNAL_USERS (and Angel) count as team, as before.
export type SlackPerson = { id: string; name: string; side: "team" | "supplier"; why: string; at: string }
const PEOPLE = new Map<string, SlackPerson>()
let peopleLoadedAt = 0
let ownTeam: string | null = null
const SUPPLIER_WORDS = /usa\s?drop|ship\s?goods/i
// The profile Slack puts on every message a person writes (no extra scope needed)
type MsgProfile = { display_name?: string; real_name?: string; name?: string; team?: string; is_restricted?: boolean; is_ultra_restricted?: boolean }
type Writer = { user?: string; team?: string; user_team?: string; user_profile?: MsgProfile }
let noUsersScope = false
export async function knowPeople(msgs: Writer[]): Promise<{ learned: number; error?: string }> {
  const db = getServiceClient()
  if (Date.now() - peopleLoadedAt > 10 * 60 * 1000) {
    const { data } = await db.from("sync_status").select("result").eq("key", "slack-people").maybeSingle()
    for (const p of ((data?.result as { people?: SlackPerson[] } | null)?.people || [])) PEOPLE.set(p.id, p)
    peopleLoadedAt = Date.now()
  }
  const todo = Array.from(new Set(msgs.map((m) => m.user).filter((u): u is string => !!u && !PEOPLE.has(u) && !INTERNAL.has(u))))
  if (!todo.length) return { learned: 0 }
  let error: string | undefined
  let learned = 0
  const judge = (id: string, name: string, team: string | null | undefined, guest: boolean, stranger: boolean) => {
    const why = SUPPLIER_WORDS.test(name) ? "name" : stranger || (ownTeam && team && team !== ownTeam) ? "other company" : guest ? "guest" : ""
    PEOPLE.set(id, { id, name, side: why ? "supplier" : "team", why: why || "member of our workspace", at: new Date().toISOString() })
    learned++
  }
  try {
    if (!ownTeam) ownTeam = String((await slackApi("auth.test", {}, false)).team_id || "") || null
    for (const id of todo.slice(0, 20)) {
      if (!noUsersScope) {
        try {
          const u = (await slackApi("users.info", { user: id }, false)).user as {
            team_id?: string; name?: string; real_name?: string; is_restricted?: boolean; is_ultra_restricted?: boolean; is_stranger?: boolean
            profile?: { display_name?: string; real_name?: string }
          }
          judge(id, [u.profile?.display_name, u.profile?.real_name || u.real_name, u.name].filter(Boolean).join(" / ").slice(0, 80), u.team_id, !!(u.is_restricted || u.is_ultra_restricted), !!u.is_stranger)
          continue
        } catch (e) {
          if (!/missing_scope|not_allowed/.test(String(e))) throw e
          noUsersScope = true // the app has no users:read: the message's own profile is used
        }
      }
      const m = msgs.find((x) => x.user === id && x.user_profile)
      if (m?.user_profile) {
        const pr = m.user_profile
        judge(id, [pr.display_name, pr.real_name, pr.name].filter(Boolean).join(" / ").slice(0, 80), pr.team || m.user_team || m.team, !!(pr.is_restricted || pr.is_ultra_restricted), false)
        continue
      }
      // No profile on the message (Slack leaves it off for our own members): the workspace Slack tags the message with
      const t = msgs.find((x) => x.user === id && (x.user_team || x.team))
      const team = t?.user_team || t?.team
      if (ownTeam && team) judge(id, "", team, false, false) // nothing known otherwise: stays "supplier" unless listed as team
    }
  } catch (e) { error = e instanceof Error ? e.message : String(e) }
  if (learned || error) await db.from("sync_status").upsert({ key: "slack-people", ran_at: new Date().toISOString(), ok: !error, result: { people: Array.from(PEOPLE.values()), ...(error ? { error } : {}) } }, { onConflict: "key" })
  return { learned, error }
}

// "The customer is emailed" on a NOT SHIPPED message (address-rules.ts)
const EMAILED: Patch = { set: { "Customer contacted": "Yes" } }
type SlackMsg = { ts: string; user?: string; bot_id?: string; subtype?: string; text?: string; reactions?: { name: string; count?: number; users?: string[] }[]; files?: { mimetype?: string; filetype?: string; url_private?: string; permalink?: string }[] }
const DONE = ["white_check_mark", "heavy_check_mark", "ballot_box_with_check"]

// What a reply means for each kind. Returns the patch (or null = free text, needs a look)
function applyReply(c: Case, r: Record<string, string>, fromSupplier: boolean, files: SlackMsg["files"]): Patch | null {
  const S = SUPPLIER_NAME[c.supplier]
  const by = fromSupplier ? S : "team"
  const set: Record<string, string> = {}
  switch (c.kind) {
    case "not_shipped": {
      // Angel emailed the customer: the supplier still has to ship it, so nothing else changes
      if (!fromSupplier && addressAnswer(String(r.full || r.raw || ""), c.order_number)?.emailed) return { ...EMAILED, by }
      if (r.problem && /stock/i.test(r.problem)) return { set: { Problem: r.problem }, status: "waiting_cs", note: "out of stock: offer another size/colour or refund", by }
      if (r.tracking && r.tracking !== "-") return { set: { Tracking: r.tracking }, status: "checking", note: "tracking sent, checking Shopify", by }
      if (r.ship_date) return { set: { "Ship date": r.ship_date }, status: "checking", note: `ships ${r.ship_date}`, by }
      if (r.problem) return { set: { Problem: r.problem }, status: "waiting_keano", by }
      return null
    }
    case "stuck": {
      const ps = (r.parcel_status || "").toLowerCase()
      if (r.proof) set["Proof of delivery"] = r.proof
      if (r.next_step) set["Next step"] = r.next_step
      if (r.tracking) set["New tracking"] = r.tracking
      if (/lost/.test(ps)) return { set: { ...set, "Parcel status": "Lost" }, status: "waiting_cs", note: "lost: resend or refund", by }
      if (/return/.test(ps)) return { set: { ...set, "Parcel status": "Returned" }, status: "waiting_cs", note: "returned: resend or refund", by }
      if (/deliver/.test(ps)) return { set: { ...set, "Parcel status": "Delivered" }, status: "checking", note: "delivered says the supplier, checking tracking", by }
      if (/way|transit/.test(ps)) return { set: { ...set, "Parcel status": "On the way" }, status: "checking", note: "on the way, checked again in 3 days", data: { recheck_at: new Date(Date.now() + 3 * DAY).toISOString() }, by }
      return Object.keys(set).length ? { set, by } : null
    }
    case "address": {
      const said = String(r.full || r.raw || "")
      // Only our team says that it can ship (Angel, after the customer answered); never the supplier
      if (!fromSupplier) {
        const a = addressAnswer(said, c.order_number)
        if (a?.address || a?.ok) return { ...addressGo(c, a.address || null), by }
        return a?.emailed || yes(r.customer_contacted) ? { ...addressEmailed(c), by } : null
      }
      if (r.tracking || /^No, shipped/.test(r.supplier_confirmed || "")) return { set: r.tracking ? { Tracking: r.tracking } : {}, status: "checking", note: "shipped, checking Shopify", by }
      const h = holdAnswer(said)
      if (c.data.released_at || (c.fields.find((f) => f.k === "Correct address")?.v || "-") !== "-") return h === "ok" || r.ship_date ? { by } : null // "ok, will ship today"
      return h === "hold" ? { set: { "On hold": "yes" }, by } : h ? { by } : null
    }
    case "change": {
      if (!r.supplier_confirmed) return null
      if (yes(r.supplier_confirmed)) return { set: { "Supplier confirmed": "Yes" }, status: "waiting_cs", note: c.title.endsWith("Cancel") ? "confirmed: refund the order in Shopify" : c.title.endsWith("Address") ? "confirmed: change the address in Shopify too" : "confirmed: change the order in Shopify", by }
      const reason = r.supplier_confirmed.replace(/^no[,:\s-]*/i, "")
      const left = !reason || /ship|sent|deliver|on the way|transit|too late/i.test(reason)
      return { set: { "Supplier confirmed": reason ? `No: ${reason}` : "No" }, status: "waiting_cs", note: left ? "already shipped: follow the return policy" : "the supplier can't do it: tell the customer", by }
    }
    case "qc": {
      // Best-seller check (Arthur & Bryan): real photos + a short video, true to size, material, matches our image, better price
      const imgs = (files || []).filter((f) => (f.mimetype || "").startsWith("image/")).length
      const vids = (files || []).filter((f) => (f.mimetype || "").startsWith("video/")).length
      const photos = Number(c.data.photos || 0) + imgs, videos = Number(c.data.videos || 0) + vids
      if (imgs) set.Photos = String(photos)
      if (vids) set.Video = String(videos)
      if (r.true_to_size) set["True to size"] = r.true_to_size
      if (r.fit) set.Fit = r.fit
      if (r.material) set.Material = r.material
      if (r.matches) set["Matches our image"] = r.matches
      if (r.better_price) set["Better price"] = r.better_price
      if (r.returns) set.Returns = r.returns
      if (r.problem) set.Problem = r.problem
      if (!Object.keys(set).length) return null
      const data = { photos, videos }
      const val = (k: string) => set[k] || c.fields.find((f) => f.k === k)?.v || ""
      const size = val("True to size") && val("True to size") !== "-" ? val("True to size") : val("Fit")
      const answered = [size, val("Material"), val("Matches our image")].every((v) => v && v !== "-")
      const bad = no(r.true_to_size) || no(r.matches) || (r.problem && !/^none|^no problem|^-$/i.test(r.problem))
      if (bad) return { set, data, status: "waiting_keano", note: "a problem: Scale / Hold / Drop on the dashboard", by }
      if (answered && photos >= 2 && videos >= 1) return { set, data, status: "waiting_keano", note: "all in: Scale / Hold / Drop on the dashboard", by }
      return { set, data, by }
    }
    case "bad_item": {
      if (r.what_went_wrong) set["What went wrong"] = r.what_went_wrong
      if (r.tracking) return { set: { ...set, Tracking: r.tracking }, status: "checking", note: "resent, checking Shopify", by }
      if (r.fix && /resend|reship/i.test(r.fix)) return { set: { ...set, Fix: "Resend" }, status: "waiting_supplier", note: "resend: waiting for the tracking", by }
      if (r.fix && /refund/i.test(r.fix)) return { set: { ...set, Fix: "Refund" }, status: "resolved", note: "refund: on the weekly credit list", data: { credit: true }, by }
      return Object.keys(set).length ? { set, by } : null
    }
    case "sizing": {
      for (const [k, f] of [["size", "Size"], ["chest", "Chest"], ["length", "Length"], ["waist", "Waist"], ["lens_width", "Lens width"], ["bridge", "Bridge"], ["temple_length", "Temple length"], ["frame_width", "Frame width"], ["right_size_packed", "Right size packed"]] as const) if (r[k]) set[f] = r[k]
      if (!Object.keys(set).length) return null
      if (no(r.right_size_packed)) return { set, status: "waiting_keano", note: "wrong size packed: supplier's fault", data: { credit: true }, by }
      if (r.chest || r.length || r.waist || r.lens_width || r.frame_width) return { set, status: "resolved", note: "measurements in", by }
      return { set, by }
    }
    case "price": {
      const num = (x?: string) => (x ? (x.replace(/,/g, ".").match(/\d+(?:\.\d+)?/) || [""])[0] : "")
      // Kevin 13 Dec 2026: the supplier may just answer "14.70" or "price 14.70"
      const raw = String((r as Record<string, unknown>).raw || "")
      const bare = /^\s*(?:(?:new\s+)?price\s*:?\s*)?\$?\s*\d+(?:[.,]\d+)?\s*$/i.test(raw) ? raw : ""
      r.new_price = num(r.new_price || (r as Record<string, string>).price || bare); r.old_price = num(r.old_price)
      if (!r.new_price && /\b(can'?t|cannot|not possible|no lower)\b/i.test(raw)) return { status: "waiting_keano", note: `can't go lower: ${raw.slice(0, 120)}`, by }
      if (!r.new_price) return null
      return { set: { "Old price": r.old_price || "-", "New price": r.new_price, "Valid from": r.valid_from || "-" }, status: "waiting_keano", note: "offer in: Accept or counter on the dashboard", data: { offer: { old: r.old_price, next: r.new_price, valid_from: r.valid_from } }, by }
    }
    case "quote": return Object.keys(r).length ? { status: "checking", note: "quotes coming in", by } : null
    case "order_quote": {
      // USAdrop answers with the price ("23.50", "quote 23.50"): kept on the case; it counts once it's in their order
      // list or on the invoice (the case closes by itself then)
      const raw = String((r as Record<string, unknown>).raw || "")
      const plain = plainQuote(raw)
      // or in a sentence: "The COG for this product is $52.90" (#51124, 21 Dec 2026)
      const cost = supplierCost(raw)
      const n = plain || (cost ? cost.toFixed(2) : "")
      if (!n) return null
      return { set: { Quote: `$${n}` }, status: "checking", note: "quote sent: it counts once it's in your order list or on the invoice", by }
    }
    case "credits": {
      if (r.not_agreed) return { set: { "Not agreed": r.not_agreed }, status: "waiting_keano", by }
      if (r.credited) return { set: { Credited: r.credited, ...(r.on_invoice ? { "On invoice": r.on_invoice } : {}) }, status: "checking", note: "checking the next invoice", by }
      return null
    }
    case "question": return { status: fromSupplier ? "waiting_keano" : "waiting_supplier", by }
    default: return null
  }
}

// ---- Replies: the supplier's own words (slack-words.ts, tested in tests/slack-words.test.mjs) ----

export const WRONG_ADDRESS = "address is wrong"
// The supplier's own words first (whatsapp-findings.md): costs, proof, "not ours", resend, intercept; then per kind
export function applyReplyTo(c: Case, r: Record<string, string>, fromSupplier: boolean, files: SlackMsg["files"], at?: string): Patch | null {
  const by = fromSupplier ? SUPPLIER_NAME[c.supplier] : "team"
  if (c.kind === "stock") {
    const p = stockReply({ status: c.status, data: c.data as Partial<StockData> }, String(r.raw || ""), fromSupplier, at || now())
    return p ? { ...p, by } : null
  }
  if (c.kind === "cost") {
    // "P57 – can do 15.90" / "P57 – 16.90" / "P57 – can't, factory price" (the supplier's own words, like the video)
    const raw = String(r.raw || r.new_price || r.price || "")
    // Cheaper on 1688 (owner, 25 Dec 2026): a new price = Keano accepts it on the dashboard, "can't" = Keano decides.
    // "The 1688 price is without shipping" or two prices = no answer yet, it's read by Claude or a person
    if (c.fields.some((x) => x.k === "Mode" && x.v === "1688")) {
      if (/can'?t|cannot|not possible|impossible/i.test(raw)) return { set: { Answer: raw.slice(0, 200) }, status: "waiting_keano", note: "can't buy it there: keep, raise our price or drop", by }
      const p = priceSaid(raw)
      return p ? { set: { "New price": `$${p.toFixed(2)}`, Answer: raw.slice(0, 200) }, status: "waiting_keano", note: `offers $${p.toFixed(2)}: accept on the dashboard`, data: { offer: { next: String(p) } }, by } : null
    }
    // A USAdrop quotation only counts in its quotation sheet (the only COGS source): a price typed in Slack goes nowhere
    // ShipGoods quoted less and USAdrop can't match it: Keano decides (keep, raise our price or drop)
    if (c.supplier === "usadrop" && c.fields.some((x) => x.k === "Mode" && x.v === "shipgoods") && /can'?t|cannot|not possible|\bno\b|impossible/i.test(raw)) return { set: { Answer: raw.slice(0, 200) }, status: "waiting_keano", note: "can't match the old supplier's price: keep, raise our price or drop", by }
    if (c.supplier === "usadrop" && c.fields.some((x) => x.k === "Mode" && (x.v === "quote" || x.v === "shipgoods"))) return (c.fields.some((x) => x.k === LINK_FIELD) ? priceSaid(raw) != null : /\d/.test(raw)) ? { set: { Answer: raw.slice(0, 200) }, line: "thanks. Please put it in your dashboard (Ready for quotation), only there it counts. The line goes away when it's in.", by } : null
    if (/can'?t|cannot|not possible|\bno\b|impossible/i.test(raw)) return { set: { Answer: raw.slice(0, 200) }, status: "waiting_keano", note: "can't go lower: drop, raise our price or keep", by }
    const n = (raw.replace(/,/g, ".").match(/\d+(?:\.\d{1,2})?/) || [])[0]
    if (n) return { set: { "New price": `$${Number(n).toFixed(2)}`, Answer: raw.slice(0, 200) }, status: "waiting_keano", note: `offers $${Number(n).toFixed(2)}: accept on the dashboard`, data: { offer: { next: n } }, by }
    return null
  }
  if (r.not_ours) return { status: "waiting_keano", note: "supplier says another supplier shipped this order", by }
  // The customer already has the money (refund-cancel.ts): never "refund the order in Shopify" again
  const refunded = refundedReply(c, r, fromSupplier, by)
  if (refunded !== undefined) return refunded
  if (r.need_photo) return { status: "waiting_cs", note: "supplier needs a photo: add it in the thread", by }
  if (r.fee && isOrderKind(c.kind) && priceIsResendFee(c.kind, c.fields)) return { set: { "Resend cost": r.fee }, status: "waiting_cs", note: `resend costs ${r.fee}: send the customer the payment link`, data: { fee: r.fee }, by }
  if (c.kind === "change" && r.supplier_confirmed === "intercept") return { set: { "Supplier confirmed": "can intercept" }, status: "waiting_cs", note: "can intercept: decide on the dashboard", by }
  if ((c.kind === "stuck" || c.kind === "bad_item" || c.kind === "not_shipped") && r.tracking && c.fields.some((f) => f.k === "Fix" && f.v === "Resend"))
    return { set: { "New tracking": r.tracking }, status: "resolved", note: `resent, ${r.tracking}`, by }
  if ((c.kind === "stuck" || c.kind === "bad_item") && r.fix === "Resend" && !r.tracking)
    return { set: { Fix: "Resend", ...(r.parcel_status ? { "Parcel status": r.parcel_status } : {}) }, status: "waiting_supplier", note: null, by }
  // Out of stock, or the customer's size isn't available: not shipped AND not quoted yet (USAdrop answers the quote
  // request with it too). Customer service offers a similar item or the refund; nothing ships before the customer says yes.
  const noStock = (r.problem && /stock/i.test(r.problem)) || !!r.size_missing
  if ((c.kind === "not_shipped" || c.kind === "order_quote") && noStock && !c.fields.some((f) => f.k === "Problem")) {
    const what = r.problem && /stock/i.test(r.problem) ? "out of stock" : `size not available: ${String(r.raw || "").slice(0, 120)}`
    return { set: { Problem: what }, status: "waiting_cs", note: "out of stock: customer is choosing", by }
  }
  // They said the address is wrong (ai-read.ts) and our team gives the right one in the thread: the supplier's turn again
  if (!fromSupplier && c.fields.some((f) => f.k === "Problem" && f.v === WRONG_ADDRESS)) {
    const a = addressAnswer(String(r.full || r.raw || ""), c.order_number)
    if (a?.address || a?.ok) return { set: { Problem: "-" }, status: "waiting_supplier", note: null, by }
  }
  // Our team asked for a reship in Slack and the new parcel is on its way ("Resend tracking：…", #120694)
  if (c.kind === "change" && fromSupplier && r.fix === "Resend" && r.tracking) return { set: { "New tracking": r.tracking }, status: "resolved", note: `resent, ${r.tracking}`, by }
  return applyReply(c, r, fromSupplier, files)
}

// Once per case (17 Dec 2026): supplier answers read before the out-of-stock wording was widened ("out of shock", "doesn't
// have an S size", "maximum size is 44", …) are read again from the case's history, so #51037/#51066/#51071/#51097 stop
// waiting for USAdrop and go to customer service.
export async function rereadStockAnswers(): Promise<number> {
  const all = await openCases(["not_shipped", "order_quote"])
  let n = 0
  // A product link's number taken as the tracking code (same day): the case said "tracking sent" while nothing shipped.
  // Numbers that appear inside a link in any open case's history are not tracking codes.
  const linkNums = new Set<string>()
  for (const c of all) for (const h of c.history || []) for (const u of Array.from(h.text.matchAll(/https?:\/\/[^\s>|]+/g))) for (const d of Array.from(u[0].matchAll(/\d{8,}/g))) linkNums.add(d[0])
  for (const c of all.filter((x) => x.kind === "not_shipped" && x.status === "checking" && !x.data.link_track_fixed)) {
    const tr = c.fields.find((f) => f.k === "Tracking")?.v || ""
    if (!tr || !linkNums.has(tr.replace(/\D/g, "")) || tr.replace(/\D/g, "") !== tr) continue
    const stock = /stock|size not available/i.test(c.fields.find((f) => f.k === "Problem")?.v || "")
    await patchCase(c, { set: { Tracking: "-" }, status: stock ? "waiting_cs" : "waiting_supplier", note: stock ? "out of stock: customer is choosing" : null, data: { link_track_fixed: true }, log: `"${tr}" was the number of a product link, not a tracking code` })
    n++
  }
  // Same order, out of stock in another case (17 Dec 2026: #51066/#51071/#51097 were out of stock in their quote case, and
  // we told USAdrop "DO NOT ship", but their not-shipped case went back to "Please ship today" reminders). One order, one
  // answer: the other open cases of that order wait for customer service too, and get no more reminders.
  const stockOrders = new Set(all.filter((c) => /stock|size not available/i.test(c.fields.find((f) => f.k === "Problem")?.v || "")).map((c) => `${c.store}|${c.order_number}`))
  for (const c of all.filter((x) => x.order_number && (x.status === "waiting_supplier" || x.status === "checking") && !x.fields.some((f) => f.k === "Problem") && stockOrders.has(`${x.store}|${x.order_number}`))) {
    await patchCase(c, { set: { Problem: "out of stock" }, status: "waiting_cs", note: "out of stock: customer is choosing", log: "same order is out of stock in its other case: no ship reminders, customer service asks the customer" })
    n++
  }
  // Read every open case's supplier lines again each time the word list grows (bump READ_V with the new words)
  const READ_V = 2 // 2: "closest similar style", "ship this similar style" (17 Dec 2026)
  const open = (await openCases(["not_shipped", "order_quote"])).filter((c) => (c.data.stock_reread as unknown) !== READ_V && !c.fields.some((f) => f.k === "Problem"))
  for (const c of open) {
    const S = SUPPLIER_NAME[c.supplier]
    const said = (c.history || []).filter((h) => h.by === S).map((h) => h.text.replace(/^[^:]*:\s*/, ""))
    let cur = c
    for (const t of said) {
      const p = applyReplyTo(cur, parseWords(t), true, undefined)
      if (p?.set?.Problem) { cur = await patchCase(cur, { ...p, log: `read again (wider out-of-stock words): ${t.slice(0, 200)}`, needs_look: false }); n++; break }
    }
    await setCaseData(cur.id, { stock_reread: READ_V })
  }
  return n
}

// Read one case's thread: new replies → fields/status; ✅ on the post → resolved. Returns true when something changed.
export async function readThread(c: Case): Promise<{ changed: boolean; error?: string }> {
  if (!c.ts || !c.channel || c.kind === "announcement" || c.kind === "list") return { changed: false }
  // As it is now: the 15-minute run reads its list of cases at the start, and an answer that came in meanwhile was already
  // handled by the Slack event. With the old copy it counted twice and the bot wrote its line twice (31 Dec 2026)
  const mine = await getCaseById(c.id).catch(() => null)
  if (mine?.ts) c = mine
  let msgs: SlackMsg[]
  try {
    msgs = ((await slackApi("conversations.replies", { channel: c.channel, ts: c.ts, limit: 200, ...(c.data.read_until ? { oldest: c.data.read_until } : {}) }, false)).messages || []) as SlackMsg[]
  } catch (e) { return { changed: false, error: slackErr(e) } }
  await knowPeople(msgs.flatMap((m) => [m as Writer, ...(m.reactions || []).flatMap((r) => (r.users || []).map((user) => ({ user })))])).catch(() => null) // also who only put a tick or an emoji on it
  let cur = c
  let changed = false
  const root = msgs.find((m) => m.ts === c.ts)
  const replies = msgs.filter((m) => m.ts !== c.ts && !m.bot_id && (!m.subtype || m.subtype === "file_share" || m.subtype === "thread_broadcast") && m.user && (!c.data.read_until || Number(m.ts) > Number(c.data.read_until)))
  let stopAt: string | null = null // first reply whose writer Slack couldn't tell us: read again next run
  for (const m of replies) {
    if (sideOf(m.user) === "unknown") { stopAt = m.ts; break }
    const fromSupplier = !isInternal(m.user)
    const at = new Date(Number(m.ts) * 1000).toISOString()
    // Overflow thread: the reply names its order ("Order #1145: Tracking: …")
    if (c.kind === "overflow") {
      const no = (m.text || "").match(/#\s?(\d{3,7})/)?.[1]
      const target = no ? (await db().from(T).select("*").eq("channel", c.channel).eq("data->>overflow_of", String(c.id)).eq("order_number", no).maybeSingle()).data as Case | null : null
      if (target) {
        const p = applyReplyTo(target, { ...replyWords(m.text || "", fromSupplier), ...parseReply(m.text || "") }, fromSupplier, m.files)
        await patchCase(target, { ...(p || { needs_look: true, log: `reply: ${(m.text || "").slice(0, 300)}` }), by: p?.by || (fromSupplier ? SUPPLIER_NAME[c.supplier] : "team"), ...(fromSupplier ? { supplier_replied_at: at } : {}) })
        changed = true
      }
      continue
    }
    const stock = cur.kind === "stock"
    // Out of stock reads the message itself: the word list turns ":white_check_mark:" into the word "check"
    const done = m.user === ANGEL && cur.kind === "not_shipped" && !!lateLine(cur) && saysDone(m.text || "")
    const p = done ? { ...EMAILED } : applyReplyTo(cur, stock ? { raw: m.text || "" } : { ...replyWords(m.text || "", fromSupplier), ...parseReply(m.text || ""), full: m.text || "" }, fromSupplier, m.files, at)
    // "only size M" and right after it "Yes": the first one still has to be read, so the yes doesn't take it off the list
    const twoInOne = stock && cur.needs_look && !!cur.data.last_reply_at && Date.parse(at) - Date.parse(String(cur.data.last_reply_at)) < 3_600_000
    const who = fromSupplier ? SUPPLIER_NAME[c.supplier] : "team"
    cur = await patchCase(cur, {
      ...(p || {}),
      by: who,
      log: `${who}: ${(m.text || (m.files?.length ? `${m.files.length} file(s)` : "")).slice(0, 400)}`,
      // Out of stock: "ok, thanks" after an answer nobody could read doesn't take that answer off Keano's list
      // Not shipped: "emailed" says nothing about the supplier's answer above it, so that one stays on the list
      ...(!p ? { needs_look: true } : cur.kind === "not_shipped" && p.set?.["Customer contacted"] ? (saysMore(m.text || "") ? { needs_look: true } : {}) : stock && fromSupplier && (!p.status || (twoInOne && p.data?.back_at)) ? {} : { needs_look: false }),
      // Not clear, on a message that was closed already: open again, or nobody sees it
      ...(!p && stock ? { data: { on_error: null }, ...(cur.closed_at ? { status: "checking" as const } : {}) } : {}),
      ...(fromSupplier ? { supplier_replied_at: at, overdue: false } : {}),
    })
    changed = true
  }
  const last = msgs.filter((m) => !stopAt || Number(m.ts) < Number(stopAt)).reduce((x, m) => (Number(m.ts) > Number(x) ? m.ts : x), c.data.read_until || c.ts)
  // ✅ on the message = solved (by a person). Each tick counts once (audit, 22 Dec 2026): last week's tick closed a credits
  // message again right after new orders were added to it
  const ticks = root ? (root.reactions || []).filter((r) => DONE.includes(r.name)).reduce((n, r) => n + (r.count ?? 1), 0) : null
  const used = ticksUsed(cur.data.tick_used, ticks, cur.history)
  const tick = tickStep(ticks, used, !!cur.closed_at)
  // Out of stock: a tick doesn't say if it's back or still out, so it never closes or changes that case
  // Not shipped, Angel still has to email the customer: Angel's ✅ means "emailed", not that the order shipped
  const angelTick = !!root && cur.kind === "not_shipped" && !!lateLine(cur) && (root.reactions || []).some((r) => DONE.includes(r.name) && (r.users || []).includes(ANGEL))
  if (tick.close && angelTick) { cur = await patchCase(cur, { ...EMAILED, data: { tick_used: tick.used }, by: "Slack tick", log: "customer emailed (Angel's tick)" }); changed = true }
  // The supplier's own tick on NOT SHIPPED says they saw it, not that it left: Shopify has to show it (31 Dec 2026)
  else if (tick.close && cur.kind === "not_shipped" && !(root!.reactions || []).some((r) => DONE.includes(r.name) && (r.users || []).some((u) => isInternal(u)))) {
    cur = await patchCase(cur, { ...(cur.status === "waiting_supplier" ? { status: "checking" as const, note: "they ticked it, checking Shopify" } : {}), by: SUPPLIER_NAME[cur.supplier], log: `${SUPPLIER_NAME[cur.supplier]} ticked it: checking Shopify`, data: { tick_used: tick.used } }); changed = true
  }
  else if (tick.close && cur.kind !== "stock") { cur = await patchCase(cur, { status: "resolved", note: cur.data.note || "ticked in Slack", by: "Slack tick", data: { tick_used: tick.used, ...(cogAgreed(cur) ? { credit: true } : {}) } }); changed = true }
  else if (ticks !== null && tick.used !== Number(cur.data.tick_used || 0)) await setCaseData(cur.id, { tick_used: tick.used })
  // Any other emoji of theirs on the message = they're working on it (owner, 31 Dec 2026): the same as a reply, so no reminder.
  // Slack doesn't say when it was put there: it's no reply time for the scorecard. Out of stock needs a yes or no in words
  const emoji = root && cur.kind !== "stock" && !cur.closed_at ? emojiFrom(root.reactions, (u) => sideOf(u) === "supplier") : undefined
  if (emoji && emoji !== cur.data.emoji) { cur = await patchCase(cur, { by: SUPPLIER_NAME[cur.supplier], log: `${SUPPLIER_NAME[cur.supplier]} put ${emoji} on it: working on it`, data: { emoji, last_reply_at: now() }, overdue: false }); changed = true }
  if (last !== c.data.read_until) await setCaseData(cur.id, { read_until: last })
  return { changed }
}

// Slack events: a reply or ✅ in a thread → read that case now and sync it back
export async function onThreadEvent(channel: string, threadTs: string): Promise<{ found: boolean; errors: string[] }> {
  const { data } = await db().from(T).select("*").eq("channel", channel).eq("ts", threadTs).limit(1)
  const c = (data || [])[0] as Case | undefined
  if (!c) return { found: false, errors: [] }
  if (c.kind === "list") {
    // a daily list: its lines are cases; read it and bring the lists back in line
    const { readListThread, syncLists } = await import("./slack-lists")
    const r = await readListThread(c)
    const s = await syncLists()
    return { found: true, errors: [r.error, ...s.errors].filter(Boolean) as string[] }
  }
  const r = await readThread(c)
  const fresh = await getCaseById(c.id)
  const s = fresh ? await syncToSlack(fresh) : {}
  return { found: true, errors: [r.error, s.error].filter(Boolean) as string[] }
}

// ---- Scorecard (improvement 7): reply time per supplier and kind, share answered within the first deadline ----
export async function scorecard(days = 30): Promise<{ supplier: Supplier; kind: string; cases: number; answered: number; on_time: number; median_hours: number | null }[]> {
  const since = new Date(Date.now() - days * DAY).toISOString()
  const { data } = await db().from(T).select("kind,supplier,opened_at,supplier_replied_at,data").gte("opened_at", since).neq("kind", "overflow").neq("kind", "list").neq("kind", "announcement").neq("kind", "stock").limit(5000)
  const groups = new Map<string, { supplier: Supplier; kind: string; hours: number[]; cases: number; onTime: number }>()
  for (const r of (data || []) as { kind: CaseKind; supplier: Supplier; opened_at: string; supplier_replied_at: string | null; data: CaseData }[]) {
    const g = groups.get(`${r.supplier}|${r.kind}`) || { supplier: r.supplier, kind: r.kind, hours: [], cases: 0, onTime: 0 }
    g.cases++
    const posted = String(r.data?.posted_at || r.opened_at)
    if (r.supplier_replied_at) {
      const h = (Date.parse(r.supplier_replied_at) - Date.parse(posted)) / 3600000
      g.hours.push(Math.max(0, h))
      const first = KIND[r.kind]?.reminders[0]?.hours ?? 48
      if (h <= first) g.onTime++
    }
    groups.set(`${r.supplier}|${r.kind}`, g)
  }
  return Array.from(groups.values()).map((g) => {
    const s = g.hours.sort((a, b) => a - b)
    return { supplier: g.supplier, kind: g.kind, cases: g.cases, answered: s.length, on_time: g.onTime, median_hours: s.length ? Math.round(s[Math.floor(s.length / 2)] * 10) / 10 : null }
  })
}
