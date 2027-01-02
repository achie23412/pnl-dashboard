import { NextRequest, NextResponse } from "next/server"
import { createSession, SESSION_COOKIE } from "@/lib/session"
import { daysAgo } from "@/lib/product-complaints"
import { LIFE_FROM } from "@/lib/product-alerts"
import { syncShipgoods } from "@/lib/shipgoods-store"
import { syncProductCatalog } from "@/lib/shipgoods"
import { checkRefunds } from "@/lib/refund-control"
import { refreshRecentRefunds } from "@/lib/refund-pnl"
import { linkAndMergeRefunds } from "@/lib/refund-link"
import { checkUsedCredits } from "@/lib/store-credit"
import { cronLogged } from "@/lib/cron-health"
import { checkClaudeKey } from "@/lib/claude-key"
import { syncStoreOrders } from "@/lib/store-sales-server"
import { findNextLink } from "@/lib/links-1688"

// The first step and then the pages (up to 40 s each, side by side) don't fit in 60 seconds when ShipGoods or Shopify is slow
// (audit, 22 Dec 2026)
export const maxDuration = 300
export const dynamic = "force-dynamic"

// Runs after each data refresh: saves the last 7 days of ShipGoods costs, then builds the product catalogs the pages ask for (30 days: Product
// Rules/Performance/Alerts, Price Suggestions, Season Board; 90 days: Quality Checks) so the first
// visitor of the day doesn't wait ~30 s for ShipGoods. The catalog keeps them for 15 minutes and
// refreshes them in the background after that.
const amsDay = (n: number) => new Date(Date.now() - n * 86400000).toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" })

async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  // First save the last 7 days of ShipGoods costs (~2 pages), so the catalogs below read them
  // from the database instead of the slow ShipGoods API
  // Refunds done in Shopify leave every list and to-do within the hour (owner, 17 Dec 2026: W&F #1125 was refunded but
  // the home page still said "Refund 1 threat case"; the full check only ran once a day at 07:00)
  // Plus what opening Refunds did (owner, 17 Dec 2026: the page waited ~8 s for it): yesterday's and today's Shopify
  // refunds into the P&L and refunds linked to their orders, so the page can skip its own check when this ran
  const capped = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<{ error: string }>((r) => setTimeout(() => r({ error: `still running after ${ms / 1000} s` }), ms))])
  const [sync, catalogSync, refunds, refundsPnl, refundsLink, claudeKey, storeOrders, credits] = await Promise.all([
    syncShipgoods(daysAgo(6), daysAgo(0), 15000).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
    syncProductCatalog().catch((e) => ({ synced: 0, error: e instanceof Error ? e.message : String(e) })),
    checkRefunds(60, { olderThanMin: 30 }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
    capped(refreshRecentRefunds(), 25_000).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
    capped(linkAndMergeRefunds(25), 20_000).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
    checkClaudeKey().catch((e) => `not checked (${e instanceof Error ? e.message : String(e)})`), // the to-do when the key stops working
    capped(syncStoreOrders(Date.now() + 18_000), 24_000).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })), // one order copy per store, shared by every period below (owner, 20 Dec 2026)
    capped(checkUsedCredits(), 20_000).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })), // store credit codes used at the checkout (owner, 28 Dec 2026)
  ])
  const origin = req.nextUrl.origin
  const cookie = `${SESSION_COOKIE}=${await createSession("owner")}`
  const catalog = (from: string, to: string) => `/api/product-catalog?store=all&from=${from}&to=${to}`
  const urls = [
    "/api/product-catalog?store=all",
    catalog(daysAgo(89), daysAgo(0)),
    // Product Actions opens with nine windows at once (Alerts, Rules, Trend): 30 and 90 days above, and these
    // (owner, 17 Dec 2026: "Yes, keep them warm"; each was a ~30 s build on the first open of the day)
    catalog(daysAgo(6), daysAgo(0)), // 7 days
    catalog(daysAgo(13), daysAgo(0)), // 14 days
    catalog(daysAgo(13), daysAgo(7)), // the 7 days before the last 7
    catalog(daysAgo(7), daysAgo(1)), // 7 and 14 whole days, without today: the coach's rule "7 and 14 days red" (31 Dec 2026)
    catalog(daysAgo(14), daysAgo(1)),
    catalog(daysAgo(30), daysAgo(1)), // the product check on Insights shows these 30 next to them: an older copy had less ad spend than the 7 days (1 Jan 2027)
    catalog(daysAgo(59), daysAgo(0)), // 60 days
    catalog(LIFE_FROM, daysAgo(0)), // since live
    // Supplier order costs per day (Home's default 30 days, Daily Report's today / yesterday / 7 days), in the
    // browser's Amsterdam days (owner, 17 Dec 2026: the first open of a range took ~13 s)
    ...[[29, 0], [0, 0], [1, 1], [6, 0]].map(([f, t]) => `/api/order-cogs?from=${amsDay(f)}&to=${amsDay(t)}&by=day`),
    // Google Ads Scaling: saves every campaign's daily budget in google_budget_history (every 3 hours since 18 Dec 2026),
    // so the budget history outlives Google's 30-day change history
    "/api/google-scaling?fresh=1",
    // Find Competitors per Google market (cached 1 h): keeps the daily to-do's top-5 keywords complete
    ...["US", "UK", "IE", "AU"].flatMap((m) => [`/api/competitor-finder?market=${m}&view=notours&limit=1`, `/api/competitor-finder?market=${m}&view=coverage`]),
    // Product Importer ↔ Shopify status sync (live, draft, archived, deleted), then Product Ideas follows it. ?sync=1: every
    // product ever put live too (page loads check drafts and the last 7 days only)
    "/api/listing-workflow?sync=1",
    "/api/opportunities/to-importer",
  ]
  const label = (u: string) => u.replace(/^\/api\/order-cogs\?from=([\d-]+)&to=([\d-]+)&by=day$/, "/api/order-cogs $1 to $2").replace(/^\/api\/product-catalog\?store=all&from=([\d-]+)&to=([\d-]+)$/, "/api/product-catalog $1 to $2")
  const warm = async (u: string) => {
    const t = Date.now()
    try {
      const r = await fetch(origin + u, { headers: { cookie }, cache: "no-store", signal: AbortSignal.timeout(40000) })
      return { url: label(u), status: r.status, seconds: Math.round((Date.now() - t) / 100) / 10 }
    } catch (e) {
      return { url: label(u), error: e instanceof Error ? e.message : String(e) }
    }
  }
  const results = await Promise.all(urls.map(warm))
  // One product an hour looked up on 1688 (at most ~165 s; the steps above take ~65 s), for the link on the price messages
  // (owner, 25 Dec 2026). Reads only; not needed most hours
  // At the same time the To-do list's page check: it saves its finished list, so the first open of the day shows one at once
  // (owner, 2 Jan 2027). Not in the list above: it reads eight pages itself, and next to the heavy reads one could come too late
  const [links1688, todos] = await Promise.all([
    findNextLink().catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
    warm("/api/todos/issues"),
  ])
  return NextResponse.json({ links1688, sync, catalogSync, refunds, refundsPnl, refundsLink, claudeKey, storeOrders, credits, warmed: [...results, todos] })
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("warm", run)
