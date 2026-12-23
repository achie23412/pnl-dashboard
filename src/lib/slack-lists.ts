// Daily lists (server only). Owner, 13 Dec 2026: "the emojis are cluttery … make the format like our WhatsApp with the
// supplier … should work at high volume without feeling messy or forgetting stuff" (slack-templates.md v3,
// whatsapp-findings.md). Order problems are no longer one Slack message each:
//
//   ORDER STATUS · USAdrop · Tue 15 Dec
//   Open: 18 · Solved yesterday: 9
//
//   NOT SHIPPED
//   1145 · Walsh & Farley – ordered 10 Dec, day 3
//   …
//
// - one list per chat per working day (posted at the first run after 01:00 Amsterdam = 08:00 China, Mon–Fri), edited
//   all day as cases change; a solved line leaves the list; yesterday's list gets "Closed. Open lines moved to …"
// - #order-changes is urgent (STOP = never ship): one message per 2-hour slot, any day, only when there is something
// - the supplier answers in the list's thread with their own words: "1145 · Walsh & Farley – shipped UL756843338YP",
//   "1019 – lost, will resend", "done" (read by parseWords, the same words Cici uses in WhatsApp)
// - news about a case (dashboard buttons) = one line in the list's thread, starting with the order line
// - one reminder line per list per working day at 10:00 Amsterdam, only for lines nobody answered
// The table (slack_cases) stays the source; the list is only how Slack shows it. The pause switch stops every write.
import { getServiceClient } from "./supabase"
import { slackApi, slackPaused } from "./coach-report"
import { channelId } from "./slack-channels"
import { openCase, patchCase, getCase, getCaseById, applyReplyTo, isInternal, KIND, SUPPLIER_NAME, CLOSED, channelNameFor, tagSupplier, type Case, type Kind, type Supplier, type Topic, type Patch } from "./slack-cases"
import { replyWords } from "./slack-words"
import { askedToCancel } from "./refund-cancel-rules"

const T = "slack_cases"
const db = () => getServiceClient()
const now = () => new Date().toISOString()
const AMS = "Europe/Amsterdam"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Owner 13 Dec 2026: no daily lists any more (every case its own thread, slack-cases.ts). Kept to read old list threads.
export const LIST_KINDS: Kind[] = []
export const isListKind = (k: Kind) => LIST_KINDS.includes(k)
const LIST_TOPICS: Topic[] = ["order-status", "address-errors", "order-changes", "quality-check", "price-deductions"]
const TOPIC_TITLE: Partial<Record<Topic, string>> = { "order-status": "ORDER STATUS", "address-errors": "ADDRESS PROBLEMS", "order-changes": "STOP AND CHANGE", "quality-check": "BAD ITEMS", "price-deductions": "PRICES" }
const MAX_LINES = 150 // a longer list says how many more there are (they come in the next list)

const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
const brand = (s?: string | null) => (s ? BRAND[s] || s : "-")

// ---- Time (Amsterdam) ----
function ams(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: AMS, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]))
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), weekday: String(p.weekday) }
}
const isWeekend = (wd: string) => wd === "Sat" || wd === "Sun"
const prevDay = (ymd: string) => new Date(Date.parse(`${ymd}T12:00:00Z`) - 86400000).toISOString().slice(0, 10)
const wdOf = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" })
const nice = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })

// The list period a moment belongs to. Daily lists: the working day whose 01:00 has passed (weekends and the night
// keep the last working day's list). #order-changes: a 2-hour slot, every day.
export function periodOf(topic: Topic, d = new Date()): string {
  const a = ams(d)
  if (topic === "order-changes") return `${a.ymd} ${String(Math.floor(a.hour / 2) * 2).padStart(2, "0")}:00`
  let ymd = a.hour < 1 ? prevDay(a.ymd) : a.ymd
  while (isWeekend(wdOf(ymd))) ymd = prevDay(ymd)
  return ymd
}

