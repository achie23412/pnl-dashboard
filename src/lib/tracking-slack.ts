// Open-order issues → Slack (server only). Owner, 12–13 Dec 2026: "a automation that it sent a message in the right slack
// channels" when an order has no tracking yet; then "never put duplicates only reminders not duplicates also add the format
// for all issues". The ORDER NUMBER decides the chat (as for address errors): before the store's USAdrop switch order →
// #open-orders (ShipGoods), from it on → #usadrop-open-orders.
//
// The channel's pinned post: ONE THREAD PER ORDER, "Order # | Store | Order date | Issue | Tracking", reply within 24 h
// with the reason and the expected ship date, orders ship within 5 days and are never unfulfilled longer than 7 days,
// ✅ on the post = shipped / resolved. So per order:
//   - the first issue opens the order's thread (one top-level post per order, ever)
//   - every later step is a REPLY in that thread, each step once: 72 h still no tracking, 5 days (ship time passed),
//     7 days (over the limit), tracking stuck 3+ days, and "tracking added" when it's solved
// Issues (all from Shopify, real data only):
//   no_tracking  paid, not cancelled, 48 h+ old, no fulfillment with a tracking number
//   stuck        has tracking, not delivered, and the carrier's last tracking update in Shopify is 3+ days old
//                (no carrier updates in Shopify at all = not judged: never a guess)
// Threads are kept in sync_status "open-order-threads". Each order+step is CLAIMED in todos (auto_key
// "slack:openorder:<store>:<order>:<step>", unique) BEFORE posting, so two runs never post the same step.
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"
import { shopifyGql } from "./gmc-health"
import { SHOPIFY_STORES } from "./constants"
import { loadUsadropSwitch } from "./usadrop-switch"
import { channelId, channelName, supplierForOrder, type Supplier } from "./slack-channels"

// Blinky is stopped (26 Nov 2026)
const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey", "LUMEGLASSES"]
const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
const DAYS_BACK = 30
const MAX_NEW_THREADS = 25 // per channel per run; the rest in the next run (every 2 h)
const THREADS_KV = "open-order-threads"
const H = 3600000
// "Tracking stuck 3+ days" is OFF (13 Dec 2026): Shopify's fulfillment events for these carriers (YunExpress, "Other"
// SF/JSEL numbers) are sparse app updates, not the carrier's real scans: it flagged 117 orders (100 Lumé) on the first
// read, most of them simply in transit. Turn on only with a real carrier-scan source (owner: never guess).
const STUCK_CHECK = false

type Step = "no_tracking" | "remind_72h" | "remind_5d" | "remind_7d" | "stuck" | "resolved"
const claimKey = (store: string, order: string, step: Step) => `slack:openorder:${store}:${order}:${step}`

type Node = {
  name: string; legacyResourceId: string; createdAt: string; test: boolean; cancelledAt: string | null
  displayFinancialStatus: string | null; displayFulfillmentStatus: string | null
  fulfillments: {
    status: string; displayStatus: string | null; deliveredAt: string | null
    trackingInfo: { number: string | null; company: string | null }[]
    events: { nodes: { happenedAt: string; status: string }[] }
  }[]
}
const Q = `query($q: String!, $after: String) {
  orders(first: 50, query: $q, after: $after, sortKey: CREATED_AT) {
    nodes {
      name legacyResourceId createdAt test cancelledAt displayFinancialStatus displayFulfillmentStatus
      fulfillments(first: 10) {
        status displayStatus deliveredAt
        trackingInfo(first: 5) { number company }
        events(first: 1, sortKey: HAPPENED_AT, reverse: true) { nodes { happenedAt status } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`
