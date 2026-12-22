// Daily coach report: per Google store, the Profit & Loss "Day by day" table for the month up to
// and including yesterday, as an image, posted to the coach's Slack channel as
// "27 November | Walsh & Farley". Same formulas as the Profit & Loss page (Ascend profit sheet,
// except ROAS: sales ÷ ad spend, refunds never taken off).
// Server only (service client).
import { getServiceClient } from "@/lib/supabase"
import { AVG_COGS_PER_ORDER } from "@/lib/constants"
import { mediaBuyerRate } from "@/lib/fee-settings"
import { loadFeeSettings } from "@/lib/fee-settings-server"
import { STORE_CURRENCY, COGS_CURRENCY, AD_SPEND_CURRENCY, fetchEurRates, toEur } from "@/lib/currency"
import { usadropOrderCosts } from "@/lib/usadrop-cogs"
import { roasOf } from "@/lib/finance-guards"

// Order of the posts in the channel (as posted by hand)
export const COACH_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
// The Main Hub image (Google stores only) goes first; this is its name in the title and preview URL
export const HUB_KEY = "Main Hub"
// The one Profit & Loss summary image (yesterday, all Google stores) that replaces the separate images
export const PNL_KEY = "Profit & Loss"
// Rates or fee settings not readable right now: the picture waits, it is not a failed try (audit, 22 Dec 2026)
export class NotReadyError extends Error { constructor(m: string) { super(m); this.name = "NotReadyError" } }
const TXN_RATE = 0.06 // Google stores: transaction fee 6% of gross revenue (sheet Setup tab)

export type PnlLine = {
  gross: number; refunds: number; net: number; cogs: number; cogsEst: number; ad: number; orders: number
  mb: number; txn: number; profitBefore: number; profit: number
  roas: number | null; profitPct: number | null; cogPct: number | null
}
export type StoreReport = { store: string; days: { date: string; line: PnlLine }[]; total: PnlLine; last: PnlLine; prev: PnlLine }
// cogsOpen: per store, the report day's USAdrop orders without a quote yet (their unpriced items count $0, so COGS isn't final)
export type CoachReport = { reportDate: string; lastDay: string; prevDay: string; month: string; stores: StoreReport[]; cogsOpen?: Record<string, { orders: number; items: number }> }

type Acc = { gross: number; refunds: number; cogs: number; cogsEst: number; ad: number; orders: number; mb: number; txn: number }
const emptyAcc = (): Acc => ({ gross: 0, refunds: 0, cogs: 0, cogsEst: 0, ad: 0, orders: 0, mb: 0, txn: 0 })

function finish(a: Acc): PnlLine {
  const net = a.gross - a.refunds
  const profitBefore = a.gross - a.cogs - a.ad - a.mb - a.txn
  const profit = profitBefore - a.refunds
  return {
    ...a, net, profitBefore, profit,
    roas: roasOf(a.gross, a.ad), // never minus refunds
    profitPct: a.gross > 0 ? (profit / a.gross) * 100 : null,
    cogPct: a.gross > 0 ? (a.cogs / a.gross) * 100 : null,
  }
}

// Sum several lines (e.g. all stores) into one
export function sumLines(lines: PnlLine[]): PnlLine {
  const a = emptyAcc()
  for (const l of lines) (Object.keys(a) as (keyof Acc)[]).forEach((k) => { a[k] += l[k] })
  return finish(a)
}

// Calendar date in Amsterdam, offset in days (0 = today, -1 = yesterday)
export function amsDate(offsetDays = 0): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(Date.now() + offsetDays * 86400000))
}