// ---- One line per case: "order · store – what's going on" ----
const f = (c: Case, k: string) => { const v = c.fields.find((x) => x.k === k)?.v; return v && v !== "-" ? v : "" }
const label = (c: Case) => (c.title.split(" — ")[1] || KIND[c.kind as Exclude<Kind, "overflow" | "list">]?.label || "").toLowerCase()
export const orderLine = (c: Pick<Case, "order_number" | "store"> & Partial<Pick<Case, "kind" | "id" | "product">>) =>
  c.kind === "cost" ? `P${c.id} · ${String(c.product || "").slice(0, 80)} · ${brand(c.store)}` : `${c.order_number || "-"} · ${brand(c.store)}`
const ADDR_KEYS = ["Full Name", "Street", "Apartment", "City", "State", "ZIP", "Country", "Phone"]

// What the supplier sees while a line waits on us (never our internal notes: payment links, refunds, Keano)
function waitingOnUs(c: Case): string {
  if (c.status === "waiting_supplier") return ""
  const n = String(c.data.note || "")
  if (c.data.fee && !c.data.fee_paid) return `waiting for the customer to pay ${c.data.fee}`
  if (/out of stock/i.test(n)) return "out of stock, customer is choosing"
  if (/photo/i.test(n)) return "we are getting the photo"
  if (/intercept/i.test(n)) return "can intercept, waiting for our answer"
  if (/ships /i.test(n)) return n
  if (/another supplier/i.test(n)) return "not yours, we are checking"
  if (c.status === "waiting_customer") return "waiting for the customer"
  if (c.status === "checking") return n.startsWith("resent") || n.startsWith("shipped") ? n : "we are checking the tracking"
  return "with us, nothing to do for now"
}

export function lineFor(c: Case): string {
  const head = orderLine(c)
  const us = waitingOnUs(c)
  switch (c.kind) {
    case "not_shipped": {
      if (f(c, "Ship date")) return `${head} – ships ${f(c, "Ship date")}`
      if (us) return `${head} – ${us}`
      // like the video: "#1064  Black Boxy Jumper  $64.99  8 days unfulfilled. What's the status?"
      const what = [f(c, "Product"), f(c, "Price")].filter(Boolean).join(", ")
      return `${head} – ${what ? `${what}, ` : ""}${f(c, "Days waiting") || "0"} days unfulfilled${Number(f(c, "Days waiting")) >= 6 ? ", refund tomorrow" : ""}`
    }
    case "stuck": {
      if (f(c, "Fix") === "Resend" && c.status === "waiting_supplier") return `${head} – ${c.data.fee ? (c.data.fee_paid ? "paid, please resend" : "free resend, please resend") : "resend agreed"}, send the tracking${f(c, "Correct address") ? `\n${f(c, "Correct address")}` : ""}`
      if (f(c, "Correct address") && c.status === "waiting_supplier") return `${head} – returned, new address below. What does the resend cost?\n${f(c, "Correct address")}`
      if (us) return `${head} – ${us}`
      if (f(c, "Last scan")) return `${head} – no movement since ${f(c, "Last scan").replace(/\s*\(.*\)$/, "")}${f(c, "Tracking") ? ` · ${f(c, "Tracking")}` : ""}`
      const said = f(c, "Customer said")
      return `${head} – ${label(c)}${f(c, "Item") ? `. ${f(c, "Item")}` : ""}${said ? `. Customer: "${said.slice(0, 140)}"` : ""}`
    }
    case "address": {
      const fix = f(c, "Correct address")
      if (fix && c.status === "waiting_supplier") return `${head}\n${fix}`
      return `${head} – ${[f(c, "Customer"), f(c, "Current address")].filter(Boolean).join(", ")} – ${f(c, "Problem") || "address can't be delivered"} – day ${f(c, "Days waiting") || "0"}`
    }
    case "change": {
      const conf = f(c, "Supplier confirmed")
      const what = f(c, "Request") === "Change" ? `${f(c, "Current order") ? `${f(c, "Current order")} → ` : ""}${f(c, "New")}` : (f(c, "Reason") || "customer cancelled")
      if (/^yes/i.test(conf)) return `${head} – done`
      if (/intercept/i.test(conf)) return `${head} – can intercept, waiting for our answer`
      if (/^no/i.test(conf)) return `${head} – already shipped${conf.replace(/^no[,:\s-]*(already\s*)?(shipped)?[,:\s]*/i, " ").trimEnd()}`
      return `${head} – ${what}`
    }
    case "bad_item": {
      if (f(c, "Fix") === "Resend" && c.status === "waiting_supplier") return `${head} – resend agreed, send the tracking`
      if (us && c.status !== "waiting_supplier") return `${head} – ${us}`
      const said = f(c, "Customer said")
      return `${head} – ${label(c)}${f(c, "Item") ? `. ${f(c, "Item")}` : ""}${said ? `. Customer: "${said.slice(0, 140)}"` : ""}`
    }
    case "cost": {
      if (c.status === "waiting_supplier" && f(c, "Agreed")) return `${head} – agreed ${f(c, "Agreed")}. Please change it to ${f(c, "Agreed")} in your quotation sheet (it still says ${f(c, "We pay")}).`
      if (c.status === "waiting_supplier" && f(c, "Mode") === "quote" && c.supplier === "usadrop") return `${head} – sold ${f(c, "Sold")}, price ${f(c, "Sells for")}, quotation missing. Please fill it in on your dashboard (Ready for quotation).${f(c, "Link") ? ` ${f(c, "Link")}` : ""}`
      if (c.status !== "waiting_supplier") return `${head} – ${f(c, "New price") ? `you offered ${f(c, "New price")}, we are checking` : "we are checking your answer"}`
      if (f(c, "Mode") === "shipgoods") return `${head} – your quotation ${f(c, "We pay")}, our old supplier quoted ${f(c, "ShipGoods quoted")} for this product. Can you do ${f(c, "Needs")}? Change it on your dashboard (Quotations), only there it counts.${f(c, "Link") ? ` ${f(c, "Link")}` : ""}`
      if (f(c, "Mode") === "quote") return `${head} – sold ${f(c, "Sold")}, price ${f(c, "Sells for")}, quotation missing. Can you send a quotation?${f(c, "Link") ? ` ${f(c, "Link")}` : ""}`
      return `${head} – price ${f(c, "Sells for") || "-"}, quotation ${f(c, "We pay")}, COGS ${f(c, "Cost share")}${f(c, "ShipGoods quoted") ? `, our old supplier quoted ${f(c, "ShipGoods quoted")}` : ""}. Can you do ${f(c, "Needs") || "a lower price"}?${f(c, "Link") ? ` ${f(c, "Link")}` : ""}`
    }
    default: return `${head} – ${c.title}`
  }
}

