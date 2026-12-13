// Quality check after 5 sales (coach Kevin, 9 Dec 2026): every product that reaches 5 orders gets a
// supplier quality check (TSA SA-OPS-02: fabric close-up, stitching, fabric video, size chart, on-model
// photo, supplier's own recommendation). Sales = Shopify orders (not cancelled) that contain the product,
// last 180 days. Follow-up lives in cs_product_flags with kind "qc"; a daily cron posts new ones to Slack.
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { getServiceClient } from "./supabase"
import { postText, slackApi } from "./coach-report"
import { slackPost, reminder, solved, info, productRef, EMOJI } from "./slack-format"

import { loadUsadropSwitch, hasSwitched } from "./usadrop-switch"
import { QC_SALES, QC_LOOKBACK_DAYS, QC_REPLY_HOURS, QC_CHANNEL_SHIPGOODS, QC_CHANNEL_USADROP, QC_CHECKLIST, qcComplete, qcMissing, QC_REMIND_EVERY_HOURS, QC_MAX_REMINDERS, type QcProduct, type QcData } from "./qc-constants"
export { QC_SALES, QC_LOOKBACK_DAYS, QC_STATUSES, type QcProduct } from "./qc-constants"

// Add-ons that aren't physical products (no quality check)
export const NOT_A_PRODUCT = /insurance|protection|shipping|warranty|gift ?card|\btip\b|priority|express|skip the line|free gift|breakage|care plan|lumé care|lume care/i

type Line = { product_id: number | null; title: string; quantity: number }
type Order = { id: number; created_at: string; cancelled_at: string | null; line_items: Line[] }

async function storeSales(store: string, domain: string, token: string, since: string): Promise<QcProduct[]> {
  const m = new Map<string, { title: string; orders: string[]; units: number }>()
  let url: string | null = `https://${domain}/admin/api/2024-10/orders.json?status=any&created_at_min=${since}T00:00:00Z&limit=250&order=created_at+asc&fields=id,created_at,cancelled_at,line_items`
  for (let page = 0; url && page < 20; page++) {
    const res: Response = await fetch(url, { headers: { "X-Shopify-Access-Token": token }, signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`${store}: Shopify orders HTTP ${res.status}`)
    const orders = ((await res.json()).orders || []) as Order[]
    for (const o of orders) {
      if (o.cancelled_at) continue
      const seen = new Set<string>()
      for (const li of o.line_items || []) {
        if (NOT_A_PRODUCT.test(li.title || "")) continue
        const id = li.product_id ? String(li.product_id) : `title:${li.title}`
        const x = m.get(id) || { title: li.title, orders: [], units: 0 }
        x.units += li.quantity
        if (!seen.has(id)) { x.orders.push(o.created_at); seen.add(id) }
        m.set(id, x)
      }
    }
    url = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] || null
  }
  return Array.from(m.entries()).map(([id, x]) => {
    const dates = x.orders.sort()
    return { store, product_id: id, title: x.title, orders: dates.length, units: x.units, first_order: dates[0].slice(0, 10), fifth_order: dates[QC_SALES - 1]?.slice(0, 10) || null }
  })
}

// Every product with at least `min` sales, per active store
export async function qcProducts(min = 1): Promise<{ products: QcProduct[]; errors: string[] }> {
  const since = new Date(Date.now() - QC_LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10)
  const errors: string[] = []
  const lists = await Promise.all(Object.entries(SHOPIFY_STORES).filter(([s]) => !STOPPED_STORES[s]).map(async ([store, cfg]) => {
    try {
      const token = await getShopifyToken(cfg.domain, cfg.envKey)
      if (!token) { errors.push(`${store}: no Shopify token`); return [] }
      return await storeSales(store, cfg.domain, token, since)
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e))
      return []
    }
  }))
  return { products: lists.flat().filter((p) => p.orders >= min).sort((a, b) => b.orders - a.orders), errors }
}