export async function buildCoachReport(): Promise<CoachReport> {
  const reportDate = amsDate(0)
  const lastDay = amsDate(-1)
  const prevDay = amsDate(-2) // the day before, for the "vs" numbers in the P&L summary
  const month = lastDay.slice(0, 7) // on the 1st: the full previous month
  const monthStart = `${month}-01`
  const from = prevDay < monthStart ? prevDay : monthStart
  const db = getServiceClient()
  const [rev, sp, cg, ref] = await Promise.all([
    db.from("daily_revenue").select("date,store,revenue,orders").gte("date", from).lte("date", lastDay).in("store", COACH_STORES).limit(5000),
    db.from("daily_spend").select("date,store,spend").gte("date", from).lte("date", lastDay).in("store", COACH_STORES).limit(5000),
    db.from("daily_cogs").select("date,store,cogs").gte("date", from).lte("date", lastDay).in("store", COACH_STORES).limit(5000),
    db.from("refunds").select("date,store,amount").gte("date", from).lte("date", lastDay).in("store", COACH_STORES).limit(5000),
  ])
  const err = rev.error || sp.error || cg.error || ref.error
  if (err) throw new Error(err.message)
  const [rates, fees] = await Promise.all([
    fetchEurRates(from, lastDay),
    loadFeeSettings().catch((e) => { throw new NotReadyError(`Media buyer fee settings not read (${e instanceof Error ? e.message : String(e)})`) }),
  ])
  // No picture on the backup rates: Kevin and OAK would get other amounts than Home shows. The run counts as failed and
  // the next one tries again (audit, 22 Dec 2026)
  if (rates.fallback) throw new NotReadyError("Exchange rates not available (ECB rates not read)")

  const m = new Map<string, Acc>()
  const get = (s: string, d: string) => {
    const k = `${s}|${String(d).slice(0, 10)}`
    if (!m.has(k)) m.set(k, emptyAcc())
    return m.get(k)!
  }
  for (const r of rev.data || []) {
    const a = get(r.store, r.date)
    a.gross += toEur(Number(r.revenue) || 0, STORE_CURRENCY[r.store] || "EUR", r.date, rates)
    a.orders += Number(r.orders) || 0
  }
  for (const r of sp.data || []) get(r.store, r.date).ad += toEur(Number(r.spend) || 0, AD_SPEND_CURRENCY, r.date, rates)
  for (const r of ref.data || []) get(r.store, r.date).refunds += toEur(Number(r.amount) || 0, STORE_CURRENCY[r.store] || "EUR", r.date, rates)
  const cogsDays = new Set<string>()
  for (const r of cg.data || []) {
    get(r.store, r.date).cogs += toEur(Number(r.cogs) || 0, COGS_CURRENCY, r.date, rates)
    // Only a real bill counts as "this day has COGS": a day with just a ShipGoods refund (negative)
    // still gets the estimate for its orders, plus the refund
    if (Number(r.cogs) > 0) cogsDays.add(`${r.store}|${String(r.date).slice(0, 10)}`)
  }
  m.forEach((a, k) => {
    const [s, d] = k.split("|")
    // No ShipGoods COGS for a day with orders → estimate from the average COGS per order (as the P&L page)
    if (!cogsDays.has(k) && a.orders > 0) {
      const est = a.orders * toEur(AVG_COGS_PER_ORDER[s] || 0, COGS_CURRENCY, d, rates)
      a.cogs += est
      a.cogsEst += est
    }
    a.mb = a.ad * mediaBuyerRate(fees, s, d)
    a.txn = a.gross * TXN_RATE
  })

  const dates: string[] = []
  for (let d = new Date(monthStart + "T00:00:00Z"); d.toISOString().slice(0, 10) <= lastDay; d = new Date(d.getTime() + 86400000)) {
    dates.push(d.toISOString().slice(0, 10))
  }
  const stores = COACH_STORES.map((store) => {
    const total = emptyAcc()
    const days = dates.map((date) => {
      const a = m.get(`${store}|${date}`) || emptyAcc()
      ;(Object.keys(total) as (keyof Acc)[]).forEach((k) => { total[k] += a[k] })
      return { date, line: finish(a) }
    })
    const prev = finish(m.get(`${store}|${prevDay}`) || emptyAcc())
    return { store, days, total: finish(total), last: days[days.length - 1]?.line ?? finish(emptyAcc()), prev, active: total.gross > 0 || total.ad > 0 || total.orders > 0 }
  })
    // A store with no sales and no ad spend yet (e.g. Helen Downey before launch) isn't sent to the coach
    .filter((s) => s.active)
    .map(({ active: _active, ...s }) => s)
  const cogsOpen: Record<string, { orders: number; items: number }> = {}
  try {
    for (const o of (await usadropOrderCosts(lastDay, lastDay)).orders) {
      if (!o.needs_quote || o.date !== lastDay) continue
      const c = cogsOpen[o.store] || (cogsOpen[o.store] = { orders: 0, items: 0 })
      c.orders++; c.items += o.unquoted
    }
  } catch { /* no warning rather than no report */ }
  return { reportDate, lastDay, prevDay, month, stores, cogsOpen }
}