// Which section a line goes in
function section(c: Case): string {
  switch (c.kind) {
    case "not_shipped": return Number(f(c, "Days waiting")) >= 5 || c.overdue ? "LATE" : c.status === "waiting_supplier" ? "NOT SHIPPED" : "WAITING FOR US"
    case "stuck":
      if (f(c, "Fix") === "Resend" && c.status === "waiting_supplier") return "WAITING FOR TRACKING"
      if (c.status !== "waiting_supplier") return "WAITING FOR US"
      if (f(c, "Correct address")) return "RETURNED TO SENDER"
      return f(c, "Last scan") ? "NO MOVEMENT" : /not received|delivered/i.test(label(c)) ? "NOT RECEIVED (tracking says delivered)" : "PARCEL PROBLEMS"
    case "address": return f(c, "Correct address") && c.status === "waiting_supplier" ? "SHIP NOW (new address)" : "DON'T SHIP YET"
    case "change": return f(c, "Request") === "Change" ? "CHANGE – before you ship" : "STOP – don't ship"
    case "cost": return c.status === "waiting_supplier" && f(c, "Agreed") ? "AGREED – UPDATE YOUR SHEET" : c.status !== "waiting_supplier" ? "WAITING FOR US" : f(c, "Mode") === "quote" ? "QUOTATION NEEDED (sold 5+ times in 7 days)" : f(c, "Mode") === "shipgoods" ? "OLD SUPPLIER QUOTED LESS" : "HIGH COST (COGS over 32%)"
    case "bad_item": return f(c, "Fix") === "Resend" && c.status === "waiting_supplier" ? "WAITING FOR TRACKING" : c.status === "waiting_supplier" ? "BAD ITEMS" : "WAITING FOR US"
    default: return "OTHER"
  }
}
const SECTION_ORDER = ["AGREED – UPDATE YOUR SHEET", "HIGH COST (COGS over 32%)", "OLD SUPPLIER QUOTED LESS", "QUOTATION NEEDED (sold 5+ times in 7 days)", "LATE", "SHIP NOW (new address)", "STOP – don't ship", "CHANGE – before you ship", "NOT SHIPPED", "NO MOVEMENT", "NOT RECEIVED (tracking says delivered)", "RETURNED TO SENDER", "PARCEL PROBLEMS", "BAD ITEMS", "DON'T SHIP YET", "WAITING FOR TRACKING", "WAITING FOR US", "OTHER"]

