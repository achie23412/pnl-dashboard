// Back-end → supplier Slack channels (server only). Owner, 13 Dec 2026: "make all the slack channels fully bulletproof with
// our dashboard, all automation in place and everything covered for back end, only in these channels" (the 8 ShipGoods
// channels and their 8 #usadrop-… twins). This file covers the channels that had no automatic posts yet:
//
//  1) Refunds / store credits CS logs (Refunds and Store Credit pages) whose reason is the SUPPLIER's problem:
//       quality, wrong / missing / extra item  → #quality-check      (usadrop- twin for USAdrop orders)
//       too small / too big / wrong size sent  → #sizing
//       never received, late, no tracking, returned, refused, RTC → #order-updates
//       out of stock                            → #open-orders (as a reply in the order's thread when it has one)
//     One post per order and channel (format "#Order | Store | Product | Issue | Tracking"); a second logged problem on
//     the same order is a reply in that thread. Only rows logged from 13 Dec 2026 on (no flood of older refunds).
//  2) USAdrop Issues page (supplier_issues): every new issue is posted (with an order: in #usadrop-open-orders, as a reply
//     in that order's thread when it has one; without: #usadrop-supplier-discussions). Every new message, the owner's
//     decision and "resolved" follow as replies in the issue's thread, each once.
//
// Never twice: every post / reply is CLAIMED in todos first (auto_key "slack:cs:…" / "slack:issue:…", unique) and the claim
// is removed again if Slack refuses, so the next run (every 2 h) tries again. Customer emails and names never go to the
// supplier. The order number decides ShipGoods vs USAdrop (src/lib/slack-channels.ts).
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"
import { shopify } from "./gmc-health"
import { STOPPED_STORES } from "./constants"
import { reasonLabel } from "./cs-log"
import { loadUsadropSwitch, isUsadropOrderNo } from "./usadrop-switch"
import { channelId, channelName, type Supplier, type Topic } from "./slack-channels"
import { loadThreads, saveThreads } from "./tracking-slack"
import { IMPORTED_BY } from "./refund-import"
import { slackPost, update, solved, orderKey, EMOJI } from "./slack-format"

const SINCE = "2026-12-13T00:00:00Z" // go-live: rows logged before this are not posted
const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
const MAX_POSTS = 20 // per run

const TOPIC_OF: Record<string, Topic> = {
  not_as_described: "quality-check", damaged: "quality-check", quality_defect: "quality-check",
  wrong_item: "quality-check", missing_item: "quality-check", extra_item: "quality-check",
  size_too_small: "sizing", size_too_big: "sizing", wrong_size_received: "sizing", size_fit: "sizing",
  not_received: "order-updates", late_delivery: "order-updates", no_tracking: "order-updates",
  returned_to_sender: "order-updates", shipping_returned: "order-updates", refused_not_collected: "order-updates",
  return_to_china: "order-updates",
  out_of_stock: "open-orders",
}
const ASK: Partial<Record<Topic, { need: string; within: string; done: string }>> = {
  "quality-check": { need: "what went wrong and what you do so it doesn't happen again (CS adds the customer's photos in this thread).", within: "48 h", done: "answered" },
  sizing: { need: "the real measurements of this size, and check the right size was packed.", within: "48 h", done: "answered" },
  "order-updates": { need: "the status from the carrier: where the parcel is, or returned / lost.", within: "24 h", done: "handled" },
  "open-orders": { need: "is it back in stock, and when? (the customer was refunded)", within: "48 h", done: "answered" },
}

type Item = { title?: string; variant?: string | null; qty?: number }
type Row = { id: number; kind: "refund" | "credit"; created_at: string; store: string; order_number: string | null; reason: string; reason_note: string | null; logged_by?: string | null; items: Item[] }

const orderNo = (s: string | null) => String(s || "").replace(/\D/g, "")
const claimKey = (k: string) => k.slice(0, 250)

