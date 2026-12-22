// Post the daily coach report to Slack, one image per call so each call stays far inside Vercel's
// 60-second limit (posting all images in one call ran out of time and nothing arrived).
// Since 9 Dec 2026 the coach gets ONE image: the Profit & Loss summary (yesterday, all Google stores,
// vs the day before, plus month to date) instead of the Main Hub + one image per store. Then the
// Walsh & Farley image to the OAK Media channel when SLACK_WF_CHANNEL is set.
// Every send is written to coach_report_log (supabase/coach-report-log.sql), so the many cron
// runs each send the next image that is still missing and nothing goes out twice.
import { amsDate, buildCoachReport, COACH_STORES, HUB_KEY, PNL_KEY, messageText, postImage, slackConfigured } from "@/lib/coach-report"
import { buildHub } from "@/lib/coach-hub"
import { renderStoreImage, renderHubImage, renderPnlImage } from "@/lib/coach-report-image"
import { getServiceClient } from "@/lib/supabase"

// Store channels shared with a media buyer: part key → store + env var with the Slack channel ID.
// The PnL Coach Report app must be added to the channel.
// The channel ID is built in (env var overrides it); the part is only sent once the app is in the channel.
const STORE_CHANNELS: { part: string; store: string; env: string; id: string }[] = [
  { part: "OAK: Walsh & Farley", store: "Walsh & Farley", env: "SLACK_WF_CHANNEL", id: "C0CPBBHB4N9" }, // #oak_keano_walsh-and-farley
]
const channelId = (c: { env: string; id: string }) => process.env[c.env] || c.id

export type LogRow = { report_date: string; part: string; status: "sending" | "sent" | "error"; attempts: number; started_at: string; finished_at: string | null; error: string | null }

const MAX_ATTEMPTS = 3
const BUSY_MS = 90_000 // a send that started less than this ago is still running

// Every image that goes out today, in posting order
export function coachParts(): string[] {
  const coach = slackConfigured()
  const parts = coach.token && coach.channel ? [PNL_KEY] : []
  for (const c of STORE_CHANNELS) if (process.env.SLACK_BOT_TOKEN && channelId(c)) parts.push(c.part)
  return parts
}

// Build, render and post one image
export async function sendPart(part: string): Promise<void> {
  if (part === PNL_KEY) {
    const report = await buildCoachReport()
    const png = await renderPnlImage(report).arrayBuffer()
    await postImage(`${report.reportDate} ${PNL_KEY}.png`, png, messageText(report.reportDate, PNL_KEY))
    return
  }
  if (part === HUB_KEY) {
    const hub = await buildHub()
    const png = await renderHubImage(hub).arrayBuffer()
    await postImage(`${hub.reportDate} ${HUB_KEY}.png`, png, messageText(hub.reportDate, HUB_KEY))
    return
  }
  const channel = STORE_CHANNELS.find((c) => c.part === part)
  const store = channel ? channel.store : part
  if (!channel && !COACH_STORES.includes(part)) throw new Error(`Unknown part: ${part}`)
  const report = await buildCoachReport()
  const s = report.stores.find((r) => r.store === store)
  if (!s) throw new Error(`${store}: no data`)
  if (channel) {
    // Store channel (OAK Media): the same Profit & Loss image as the coach, for this one store only
    const png = await renderPnlImage({ ...report, stores: [s] }, store).arrayBuffer()
    await postImage(`${report.reportDate} ${store} ${PNL_KEY}.png`, png, messageText(report.reportDate, `${store} · ${PNL_KEY}`), channelId(channel))
    return
  }
  const png = await renderStoreImage(report, s).arrayBuffer()
  await postImage(`${report.reportDate} ${store}.png`, png, messageText(report.reportDate, store))
}

export async function readLog(date = amsDate(0)): Promise<LogRow[] | null> {
  const { data, error } = await getServiceClient().from("coach_report_log").select("*").eq("report_date", date)
  return error ? null : (data as LogRow[])
}

async function writeLog(date: string, part: string, patch: Partial<LogRow>) {
  await getServiceClient().from("coach_report_log").update(patch).eq("report_date", date).eq("part", part)
}

