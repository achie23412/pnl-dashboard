import { NextRequest, NextResponse } from "next/server"
import { resumeStalledScan } from "@/lib/scan-watchdog"
import { getServiceClient } from "@/lib/supabase"
import { fetchShopifyRevenueAndRefunds, fetchMetaSpend, fetchTikTokSpend, fetchGoogleAdsSpend } from "@/lib/windsor"
import { metaDirectConfigured, fetchMetaSpendDirect, isNotEur } from "@/lib/meta-direct"
import { fetchShopifyDirect } from "@/lib/shopify-direct"
import { fetchShopifySessions, hasAnySessionsCredentials } from "@/lib/shopify-sessions"
import { fetchQuotedDailyCogs } from "@/lib/quoted-cogs"
import { clearUsadropPrices } from "@/lib/usadrop-prices"
import { addUsadropCogs, saveDailyCogs } from "@/lib/pnl-refresh"
import { cronLogged } from "@/lib/cron-health"
import { replaceShopifyRefunds } from "@/lib/refund-pnl"
import { selectAll } from "@/lib/opportunity-db"
import { revenueSavePlan, type RevDay, type SavedRevDay } from "@/lib/refresh-save"
import { withTimeLimit } from "@/lib/time-limit"

async function liveGoogleFresh(): Promise<boolean> {
  const { data } = await getServiceClient().from("sync_status").select("ran_at,ok,result").eq("key", "live-google").maybeSingle()
  if (!data?.ok || !data.ran_at) return false
  const age = Date.now() - Date.parse(data.ran_at)
  // A run that claimed the slot but never finished (killed at its 60 s limit) is not fresh (review, 18 Dec 2026)
  if ((data.result as { running?: boolean } | null)?.running) return age < 2 * 60_000
  return age < 30 * 60_000
}

export const maxDuration = 60
// The run has 60 seconds. Each source gets 35 of them and a late one counts as failed, so what did arrive is still saved
// (audit, 22 Dec 2026: one source that hung stopped the whole run with nothing saved)
const SOURCE_MS = 35_000

