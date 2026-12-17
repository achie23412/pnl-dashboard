import { NextRequest, NextResponse } from "next/server"
import { resumeStalledScan } from "@/lib/scan-watchdog"
import { getServiceClient } from "@/lib/supabase"
import { fetchShopifyRevenueAndRefunds, fetchMetaSpend, fetchTikTokSpend, fetchGoogleAdsSpend } from "@/lib/windsor"
import { metaDirectConfigured, fetchMetaSpendDirect } from "@/lib/meta-direct"
import { fetchShopifyDirect } from "@/lib/shopify-direct"
import { fetchShopifySessions, hasAnySessionsCredentials } from "@/lib/shopify-sessions"
import { fetchQuotedDailyCogs } from "@/lib/quoted-cogs"
import { usadropDailyCogs } from "@/lib/usadrop-cogs"
import { SHIPGOODS_SHOP_MAP } from "@/lib/constants"
import { cronLogged } from "@/lib/cron-health"

export const maxDuration = 60

async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const db = getServiceClient()
  // Hourly: read ShipGoods for Supplier Costs in its own run and save it, so that page opens from the saved copy at once
  await fetch(`${req.nextUrl.origin}/api/supplier-data?fresh=1`, { headers: { authorization: req.headers.get("authorization") || "" }, cache: "no-store", signal: AbortSignal.timeout(3000) }).catch(() => null)
  // Hourly: carry on a full competitor scan whose round was cut off (it doesn't wait for this refresh)
  await resumeStalledScan(db, req.nextUrl.origin).catch(() => null)
  const { data: logRow } = await db.from("refresh_log").insert({ status: "running" }).select("id").single()
  const logId = logRow?.id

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
      fetchGoogleAdsSpend(from, today),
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
    const cogs = cogsResult.status === "fulfilled" ? cogsResult.value : (errors.push(`COGS: ${cogsResult.reason}`), [])
    // USAdrop (from each store's switch order, Store Settings): costs of the USAdrop orders placed that day.
    // ShipGoods bills are already cut by ORDER NUMBER in fetchQuotedDailyCogs (owner, 12 Dec 2026: ShipGoods up to
    // W&F #1132, C&C #1063, S&A #1036), so a bill for an older ShipGoods order still counts on the day it was billed.
    try {
      const ud = await usadropDailyCogs(from, today)
      for (const e of ud.errors) errors.push(`USAdrop COGS ${e}`)
      for (const r of ud.rows) {
        const hit = cogs.find((c) => c.date === r.date && c.store === r.store)
        if (hit) hit.cogs = Math.round((hit.cogs + r.cogs) * 100) / 100
        else cogs.push(r)
      }
    } catch (e: unknown) {
      errors.push(`USAdrop COGS: ${e instanceof Error ? e.message : String(e)}`)
    }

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
    if (cogs.length > 0) {
      await db.from("daily_cogs").upsert(cogs, { onConflict: "date,store" })
    }
    // ShipGoods stores: a saved COGS day in this window that ShipGoods no longer bills (e.g. an old
    // USAdrop quote row, written while USAdrop was switched on too early) is removed, so the pages
    // estimate that day per order again. Only when the ShipGoods read worked.
    if (cogsResult.status === "fulfilled") {
      const sgStores = Object.values(SHIPGOODS_SHOP_MAP)
      const fresh = new Set(cogs.map((c) => `${c.date}|${c.store}`))
      const { data: saved, error: savedErr } = await db.from("daily_cogs").select("date,store").in("store", sgStores).gte("date", from).lte("date", today)
      if (savedErr) errors.push(`COGS cleanup: ${savedErr.message}`)
      for (const r of saved || []) {
        const d = String(r.date).slice(0, 10)
        if (fresh.has(`${d}|${r.store}`)) continue
        const { error: delErr } = await db.from("daily_cogs").delete().eq("date", d).eq("store", r.store)
        if (delErr) errors.push(`COGS cleanup ${r.store} ${d}: ${delErr.message}`)
      }
    }

    // Shopify refunds: replace the window's shopify-sourced rows (the refunds
    // table has no unique key, so delete + insert keeps the refresh idempotent).
    // Manual refunds are left alone.
    let refundRows = 0
    if (shopifyRefunds) {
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