async function claim(key: string, label: string): Promise<boolean> {
  const now = new Date().toISOString()
  const { error } = await getServiceClient().from("todos").insert({ auto_key: claimKey(key), label: label.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
  return !error
}
const unclaim = (key: string) => getServiceClient().from("todos").delete().eq("auto_key", claimKey(key))

function supplierOf(sw: Awaited<ReturnType<typeof loadUsadropSwitch>>, store: string, order: string): Supplier {
  return isUsadropOrderNo(sw, store, `#${order}`) ? "usadrop" : "shipgoods"
}

async function trackingOf(store: string, order: string): Promise<{ text: string; date: string | null }> {
  try {
    const j = await shopify<{ orders: { name: string; created_at: string; fulfillments?: { status?: string; tracking_company?: string | null; tracking_numbers?: string[] }[] }[] }>(store, `orders.json?status=any&name=${encodeURIComponent("#" + order)}&fields=name,created_at,fulfillments`)
    const o = (j.orders || []).find((x) => orderNo(x.name) === order)
    if (!o) return { text: "order not found in Shopify", date: null }
    const t = (o.fulfillments || []).filter((f) => f.status !== "cancelled").flatMap((f) => (f.tracking_numbers || []).map((n) => `${f.tracking_company || "carrier"} ${n}`))
    return { text: t.length ? t.join(", ") : "none", date: o.created_at }
  } catch (e) {
    return { text: `couldn't read Shopify (${e instanceof Error ? e.message : String(e)})`, date: null }
  }
}
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Amsterdam" }) : "date unknown")
const itemsText = (items: Item[]) => items.filter((i) => i.title).map((i) => `${i.title}${i.variant ? ` (${i.variant})` : ""}${i.qty && i.qty > 1 ? ` ×${i.qty}` : ""}`).join("; ") || "product not filled in"

// ---- 1) CS log → quality-check / sizing / order-updates / open-orders ----
export async function runCsLogSlack(): Promise<{ posted: number; replies: number; errors: string[] }> {
  const db = getServiceClient()
  const errors: string[] = []
  const [r, c] = await Promise.all([
    db.from("cs_refunds").select("id,created_at,store,order_number,reason,reason_note,logged_by,items").gte("created_at", SINCE).order("created_at", { ascending: true }).limit(500),
    db.from("cs_store_credits").select("id,created_at,store,order_number,reason,reason_note,logged_by").gte("created_at", SINCE).order("created_at", { ascending: true }).limit(500),
  ])
  if (r.error) errors.push(`refunds: ${r.error.message}`)
  if (c.error) errors.push(`store credits: ${c.error.message}`)
  const rows: Row[] = [
    ...((r.data || []) as Omit<Row, "kind">[]).map((x) => ({ ...x, kind: "refund" as const, items: Array.isArray(x.items) ? x.items : [] })),
    ...((c.data || []) as Omit<Row, "kind" | "items">[]).map((x) => ({ ...x, kind: "credit" as const, items: [] })),
  ].filter((x) => TOPIC_OF[x.reason] && orderNo(x.order_number) && !STOPPED_STORES[x.store])
    // Never post a guess: refunds auto-imported from Shopify have a reason guessed from the refund note. They wait until CS
    // checks the row on the Refunds page and rewrites the note (the "reason guessed" text is gone).
    .filter((x) => !(x.logged_by === IMPORTED_BY && /reason guessed/i.test(x.reason_note || "")))
  if (!rows.length) return { posted: 0, replies: 0, errors }

  const sw = await loadUsadropSwitch()
  const threads = await loadThreads() // order threads: open-orders (tracking-slack) + the ones made here
  let posted = 0, replies = 0, dirty = false
  for (const x of rows) {
    if (posted >= MAX_POSTS) break
    const order = orderNo(x.order_number)
    const topic = TOPIC_OF[x.reason]
    const sup = supplierOf(sw, x.store, order)
    const name = channelName(topic, sup)
    const key = `slack:cs:${x.kind}:${x.id}`
    const tKey = topic === "open-orders" ? `${x.store}|${order}` : `${x.store}|${order}|${topic}`
    let channel: string
    try { channel = await channelId(name) } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); continue }
    // The order's one thread in this channel: made here, or by the open-orders / tracking bot (key store|order)
    const thread = [threads[tKey], threads[`${x.store}|${order}`]].find((t) => t && t.channel === channel)
    if (!(await claim(key, `${reasonLabel(x.reason)} posted in #${name}: ${x.store} #${order}`))) continue
    const who = sup === "usadrop" ? "USAdrop" : "ShipGoods"
    const ask = ASK[topic]!
    try {
      if (thread) {
        // Same order already has its thread in this channel: a reply, never a second post
        await postText(thread.channel, update(`new problem on this order: *${reasonLabel(x.reason)}*${x.items.length ? ` · ${itemsText(x.items)}` : ""}${x.reason_note ? `. What happened: ${x.reason_note}` : ""}. ${who}: ${ask.need}`), false, undefined, thread.ts)
        replies++
        continue
      }
      const tr = await trackingOf(x.store, order)
      const text = slackPost({
        emoji: EMOJI[topic], issue: reasonLabel(x.reason), key: orderKey(order, x.store, tr.date),
        wrong: x.reason_note || `${x.kind === "refund" ? "refunded" : "store credit given"} for this reason.`,
        details: [`Product: ${itemsText(x.items)}`, `Tracking: ${tr.text}`],
        need: `${who}: ${ask.need}`, within: ask.within, done: ask.done,
      })
      const ts = await postText(channel, text)
      if (!ts) throw new Error("Slack returned no message id")
      threads[tKey] = { store: x.store, order, channel, ts, opened_at: new Date().toISOString(), issue: x.reason }
      dirty = true
      posted++
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #${name}` : `#${name} #${order}: ${msg}`)
      await unclaim(key)
    }
  }
  if (dirty) {
    // Merge with the latest copy (tracking-slack may have added threads in the same run)
    const fresh = await loadThreads()
    await saveThreads({ ...fresh, ...threads })
  }
  return { posted, replies, errors }
}