const FOOTER: Partial<Record<Topic, string>> = {
  "order-status": "Answer in the thread: the order number and your answer, like \"1145 ship 16 Dec\". Only a date or a problem: once the tracking is in Shopify the line goes away by itself.",
  "address-errors": "Nothing to answer. Ship the SHIP NOW orders: once the tracking is in Shopify the line goes away by itself.",
  "order-changes": "Answer in the thread: \"done\", or the order number and your answer.",
  "quality-check": "Your mistake = free resend. Answer in the thread: the order number and your answer. Tracking in Shopify = the line goes away by itself.",
  "price-deductions": "Answer in the thread: P57 15.90 (your new price), or P57 can't, and the reason.",
}

// ---- The list's members ----
async function members(list: Case): Promise<Case[]> {
  const topic = list.data.topic as Topic
  const kinds = LIST_KINDS.filter((k) => KIND[k as Exclude<Kind, "overflow" | "list">].topic === topic)
  if (topic === "order-changes") {
    const { data } = await db().from(T).select("*").eq("data->>batch", list.key).order("opened_at", { ascending: true }).limit(500)
    return (data || []) as Case[]
  }
  const { data } = await db().from(T).select("*").in("kind", kinds).eq("supplier", list.supplier).is("closed_at", null).order("opened_at", { ascending: true }).limit(2000)
  return (data || []) as Case[]
}

export async function renderList(list: Case, ms?: Case[]): Promise<string> {
  const topic = list.data.topic as Topic
  const S = SUPPLIER_NAME[list.supplier]
  const all = ms || (await members(list))
  // per store, like the video ("this store, these unfulfilled orders: what's the status?"), worst cost first in PRICES
  const shown = [...all].sort((a, b) => brand(a.store).localeCompare(brand(b.store)) || (Number(String(f(b, "Cost share")).replace("%", "")) || 0) - (Number(String(f(a, "Cost share")).replace("%", "")) || 0)).slice(0, MAX_LINES)
  const head = topic === "order-changes"
    ? [`*${TOPIC_TITLE[topic]} · ${S} · ${nice(String(list.data.period).slice(0, 10))}, ${String(list.data.period).slice(11)}*`, `${all.length} order${all.length === 1 ? "" : "s"}${all.every((c) => /^yes/i.test(f(c, "Supplier confirmed")) || CLOSED.includes(c.status)) && all.length ? " · All done." : ""}`]
    : [`*${TOPIC_TITLE[topic]} · ${S} · ${nice(String(list.data.period))}*`, `Open: ${all.length} · Solved yesterday: ${list.data.solved ?? 0}`]
  const groups = new Map<string, string[]>()
  for (const c of shown) {
    const sec = section(c)
    groups.set(sec, [...(groups.get(sec) || []), lineFor(c)])
  }
  const body: string[] = []
  for (const sec of SECTION_ORDER) {
    const g = groups.get(sec)
    if (!g?.length) continue
    // the quality-check list has only one kind of section; no header needed when it's the only one
    body.push("", sec, ...g)
  }
  if (!all.length) body.push("", "Nothing open. All done.")
  if (all.length > shown.length) body.push("", `${all.length - shown.length} more: they come in the next list.`)
  const end = list.data.closed_note ? [String(list.data.closed_note)] : [FOOTER[topic] || ""]
  return [...head, ...body, "", ...end].join("\n").trim()
}

