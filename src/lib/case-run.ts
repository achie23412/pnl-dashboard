// The case runs (server only). slack-workflows.md §0:
//   full  (every 2 h, the price-deductions cron): read every source (Shopify, 17TRACK, ShipGoods, CS log, invoices,
//          USAdrop Issues) → open / update / close cases, then the quick part
//   quick (every 15 min, Supabase scheduler; also right after a CS log / issue save): read the open threads,
//          deadlines (Days waiting, 1 reminder, Overdue), then bring every Slack message in line with the table
// Slack events (/api/slack/events) read one thread the moment someone replies.
import { getServiceClient } from "./supabase"
import { slackPaused } from "./coach-report"
import { openCases, readThread, rereadStockAnswers, tickDeadlines, syncToSlack, loadHolidays, render, getCaseById, isListKind, KIND, type Case } from "./slack-cases"
import { syncOrderCases, syncOrderQuoteCases, syncAddressCases, syncCsLogCases, syncCreditCases } from "./case-sources"
import { syncIssueCases, readSupplierAnnouncements } from "./case-more"
import { syncIssueSizeCharts } from "./issue-size-chart"
import { syncCostCases } from "./case-costs"
import { syncUsadropOrders } from "./usadrop-api"
import { syncPriceSlack } from "./price-slack"
import { syncQcSlack } from "./qc-trigger"
import { syncLists, readListThread } from "./slack-lists"
import { readSupplierChannels, restoreCutLines } from "./slack-channel-read"
import { findAsks } from "./slack-asks"
import { syncCostWeek } from "./cost-week"
import { aiReadUnclear } from "./ai-read"
import { addProductIds } from "./case-product-id"

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const err = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })
const MAX_READS = 60 // thread reads per quick run (Slack allows ~50 a minute; spaced 1.1 s)

