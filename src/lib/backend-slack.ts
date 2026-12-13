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
import { STOPPED_STORES, SHOPIFY_STORES } from "./constants"
import { reasonLabel } from "./cs-log"
import { loadUsadropSwitch, isUsadropOrderNo } from "./usadrop-switch"
import { channelId, channelName, type Supplier, type Topic } from "./slack-channels"
import { loadThreads, saveThreads } from "./tracking-slack"
import { IMPORTED_BY } from "./refund-import"
import { slackPost, update, solved, info, orderRef, productRef, EMOJI } from "./slack-format"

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
// The one question per channel and when to put ✅ (owner, 13 Dec 2026: "even a kid needs to understand")
const ASK: Partial<Record<Topic, { need: string; done: string }>> = {
  "quality-check": { need: "what went wrong?", done: "answered" },
  sizing: { need: "send the real measurements of this size.", done: "answered" },
  "order-updates": { need: "where is the parcel?", done: "solved" },
  "open-orders": { need: "when is it back in stock?", done: "answered" },
}
// What happened, in plain words, per refund reason. {o} = "Order #1145 (Store)", {p} = the product
const SAID: Record<string, string> = {
  damaged: "{o}: {p} arrived broken.",
  quality_defect: "{o}: {p} is bad quality.",
  not_as_described: "{o}: {p} doesn't look like the photos.",
  wrong_item: "{o}: customer got the wrong item.",
  missing_item: "{o}: an item was missing.",
  extra_item: "{o}: customer got an extra item.",
  size_too_small: "{o}: {p} is too small.",
  size_too_big: "{o}: {p} is too big.",
  size_fit: "{o}: {p} doesn't fit.",
  wrong_size_received: "{o}: customer got the wrong size of {p}.",
  not_received: "{o}: customer never got it.",
  late_delivery: "{o} arrived very late.",
  no_tracking: "{o} has no tracking info.",
  returned_to_sender: "{o} came back to you.",
  shipping_returned: "{o} came back to you.",
  refused_not_collected: "{o}: customer refused the parcel.",
  return_to_china: "{o} is going back to China.",
  out_of_stock: "{o}: {p} is out of stock. Customer got a refund.",
}
const said = (reason: string, ref: string, product: string) => (SAID[reason] || `{o}: ${reasonLabel(reason).toLowerCase()}.`).replace("{o}", ref).replace("{p}", product)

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

async function trackingOf(store: string, order: string): Promise<{ text: string; date: string | null; url?: string | null }> {
  try {
    const j = await shopify<{ orders: { id: number; name: string; created_at: string; fulfillments?: { status?: string; tracking_company?: string | null; tracking_numbers?: string[] }[] }[] }>(store, `orders.json?status=any&name=${encodeURIComponent("#" + order)}&fields=id,name,created_at,fulfillments`)
    const o = (j.orders || []).find((x) => orderNo(x.name) === order)
    if (!o) return { text: "order not found in Shopify", date: null }
    const t = (o.fulfillments || []).filter((f) => f.status !== "cancelled").flatMap((f) => (f.tracking_numbers || []).map((n) => `${f.tracking_company || "carrier"} ${n}`))
    const cfg = SHOPIFY_STORES[store]
    return { text: t.length ? t.join(", ") : "none", date: o.created_at, url: cfg ? `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/orders/${o.id}` : null }
  } catch (e) {
    return { text: `couldn't read Shopify (${e instanceof Error ? e.message : String(e)})`, date: null }
  }
}
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Amsterdam" }) : "date unknown")
const firstItem = (items: Item[]) => { const i = items.find((x) => x.title); return i ? `${i.title}${i.variant ? ` (${i.variant})` : ""}` : "the item" }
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
        await postText(thread.channel, update(`New problem: ${said(x.reason, `Order #${order}`, firstItem(x.items))} ${who}: ${ask.need}${x.reason_note ? `\nCustomer said: "${x.reason_note}"` : ""}`), false, undefined, thread.ts)
        replies++
        continue
      }
      const tr = await trackingOf(x.store, order)
      const text = slackPost({ emoji: EMOJI[topic], what: said(x.reason, orderRef(order, x.store, tr.url), firstItem(x.items)), todo: `${who}: ${ask.need}`, done: ask.done })
      const ts = await postText(channel, text)
      if (!ts) throw new Error("Slack returned no message id")
      // First reply: the details (product, the customer's words, tracking)
      await postText(channel, info([`Product: ${itemsText(x.items)}`, x.reason_note ? `Customer said: "${x.reason_note}"` : "", `Tracking: ${tr.text}`].filter(Boolean).join("\n")), false, undefined, ts).catch(() => null)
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
      const product = `${it.product_name.slice(0, 100)}${it.variant ? ` (${it.variant})` : ""}`
      const story = (it.details || it.problem).replace(/\s+/g, " ").trim().slice(0, 200).replace(/\.$/, "")
      const text = slackPost({
        emoji: order ? EMOJI["open-orders"] : EMOJI["supplier-discussions"],
        what: order ? `Order #${order} (${it.store}): ${product}. ${it.problem}: ${story}.` : `${productRef(it.product_name, it.store)}: ${it.problem}: ${story}.`,
        // USAdrop asked → Keano decides; Keano asked → USAdrop answers
        todo: it.created_by === "USAdrop" ? `Keano: yes or no?${it.alt_link ? ` Option: ${it.alt_link}` : ""}` : "USAdrop: what can you do? Answer in this thread.", done: "solved",
      }) + ` · <${page}|USAdrop Issues>`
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
      await reply(`slack:issue:${id}:msg:${m.at}`, `USAdrop issue #${id} message`, t, `:speech_balloon: *${m.by}:* ${m.text}`)
    }
    if (it.decision !== "pending") {
      await reply(`slack:issue:${id}:decision:${it.decision}`, `USAdrop issue #${id} decision`, t, it.decision === "approved" ? ":+1: Yes: go ahead and ship." : ":-1: No: suggest something else, or we refund.")
    }
    if (it.status === "resolved") await reply(`slack:issue:${id}:resolved`, `USAdrop issue #${id} resolved`, t, solved("Solved."))
  }
  if (dirty) await saveIssueThreads(threads)
  return { posted, replies, errors }
}