// ---- The list case for a chat and period ----
async function listCase(topic: Topic, s: Supplier, period: string): Promise<Case> {
  const key = `${topic}|${s}|${period}`
  const prev = await getCase("list", key)
  if (prev) return prev
  const { data, error } = await db().from(T).insert({ kind: "list", key, supplier: s, title: `${TOPIC_TITLE[topic]} · ${SUPPLIER_NAME[s]} · ${period}`, fields: [], status: "waiting_supplier", data: { topic, period, outbox: [] }, history: [{ at: now(), by: "bot", text: "list opened" }] }).select("*").single()
  if (error) { const again = await getCase("list", key); if (again) return again; throw new Error(error.message) }
  return data as Case
}

// Lines solved in the last 24 h (for "Solved yesterday")
async function solvedCount(topic: Topic, s: Supplier): Promise<number> {
  const kinds = LIST_KINDS.filter((k) => KIND[k as Exclude<Kind, "overflow" | "list">].topic === topic)
  const { count } = await db().from(T).select("id", { count: "exact", head: true }).in("kind", kinds).eq("supplier", s).gte("closed_at", new Date(Date.now() - 86400000).toISOString())
  return count || 0
}

const slackErr = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Bring every list in line with the table: open today's list, edit it, post the members' thread lines, close old ones.
export async function syncLists(): Promise<{ posted: number; edited: number; lines: number; reminders: number; errors: string[] }> {
  const out = { posted: 0, edited: 0, lines: 0, reminders: 0, errors: [] as string[] }
  if (await slackPaused()) return out
  // Changes join the open 2-hour batch the first time they're seen
  const { data: loose } = await db().from(T).select("*").eq("kind", "change").is("closed_at", null).is("data->>batch", null).limit(500)
  for (const c of (loose || []) as Case[]) {
    const key = `order-changes|${c.supplier}|${periodOf("order-changes")}`
    await db().from(T).update({ data: { ...c.data, batch: key } }).eq("id", c.id)
  }
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) {
    for (const topic of LIST_TOPICS) {
      try {
        const r = await syncOne(topic, s)
        out.posted += r.posted; out.edited += r.edited; out.lines += r.lines; out.reminders += r.reminders
      } catch (e) {
        const m = slackErr(e)
        out.errors.push(`${topic} (${SUPPLIER_NAME[s]}): ${m}`)
        if (/ratelimited/.test(m)) return out
      }
    }
  }
  return out
}

async function syncOne(topic: Topic, s: Supplier): Promise<{ posted: number; edited: number; lines: number; reminders: number }> {
  const r = { posted: 0, edited: 0, lines: 0, reminders: 0 }
  const kinds = LIST_KINDS.filter((k) => KIND[k as Exclude<Kind, "overflow" | "list">].topic === topic)
  if (topic === "order-changes") {
    // every batch that still has something to say (open batches; the last 3 days)
    const { data } = await db().from(T).select("data").eq("kind", "change").eq("supplier", s).gte("opened_at", new Date(Date.now() - 3 * 86400000).toISOString()).limit(1000)
    const keys = Array.from(new Set(((data || []) as { data: { batch?: string } }[]).map((x) => x.data?.batch).filter(Boolean) as string[]))
    for (const key of keys) {
      const period = key.split("|")[2]
      const list = await listCase(topic, s, period)
      const ms = await members(list)
      if (!ms.length) continue
      const x = await pushList(list, ms)
      r.posted += x.posted; r.edited += x.edited; r.lines += x.lines
      // Every line answered → the batch is done
      if (!list.closed_at && ms.every((c) => CLOSED.includes(c.status) || /^yes/i.test(f(c, "Supplier confirmed")))) await patchCase(list, { status: "resolved", log: "all done" })
    }
    return r
  }
  const period = periodOf(topic)
  const { count } = await db().from(T).select("id", { count: "exact", head: true }).in("kind", kinds).eq("supplier", s).is("closed_at", null)
  const existing = await getCase("list", `${topic}|${s}|${period}`)
  if (!count && !existing) return r // nothing to say today
  const list = existing || (await listCase(topic, s, period))
  // A new list replaces the previous one: close it with a pointer
  if (!list.ts) {
    const { data: old } = await db().from(T).select("*").eq("kind", "list").eq("supplier", s).like("key", `${topic}|${s}|%`).is("closed_at", null).neq("id", list.id)
    for (const o of (old || []) as Case[]) {
      const note = `Closed. Open lines moved to the list of ${nice(period)}.`
      const fresh = await patchCase(o, { status: "resolved", data: { closed_note: note }, log: "replaced by the next list" })
      if (fresh.ts) { await pushList(fresh); r.edited++ }
    }
    await db().from(T).update({ data: { ...list.data, solved: await solvedCount(topic, s) } }).eq("id", list.id)
  }
  const fresh = (await getCaseById(list.id)) || list
  const ms = await members(fresh)
  const x = await pushList(fresh, ms)
  r.posted += x.posted; r.edited += x.edited; r.lines += x.lines
  r.reminders += await remindList((await getCaseById(list.id)) || fresh, ms)
  return r
}

