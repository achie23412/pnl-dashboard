// Open-order issues → Slack (server only). Owner, 12–13 Dec 2026: "a automation that it sent a message in the right slack
// channels" when an order has no tracking yet; then "never put duplicates only reminders not duplicates also add the format
// for all issues". The ORDER NUMBER decides the chat (as for address errors): before the store's USAdrop switch order →
// #open-orders (ShipGoods), from it on → #usadrop-open-orders. A shipped order the carrier shows stuck opens its thread in
// #order-updates / #usadrop-order-updates instead (an order that already has a thread gets the reply there).
//
// The channel's pinned post: ONE THREAD PER ORDER, "Order # | Store | Order date | Issue | Tracking", reply within 24 h
// with the reason and the expected ship date, orders ship within 5 days and are never unfulfilled longer than 7 days,
// ✅ on the post = shipped / resolved. So per order:
//   - the first issue opens the order's thread (one top-level post per order, ever)
//   - every later step is a REPLY in that thread, each step once: 72 h still no tracking, 5 days (ship time passed),
//     7 days (over the limit), tracking stuck 3+ days, and "tracking added" when it's solved
// Issues (real data only):
//   no_tracking  (Shopify) paid, not cancelled, 48 h+ old, no fulfillment with a tracking number
//   stuck        (17TRACK, owner 13 Dec 2026) shipped 3+ days ago, not delivered, and the carrier's real scans say
//                Exception / DeliveryFailure / Expired, or the last scan is 3+ days old. No 17TRACK key, number not
//                found at the carrier, or no scan time = not judged (never a guess). See src/lib/seventeen-track.ts.
// Threads are kept in sync_status "open-order-threads". Each order+step is CLAIMED in todos (auto_key
// "slack:openorder:<store>:<order>:<step>", unique) BEFORE posting, so two runs never post the same step.
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"
import { shopifyGql } from "./gmc-health"
import { SHOPIFY_STORES } from "./constants"
import { loadUsadropSwitch } from "./usadrop-switch"
import { channelId, channelName, supplierForOrder, type Supplier } from "./slack-channels"
import { carrierTracks, has17track, type CarrierTrack } from "./seventeen-track"
import { slackPost, reminder, update, solved, info, orderRef, slackDay, EMOJI } from "./slack-format"

// Blinky is stopped (26 Nov 2026)
const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey", "LUMEGLASSES"]
const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
const DAYS_BACK = 30
const MAX_NEW_THREADS = 25 // per channel per run; the rest in the next run (every 2 h)
const THREADS_KV = "open-order-threads"
const H = 3600000
// "Tracking stuck" uses 17TRACK, not Shopify: Shopify's fulfillment events for these carriers (YunExpress, "Other"
// SF/JSEL numbers) are sparse app updates, not the carrier's real scans (they flagged 117 orders, most simply in transit).
const BAD = new Set(["Exception", "DeliveryFailure", "Expired"])

type Step = "no_tracking" | "remind_72h" | "remind_5d" | "remind_7d" | "stuck" | "resolved"
const claimKey = (store: string, order: string, step: Step) => `slack:openorder:${store}:${order}:${step}`

type Node = {
  name: string; legacyResourceId: string; createdAt: string; test: boolean; cancelledAt: string | null
  displayFinancialStatus: string | null; displayFulfillmentStatus: string | null
  totalPriceSet?: { shopMoney: { amount: string; currencyCode: string } } | null
  lineItems?: { nodes: { title: string; quantity: number }[] } | null
  fulfillments: {
    status: string; displayStatus: string | null; deliveredAt: string | null; createdAt: string
    trackingInfo: { number: string | null; company: string | null }[]
    events: { nodes: { happenedAt: string; status: string }[] }
  }[]
}
const Q = `query($q: String!, $after: String) {
  orders(first: 50, query: $q, after: $after, sortKey: CREATED_AT) {
    nodes {
      name legacyResourceId createdAt test cancelledAt displayFinancialStatus displayFulfillmentStatus
      totalPriceSet { shopMoney { amount currencyCode } }
      lineItems(first: 5) { nodes { title quantity } }
      fulfillments(first: 10) {
        status displayStatus deliveredAt createdAt
        trackingInfo(first: 5) { number company }
        events(first: 1, sortKey: HAPPENED_AT, reverse: true) { nodes { happenedAt status } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`