export async function runCasesQuick(origin: string, newPosts = false): Promise<Record<string, unknown>> {
  const errors: string[] = []
  const paused = await slackPaused()
  // Product ID (the number) on every open product message (Cici, ShipGoods, 17 Dec 2026). First, so a long run still gets it
  const productIds = await addProductIds().catch(err)
  const sizeCharts = await syncIssueSizeCharts().catch(err) // USAdrop size charts → our chart (before the issue sync, so its message goes out)
  const issues = await syncIssueCases(origin).catch(err)
  const announcements = paused ? { skipped: "paused" } : await readSupplierAnnouncements().catch(err)
  // Messages about an order outside its case thread (owner, 17 Dec 2026: "read slack back"): reading only, never posts
  const channelMessages = await readSupplierChannels().catch(err)
  const asks = await findAsks().catch(err) // questions in Slack that wait for our answer → To-do (reading only)
  const costWeek = await syncCostWeek().catch(err) // the weekly HIGH COST message (Monday) and its numbered answers
  const aiRead = await aiReadUnclear().catch(err) // Claude reads answers the word list couldn't: a suggestion, nothing changes
  const cutLines = await restoreCutLines().catch(err) // once per case: lines cut at 300 characters get their whole text back
  const stockReread = await rereadStockAnswers().catch(err)
  // 1) Read the threads (least recently read first)
  let read = 0
  if (!paused) {
    const posted = (await openCases()).filter((c) => c.ts && c.kind !== "announcement")
      .sort((a, b) => (a.kind === "list" ? -1 : 0) - (b.kind === "list" ? -1 : 0) || String(a.data.read_at || "").localeCompare(String(b.data.read_at || "")))
    for (const c of posted.slice(0, MAX_READS)) {
      const r = c.kind === "list" ? await readListThread(c) : await readThread(c)
      if (r.error) { if (/ratelimited/.test(r.error)) break; errors.push(`${c.title}: ${r.error}`) }
      const fresh = await getCaseById(c.id)
      if (fresh) await getServiceClient().from("slack_cases").update({ data: { ...fresh.data, read_at: new Date().toISOString() } }).eq("id", c.id)
      read++
      await sleep(1100)
    }
  }
  // 2) Deadlines
  const hol = await loadHolidays()
  let ticked = 0
  for (const c of await openCases()) {
    try { await tickDeadlines(c, hol); ticked++ } catch (e) { errors.push(`${c.title}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // 3) Pages that keep their own rows (Price Deductions, Quality Checks)
  const price = await syncPriceSlack().catch(err)
  const qc = await syncQcSlack().catch(err)
  // 4) Slack in line with the table (nothing while paused: the table is the queue)
  const slack = await pushAll({ newPosts })
  return { paused, read, ticked, sizeCharts, issues, announcements, channelMessages, asks, costWeek, aiRead, cutLines, stockReread, price, qc, productIds, slack, errors }
}

// Every case whose Slack message differs from the table, has thread lines waiting, or isn't posted yet
const NEW_PER_CHAT_PER_RUN = 2 // owner 13 Dec: "don't overdo it" (max 8 new an hour per chat)
// Owner 13 Dec 2026 ("make it calmer"): only the 15-minute case run posts NEW messages (2 per chat). Everything else
// (dashboard clicks, the other crons, saves) only edits existing messages and adds thread lines; new ones wait for that run.
export async function pushAll(opts: { newPosts?: boolean } = {}): Promise<{ posted: number; edited: number; lines: number; errors: string[] }> {
  const out = { posted: 0, edited: 0, lines: 0, errors: [] as string[] }
  if (await slackPaused()) return out
  // Owner 13 Dec 2026: no daily lists, every case is its own message with its own thread
  const since = new Date(Date.now() - 3 * 86400000).toISOString()
  const { data } = await getServiceClient().from("slack_cases").select("*").or(`closed_at.is.null,closed_at.gte.${since}`).order("opened_at", { ascending: true }).limit(2000)
  const all = ((data || []) as Case[]).filter((c) => c.kind !== "list" && !isListKind(c.kind))
  // overflow messages first (cases listed in them need their ts)
  const order = [...all.filter((c) => c.kind === "overflow"), ...all.filter((c) => c.kind !== "overflow")]
  // Owner 13 Dec 2026 ("not too many issues at once", Kevin: not too many messages): at most NEW_PER_CHAT_PER_RUN new
  // messages per chat per run, oldest first. The rest wait for the next run (every 15 minutes). Updates and thread replies
  // to existing messages are not limited.
  const newIn: Record<string, number> = {}
  for (const c of order) {
    // Not posted yet (a case Angel posted herself, dashboard_only, is never posted: only its thread lines go out)
    const unposted = !c.ts && !c.closed_at && !c.data.overflow_of && !c.data.dashboard_only
    const pending = (c.data.outbox || []).length > 0 || unposted || (c.ts && render(c) !== c.data.rendered) || (c.data.overflow_of && render(c) !== c.data.rendered)
    if (!pending) continue
    if (!c.ts && !c.data.overflow_of && !c.data.dashboard_only) {
      if (!opts.newPosts) continue
      const chat = `${c.supplier}|${(KIND as Record<string, { topic?: string }>)[c.kind]?.topic || c.kind}`
      if ((newIn[chat] || 0) >= NEW_PER_CHAT_PER_RUN) continue
      newIn[chat] = (newIn[chat] || 0) + 1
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

export async function runCasesFull(origin: string, auth: Record<string, string>, newPosts = false): Promise<Record<string, unknown>> {
  // USAdrop's own order data first (quotes, paid status; owner 17 Dec 2026), so credits and costs below use it
  const usadrop = await syncUsadropOrders().catch(err)
  const orders = await syncOrderCases().catch(err)
  const quotes = await syncOrderQuoteCases().catch(err)
  const address = await syncAddressCases(origin, auth).catch(err)
  const cslog = await syncCsLogCases().catch(err)
  const credits = await syncCreditCases(origin, auth).catch(err)
  const costs = await syncCostCases(origin, auth).catch(err)
  const quick = await runCasesQuick(origin, newPosts)
  return { usadrop, orders, quotes, address, cslog, credits, costs, ...quick }
}

// Right after a save on the dashboard (CS log, USAdrop Issues, invoices, quotes): that source → cases → Slack now
export async function casesNow(what: "cslog" | "issues" | "credits", origin: string, headers: Record<string, string>) {
  if (what === "cslog") await syncCsLogCases()
  if (what === "issues") await syncIssueCases(origin)
  if (what === "credits") await syncCreditCases(origin, headers)
  return pushAll()
}