// Post or edit the list, then the thread lines (the list's own, then each member's, prefixed with its order line)
async function pushList(list: Case, ms?: Case[]): Promise<{ posted: number; edited: number; lines: number }> {
  const r = { posted: 0, edited: 0, lines: 0 }
  const all = ms || (await members(list))
  const text = await renderList(list, all)
  // the supplier's people tagged in what Slack gets, not in the saved text (owner, 21 Dec 2026; slackText)
  const sent = `${text}\n${tagSupplier(list.supplier)}`.trim()
  let cur = list
  try {
    if (!cur.ts) {
      const channel = cur.channel || (await channelId(channelNameFor(cur.data.topic as Topic, cur.supplier)))
      const j = await slackApi("chat.postMessage", { channel, text: sent, unfurl_links: false, unfurl_media: false }, true) as { ts?: string }
      if (!j.ts) throw new Error("Slack returned no message id")
      await db().from(T).update({ channel, ts: j.ts, data: { ...cur.data, rendered: text, posted_at: now() } }).eq("id", cur.id)
      cur = { ...cur, channel, ts: j.ts, data: { ...cur.data, rendered: text, posted_at: now() } }
      r.posted++
      await sleep(700)
    } else if (text !== cur.data.rendered) {
      await slackApi("chat.update", { channel: cur.channel, ts: cur.ts, text: sent }, true)
      await db().from(T).update({ data: { ...cur.data, rendered: text } }).eq("id", cur.id)
      cur = { ...cur, data: { ...cur.data, rendered: text } }
      r.edited++
      await sleep(700)
    }
  } catch (e) {
    const m = slackErr(e)
    if (/message_not_found|cant_update_message/.test(m)) await db().from(T).update({ ts: null, data: { ...cur.data, rendered: null } }).eq("id", cur.id)
    throw e
  }
  // Thread lines
  const post = async (t: string) => { await slackApi("chat.postMessage", { channel: cur.channel, thread_ts: cur.ts, text: t, unfurl_links: false, unfurl_media: false }, true); r.lines++; await sleep(700) }
  for (const l of cur.data.outbox || []) await post(l)
  if ((cur.data.outbox || []).length) await db().from(T).update({ data: { ...cur.data, outbox: [] } }).eq("id", cur.id)
  for (const c of all) {
    const lines = c.data.outbox || []
    if (!lines.length) continue
    for (const l of lines) await post(l.startsWith(orderLine(c)) ? l : `${orderLine(c)} – ${l}`)
    const fresh = await getCaseById(c.id)
    await db().from(T).update({ channel: cur.channel, data: { ...(fresh?.data || c.data), outbox: (fresh?.data.outbox || []).slice(lines.length), in_list: cur.id } }).eq("id", c.id)
  }
  return r
}