// Which supplier channel gets each store's quality checks. Every store ships via ShipGoods until its
// USAdrop switch order is set on Store Settings (and that day has come); from then on its checks go to
// USAdrop (#usadrop-quality-check). SLACK_QC_CHANNEL overrides the ShipGoods channel,
// SLACK_QC_CHANNEL_GOOGLE the USAdrop channel.
const GOOGLE_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"] // posted first
const SHIPGOODS_QC = process.env.SLACK_QC_CHANNEL || QC_CHANNEL_SHIPGOODS
async function qcChannel(store: string): Promise<string> {
  const sw = await loadUsadropSwitch()
  if (hasSwitched(sw, store)) return process.env.SLACK_QC_CHANNEL_GOOGLE || QC_CHANNEL_USADROP
  return SHIPGOODS_QC
}
const MAX_POSTS = 8 // per run (every 2 hours, 08:30–20:30), so the supplier isn't flooded all at once

// The product's public link and main photo, for the Slack message
export async function productInfo(store: string, productId: string): Promise<{ url: string | null; image: string | null }> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg || productId.startsWith("title:")) return { url: null, image: null }
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) return { url: null, image: null }
  const res = await fetch(`https://${cfg.domain}/admin/api/2024-10/products/${productId}.json?fields=handle,image`, { headers: { "X-Shopify-Access-Token": token }, signal: AbortSignal.timeout(10000) })
  if (!res.ok) return { url: null, image: null }
  const p = (await res.json()).product
  return { url: p?.handle ? `https://${cfg.domain}/products/${p.handle}` : null, image: p?.image?.src || null } // myshopify.com redirects to the store's own domain
}

// Optional: who to @-mention in every quality check, e.g. "<@U0123ABC>" or "<!subteam^S0123>"
const QC_MENTION = process.env.SLACK_QC_MENTION || ""

// The Slack message: same layout as the pinned #quality-check post, plus the product, link and photo
function qcMessage(r: FlagRow, url: string | null, image: string | null, who: string): { text: string; blocks: unknown[]; checklist: string } {
  const d = r.data || {}
  const body = slackPost({
    emoji: EMOJI["quality-check"], what: `${productRef(r.product_title, r.store, url)} sold ${d.orders} times. Time for a quality check.`,
    todo: `${QC_MENTION ? `${QC_MENTION} ` : ""}${who}: send the ${QC_CHECKLIST.length} photos in this thread (list below).`, done: "all photos are sent",
  })
  const blocks: unknown[] = [
    { type: "section", text: { type: "mrkdwn", text: body.slice(0, 2900) }, ...(image ? { accessory: { type: "image", image_url: image, alt_text: r.product_title.slice(0, 200) } } : {}) },
  ]
  // First reply in the thread: the checklist
  const checklist = info([`Send these ${QC_CHECKLIST.length}:`, ...QC_CHECKLIST.map((x, i) => `${i + 1}. ${x}`), "_Real stock, photos 1080×1080._"].join("\n"))
  return { text: `Quality check: ${r.product_title} (${r.store})`, blocks, checklist }
}

type FlagRow = { store: string; product_title: string; status: string; data: QcData | null }
const now = () => new Date().toISOString()

// Products that reached 5 sales get a "Needs QC" row (no Slack post)
async function addNewRows(): Promise<{ added: number; total: number; errors: string[] }> {
  const db = getServiceClient()
  const { products, errors } = await qcProducts(QC_SALES)
  const { data: existing, error } = await db.from("cs_product_flags").select("store,product_title").eq("kind", "qc")
  if (error) throw new Error(error.message)
  const have = new Set((existing || []).map((r) => `${r.store}|${r.product_title}`))
  let added = 0
  for (const p of products) {
    const title = p.title.slice(0, 300)
    if (have.has(`${p.store}|${title}`)) continue
    const data: QcData = { product_id: p.product_id, orders: p.orders, units: p.units, fifth_order: p.fifth_order, open_at: now() }
    const ins = await db.from("cs_product_flags").upsert({ kind: "qc", store: p.store, product_title: title, status: "open", note: null, data, updated_at: now() }, { onConflict: "kind,store,product_title" })
    if (ins.error) throw new Error(`Couldn't save quality check rows: ${ins.error.message}${/check constraint/.test(ins.error.message) ? " (run supabase/qc-kind.sql in Supabase)" : ""}`)
    added++; have.add(`${p.store}|${title}`)
  }
  return { added, total: products.length, errors }
}