type Page = { orders: { nodes: Node[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }

const PAID = new Set(["PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED"])

export type OpenOrder = {
  store: string; order: string; id: string; created_at: string; hours: number
  tracking: string | null // "carrier number, …" or null
  delivered: boolean
  last_update: string | null // carrier's last tracking update in Shopify
  issue: "no_tracking" | "stuck" | null // null = fine now
}

async function storeOrders(store: string): Promise<OpenOrder[]> {
  const since = new Date(Date.now() - DAYS_BACK * 86400000).toISOString().slice(0, 10)
  const out: OpenOrder[] = []
  let after: string | null = null
  for (let page = 0; page < 40; page++) {
    const j: Page = await shopifyGql<Page>(store, Q, { q: `created_at:>=${since}`, after })
    for (const o of j.orders.nodes) {
      if (o.test || o.cancelledAt || !PAID.has(String(o.displayFinancialStatus))) continue
      const live = o.fulfillments.filter((f) => f.status !== "CANCELLED")
      const tr = live.flatMap((f) => f.trackingInfo).filter((t) => t.number)
      const delivered = live.length > 0 && live.every((f) => !!f.deliveredAt || /DELIVERED/i.test(f.displayStatus || ""))
      const last = live.flatMap((f) => f.events.nodes.map((e) => e.happenedAt)).sort().pop() || null
      const hours = (Date.now() - Date.parse(o.createdAt)) / H
      let issue: OpenOrder["issue"] = null
      if (!tr.length && hours >= 48) issue = "no_tracking"
      else if (STUCK_CHECK && tr.length && !delivered && last && Date.now() - Date.parse(last) >= 72 * H) issue = "stuck"
      out.push({
        store, order: o.name.replace(/^#/, ""), id: o.legacyResourceId, created_at: o.createdAt, hours,
        tracking: tr.length ? tr.map((t) => `${t.company || "carrier"} ${t.number}`).join(", ") : null,
        delivered, last_update: last, issue,
      })
    }
    if (!j.orders.pageInfo.hasNextPage) break
    after = j.orders.pageInfo.endCursor
  }
  return out
}

// Every paid order of the last 30 days with its open issue (also the read-only preview at /api/tracking-check)
export async function openOrderIssues(): Promise<{ orders: OpenOrder[]; errors: string[] }> {
  const errors: string[] = []
  const lists = await Promise.all(STORES.map((s) => storeOrders(s).catch((e) => { errors.push(`${s}: ${e instanceof Error ? e.message : String(e)}`); return [] as OpenOrder[] })))
  return { orders: lists.flat().sort((a, b) => b.hours - a.hours), errors }
}
// Kept for the preview route: only the orders with an issue now
export async function ordersWithoutTracking() {
  const { orders, errors } = await openOrderIssues()
  return { orders: orders.filter((o) => o.issue), errors }
}

export type Thread = { store: string; order: string; channel: string; ts: string; opened_at: string; issue: string }
export async function loadThreads(): Promise<Record<string, Thread>> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", THREADS_KV).maybeSingle()
  return ((data?.result as { threads?: Record<string, Thread> } | null)?.threads || {})
}
export async function saveThreads(threads: Record<string, Thread>) {
  const { error } = await getServiceClient().from("sync_status").upsert({ key: THREADS_KV, ran_at: new Date().toISOString(), ok: true, result: { threads } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Amsterdam" })
const adminUrl = (store: string, id: string) => `https://admin.shopify.com/store/${SHOPIFY_STORES[store].domain.replace(".myshopify.com", "")}/orders/${id}`
const issueText = (o: OpenOrder) =>
  o.issue === "stuck"
    ? `Tracking stuck 3+ days (last update ${day(o.last_update!)})`
    : `No tracking after ${Math.floor(o.hours / 24) >= 2 ? `${Math.floor(o.hours / 24)} days` : "48 h"}`

function rootPost(o: OpenOrder, sup: Supplier): string {
  const who = sup === "usadrop" ? "USAdrop" : "ShipGoods"
  const mention = process.env.SLACK_OPEN_ORDERS_MENTION ? `${process.env.SLACK_OPEN_ORDERS_MENTION} ` : ""
  return [
    `${mention}:package: \`#${o.order} | ${BRAND[o.store] || o.store} | ${day(o.created_at)} | ${issueText(o)} | ${o.tracking || "none"}\``,
    `${who}: please reply in this thread within 24 h with the reason and the expected ship date. Orders ship within 5 days and are never unfulfilled longer than 7 days. ✅ on this post = shipped / resolved. <${adminUrl(o.store, o.id)}|Open in Shopify>`,
  ].join("\n")
}

// The reply steps due for an order with a thread (oldest first; each step is posted once)
function dueReplies(o: OpenOrder, t: Thread): { step: Step; text: string }[] {
  const out: { step: Step; text: string }[] = []
  if (o.issue === null && t.issue === "no_tracking" && o.tracking) {
    out.push({ step: "resolved", text: `:white_check_mark: Tracking added: ${o.tracking}. Thanks!` })
    return out
  }
  if (o.issue === null && t.issue === "stuck" && o.delivered) {
    out.push({ step: "resolved", text: ":white_check_mark: Delivered. Thanks!" })
    return out
  }
  if (o.issue === "no_tracking") {
    if (o.hours >= 72) out.push({ step: "remind_72h", text: `:rotating_light: Reminder: still no tracking after 3 days (ordered ${day(o.created_at)}). Please reply with the reason and the expected ship date.` })
    if (o.hours >= 120) out.push({ step: "remind_5d", text: ":rotating_light: Reminder: 5 days and still not shipped: past the 5-day ship time. Please ship today or tell us why." })
    if (o.hours >= 168) out.push({ step: "remind_7d", text: ":rotating_light: 7 days unfulfilled: over the limit (never longer than 7 days). Please ship now or tell us if we should refund the customer." })
  }
  if (o.issue === "stuck" && t.issue !== "stuck") {
    out.push({ step: "stuck", text: `:rotating_light: Tracking stuck: no carrier update since ${day(o.last_update!)} (${o.tracking}). Please check with the carrier and reply with the status.` })
  }
  return out
}

export async function runTrackingSlack(): Promise<{ threads: number; replies: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { threads: 0, replies: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const { orders, errors } = await openOrderIssues()
  const db = getServiceClient()
  const sw = await loadUsadropSwitch()
  const threads = await loadThreads()
  const claim = async (o: OpenOrder, step: Step, label: string) => {
    const now = new Date().toISOString()
    const { error } = await db.from("todos").insert({ auto_key: claimKey(o.store, o.order, step), label: label.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
    return !error // unique auto_key: false = this step was posted before (or by a parallel run)
  }
  const unclaim = (o: OpenOrder, step: Step) => db.from("todos").delete().eq("auto_key", claimKey(o.store, o.order, step))
  const tKey = (o: OpenOrder) => `${o.store}|${o.order}`
  let nThreads = 0, nReplies = 0
  const opened = new Map<string, number>()

  for (const o of orders) {
    const t = threads[tKey(o)]
    // 1) Order already has its thread: only replies in it
    if (t) {
      for (const r of dueReplies(o, t)) {
        if (!(await claim(o, r.step, `Open order ${r.step} replied in #${t.channel}: ${o.store} #${o.order}`))) continue
        try {
          await postText(t.channel, r.text, false, undefined, t.ts)
          nReplies++
          if (r.step === "stuck") t.issue = "stuck"
          if (r.step === "resolved") t.issue = "resolved"
        } catch (e) {
          errors.push(`#${o.order}: ${e instanceof Error ? e.message : String(e)}`)
          await unclaim(o, r.step)
        }
      }
      continue
    }
    // 2) New issue: open the order's one thread
    if (!o.issue) continue
    const sup = supplierForOrder(sw, o.store, o.created_at.slice(0, 10), o.order)
    const name = channelName("open-orders", sup)
    if ((opened.get(name) || 0) >= MAX_NEW_THREADS) continue
    let channel: string
    try { channel = await channelId(name) } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); continue }
    if (!(await claim(o, o.issue, `Open order thread (${o.issue}) in #${name}: ${o.store} #${o.order}`))) continue
    try {
      const ts = await postText(channel, rootPost(o, sup))
      if (!ts) throw new Error("Slack returned no message id")
      threads[tKey(o)] = { store: o.store, order: o.order, channel, ts, opened_at: new Date().toISOString(), issue: o.issue }
      opened.set(name, (opened.get(name) || 0) + 1)
      nThreads++
      // Steps already passed when the thread opens are part of the post (the issue text shows the days): claim them
      // so no "reminder" for an age the first post already states follows straight away
      if (o.issue === "no_tracking") {
        if (o.hours >= 72) await claim(o, "remind_72h", `Open order (in first post): ${o.store} #${o.order}`)
        if (o.hours >= 120) await claim(o, "remind_5d", `Open order (in first post): ${o.store} #${o.order}`)
        if (o.hours >= 168) await claim(o, "remind_7d", `Open order (in first post): ${o.store} #${o.order}`)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #${name}` : `#${name}: ${msg}`)
      await unclaim(o, o.issue)
    }
  }
  if (nThreads || nReplies) await saveThreads(threads)
  return { threads: nThreads, replies: nReplies, errors }
}