// One reminder line per list per working day at 10:00 Amsterdam (17:00 China), only for unanswered lines
async function remindList(list: Case, ms: Case[]): Promise<number> {
  const a = ams()
  if (!list.ts || isWeekend(a.weekday) || a.hour < 10 || list.data.reminded === a.ymd || String(list.data.period) !== a.ymd) return 0
  const postedAt = Date.parse(String(list.data.posted_at || list.opened_at))
  const open = ms.filter((c) => c.status === "waiting_supplier" && (!c.supplier_replied_at || Date.parse(c.supplier_replied_at) < postedAt) && !(c.kind === "address" && !f(c, "Correct address")))
  await db().from(T).update({ data: { ...list.data, reminded: a.ymd } }).eq("id", list.id)
  if (!open.length) return 0
  const names = open.slice(0, 40).map(orderLine).join(", ")
  await slackApi("chat.postMessage", { channel: list.channel, thread_ts: list.ts, text: `Still no answer today: ${names}${open.length > 40 ? ` and ${open.length - 40} more` : ""}`, unfurl_links: false }, true)
  // count as a reminder on each case (deadlines / Overdue list)
  for (const c of open) await db().from(T).update({ reminders: (c.reminders || 0) + 1, last_reminder_at: now() }).eq("id", c.id)
  return 1
}