// Send one part and write the result. Used by "Send now" (force) and by the cron.
export async function sendAndLog(part: string, date = amsDate(0)): Promise<{ part: string; ok: boolean; error?: string }> {
  const db = getServiceClient()
  await db.from("coach_report_log").upsert(
    { report_date: date, part, status: "sending", started_at: new Date().toISOString(), finished_at: null, error: null, attempts: 1 },
    { onConflict: "report_date,part" },
  )
  try {
    await sendPart(part)
    await writeLog(date, part, { status: "sent", finished_at: new Date().toISOString() })
    return { part, ok: true }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await writeLog(date, part, { status: "error", finished_at: new Date().toISOString(), error: msg.slice(0, 500) })
    return { part, ok: false, error: msg }
  }
}

// Cron: send the first image of today that hasn't gone out yet (one per run, in order).
export async function sendNextPart(run = 1): Promise<Record<string, unknown>> {
  const parts = coachParts()
  if (!parts.length) return { skipped: "SLACK_BOT_TOKEN / SLACK_COACH_CHANNEL not set in Vercel" }
  const date = amsDate(0)
  const db = getServiceClient()
  const rows = await readLog(date)
  if (!rows) {
    // Log table not created yet. Without it every one of the 10 runs used to post again (10 Dec:
    // the coach got the same image over and over). Now: only the first 09:00 run posts, and each
    // image is claimed once per day in the todos table, so it can never go out twice.
    const warning = "coach_report_log table missing: run supabase/coach-report-log.sql"
    if (run !== 1) return { warning, skipped: "only run 1 posts while the log table is missing" }
    const results = []
    for (const p of parts) {
      const now = new Date().toISOString()
      const claim = await db.from("todos").insert({ auto_key: `coach-report:${date}:${p}`, label: `Coach report sent: ${p} (${date})`, source: "auto", date, done: true, done_at: now })
      if (claim.error) { results.push({ part: p, ok: false, error: "already sent today" }); continue }
      try { await sendPart(p); results.push({ part: p, ok: true }) } catch (e) { results.push({ part: p, ok: false, error: e instanceof Error ? e.message : String(e) }) }
    }
    return { warning, results }
  }
  const byPart = new Map(rows.map((r) => [r.part, r]))
  // Already claimed in todos today (sent before the log table existed): never post it twice
  const { data: claims } = await db.from("todos").select("auto_key").like("auto_key", `coach-report:${date}:%`)
  const claimed = new Set((claims || []).map((c) => String(c.auto_key).slice(`coach-report:${date}:`.length)))
  const gaveUp: string[] = []
  for (const part of parts) {
    const row = byPart.get(part)
    if (row?.status === "sent" || claimed.has(part)) continue
    if (row?.status === "sending" && Date.now() - Date.parse(row.started_at) < BUSY_MS) return { busy: part }
    if (row && row.attempts >= MAX_ATTEMPTS) { gaveUp.push(`${part} (${row.error || "no reason saved"})`); continue } // gave up on this one today; go on with the next
    // Claim it so two runs at the same moment don't both post it
    const now = new Date().toISOString()
    if (!row) {
      const ins = await db.from("coach_report_log").insert({ report_date: date, part, status: "sending", attempts: 1, started_at: now })
      if (ins.error) return { busy: part }
    } else {
      const upd = await db.from("coach_report_log")
        .update({ status: "sending", attempts: row.attempts + 1, started_at: now, error: null })
        .eq("report_date", date).eq("part", part).eq("attempts", row.attempts).select("part")
      if (upd.error || !upd.data?.length) return { busy: part }
    }
    try {
      await sendPart(part)
      await writeLog(date, part, { status: "sent", finished_at: new Date().toISOString() })
      return { sent: part }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      // Exchange rates or fee settings not readable: all 10 morning runs may try, so an outage of 20 minutes doesn't cost
      // Kevin's picture of the day (audit, 22 Dec 2026)
      const waiting = e instanceof Error && e.name === "NotReadyError" ? { attempts: row?.attempts || 0 } : {}
      await writeLog(date, part, { status: "error", finished_at: new Date().toISOString(), error: msg.slice(0, 500), ...waiting })
      return { failed: part, error: msg }
    }
  }
  // Never "done" when a picture didn't go out: the Automations line stays red with the reason
  if (gaveUp.length) return { error: `Not sent today: ${gaveUp.join("; ")}` }
  return { done: true }
}
