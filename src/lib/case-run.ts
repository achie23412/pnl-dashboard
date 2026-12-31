// The case runs (server only). slack-workflows.md §0:
//   full  (every 2 h, the price-deductions cron): read every source (Shopify, 17TRACK, ShipGoods, CS log, invoices,
//          USAdrop Issues) → open / update / close cases. Slack follows in the next quick run (at most 15 minutes).
//   quick (every 15 min, Supabase scheduler; also right after a CS log / issue save): read the open threads,
//          deadlines (Days waiting, 1 reminder, Overdue), out of stock off / asked / on again (stock-auto.ts), then bring every Slack message in line with the table
// Slack events (/api/slack/events) read one thread the moment someone replies.
import { getServiceClient } from "./supabase"
import { slackPaused } from "./coach-report"
import { openCases, readThread, rereadStockAnswers, tickDeadlines, nudgedToday, chasedToday, onWeekList, isOrderKind, syncToSlack, loadHolidays, render, getCaseById, setCaseData, isListKind, KIND, type Case } from "./slack-cases"
import { syncOrderCases, syncOrderQuoteCases, syncAddressCases, quickAddressCheck, syncCsLogCases, syncCreditCases } from "./case-sources"
import { autoCancelRefunded, deliveredCancels, loadCogStates } from "./refund-cancel"
import { refreshRecentRefunds } from "./refund-pnl"
import { syncIssueCases, readSupplierAnnouncements } from "./case-more"
import { syncIssueSizeCharts } from "./issue-size-chart"
import { syncCostCases } from "./case-costs"
import { syncUsadropOrders } from "./usadrop-api"
import { syncPriceSlack } from "./price-slack"
import { syncQcSlack } from "./qc-trigger"
import { readListThread } from "./slack-lists"
import { readSupplierChannels, restoreCutLines, backfillSlackCosts } from "./slack-channel-read"
import { findAsks } from "./slack-asks"
import { syncCostWeek } from "./cost-week"
import { mayPost } from "./slack-nudge"
import { aiReadUnclear } from "./ai-read"
import { addProductIds } from "./case-product-id"
import { autoStock } from "./stock-auto"
import { ordersOnHold, orderKey } from "./address-rules"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const err = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })
const MAX_READS = 60 // thread reads per quick run (Slack allows ~50 a minute; spaced 1.1 s)
// Time budget of one run (Vercel stops it at 300 s): the optional steps only start before 200 s, Slack stops at 270 s
const OPTIONAL_BEFORE_MS = 200_000
const PUSH_UNTIL_MS = 270_000
const AI_UNTIL_MS = 150_000 // no new question to Claude after this; the word list always runs
const STOCK_UNTIL_MS = 170_000 // no new out-of-stock change is started after this, so the messages still go out

// One quick run at a time (audit, 20 Dec 2026): the 15-minute run, the 2-hourly crons and "Run now" overlapped and
// patched the same cases from old copies (an answer lost, a reminder twice). A run holds this row in sync_status; a lock
// older than LOCK_MS is from a run Vercel stopped (max 300 s) and is taken over.
const LOCK_KEY = "lock:cases-run"
const LOCK_MS = 6 * 60_000
async function takeLock(): Promise<{ ok: boolean; me: string | null }> {
  const db = getServiceClient()
  const me = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const row = () => ({ ran_at: new Date().toISOString(), ok: true, result: { owner: me, until: new Date(Date.now() + LOCK_MS).toISOString() } })
  const ins = await db.from("sync_status").insert({ key: LOCK_KEY, ...row() })
  if (!ins.error) return { ok: true, me }
  if (ins.error.code !== "23505") return { ok: true, me: null } // the lock row can't be written: run as before rather than never
  const { data } = await db.from("sync_status").select("result").eq("key", LOCK_KEY).maybeSingle()
  const held = (data?.result || {}) as { owner?: string; until?: string }
  if (held.until && Date.parse(held.until) > Date.now()) return { ok: false, me: null }
  // An old lock (that run was stopped): take it over, unless another run just did
  let q = db.from("sync_status").update(row()).eq("key", LOCK_KEY)
  if (held.owner) q = q.eq("result->>owner", held.owner)
  const { data: won } = await q.select("key")
  return won?.length ? { ok: true, me } : { ok: false, me: null }
}
async function dropLock(me: string | null) {
  if (me) await getServiceClient().from("sync_status").delete().eq("key", LOCK_KEY).eq("result->>owner", me)
}