// Split one reply into per-order pieces: each line that starts with an order number starts a new piece
function pieces(text: string): { order: string | null; store: string | null; body: string }[] {
  const out: { order: string | null; store: string | null; body: string }[] = []
  for (const raw of text.split(/\n/)) {
    const line = raw.replace(/[*_`]/g, "").trim()
    if (!line) continue
    const pm = line.match(/^P\s?(\d{1,9})\b\s*(?:·[^–-]*)?[–\-:]?\s*(.*)$/i)
    // a copied line keeps only the answer after its last dash ("P57 · Coat · W&F – we pay $18.40 … – 15.90" → "15.90")
    const answer = (t: string) => t.split(/\s[–-]\s/).pop() || ""
    if (pm) { out.push({ order: `P${pm[1]}`, store: null, body: answer(pm[2] || "") }); continue }
    const m = line.match(/^#?\s*(?:order\s*#?\s*)?([A-Z]{0,3}\d{3,7})\b\s*(?:·\s*([^–\-:]+?)\s*)?[–\-:]?\s*(.*)$/i)
    if (m) { out.push({ order: m[1].replace(/\D/g, ""), store: m[2]?.trim() || null, body: answer(m[3] || "") }); continue }
    if (out.length) out[out.length - 1].body += `\n${line}`
    else out.push({ order: null, store: null, body: line })
  }
  return out
}

// Read a list's thread: each piece → its case. "done" with no order number in a #order-changes batch = all its lines.
export async function readListThread(list: Case): Promise<{ changed: boolean; unmatched: string[]; error?: string }> {
  if (!list.ts || !list.channel) return { changed: false, unmatched: [] }
  type M = { ts: string; user?: string; bot_id?: string; subtype?: string; text?: string; files?: { mimetype?: string }[] }
  let msgs: M[]
  try {
    msgs = ((await slackApi("conversations.replies", { channel: list.channel, ts: list.ts, limit: 200, ...(list.data.read_until ? { oldest: list.data.read_until } : {}) }, false)).messages || []) as M[]
  } catch (e) { return { changed: false, unmatched: [], error: slackErr(e) } }
  const replies = msgs.filter((m) => m.ts !== list.ts && !m.bot_id && !m.subtype && m.user && (!list.data.read_until || Number(m.ts) > Number(list.data.read_until)))
  let changed = false
  const unmatched: string[] = []
  const ms = await members(list)
  // members of older lists of the same chat can be answered too (open cases of that kind/supplier)
  const topic = list.data.topic as Topic
  const kinds = LIST_KINDS.filter((k) => KIND[k as Exclude<Kind, "overflow" | "list">].topic === topic)
  for (const m of replies) {
    const fromSupplier = !isInternal(m.user)
    const at = new Date(Number(m.ts) * 1000).toISOString()
    const who = fromSupplier ? SUPPLIER_NAME[list.supplier] : "team"
    for (const p of pieces(m.text || "")) {
      let targets: Case[] = []
      if (p.order?.startsWith("P")) {
        const id = Number(p.order.slice(1))
        const hit = ms.find((c) => c.id === id) || (await getCaseById(id))
        if (!hit || hit.kind !== "cost" || hit.supplier !== list.supplier) { unmatched.push(`${p.order}: not on this list`); continue }
        targets = [hit]
      } else if (p.order) {
        const pool = ms.filter((c) => c.order_number === p.order || `1${c.order_number}` === p.order || c.order_number === `1${p.order}`)
        // "1145 Walsh ship 16 Dec": a store name right after the number (no "·" needed)
        if (!p.store) {
          const w = (p.body.trim().split(/\s+/)[0] || "").toLowerCase().replace(/[^a-zé&]/g, "")
          if (w.length >= 4 && pool.some((c) => brand(c.store).toLowerCase().startsWith(w.slice(0, 5)))) { p.store = w; p.body = p.body.trim().split(/\s+/).slice(1).join(" ") }
        }
        let hit = p.store ? pool.filter((c) => brand(c.store).toLowerCase().startsWith(p.store!.toLowerCase().slice(0, 5))) : pool
        if (!hit.length) hit = pool
        if (!hit.length) {
          const { data } = await db().from(T).select("*").in("kind", kinds).eq("supplier", list.supplier).eq("order_number", p.order).is("closed_at", null).limit(3)
          hit = (data || []) as Case[]
        }
        if (hit.length > 1 && !p.store) { unmatched.push(`${p.order}: which store? (${hit.map((c) => brand(c.store)).join(" or ")})`); continue }
        targets = hit.slice(0, 1)
      } else if (topic === "order-changes" && /^(all\s*)?done\b/i.test(p.body.trim())) {
        targets = ms.filter((c) => !CLOSED.includes(c.status) && !/^yes/i.test(f(c, "Supplier confirmed")))
      }
      if (!targets.length) { if (p.order) unmatched.push(`${p.order}: not on this list`); continue }
      const words = replyWords(p.body, fromSupplier) // our own question is not the supplier's answer (audit, 22 Dec 2026)
      for (const c of targets) {
        const patch: Patch | null = applyReplyTo(c, words, fromSupplier, (m.files || []) as never)
        await patchCase(c, {
          ...(patch || {}),
          by: who,
          log: `${who}: ${p.body.slice(0, 300) || "(files)"}`,
          ...(patch ? { needs_look: false } : { needs_look: true }),
          ...(fromSupplier ? { supplier_replied_at: at, overdue: false } : {}),
        })
        changed = true
      }
    }
  }
  const last = msgs.reduce((x, m) => (Number(m.ts) > Number(x) ? m.ts : x), String(list.data.read_until || list.ts))
  if (last !== list.data.read_until) await db().from(T).update({ data: { ...((await getCaseById(list.id))?.data || list.data), read_until: last } }).eq("id", list.id)
  // Lines the bot couldn't place: one answer with how to write them (never "thanks")
  if (unmatched.length && !(await slackPaused())) {
    await slackApi("chat.postMessage", { channel: list.channel, thread_ts: list.ts, text: `Couldn't match: ${unmatched.join("; ")}. Write the order number and store first, like: 1145 · Walsh & Farley – shipped UL756843338YP`, unfurl_links: false }, true).catch(() => null)
  }
  return { changed, unmatched }
}

// ---- STOP: a refunded order that hasn't shipped goes to #order-changes (never a loose line in another chat) ----
export async function stopOrder(c: Pick<Case, "store" | "order_number" | "supplier">, reason: string, by = "bot"): Promise<void> {
  if (!c.store || !c.order_number) return
  // Already asked (a refund goes to the supplier by itself, refund-cancel.ts): no second message, and its text stays
  const n = String(c.order_number).replace(/\D/g, "")
  const { data, error } = await db().from(T).select("kind,fields,ts,data,closed_at").eq("kind", "change").eq("store", c.store).in("order_number", [n, `#${n}`])
  if (error) throw new Error(error.message)
  if (((data || []) as Case[]).some(askedToCancel)) return
  await openCase({
    kind: "change", key: `${c.store}|${c.order_number}|stop`, supplier: c.supplier, store: c.store, order_number: c.order_number,
    title: `Order #${c.order_number} (${brand(c.store)}) — Cancel`,
    fields: [{ k: "Request", v: "Cancel" }, { k: "Reason", v: reason }, { k: "Supplier confirmed", v: "-" }],
    ...(/refunded/.test(reason) ? { data: { refunded: true } } : {}), // "done" then closes it (refund-cancel-rules.ts)
    by,
  })
}

export { LIST_TOPICS }