// ---- 2) USAdrop Issues page → #usadrop-open-orders / #usadrop-supplier-discussions ----
type Issue = {
  id: number; created_at: string; store: string; product_name: string; variant: string | null; order_number: string | null
  problem: string; details: string | null; alt_link: string | null; decision: string; status: string; supplier_done: boolean
  messages: { by: string; text: string; at: string }[] | null; created_by: string | null
}
const ISSUE_KV = "supplier-issue-threads"
async function loadIssueThreads(): Promise<Record<string, { channel: string; ts: string }>> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", ISSUE_KV).maybeSingle()
  return ((data?.result as { threads?: Record<string, { channel: string; ts: string }> } | null)?.threads || {})
}
async function saveIssueThreads(threads: Record<string, { channel: string; ts: string }>) {
  const { error } = await getServiceClient().from("sync_status").upsert({ key: ISSUE_KV, ran_at: new Date().toISOString(), ok: true, result: { threads } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
}

export async function runSupplierIssuesSlack(origin: string): Promise<{ posted: number; replies: number; errors: string[] }> {
  const db = getServiceClient()
  const errors: string[] = []
  const { data, error } = await db.from("supplier_issues").select("id,created_at,store,product_name,variant,order_number,problem,details,alt_link,decision,status,supplier_done,messages,created_by").gte("updated_at", SINCE).order("created_at", { ascending: true }).limit(300)
  if (error) return { posted: 0, replies: 0, errors: [/exist|schema cache/.test(error.message) ? "supplier_issues table not set up" : error.message] }
  const issues = (data || []) as Issue[]
  if (!issues.length) return { posted: 0, replies: 0, errors }
  const orderThreads = await loadThreads()
  const threads = await loadIssueThreads()
  const page = `${origin}/supplier-issues`
  let posted = 0, replies = 0, dirty = false

  const reply = async (key: string, label: string, t: { channel: string; ts: string }, text: string) => {
    if (!(await claim(key, label))) return
    try { await postText(t.channel, text, false, undefined, t.ts); replies++ } catch (e) { errors.push(`issue reply: ${e instanceof Error ? e.message : String(e)}`); await unclaim(key) }
  }

  for (const it of issues) {
    const id = String(it.id)
    let t = threads[id]
    if (!t) {
      if (posted >= MAX_POSTS) continue
      const key = `slack:issue:${id}:new`
      const order = orderNo(it.order_number)
      const name = order ? "usadrop-open-orders" : "usadrop-supplier-discussions"
      if (!(await claim(key, `USAdrop issue #${id} posted in #${name}`))) continue
      const text = slackPost({
        emoji: order ? EMOJI["open-orders"] : EMOJI["supplier-discussions"], issue: it.problem.slice(0, 60),
        key: order ? orderKey(order, it.store, it.created_at) : `\`${it.product_name.slice(0, 100)} | ${it.store}\``,
        wrong: it.details || it.problem,
        details: [order ? `Product: ${it.product_name}${it.variant ? ` (${it.variant})` : ""}` : "", it.alt_link ? `Alternative: ${it.alt_link}` : "", `Opened by ${it.created_by || "?"} on the USAdrop Issues page`],
        need: "USAdrop: your answer or alternative on the page; Keano's decision follows in this thread.", within: "24 h", done: "resolved",
        links: [{ label: "USAdrop Issues", url: page }],
      })
      try {
        const ot = order ? orderThreads[`${it.store}|${order}`] : undefined
        if (ot) {
          // The order already has its open-orders thread: the issue goes in there
          await postText(ot.channel, text, false, undefined, ot.ts)
          t = { channel: ot.channel, ts: ot.ts }
          replies++
        } else {
          const channel = await channelId(name)
          const ts = await postText(channel, text)
          if (!ts) throw new Error("Slack returned no message id")
          t = { channel, ts }
          posted++
        }
        threads[id] = t
        dirty = true
        // Messages already there when the issue is first posted are part of the page, not replayed one by one
        for (const m of it.messages || []) await claim(`slack:issue:${id}:msg:${m.at}`, `USAdrop issue #${id} message (in first post)`)
        if (it.decision !== "pending") await claim(`slack:issue:${id}:decision:${it.decision}`, `USAdrop issue #${id} decision (in first post)`)
        if (it.status === "resolved") await claim(`slack:issue:${id}:resolved`, `USAdrop issue #${id} resolved (in first post)`)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #${name}` : `#${name}: ${msg}`)
        await unclaim(key)
      }
      continue
    }
    // Existing thread: new messages, the decision and resolved, each once
    for (const m of it.messages || []) {
      await reply(`slack:issue:${id}:msg:${m.at}`, `USAdrop issue #${id} message`, t, update(`*${m.by}:* ${m.text}`))
    }
    if (it.decision !== "pending") {
      await reply(`slack:issue:${id}:decision:${it.decision}`, `USAdrop issue #${id} decision`, t, it.decision === "approved" ? update("Keano approved the alternative. USAdrop: please go ahead and ship.") : update("Keano rejected the alternative. USAdrop: suggest another one on the page, or tell us if the order should be refunded."))
    }
    if (it.status === "resolved") await reply(`slack:issue:${id}:resolved`, `USAdrop issue #${id} resolved`, t, solved("closed on the USAdrop Issues page."))
  }
  if (dirty) await saveIssueThreads(threads)
  return { posted, replies, errors }
}