export async function runCasesQuick(origin: string, newPosts = false, startedAt = Date.now()): Promise<Record<string, unknown>> {
  const lock = await takeLock().catch(() => ({ ok: true, me: null }))
  if (!lock.ok) return { skipped: "another case run is still busy" }
  try {
    return await quickRun(origin, newPosts, startedAt)
  } finally {
    await dropLock(lock.me).catch(() => null)
  }
}

async function quickRun(origin: string, newPosts: boolean, startedAt: number): Promise<Record<string, unknown>> {
  const errors: string[] = []
  const paused = await slackPaused()
  const until = startedAt + PUSH_UNTIL_MS
  // ---- Core first (audit, 20 Dec 2026): the supplier's answers, deadlines and Slack. Before, the optional steps below
  // ran first, and a slow run was stopped before the reminders, edits and new posts went out.
  const stockReread = await rereadStockAnswers().catch(err) // database only: out-of-stock orders get no ship reminder
  // 1) Read the threads (least recently read first)
  let read = 0
  if (!paused) {
    const posted = (await openCases()).filter((c) => c.ts && c.kind !== "announcement")
      .sort((a, b) => (a.kind === "list" ? -1 : 0) - (b.kind === "list" ? -1 : 0) || String(a.data.read_at || "").localeCompare(String(b.data.read_at || "")))
    for (const c of posted.slice(0, MAX_READS)) {
      const r = c.kind === "list" ? await readListThread(c) : await readThread(c)
      if (r.error) { if (/ratelimited/.test(r.error)) break; errors.push(`${c.title}: ${r.error}`) }
      await setCaseData(c.id, { read_at: new Date().toISOString() }).catch(() => null)
      read++
      await sleep(1100)
    }
  }
  // Answers nobody understood yet: a clear one changes its case by itself, the rest asks Right / Wrong. Before the
  // deadlines (no reminder over an answer), and never skipped: as an optional step it was, in runs over 200 s (24 Dec 2026)
  const aiRead = await aiReadUnclear(startedAt + AI_UNTIL_MS).catch(err)
  // 2) Deadlines (each case read again right before: tickDeadlines)
  const hol = await loadHolidays()
  let ticked = 0
  const open = await openCases()
  const onHold = ordersOnHold(open)
  for (const c of open) if (c.kind === "order_quote") onHold.add(orderKey(c.store, c.order_number)) // not quoted yet: they can't ship it
  const nudged = nudgedToday(open), chased = chasedToday(open)
  // Orders whose COG is back on the supplier's own bill (refund-cog.ts); not readable = null: no question about money then
  const paid = await loadCogStates().then((x) => new Set(Object.entries(x).filter(([, s]) => s.s === "back").map(([k, s]) => orderKey(k.split("|")[0], s.order)))).catch(() => null)
  for (const c of open) {
    try { await tickDeadlines(c, hol, onHold, nudged, chased, paid); ticked++ } catch (e) { errors.push(`${c.title}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // A new USAdrop order with an address problem: on hold within 15 minutes, day and night (owner, 24 Dec 2026)
  const address = await quickAddressCheck().catch(err)
  // Refunded in full = the supplier is asked to cancel it, by itself (owner, 23 Dec 2026). Normally the live sync did it
  // within minutes; when that sync hasn't run for 10 minutes the refunds are read here first
  const refundCancels = await liveRefundsLate().then((late) => (late ? refreshRecentRefunds() : null)).catch(() => null).then(() => autoCancelRefunded()).catch(err)
  // Out of stock at the supplier: off in our store by itself, asked again later, on again after their yes (owner, 24 Dec 2026)
  const stock = await autoStock({ paused, until: startedAt + STOCK_UNTIL_MS }).catch(err)
  // 3) Pages that keep their own rows (Price Deductions, Quality Checks)
  const price = await syncPriceSlack().catch(err)
  const qc = await syncQcSlack().catch(err)
  // 4) Slack in line with the table (nothing while paused: the table is the queue)
  const slack = await pushAll({ newPosts, until })
  // ---- Optional, while there's time (each starts only in the first 200 s; what's skipped runs next time)
  const skip = { skipped: "no time left in this run" }
  const left = () => Date.now() - startedAt < OPTIONAL_BEFORE_MS
  // Product ID (the number) on every open product message (Cici, ShipGoods, 17 Dec 2026)
  const productIds = left() ? await addProductIds().catch(err) : skip
  const sizeCharts = left() ? await syncIssueSizeCharts(startedAt + OPTIONAL_BEFORE_MS).catch(err) : skip // USAdrop size charts → our chart (before the issue sync, so its message goes out)
  const issues = left() ? await syncIssueCases(origin).catch(err) : skip
  const announcements = paused ? { skipped: "paused" } : left() ? await readSupplierAnnouncements().catch(err) : skip
  // Messages about an order outside its case thread (owner, 17 Dec 2026: "read slack back"): reading only, never posts
  const channelMessages = left() ? await readSupplierChannels().catch(err) : skip
  // Once: supplier costs said in the last 30 days of Slack → price rules (owner, 21 Dec 2026). Reading only.
  const slackCosts = left() ? await backfillSlackCosts().catch(err) : skip
  const asks = left() ? await findAsks().catch(err) : skip // questions in Slack that wait for our answer → To-do (reading only)
  const costWeek = left() ? await syncCostWeek().catch(err) : skip // the weekly price list (Monday) and its numbered answers
  const cutLines = left() ? await restoreCutLines().catch(err) : skip // once per case: lines cut at 300 characters get their whole text back
  // What the optional steps changed goes out now: edits and thread lines (new messages wait for the next run, 2 per chat)
  const slackAfter = left() ? await pushAll({ until }) : skip
  return { paused, read, ticked, address, refundCancels, stock, sizeCharts, issues, announcements, channelMessages, slackCosts, asks, costWeek, aiRead, cutLines, stockReread, price, qc, productIds, slack, slackAfter, errors }
}

const liveRefundsLate = async () => {
  const { data } = await getServiceClient().from("sync_status").select("ran_at").eq("key", "live-shopify").maybeSingle()
  return !data?.ran_at || Date.now() - Date.parse(data.ran_at) > 10 * 60_000
}
// Right after the live sync saw a refund: the cancel goes to the supplier now (2 per chat; more = the 15-minute run)
export async function sendRefundCancels(): Promise<{ checked: number; posted: number; errors: string[] }> {
  const r = await autoCancelRefunded()
  const slack = await pushAll({ ids: r.case_ids, newPosts: true })
  return { checked: r.checked, posted: slack.posted, errors: [...r.errors, ...slack.errors] }
}

// Every case whose Slack message differs from the table, has thread lines waiting, or isn't posted yet
const NEW_PER_CHAT_PER_RUN = 2 // owner 13 Dec: "don't overdo it" (max 8 new an hour per chat)
// Owner 13 Dec 2026 ("make it calmer"): only the 15-minute case run posts NEW messages (2 per chat). Everything else
// (dashboard clicks, the other crons, saves) only edits existing messages and adds thread lines; new ones wait for that run.
// ids: only these cases (a click or a Slack button: its own case, audit 20 Dec 2026). until: stop by this time (ms).
export async function pushAll(opts: { newPosts?: boolean; ids?: number[]; until?: number } = {}): Promise<{ posted: number; edited: number; lines: number; errors: string[] }> {
  const out = { posted: 0, edited: 0, lines: 0, errors: [] as string[] }
  if (opts.ids && !opts.ids.length) return out
  if (await slackPaused()) return out
  // Owner 13 Dec 2026: no daily lists, every case is its own message with its own thread
  const since = new Date(Date.now() - 3 * 86400000).toISOString()
  let q = getServiceClient().from("slack_cases").select("*").or(`closed_at.is.null,closed_at.gte.${since}`)
  if (opts.ids) q = q.in("id", opts.ids)
  const { data } = await q.order("opened_at", { ascending: true }).limit(2000)
  const all = ((data || []) as Case[]).filter((c) => c.kind !== "list" && !isListKind(c.kind))
  // overflow messages first (cases listed in them need their ts)
  const order = [...all.filter((c) => c.kind === "overflow"), ...all.filter((c) => c.kind !== "overflow")]
  // Owner 13 Dec 2026 ("not too many issues at once", Kevin: not too many messages): at most NEW_PER_CHAT_PER_RUN new
  // messages per chat per run, oldest first. The rest wait for the next run (every 15 minutes). Updates and thread replies
  // to existing messages are not limited.
  const newIn: Record<string, number> = {}
  for (const c of order) {
    if (opts.until && Date.now() > opts.until) break // the rest goes next run
    // Not posted yet (a case Angel posted herself, dashboard_only, is never posted: only its thread lines go out)
    const unposted = !c.ts && !c.closed_at && !c.data.overflow_of && !c.data.dashboard_only
    const pending = (c.data.outbox || []).length > 0 || unposted || (c.ts && render(c) !== c.data.rendered) || (c.data.overflow_of && render(c) !== c.data.rendered)
    if (!pending) continue
    if (!c.ts && !c.data.overflow_of && !c.data.dashboard_only) {
      // A lower price is on the weekly list and never posted on its own: only its lines in that list's thread go out
      if (onWeekList(c)) { if (!c.data.week || !(c.data.outbox || []).length) continue }
      else {
        if (!opts.newPosts || !mayPost(c.kind, isOrderKind(c.kind), Date.now())) continue // waits for their morning, takes no place
        const chat = `${c.supplier}|${(KIND as Record<string, { topic?: string }>)[c.kind]?.topic || c.kind}`
        if ((newIn[chat] || 0) >= NEW_PER_CHAT_PER_RUN) continue
        newIn[chat] = (newIn[chat] || 0) + 1
      }
    }
    const fresh = (await getCaseById(c.id)) || c
    const r = await syncToSlack(fresh)
    if (r.posted) out.posted++
    if (r.edited) out.edited++
    out.lines += r.lines || 0
    if (r.error) { out.errors.push(r.error); if (/ratelimited/.test(r.error)) break }
    await sleep(r.posted || r.edited || r.lines ? 700 : 0)
  }
  return out
}

// Sources → cases. Slack follows in the 15-minute quick run (audit, 20 Dec 2026: the quick run inside this 2-hourly run
// overlapped the 15-minute one and was cut off at 300 s, so its edits and reminders were the part that never ran)
export async function runCasesFull(origin: string, auth: Record<string, string>): Promise<Record<string, unknown>> {
  // USAdrop's own order data first (quotes, paid status; owner 17 Dec 2026), so credits and costs below use it
  const usadrop = await syncUsadropOrders().catch(err)
  const quotes = await syncOrderQuoteCases().catch(err) // before Not shipped: an order without a quote gets one message, not two
  const orders = await syncOrderCases().catch(err)
  const refundCancels = await deliveredCancels().catch(err)
  const address = await syncAddressCases(origin, auth).catch(err)
  const cslog = await syncCsLogCases().catch(err)
  const credits = await syncCreditCases(origin, auth).catch(err)
  const costs = await syncCostCases(origin, auth).catch(err)
  return { usadrop, orders, refundCancels, quotes, address, cslog, credits, costs }
}

// Right after a save on the dashboard (CS log, USAdrop Issues, invoices, quotes): that source → cases → Slack now.
// issueId: one USAdrop issue was saved: only that issue and its case (audit, 20 Dec 2026: every click on USAdrop Issues
// went through every issue and every case first, and got slower as the history grew)
export async function casesNow(what: "cslog" | "issues" | "credits", origin: string, headers: Record<string, string>, issueId?: number) {
  if (what === "cslog") await syncCsLogCases()
  if (what === "issues") {
    const r = await syncIssueCases(origin, issueId)
    if (issueId) return pushAll({ ids: r.ids })
  }
  if (what === "credits") await syncCreditCases(origin, headers)
  return pushAll()
}
