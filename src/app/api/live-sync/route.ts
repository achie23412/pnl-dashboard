// Fast sync while the dashboard is open (the sidebar calls it): only today and the two days before,
// only the sources that change fast. The full refresh (every 10 min while open, hourly otherwise)
// still does everything else and the whole 30-day window.
//   POST /api/live-sync?what=shopify  → orders, revenue, refunds from each store's Shopify API (every 3 min)
//   POST /api/live-sync?what=google   → Google Ads spend from the Google Ads API, read-only (every 5 min)
//   POST /api/live-sync?what=gmc      → GMC approvals/disapprovals, read-only, never applies feed changes (every 10 min)
// Owner and Coach only. Each source runs at most once per interval across all tabs and users
// (sync_status keeps the last run), so more open tabs don't mean more API calls.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { fetchShopifyDirect } from "@/lib/shopify-direct"
import { googleAdsDirectConfigured, fetchGoogleAdsSpendDirect, googleReadsToday, googleFailText, GOOGLE_DAILY_READS, type GoogleAccountFail } from "@/lib/google-ads-direct"
import { merchantConfigured } from "@/lib/merchant-api"
import { getSettings, syncStore, markSyncError } from "@/lib/gmc-health"
import { recordRun } from "@/lib/cron-health"
import { replaceShopifyRefunds } from "@/lib/refund-pnl"

export const dynamic = "force-dynamic"
export const maxDuration = 60

type What = "shopify" | "google" | "gmc"
// Slightly under the sidebar's 3 / 5 / 10 minutes, so a run a few seconds early isn't refused
// Google every 15 minutes (was 5, then 10; 18 Dec 2026: Google's daily limit of 2,880 reads ran out in the evening;
// owner: "do it less times a day so full day is scanned")
const LIVE_INTERVAL_MS: Record<What, number> = { shopify: 170_000, google: 890_000, gmc: 590_000 }

const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

async function syncShopify() {
  const db = getServiceClient()
  const from = day(2) // store timezones run behind UTC: keep yesterday's late orders right too
  const to = day(0)
  const d = await fetchShopifyDirect(from, to)
  const notes = d.failed.map((x) => `Shopify ${x.store}: ${x.error}`)
  const ok = new Set(d.okStores)
  // Only stores that answered are written; a store that failed keeps its rows until the next run.
  const revenue = d.revenue.filter((r) => ok.has(r.store))
  if (revenue.length) {
    const { error } = await db.from("daily_revenue").upsert(revenue, { onConflict: "date,store" })
    if (error) notes.push(`Revenue save: ${error.message}`)
  }
  // When the orders came in (Home: today against the same time yesterday). A store that failed keeps its last times.
  const { data: oldTimes } = await db.from("sync_status").select("result").eq("key", "order-times").maybeSingle()
  const { error: timesErr } = await db.from("sync_status").upsert(
    { key: "order-times", ran_at: new Date().toISOString(), ok: d.failed.length === 0, result: { ...((oldTimes?.result as object) || {}), ...d.times } }, { onConflict: "key" })
  if (timesErr) notes.push(`Order times save: ${timesErr.message}`)
  // This window's Shopify refunds of the stores that answered: new rows first, then the old ones go (lib/refund-pnl.ts)
  const refunds = await replaceShopifyRefunds(d.refunds, d.readStores, d.shown, from, to)
  if (refunds.error) notes.push(refunds.error)
  // Owner, 12 Dec 2026: never estimate COGS (no launch-sheet estimate for days without a real supplier cost)
  // Every note is a store that failed or a save that failed: the run is not saved as OK then (audit, 22 Dec 2026)
  return { ok: notes.length === 0, stores: d.okStores, revenue_rows: revenue.length, refunds: refunds.rows, notes }
}

async function syncGoogle() {
  // Direct API only: Windsor's cached copy runs hours behind and has its own call limits
  if (!(await googleAdsDirectConfigured().catch(() => false))) return { ok: false, notes: ["Google Ads API not connected (Store Settings)"] }
  // 30 days, like the data refresh (still 4 reads, one per account): the refresh no longer reads Google while this works,
  // so this catches late changes, and it moved Susan & Allen's December to the shop's own days (22 Dec 2026)
  // An account Google refuses is named in the notes and the run is not OK; the other stores' spend is still saved
  // (audit, 22 Dec 2026: Helen Downey's errors were hidden, so her ad spend could stay at €0 without a word)
  const failed: GoogleAccountFail[] = []
  const spend = await fetchGoogleAdsSpendDirect(day(30), day(0), failed)
  const notes = failed.map(googleFailText)
  if (spend.length) {
    const { error } = await getServiceClient().from("daily_spend").upsert(spend, { onConflict: "date,channel,account" })
    if (error) return { ok: false, notes: [...notes, `Spend save: ${error.message}`] }
  }
  return { ok: notes.length === 0, spend_rows: spend.length, notes }
}

