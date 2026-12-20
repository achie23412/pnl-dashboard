import { NextRequest, NextResponse } from "next/server"
import { resumeStalledScan } from "@/lib/scan-watchdog"
import { getServiceClient } from "@/lib/supabase"
import { fetchShopifyRevenueAndRefunds, fetchMetaSpend, fetchTikTokSpend, fetchGoogleAdsSpend } from "@/lib/windsor"
import { metaDirectConfigured, fetchMetaSpendDirect } from "@/lib/meta-direct"
import { fetchShopifyDirect } from "@/lib/shopify-direct"
import { fetchShopifySessions, hasAnySessionsCredentials } from "@/lib/shopify-sessions"
import { fetchQuotedDailyCogs } from "@/lib/quoted-cogs"
import { clearUsadropPrices } from "@/lib/usadrop-prices"
import { addUsadropCogs, saveDailyCogs } from "@/lib/pnl-refresh"
import { cronLogged } from "@/lib/cron-health"
import { withRefundsLock } from "@/lib/refund-pnl"

async function liveGoogleFresh(): Promise<boolean> {
  const { data } = await getServiceClient().from("sync_status").select("ran_at,ok,result").eq("key", "live-google").maybeSingle()
  if (!data?.ok || !data.ran_at) return false
  const age = Date.now() - Date.parse(data.ran_at)
  // A run that claimed the slot but never finished (killed at its 60 s limit) is not fresh (review, 18 Dec 2026)
  if ((data.result as { running?: boolean } | null)?.running) return age < 2 * 60_000
  return age < 30 * 60_000
}

export const maxDuration = 60