// ---- Text ----
export const eur = (n: number) => (Math.abs(n) < 0.005 ? "–" : `${n < 0 ? "−" : ""}€${Math.abs(n).toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
export const xr = (n: number | null) => (n === null ? "" : `${n.toFixed(2)}x`)
export const pct = (n: number | null) => (n === null ? "" : `${n.toFixed(1)}%`)
export const longDate = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })
export const shortDate = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
export const eur0 = (n: number) => `${n < 0 ? "−" : ""}€${Math.abs(Math.round(n)).toLocaleString("en-IE")}`

// "27 November | Walsh & Farley" — only the title; the numbers are in the image
export function messageText(reportDate: string, name: string): string {
  return `${longDate(reportDate)} | ${name}`
}

// ---- Slack ----
export function slackConfigured(): { token: boolean; channel: boolean } {
  return { token: !!process.env.SLACK_BOT_TOKEN, channel: !!process.env.SLACK_COACH_CHANNEL }
}

export async function slackApi(method: string, body: Record<string, unknown>, json: boolean) {
  // Every new message in a supplier's chat tags their people (owner, 22 Dec 2026: "tag them in each message you sent")
  if (method === "chat.postMessage") {
    const [{ supplierOfChannel }, { withSupplierTags }] = await Promise.all([import("./slack-channels"), import("./slack-tags")])
    body = withSupplierTags(body, supplierOfChannel(String(body.channel || "")))
  }
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.SLACK_BOT_TOKEN}`,
      "Content-Type": json ? "application/json; charset=utf-8" : "application/x-www-form-urlencoded",
    },
    body: json ? JSON.stringify(body) : new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)])).toString(),
  })
  const j = await res.json()
  if (!j.ok) throw new Error(`Slack ${method}: ${j.error}${j.needed ? ` (needs scope ${j.needed})` : ""}`)
  return j
}

// Plain text message (Slack mrkdwn) into a channel
// Owner, 13 Dec 2026 ("delete all first"): while sync_status "slack-paused" is on, the bot posts NOTHING in the supplier
// chats and #cs-angel (open orders, address, refunds, QC, prices, payments, issues, disputes). A post that is blocked
// throws, so every bot un-claims it and posts it later, once the pause is off. Pinned posts are edited, not posted.
let pausedCache: { at: number; on: boolean } | null = null
export async function slackPaused(): Promise<boolean> {
  if (pausedCache && Date.now() - pausedCache.at < 15000) return pausedCache.on
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", "slack-paused").maybeSingle()
  // Can't be read = paused, and not remembered: a post waits for the next run instead of reaching a supplier you paused
  // (audit, 22 Dec 2026)
  if (error) return true
  const on = !!(data?.result as { paused?: boolean } | null)?.paused
  pausedCache = { at: Date.now(), on }
  return on
}
export async function setSlackPaused(on: boolean) {
  const { error } = await getServiceClient().from("sync_status").upsert({ key: "slack-paused", ran_at: new Date().toISOString(), ok: true, result: { paused: on } }, { onConflict: "key" })
  if (error) throw new Error(`Slack pause not saved: ${error.message}`) // the button says so instead of "paused" (audit, 22 Dec 2026)
  pausedCache = { at: Date.now(), on }
}

export async function postText(channel: string, text: string, unfurl = false, blocks?: unknown[], threadTs?: string): Promise<string> {
  const { channelNameOf } = await import("./slack-channels")
  if (channelNameOf(channel) && (await slackPaused())) throw new Error("Slack posting is paused (supplier chats are being cleaned up)")
  const j = await slackApi("chat.postMessage", { channel, text, unfurl_links: unfurl, unfurl_media: unfurl, ...(blocks ? { blocks } : {}), ...(threadTs ? { thread_ts: threadTs } : {}) }, true)
  return String(j.ts || "")
}

// Upload one image with its message text into the coach channel (Slack's external upload flow)
export async function postImage(filename: string, png: ArrayBuffer, text: string, channel = process.env.SLACK_COACH_CHANNEL) {
  const up = await slackApi("files.getUploadURLExternal", { filename, length: png.byteLength }, false)
  const put = await fetch(up.upload_url, { method: "POST", body: png })
  if (!put.ok) throw new Error(`Slack upload: HTTP ${put.status}`)
  await slackApi("files.completeUploadExternal", {
    files: [{ id: up.file_id, title: filename }],
    channel_id: channel,
    initial_comment: text,
  }, true)
}