async function syncGmc() {
  if (!merchantConfigured()) return { ok: false, notes: ["GOOGLE_MERCHANT_SA_JSON not set"] }
  const settings = (await getSettings()).filter((s) => s.merchant_id)
  const out = await Promise.all(settings.map((s) => syncStore(s).catch(async (e) => {
    const msg = e instanceof Error ? e.message : String(e)
    await markSyncError(s.store, msg)
    return { store: s.store, error: msg }
  })))
  const errs = out.filter((o) => "error" in o && o.error).map((o) => `GMC ${o.store}: ${(o as { error: string }).error}`)
  return { ok: errs.length === 0, stores: out.length, notes: errs }
}

export async function POST(req: NextRequest) {
  // Owner/Coach from the sidebar, or a scheduler: the cron secret, or the key the Supabase scheduler
  // generated itself (app_secrets 'live-sync-key', see supabase/live-sync-schedule.sql). Runs even
  // when no one has the dashboard open.
  const auth = req.headers.get("authorization") || ""
  const secret = process.env.CRON_SECRET
  let scheduler = !!secret && auth === `Bearer ${secret}`
  if (!scheduler && auth.startsWith("Bearer ") && auth.length > 30) {
    const { data } = await getServiceClient().from("app_secrets").select("value").eq("key", "live-sync-key").maybeSingle()
    scheduler = !!data?.value && data.value.length >= 32 && auth === `Bearer ${data.value}`
  }
  const role = scheduler ? null : await getRole()
  if (!scheduler && role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not available for this login" }, { status: 403 })
  const what = req.nextUrl.searchParams.get("what") as What
  if (!(what in LIVE_INTERVAL_MS)) return NextResponse.json({ error: "what must be shopify, google or gmc" }, { status: 400 })

  const db = getServiceClient()
  const key = `live-${what}`
  const { data: last } = await db.from("sync_status").select("ran_at").eq("key", key).maybeSingle()
  if (last?.ran_at && Date.now() - Date.parse(last.ran_at) < LIVE_INTERVAL_MS[what]) {
    return NextResponse.json({ skipped: true, ran_at: last.ran_at })
  }
  // Claim the slot first, so a second tab arriving now is skipped instead of running it twice
  const startedAt = new Date().toISOString()
  await db.from("sync_status").upsert({ key, ran_at: startedAt, ok: true, result: { running: true } }, { onConflict: "key" })

  try {
    const result = what === "shopify" ? await syncShopify() : what === "google" ? await syncGoogle() : await syncGmc()
    await db.from("sync_status").upsert({ key, ran_at: startedAt, ok: result.ok, result }, { onConflict: "key" })
    if (what === "google") {
      const used = await googleReadsToday().catch(() => null)
      await recordRun("google-ads-api", result.ok, result.notes.join("; ") || null, used == null ? null : `${used} of ${GOOGLE_DAILY_READS} Google Ads reads used today`).catch(() => null)
    }
    // A new full refund (by hand or Disputifier): the supplier is asked to cancel the order now (owner, 23 Dec 2026). No
    // time left in this run (60 s) or an error = the 15-minute case run does it
    const cancels = what === "shopify" && Date.now() - Date.parse(startedAt) < 35_000
      ? await import("@/lib/case-run").then((m) => m.sendRefundCancels()).catch((e) => ({ errors: [e instanceof Error ? e.message : String(e)] })) : undefined
    return NextResponse.json({ ...result, ...(cancels ? { cancels } : {}), ran_at: startedAt })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await db.from("sync_status").upsert({ key, ran_at: startedAt, ok: false, result: { error: msg } }, { onConflict: "key" })
    if (what === "google") {
      // The reads used today also on a failed run (the sidebar line shows it either way)
      const used = await googleReadsToday().catch(() => null)
      await recordRun("google-ads-api", false, msg, used == null ? null : `${used} of ${GOOGLE_DAILY_READS} Google Ads reads used today`).catch(() => null)
    }
    return NextResponse.json({ error: msg }, { status: 502 })
  }
}

// GET: when each fast sync last ran (for the sidebar)
export async function GET() {
  const { data } = await getServiceClient().from("sync_status").select("key,ran_at,ok").in("key", ["live-shopify", "live-google", "live-gmc", "live-cogs"])
  return NextResponse.json({ status: data || [] })
}