type Page = { orders: { nodes: Node[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }

const productOf = (o: Node) => {
  const items = o.lineItems?.nodes || []
  return items.length ? `${items[0].title}${items.length > 1 ? ` + ${items.length - 1} more` : ""}` : ""
}
const priceOf = (o: Node) => {
  const m = o.totalPriceSet?.shopMoney
  if (!m) return ""
  const sym = m.currencyCode === "GBP" ? "£" : m.currencyCode === "EUR" ? "€" : m.currencyCode === "USD" ? "$" : `${m.currencyCode} `
  return `${sym}${Number(m.amount).toFixed(2)}`
}
const PAID = new Set(["PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED"])

export type OpenOrder = {
  store: string; order: string; id: string; created_at: string; hours: number
  tracking: string | null // "carrier number, …" or null
  delivered: boolean
  last_update: string | null // the carrier's last real scan (17TRACK)
  issue: "no_tracking" | "stuck" | null // null = fine now
  judged?: boolean // 17TRACK answered for every number this run; without it "no issue" only means not checked (audit, 22 Dec 2026)
  numbers: string[]
  shipped_at: string | null // first fulfillment with tracking
  carrier: CarrierTrack | null // 17TRACK's view (worst of the order's numbers)
  product: string // "Black Boxy Jumper" or "Black Boxy Jumper + 1 more"
  price: string // "$64.99" (the order total, the shop's currency)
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
      const hours = (Date.now() - Date.parse(o.createdAt)) / H
      const issue: OpenOrder["issue"] = !tr.length && hours >= 48 ? "no_tracking" : null
      const shipped = live.filter((f) => f.trackingInfo.some((t) => t.number)).map((f) => f.createdAt).sort()[0] || null
      out.push({
        store, order: o.name.replace(/^#/, ""), id: o.legacyResourceId, created_at: o.createdAt, hours,
        tracking: tr.length ? tr.map((t) => `${t.company || "carrier"} ${t.number}`).join(", ") : null,
        delivered, last_update: null, issue, numbers: tr.map((t) => String(t.number)), shipped_at: shipped, carrier: null,
        product: productOf(o), price: priceOf(o),
      })
    }
    if (!j.orders.pageInfo.hasNextPage) break
    after = j.orders.pageInfo.endCursor
  }
  return out
}

// Every paid order of the last 30 days with its open issue (also the read-only preview at /api/tracking-check).
// register=true (the Slack run) registers new tracking numbers at 17TRACK (uses quota); the preview only reads.
export async function openOrderIssues(register = false): Promise<{ orders: OpenOrder[]; errors: string[] }> {
  const errors: string[] = []
  const lists = await Promise.all(STORES.map((s) => storeOrders(s).catch((e) => { errors.push(`${s}: ${e instanceof Error ? e.message : String(e)}`); return [] as OpenOrder[] })))
  const orders = lists.flat().sort((a, b) => b.hours - a.hours)
  if (has17track()) {
    // Only orders that shipped 3+ days ago and Shopify doesn't show as delivered can be stuck
    const cand = orders.filter((o) => o.numbers.length && !o.delivered && o.shipped_at && Date.now() - Date.parse(o.shipped_at) >= 72 * H)
    const { tracks, errors: e17 } = await carrierTracks(cand.flatMap((o) => o.numbers), register).catch((e) => ({ tracks: new Map<string, CarrierTrack>(), errors: [String(e)] }))
    errors.push(...e17)
    for (const o of cand) {
      const ts = o.numbers.map((n) => tracks.get(n)).filter((t): t is CarrierTrack => !!t)
      if (!ts.length || ts.length < o.numbers.length) continue // a number without carrier data: not judged
      o.judged = true
      if (ts.every((t) => t.status === "Delivered")) { o.delivered = true; continue }
      const open = ts.filter((t) => t.status !== "Delivered")
      const bad = open.find((t) => BAD.has(t.status))
      const old = open.find((t) => t.status !== "NotFound" && t.status !== "AvailableForPickup" && t.last_event_at && Date.now() - Date.parse(t.last_event_at) >= 72 * H)
      const worst = bad || old || null
      if (!worst) continue
      o.carrier = worst
      o.last_update = worst.last_event_at
      o.issue = "stuck"
    }
  }
  return { orders, errors }
}
// Kept for the preview route: only the orders with an issue now
export async function ordersWithoutTracking() {
  const { orders, errors } = await openOrderIssues()
  return { orders: orders.filter((o) => o.issue), errors }
}

export type Thread = { store: string; order: string; channel: string; ts: string; opened_at: string; issue: string }
export async function loadThreads(): Promise<Record<string, Thread>> {
  // A failed read is an error, never "no threads": the next save would wipe the list (audit, 22 Dec 2026)
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", THREADS_KV).maybeSingle()
  if (error) throw new Error(`Slack order threads couldn't be read: ${error.message}`)
  return ((data?.result as { threads?: Record<string, Thread> } | null)?.threads || {})
}
export async function saveThreads(threads: Record<string, Thread>) {
  const { error } = await getServiceClient().from("sync_status").upsert({ key: THREADS_KV, ran_at: new Date().toISOString(), ok: true, result: { threads } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Amsterdam" })
const adminUrl = (store: string, id: string) => `https://admin.shopify.com/store/${SHOPIFY_STORES[store].domain.replace(".myshopify.com", "")}/orders/${id}`
const carrierText = (o: OpenOrder) =>
  `${o.carrier?.sub_status || o.carrier?.status || "no update"}${o.last_update ? `, last carrier scan ${day(o.last_update)}` : ""}${o.carrier?.last_event ? ` ("${o.carrier.last_event.slice(0, 120)}")` : ""}`
const issueText = (o: OpenOrder) =>
  o.issue === "stuck"
    ? `Tracking problem: ${carrierText(o)}`
    : `No tracking after ${Math.floor(o.hours / 24) >= 2 ? `${Math.floor(o.hours / 24)} days` : "48 h"}`

function rootPost(o: OpenOrder, sup: Supplier): string {
  const who = sup === "usadrop" ? "USAdrop" : "ShipGoods"
  const mention = process.env.SLACK_OPEN_ORDERS_MENTION ? `${process.env.SLACK_OPEN_ORDERS_MENTION} ` : ""
  const ref = orderRef(o.order, o.store, adminUrl(o.store, o.id))
  if (o.issue === "stuck") {
    return slackPost({
      emoji: EMOJI["order-updates"], what: `${ref} is stuck. ${o.last_update ? `No update from the carrier since ${slackDay(o.last_update)}.` : "The carrier shows a problem."}`,
      todo: `${mention}${who}: where is the parcel?`, done: "delivered",
    })
  }
  const days = Math.max(2, Math.floor(o.hours / 24))
  return slackPost({ emoji: EMOJI["open-orders"], what: `${ref} has no tracking after ${days} days.`, todo: `${mention}${who}: when will it ship?`, done: "shipped" })
}
// First reply in a stuck parcel's thread: the tracking number and what the carrier says
const stuckDetails = (o: OpenOrder) => info(`Tracking: ${o.tracking || "none"} · carrier says: ${carrierText(o)} (17TRACK)`)

// The reply steps due for an order with a thread (oldest first; each step is posted once)
function dueReplies(o: OpenOrder, t: Thread): { step: Step; text: string }[] {
  const out: { step: Step; text: string }[] = []
  if (o.issue === null && t.issue === "no_tracking" && o.tracking) {
    out.push({ step: "resolved", text: solved(`Shipped (tracking ${o.tracking}). Thanks!`) })
    return out
  }
  if (o.issue === null && t.issue === "stuck" && o.delivered) {
    out.push({ step: "resolved", text: solved("Delivered. Thanks!") })
    return out
  }
  if (o.issue === "no_tracking") {
    if (o.hours >= 72) out.push({ step: "remind_72h", text: reminder("Still no tracking. When will it ship?") })
    if (o.hours >= 120) out.push({ step: "remind_5d", text: reminder("5 days now. Please ship today.") })
    if (o.hours >= 168) out.push({ step: "remind_7d", text: reminder("Last reminder: 7 days. Ship now or tell us to refund.") })
  }
  if (o.issue === "stuck" && t.issue !== "stuck") {
    out.push({ step: "stuck", text: update(`Shipped, but now stuck: ${carrierText(o)} (tracking ${o.tracking}). Where is the parcel?`) })
  }
  return out
}

export async function runTrackingSlack(): Promise<{ threads: number; replies: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { threads: 0, replies: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const { orders, errors } = await openOrderIssues(true)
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
    // The order's one thread: its open-orders thread, or (for a tracking problem) the order-updates thread a logged
    // refund already opened. Never a second post about the same order.
    const t = threads[tKey(o)] || threads[`${tKey(o)}|order-updates`]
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
    // Not shipped → open orders; shipped but the carrier shows a problem → order updates (owner's channel split)
    const name = channelName(o.issue === "stuck" ? "order-updates" : "open-orders", sup)
    if ((opened.get(name) || 0) >= MAX_NEW_THREADS) continue
    let channel: string
    try { channel = await channelId(name) } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); continue }
    if (!(await claim(o, o.issue, `Open order thread (${o.issue}) in #${name}: ${o.store} #${o.order}`))) continue
    try {
      const ts = await postText(channel, rootPost(o, sup))
      if (!ts) throw new Error("Slack returned no message id")
      if (o.issue === "stuck") await postText(channel, stuckDetails(o), false, undefined, ts).catch(() => null)
      // open-orders threads: "store|order"; order-updates threads: "store|order|order-updates" (same keys as the refund posts)
      threads[o.issue === "stuck" ? `${tKey(o)}|order-updates` : tKey(o)] = { store: o.store, order: o.order, channel, ts, opened_at: new Date().toISOString(), issue: o.issue }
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