async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const startedAt = Date.now()
  const leftUntil = (ms: number) => Math.max(1000, ms - (Date.now() - startedAt)) // time left until this moment of the run
  const db = getServiceClient()
  // Log row first, then stop if another refresh is already running (18 Dec 2026: every refresh ran twice, 4 s apart:
  // each open dashboard tab starts one when the last is 10 min old, and this row used to be written ~4 s into the run,
  // so the second start didn't see the first. At 08:21 both copies hit ShipGoods' rate limit (429) and failed.)
  const { data: logRow } = await db.from("refresh_log").insert({ status: "running" }).select("id").single()
  const logId = logRow?.id
  if (logId) {
    const { data: other } = await db.from("refresh_log").select("id").eq("status", "running").lt("id", logId).gte("started_at", new Date(Date.now() - 90_000).toISOString()).limit(1)
    if (other?.length) {
      await db.from("refresh_log").delete().eq("id", logId)
      return NextResponse.json({ ok: true, skipped: "another refresh is running" })
    }
  }
  clearUsadropPrices() // a price saved seconds ago must be in this refresh
  // Hourly: read ShipGoods for Supplier Costs in its own run and save it, so that page opens from the saved copy at once
  await fetch(`${req.nextUrl.origin}/api/supplier-data?fresh=1`, { headers: { authorization: req.headers.get("authorization") || "" }, cache: "no-store", signal: AbortSignal.timeout(3000) }).catch(() => null)
  // Hourly: carry on a full competitor scan whose round was cut off (it doesn't wait for this refresh)
  await resumeStalledScan(db, req.nextUrl.origin).catch(() => null)
  try {
    const today = new Date().toISOString().slice(0, 10)
    const from = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)

    const errors: string[] = []

    // The saved revenue days of this window, read before the stores are, so a day the live sync saves meanwhile is never
    // seen as left over
    const savedRevenue = await selectAll<SavedRevDay>(db, "daily_revenue", "date,store,orders", (q) => q.gte("date", from).lte("date", today), "id")
      .catch((e) => { errors.push(`Saved revenue: ${e instanceof Error ? e.message : String(e)}`); return null })

    // Revenue, orders and refunds come straight from each store's Shopify API (no Windsor
    // needed). A store that fails keeps its saved days; Windsor's Shopify data only fills the days that are missing or
    // short there (audit, 22 Dec 2026: Windsor's older copy, with order totals instead of what the customer paid, used
    // to replace 30 good days). Its refunds stay as they are.
    // USE_WINDSOR_REVENUE=1 switches everything back to Windsor.
    // read = stores whose left-over saved days may go; refundStores = stores whose refunds are replaced
    const useWindsorRevenue = process.env.USE_WINDSOR_REVENUE === "1"
    const revenueFetcher = async (f: string, t: string) => {
      if (useWindsorRevenue) {
        const w = await withTimeLimit(fetchShopifyRevenueAndRefunds(f, t), SOURCE_MS)
        return { ...w, backup: [] as RevDay[], read: [] as string[], refundStores: Array.from(new Set(w.revenue.map((r) => r.store))), shown: {} as Record<string, string[]>, notes: [] as string[] }
      }
      const t0 = Date.now()
      const d = await fetchShopifyDirect(f, t, SOURCE_MS)
      const notes = d.failed.map((x) => `Shopify ${x.store}: ${x.error}`)
      // An answer without any order while there are saved ones is not trusted: those days stay, and it is said
      for (const s of d.okStores) if (!d.readStores.includes(s) && savedRevenue?.some((r) => r.store === s && Number(r.orders) > 0)) notes.push(`Shopify ${s}: no orders in the answer, saved days kept`)
      let backup: RevDay[] = []
      if (d.failed.length) {
        const failed = new Set(d.failed.map((x) => x.store))
        const left = SOURCE_MS + 4_000 - (Date.now() - t0)
        try {
          if (left < 3_000) throw new Error("no time left in this run, saved days kept")
          backup = (await withTimeLimit(fetchShopifyRevenueAndRefunds(f, t), left)).revenue.filter((r) => failed.has(r.store))
          notes.push(`Windsor fills missing days for ${Array.from(failed).join(", ")}`)
        } catch (e) {
          notes.push(`Windsor fallback: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      if (!d.okStores.length && !backup.length) throw new Error(notes.join("; ") || "no store returned data")
      return { revenue: d.revenue, refunds: d.refunds, backup, read: d.readStores, refundStores: d.readStores, shown: d.shown, notes }
    }

    const [revenueResult, metaResult, tiktokResult, googleResult, cogsResult, sessionsResult] = await Promise.allSettled([
      revenueFetcher(from, today),
      // Meta straight from the Marketing API when META_ACCESS_TOKEN is set; Windsor if that fails
      withTimeLimit(metaDirectConfigured()
        ? fetchMetaSpendDirect(from, today).catch((e) => {
            if (isNotEur(e)) throw e // Windsor gives the same amounts, not in euros either (audit, 22 Dec 2026)
            errors.push(`Meta direct failed, Windsor used: ${e instanceof Error ? e.message : String(e)}`)
            return fetchMetaSpend(from, today)
          })
        : fetchMetaSpend(from, today), SOURCE_MS),
      withTimeLimit(fetchTikTokSpend(from, today), SOURCE_MS),
      // Google spend comes from the live Google sync (every 15 min, through the MCC). Read here only when that sync hasn't
      // worked in the last 30 minutes (owner, 18 Dec 2026: fewer Google reads so the daily limit lasts the whole day)
      withTimeLimit(liveGoogleFresh().then((fresh) => (fresh ? [] : fetchGoogleAdsSpend(from, today, errors))), SOURCE_MS),
      // Quoted COGS (ShipGoods quotation sheet) for quoted items, billed for the rest
      withTimeLimit(fetchQuotedDailyCogs(from, today), SOURCE_MS),
      hasAnySessionsCredentials() ? withTimeLimit(fetchShopifySessions(from, today), SOURCE_MS) : Promise.resolve({ rows: [], errors: [] }),
    ])

    const sales = revenueResult.status === "fulfilled" ? revenueResult.value : (errors.push(`Shopify revenue: ${revenueResult.reason}`), null)
    if (sales) errors.push(...sales.notes)
    const metaSpend = metaResult.status === "fulfilled" ? metaResult.value : (errors.push(`Meta: ${metaResult.reason}`), [])
    const tiktokSpend = tiktokResult.status === "fulfilled" ? tiktokResult.value : (errors.push(`TikTok: ${tiktokResult.reason}`), [])
    const googleSpend = googleResult.status === "fulfilled" ? googleResult.value : (errors.push(`Google Ads: ${googleResult.reason}`), [])
    const sgOk = cogsResult.status === "fulfilled"
    const cogs = sgOk ? cogsResult.value : (errors.push(`COGS: ${cogsResult.reason}`), [])

    const spend = [...metaSpend, ...tiktokSpend, ...googleSpend]

    // Save first, then remove what is left over: a save that fails, or a run that is cut off, never leaves a store with
    // fewer days than before (audit, 22 Dec 2026: 30 days were deleted before the new rows were in). Left over = a saved
    // day of a store read in this run that has no orders any more.
    let revenueRows = 0
    if (sales) {
      const plan = revenueSavePlan({ fresh: sales.revenue, read: sales.read, backup: sales.backup, saved: savedRevenue })
      const { error: revErr } = plan.save.length ? await db.from("daily_revenue").upsert(plan.save, { onConflict: "date,store" }) : { error: null }
      if (revErr) errors.push(`Revenue save: ${revErr.message}`)
      else {
        revenueRows = plan.save.length
        for (const g of plan.remove) {
          const { error: delErr } = await db.from("daily_revenue").delete().eq("store", g.store).in("date", g.dates)
          if (delErr) errors.push(`Revenue cleanup ${g.store}: ${delErr.message}`)
        }
      }
    }
    let spendRows = 0
    if (spend.length > 0) {
      // Checked like the other saves (audit, 22 Dec 2026: a failed one still counted as a good refresh)
      const { error: spErr } = await db.from("daily_spend").upsert(spend, { onConflict: "date,channel,account" })
      if (spErr) errors.push(`Ad spend save: ${spErr.message}`)
      else spendRows = spend.length
    }

    // Shopify refunds: replace the window's shopify-sourced rows of the stores that were read (new rows first, under the
    // refunds lock: lib/refund-pnl.ts). Manual refunds are left alone.
    let refundRows = 0
    if (sales) {
      const saved = await replaceShopifyRefunds(sales.refunds, sales.refundStores, sales.shown, from, today, Math.min(10_000, leftUntil(52_000)))
      if (saved.error) errors.push(saved.error)
      refundRows = saved.rows
    }

    // Owner, 12 Dec 2026: never estimate COGS. The launch-sheet day estimate is gone; a day without a real supplier
    // cost has no daily_cogs row (and the cleanup below removes old estimate rows in this window).

    let sessionRows = 0
    if (sessionsResult.status === "fulfilled") {
      for (const e of sessionsResult.value.errors) errors.push(`Sessions ${e}`)
      if (sessionsResult.value.rows.length > 0) {
        const { error } = await db.from("daily_sessions").upsert(sessionsResult.value.rows, { onConflict: "date,store" })
        if (error) errors.push(`Sessions save: ${error.message}`)
        else sessionRows = sessionsResult.value.rows.length
      }
    } else {
      errors.push(`Sessions: ${sessionsResult.reason}`)
    }

    // Costs last: the USAdrop part reads every Google store's orders again and may be the slow one.
    // ShipGoods unreadable: keep the saved COGS as they are. A Google store day can hold old ShipGoods bills too, so
    // saving the USAdrop part alone made that day too low until the next run (same rule as the costs-only run)
    // same code as the costs-only run (lib/pnl-refresh.ts); a USAdrop store that couldn't be read keeps its saved days
    let cogsRows = 0
    if (sgOk) {
      const udFailed = await withTimeLimit(addUsadropCogs(cogs, from, today, errors), leftUntil(54_000))
        .catch((e) => { errors.push(`USAdrop COGS: ${e instanceof Error ? e.message : String(e)}, saved costs kept`); return null })
      if (udFailed) {
        await saveDailyCogs(cogs, true, from, today, errors, udFailed)
        cogsRows = cogs.length
      }
    }

    if (logId) {
      await db.from("refresh_log").update({
        completed_at: new Date().toISOString(),
        status: errors.length > 0 ? "partial" : "success",
        revenue_rows: revenueRows,
        spend_rows: spendRows,
        cogs_rows: cogsRows,
        error: errors.length > 0 ? errors.join("; ") : null,
      }).eq("id", logId)
    }

    return NextResponse.json({
      ok: errors.length === 0,
      revenue: revenueRows,
      spend: spendRows,
      cogs: cogsRows,
      sessions: sessionRows,
      refunds: refundRows,
      errors: errors.length > 0 ? errors : undefined,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    if (logId) {
      await db.from("refresh_log").update({
        completed_at: new Date().toISOString(),
        status: "error",
        error: message,
      }).eq("id", logId)
    }
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("refresh", run)