// Post the "Needs QC" rows to the supplier's quality-check channel, one message per product, so the
// supplier answers in that product's thread. Google stores first, then most sales first.
export async function postOpenToSlack(max = MAX_POSTS): Promise<{ posted: number; waiting: number; slack_errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, waiting: 0, slack_errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const db = getServiceClient()
  const { data, error } = await db.from("cs_product_flags").select("store,product_title,status,data").eq("kind", "qc").eq("status", "open")
  if (error) throw new Error(error.message)
  const open = ((data || []) as FlagRow[]).filter((r) => !r.data?.slack_ts && SHOPIFY_STORES[r.store])
    .sort((a, b) => Number(GOOGLE_STORES.includes(b.store)) - Number(GOOGLE_STORES.includes(a.store)) || Number(b.data?.orders || 0) - Number(a.data?.orders || 0))
  let posted = 0
  const slackErrors: string[] = []
  for (const r of open.slice(0, max)) {
    try {
      await postRow(r)
      posted++
    } catch (e) {
      slackErrors.push(e instanceof Error ? e.message : String(e))
      break // e.g. not_in_channel: stop, try again next run
    }
  }
  return { posted, waiting: open.length - posted, slack_errors: slackErrors }
}

// Post one product's quality check to its supplier channel and mark it "requested"
async function postRow(r: FlagRow): Promise<string> {
  const db = getServiceClient()
  const d = r.data || {}
  const channel = await qcChannel(r.store)
  const info = await productInfo(r.store, String(d.product_id || "")).catch(() => ({ url: null, image: null }))
  const who = channel === SHIPGOODS_QC ? "ShipGoods" : "USAdrop"
  const msg = qcMessage(r, info.url, info.image, who)
  const ts = await postText(channel, msg.text, false, msg.blocks)
  await postText(channel, msg.checklist, false, undefined, ts).catch(() => null)
  const next: QcData = { ...d, slack_channel: channel, slack_ts: ts, requested_at: now(), replies: 0 }
  const up = await db.from("cs_product_flags").update({ status: "requested", data: next, updated_at: now() })
    .eq("kind", "qc").eq("store", r.store).eq("product_title", r.product_title)
  if (up.error) throw new Error(`Posted, but couldn't save the status: ${up.error.message}`)
  return ts
}

// "Send" on one row of the Quality Checks page: save the row if the cron hasn't yet, then post it now
export async function sendOneToSlack(p: { store: string; product_title: string; product_id?: string; orders?: number; units?: number; fifth_order?: string | null }): Promise<{ ts: string }> {
  if (!process.env.SLACK_BOT_TOKEN) throw new Error("SLACK_BOT_TOKEN not set in Vercel")
  if (!SHOPIFY_STORES[p.store]) throw new Error(`Unknown store: ${p.store}`)
  const db = getServiceClient()
  const title = p.product_title.slice(0, 300)
  const { data: prev, error } = await db.from("cs_product_flags").select("store,product_title,status,data").eq("kind", "qc").eq("store", p.store).eq("product_title", title).maybeSingle()
  if (error) throw new Error(error.message)
  if ((prev?.data as QcData | null)?.slack_ts) throw new Error("Already posted in Slack")
  const data: QcData = { ...((prev?.data as QcData) || {}), product_id: p.product_id, orders: p.orders, units: p.units, fifth_order: p.fifth_order ?? null, open_at: (prev?.data as QcData | null)?.open_at || now() }
  if (!prev) {
    const ins = await db.from("cs_product_flags").insert({ kind: "qc", store: p.store, product_title: title, status: "open", note: null, data, updated_at: now() })
    if (ins.error) throw new Error(`Couldn't save the quality check: ${ins.error.message}${/check constraint/.test(ins.error.message) ? " (run supabase/qc-kind.sql in Supabase)" : ""}`)
  }
  return { ts: await postRow({ store: p.store, product_title: title, status: "open", data }) }
}

type SlackMsg = { ts: string; bot_id?: string; subtype?: string; text?: string; reactions?: { name: string }[]; files?: { mimetype?: string; filetype?: string }[] }
const DONE_REACTIONS = ["white_check_mark", "heavy_check_mark", "ballot_box_with_check"]