async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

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

    // Revenue, orders and refunds come straight from each store's Shopify API (no Windsor
    // needed). A store that fails falls back to Windsor's Shopify data for that store.
    // USE_WINDSOR_REVENUE=1 switches everything back to Windsor.
    const useWindsorRevenue = process.env.USE_WINDSOR_REVENUE === "1"
    const revenueFetcher = async (f: string, t: string) => {
      if (useWindsorRevenue) {
        const w = await fetchShopifyRevenueAndRefunds(f, t)
        return { ...w, stores: null as string[] | null, notes: [] as string[] }
      }
      const d = await fetchShopifyDirect(f, t)
      const notes = d.failed.map((x) => `Shopify ${x.store}: ${x.error}`)
      let revenue = d.revenue
      let refunds = d.refunds
      const stores = [...d.okStores]
      if (d.failed.length) {
        const failed = new Set(d.failed.map((x) => x.store))
        try {
          const w = await fetchShopifyRevenueAndRefunds(f, t)
          const wRev = w.revenue.filter((r) => failed.has(r.store))
          const wRef = w.refunds.filter((r) => failed.has(r.store))
          revenue = [...revenue, ...wRev]
          refunds = [...refunds, ...wRef]
          // Only replace a failed store's rows when Windsor actually has data for it
          for (const s of Array.from(failed)) if (wRev.some((r) => r.store === s) || wRef.some((r) => r.store === s)) stores.push(s)
          notes.push(`Windsor used for ${Array.from(failed).join(", ")}`)
        } catch (e) {
          notes.push(`Windsor fallback: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      if (!stores.length) throw new Error(notes.join("; ") || "no store returned data")
      return { revenue, refunds, stores, notes }
    }

    const [revenueResult, metaResult, tiktokResult, googleResult, cogsResult, sessionsResult] = await Promise.allSettled([
      revenueFetcher(from, today),
      // Meta straight from the Marketing API when META_ACCESS_TOKEN is set; Windsor if that fails
      metaDirectConfigured()
        ? fetchMetaSpendDirect(from, today).catch((e) => {
            errors.push(`Meta direct failed, Windsor used: ${e instanceof Error ? e.message : String(e)}`)
            return fetchMetaSpend(from, today)
          })
        : fetchMetaSpend(from, today),
      fetchTikTokSpend(from, today),
      // Google spend comes from the live Google sync (every 15 min, through the MCC). Read here only when that sync hasn't
      // worked in the last 30 minutes (owner, 18 Dec 2026: fewer Google reads so the daily limit lasts the whole day)
      liveGoogleFresh().then((fresh) => (fresh ? [] : fetchGoogleAdsSpend(from, today))),
      // Quoted COGS (ShipGoods quotation sheet) for quoted items, billed for the rest
      fetchQuotedDailyCogs(from, today),
      hasAnySessionsCredentials() ? fetchShopifySessions(from, today) : Promise.resolve({ rows: [], errors: [] }),
    ])

    const revenue = revenueResult.status === "fulfilled" ? revenueResult.value.revenue : (errors.push(`Shopify revenue: ${revenueResult.reason}`), [])
    const shopifyRefunds = revenueResult.status === "fulfilled" ? revenueResult.value.refunds : null
    // Stores whose revenue/refunds were read this run (null = all, when Windsor is the source)
    const revenueStores = revenueResult.status === "fulfilled" ? revenueResult.value.stores : null
    if (revenueResult.status === "fulfilled") errors.push(...revenueResult.value.notes)
    const metaSpend = metaResult.status === "fulfilled" ? metaResult.value : (errors.push(`Meta: ${metaResult.reason}`), [])
    const tiktokSpend = tiktokResult.status === "fulfilled" ? tiktokResult.value : (errors.push(`TikTok: ${tiktokResult.reason}`), [])
    const googleSpend = googleResult.status === "fulfilled" ? googleResult.value : (errors.push(`Google Ads: ${googleResult.reason}`), [])
    const sgOk = cogsResult.status === "fulfilled"
    const cogs = sgOk ? cogsResult.value : (errors.push(`COGS: ${cogsResult.reason}`), [])
    // ShipGoods unreadable: keep the saved COGS as they are. A Google store day can hold old ShipGoods bills too, so
    // saving the USAdrop part alone made that day too low until the next run (same rule as the costs-only run)
    // same code as the costs-only run (lib/pnl-refresh.ts); a USAdrop store that couldn't be read keeps its saved days
    const udFailed = sgOk ? await addUsadropCogs(cogs, from, today, errors) : new Set<string>()

    const spend = [...metaSpend, ...tiktokSpend, ...googleSpend]

    if (revenueStores?.length) {
      // Shopify dates follow each store's timezone; clear the window first so a day that now has
      // no orders doesn't keep an old value from the previous source
      const { error: delErr } = await db.from("daily_revenue").delete().in("store", revenueStores).gte("date", from).lte("date", today)
      if (delErr) errors.push(`Revenue clear: ${delErr.message}`)
    }
    if (revenue.length > 0) {
      const { error: revErr } = await db.from("daily_revenue").upsert(revenue, { onConflict: "date,store" })
      if (revErr) errors.push(`Revenue save: ${revErr.message}`)
    }
    if (spend.length > 0) {
      await db.from("daily_spend").upsert(spend, { onConflict: "date,channel,account" })
    }
    if (sgOk) await saveDailyCogs(cogs, true, from, today, errors, udFailed)

    // Shopify refunds: replace the window's shopify-sourced rows (the refunds
    // table has no unique key, so delete + insert keeps the refresh idempotent).
    // Manual refunds are left alone. Under the refunds lock: live sync and the refund check write the same days, and
    // two delete + inserts at once doubled every refund in the overlap (audit, 20 Dec 2026).
    let refundRows = 0
    if (shopifyRefunds) {
      const locked = await withRefundsLock(async () => {
        let del = db.from("refunds").delete().eq("source", "shopify").gte("date", from).lte("date", today)
        if (revenueStores) del = del.in("store", revenueStores)
        const { error: delErr } = await del
        if (delErr) {
          errors.push(`Refunds delete: ${delErr.message}`)
        } else if (shopifyRefunds.length > 0) {
          const { error: insErr } = await db.from("refunds").insert(
            shopifyRefunds.map((r) => ({
              date: r.date,
              store: r.store,
              order_id: r.order_id,
              amount: r.amount,
              reason: `Shopify refund ${r.refund_id.split("/").pop()}`,
              source: "shopify",
              status: r.pending ? "pending" : "refunded",
            })),
          )
          if (insErr) errors.push(`Refunds insert: ${insErr.message}`)
          else refundRows = shopifyRefunds.length
        }
      })
      if (!locked.ok) errors.push(`Refunds: ${locked.error}`)
    }

    // Owner, 12 Dec 2026: never estimate COGS. The launch-sheet day estimate is gone; a day without a real supplier
    // cost has no daily_cogs row (and the cleanup above removes old estimate rows in this window).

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

    if (logId) {
      await db.from("refresh_log").update({
        completed_at: new Date().toISOString(),
        status: errors.length > 0 ? "partial" : "success",
        revenue_rows: revenue.length,
        spend_rows: spend.length,
        cogs_rows: cogs.length,
        error: errors.length > 0 ? errors.join("; ") : null,
      }).eq("id", logId)
    }

    return NextResponse.json({
      ok: errors.length === 0,
      revenue: revenue.length,
      spend: spend.length,
      cogs: cogs.length,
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