// Read every waiting thread back from Slack. The check moves to Done once the supplier's replies cover
// the checklist (qcComplete: 5 photos + a stitching photo or video + a written answer to item 8), or
// when someone puts a ✅ on the post. Needs the bot scopes groups:history and files:read. Needs the bot scope groups:history (private channel) on the PnL Coach Report app.
// remind: post a reminder in threads that are past the deadline (only the scheduled runs do this).
export async function syncQcSlack(remind = false): Promise<{ checked: number; replied: number; done: number; reminded: number; error?: string }> {
  let reminded = 0
  if (!process.env.SLACK_BOT_TOKEN) return { checked: 0, replied: 0, done: 0, reminded, error: "SLACK_BOT_TOKEN not set in Vercel" }
  const db = getServiceClient()
  const { data, error } = await db.from("cs_product_flags").select("store,product_title,status,data").eq("kind", "qc").eq("status", "requested")
  if (error) return { checked: 0, replied: 0, done: 0, reminded, error: error.message }
  let checked = 0, replied = 0, done = 0
  for (const r of (data || []) as FlagRow[]) {
    const d = r.data || {}
    if (!d.slack_ts) continue
    const channel = d.slack_channel || QC_CHANNEL_SHIPGOODS
    let msgs: SlackMsg[]
    try {
      msgs = ((await slackApi("conversations.replies", { channel, ts: d.slack_ts, limit: 200 }, false)).messages || []) as SlackMsg[]
    } catch (e) {
      return { checked, replied, done, reminded, error: e instanceof Error ? e.message : String(e) }
    }
    checked++
    const answers = msgs.filter((m) => m.ts !== d.slack_ts && !m.bot_id && !m.subtype)
    const last = answers[answers.length - 1]
    const tick = (msgs.find((m) => m.ts === d.slack_ts)?.reactions || []).some((x) => DONE_REACTIONS.includes(x.name))
    if (answers.length) replied++
    const files = answers.flatMap((m) => m.files || [])
    const photos = files.filter((f) => (f.mimetype || "").startsWith("image/")).length
    const videos = files.filter((f) => (f.mimetype || "").startsWith("video/") || ["mp4", "mov", "webm"].includes(f.filetype || "")).length
    const answered = answers.some((m) => (m.text || "").trim().length >= 2)
    const complete = qcComplete(photos, videos, answered)
    const finished = tick || complete
    if (finished) done++
    const next: QcData = {
      ...d, replies: answers.length, synced_at: now(), photos, videos, answered,
      last_reply_at: last ? new Date(Number(last.ts) * 1000).toISOString() : null,
      last_reply: last?.text ? last.text.slice(0, 200) : null,
      ...(finished ? { done_by: tick ? ("slack" as const) : ("reply" as const) } : {}),
    }
    // Reminder in the thread: checklist not complete QC_REPLY_HOURS after posting, then every
    // QC_REMIND_EVERY_HOURS, at most QC_MAX_REMINDERS times
    const hrs = (iso?: string) => (iso ? (Date.now() - Date.parse(iso)) / 3600000 : 0)
    const sent = d.reminders || 0
    const due = !finished && remind && sent < QC_MAX_REMINDERS && hrs(d.requested_at) >= QC_REPLY_HOURS
      && (!d.last_reminder_at || hrs(d.last_reminder_at) >= QC_REMIND_EVERY_HOURS)
    if (due) {
      const missing = qcMissing(photos, videos, answered)
      const text = answers.length
        ? reminder(`Still missing: ${missing.join(", ")}.`)
        : reminder("Still waiting for the photos.")
      try {
        await postText(channel, text, false, undefined, d.slack_ts)
        next.reminders = sent + 1
        next.last_reminder_at = now()
        reminded++
      } catch { /* try again on the next run */ }
    }
    if (finished && r.status !== "ok" && d.slack_ts) await postText(channel, solved("Check complete. Thanks!"), false, undefined, d.slack_ts).catch(() => null)
    await db.from("cs_product_flags").update(finished ? { status: "ok", data: next, updated_at: now() } : { data: next })
      .eq("kind", "qc").eq("store", r.store).eq("product_title", r.product_title)
  }
  return { checked, replied, done, reminded }
}

// Cron (every 2 hours, 08:30–20:30 Amsterdam): new 5-sales rows, post the next batch to Slack, then read the replies back
export async function runQcTrigger(): Promise<Record<string, unknown>> {
  const added = await addNewRows()
  const slack = await postOpenToSlack()
  const sync = await syncQcSlack(true)
  return { added: added.added, total_5_plus: added.total, ...slack, sync, errors: added.errors }
}
