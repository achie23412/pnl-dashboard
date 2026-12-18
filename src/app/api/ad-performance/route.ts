import { NextResponse } from "next/server"
import { unstable_cache } from "next/cache"
import { fetchWindsor } from "@/lib/windsor"
import { metaDirectConfigured, fetchMetaPerformanceDirect } from "@/lib/meta-direct"
import { googleAdsDirectConfigured, fetchGooglePerformanceDirect, fetchGoogleProductRowsDirect } from "@/lib/google-ads-direct"
import { tiktokDirectConfigured, fetchTikTokPerformanceDirect } from "@/lib/tiktok-direct"
import { WINDSOR_ACCOUNT_MAP, STORE_TIMEZONE } from "@/lib/constants"
import { getServiceClient } from "@/lib/supabase"
import { summarizeChanges, shiftDay, BEFORE_DAYS, type StoreChanges, type ChangeRow, type ProductDayRow } from "@/lib/change-effects"

interface AdPerfRow {
  store: string
  channel: string
  spend: number
  clicks: number
  impressions: number
  ctr: number
  cpc: number
}

// Google's rows once an hour (18 Dec 2026: Google's daily limit on reads); Meta and TikTok with every refresh as before
// (review, 18 Dec 2026: the hourly key had frozen their numbers for up to an hour too)
const googlePerf = (from: string, to: string) =>
  unstable_cache(
    async () =>
      (await googleAdsDirectConfigured().catch(() => false))
        ? fetchGooglePerformanceDirect(from, to).then((rows) => rows as unknown as Awaited<ReturnType<typeof fetchWindsor>>).catch(() => fetchWindsor("google_ads", ["date", "account_name", "spend", "clicks", "impressions"], from, to).catch(() => []))
        : fetchWindsor("google_ads", ["date", "account_name", "spend", "clicks", "impressions"], from, to).catch(() => []),
    [`ad-perf-google-v1-${from}-${to}-${Math.floor(Date.now() / 3_600_000)}`],
    { revalidate: 3600 },
  )()

async function buildAdPerformance(from: string, to: string = from): Promise<AdPerfRow[]> {
  const [google, meta, tiktok] = await Promise.all([
    googlePerf(from, to),
    // Meta from the Marketing API when configured (Windsor if that fails)
    (metaDirectConfigured()
      ? fetchMetaPerformanceDirect(from, to).then((rows) => rows as unknown as Awaited<ReturnType<typeof fetchWindsor>>).catch(() => fetchWindsor("facebook", ["date", "account_name", "spend", "clicks", "impressions"], from, to))
      : fetchWindsor("facebook", ["date", "account_name", "spend", "clicks", "impressions"], from, to)
    ).catch(() => []),
    (await tiktokDirectConfigured().catch(() => false))
      ? fetchTikTokPerformanceDirect(from, to).then((rows) => rows as unknown as Awaited<ReturnType<typeof fetchWindsor>>).catch(() => fetchWindsor("tiktok", ["date", "account_name", "spend", "clicks", "impressions"], from, to).catch(() => []))
      : fetchWindsor("tiktok", ["date", "account_name", "spend", "clicks", "impressions"], from, to).catch(() => []),
  ])

  const byKey = new Map<string, { spend: number; clicks: number; impressions: number; store: string; channel: string }>()

  // Windsor's /all endpoint can return every connector's accounts on each call, so keep
  // only the accounts of the channel that call was for (else each store is counted 3×).
  const tagged = [
    ...google.map((r) => ({ r, channel: "Google" })),
    ...meta.map((r) => ({ r, channel: "Meta" })),
    ...tiktok.map((r) => ({ r, channel: "TikTok" })),
  ]
  const seen = new Set<string>()
  for (const { r, channel } of tagged) {
    const mapping = WINDSOR_ACCOUNT_MAP[r.account_name]
    if (!mapping || mapping.channel !== channel) continue
    const rowKey = `${r.date}|${r.account_name}|${r.spend}|${r.clicks}|${r.impressions}`
    if (seen.has(rowKey)) continue
    seen.add(rowKey)
    const key = `${mapping.store}|${mapping.channel}`
    const e = byKey.get(key) || { store: mapping.store, channel: mapping.channel, spend: 0, clicks: 0, impressions: 0 }
    e.spend += Number(r.spend) || 0
    e.clicks += Number(r.clicks) || 0
    e.impressions += Number(r.impressions) || 0
    byKey.set(key, e)
  }

  return Array.from(byKey.values()).map((r) => ({
    ...r,
    ctr: r.impressions > 0 ? (r.clicks / r.impressions) * 100 : 0,
    cpc: r.clicks > 0 ? r.spend / r.clicks : 0,
  }))
}

// Daily Report "Why each store did this": where each store's Google Shopping spend went on these days, per product
// (variants added up), with Google's own conversion count. Google Ads API only; nothing when it isn't connected.
interface ProductSpend { store: string; adTz: string | null; spend: number; count: number; zeroSpend: number; zeroCount: number; top: { pid: string; title: string; spend: number; clicks: number; conversions: number }[] }
// Google spend per product on these days, plus our own product changes in these days and the baseDays before, with
// how the changed products did (Google rows from BEFORE_DAYS before the earliest change; change-effects.ts)
async function buildProductView(from: string, to: string, baseDays: number, withGoogle = true): Promise<{ products: ProductSpend[]; changes: StoreChanges[] }> {
  const wideFrom = shiftDay(from, -(baseDays + BEFORE_DAYS))
  const [allRows, changes] = await Promise.all([
    (async () => (withGoogle && (await googleAdsDirectConfigured().catch(() => false)) ? fetchGoogleProductRowsDirect(wideFrom, to) : []))(),
    readChanges(shiftDay(wideFrom, -1)),
  ])
  const dayRows: ProductDayRow[] = []
  for (const r of allRows) {
    const store = WINDSOR_ACCOUNT_MAP[String(r.account_name)]?.store
    const pid = String(r.product_item_id || "").match(/^shopify_[a-z]+_(\d+)_/i)?.[1]
    if (store && pid) dayRows.push({ date: String(r.date), store, pid, spend: Number(r.spend) || 0, clicks: Number(r.clicks) || 0, conversions: Number(r.conversions) || 0 })
  }
  return {
    products: productSpend(allRows.filter((r) => String(r.date) >= from && String(r.date) <= to)),
    changes: summarizeChanges({ from, to, baseDays, changes, rows: dayRows, tz: STORE_TIMEZONE }),
  }
}

// Applied product changes (Product Actions changes log, Google stores) since this day
async function readChanges(since: string): Promise<ChangeRow[]> {
  const db = getServiceClient()
  const out: ChangeRow[] = []
  for (let at = 0; at < 20000; at += 1000) {
    const { data, error } = await db.from("feed_changes").select("applied_at, created_at, store, product_id, kind, old_value, new_value, reason, title")
      .eq("status", "applied").gte("created_at", `${since}T00:00:00Z`).order("created_at", { ascending: true }).range(at, at + 999)
    if (error) throw new Error(`Changes log: ${error.message}`)
    for (const r of data || []) out.push({ at: r.applied_at || r.created_at, store: r.store, product_id: r.product_id, kind: r.kind, old_value: r.old_value, new_value: r.new_value, reason: r.reason, title: r.title })
    if (!data || data.length < 1000) break
  }
  return out
}

function productSpend(rows: Record<string, unknown>[]): ProductSpend[] {
  const byProduct = new Map<string, { store: string; pid: string; title: string; spend: number; clicks: number; conversions: number }>()
  const adTz = new Map<string, string>() // Google's days are the ad account's; named when that isn't the store's time zone
  for (const r of rows) {
    const store = WINDSOR_ACCOUNT_MAP[String(r.account_name)]?.store
    if (!store) continue
    if (r.ad_tz) adTz.set(store, String(r.ad_tz))
    const raw = String(r.product_item_id || "")
    const pid = raw.match(/^shopify_[a-z]+_(\d+)_/i)?.[1] || raw
    const key = `${store}|${pid}`
    const e = byProduct.get(key) || { store, pid, title: String(r.product_title || raw).split(" – ")[0].slice(0, 60), spend: 0, clicks: 0, conversions: 0 }
    e.spend += Number(r.spend) || 0
    e.clicks += Number(r.clicks) || 0
    e.conversions += Number(r.conversions) || 0
    byProduct.set(key, e)
  }
  const byStore = new Map<string, ProductSpend>()
  for (const p of Array.from(byProduct.values())) {
    if (p.spend <= 0) continue
    const s = byStore.get(p.store) || { store: p.store, adTz: adTz.get(p.store) || null, spend: 0, count: 0, zeroSpend: 0, zeroCount: 0, top: [] }
    s.spend += p.spend
    s.count++
    if (p.conversions <= 0) { s.zeroSpend += p.spend; s.zeroCount++ }
    s.top.push({ pid: p.pid, title: p.title, spend: Math.round(p.spend * 100) / 100, clicks: p.clicks, conversions: Math.round(p.conversions * 100) / 100 })
    byStore.set(p.store, s)
  }
  return Array.from(byStore.values()).map((s) => ({ ...s, top: s.top.sort((a, b) => b.spend - a.spend).slice(0, 3) }))
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const date = searchParams.get("date") || new Date().toISOString().slice(0, 10)
  // ?from=&to= for a range (Daily Report with several days); ?date= for one day
  const from = searchParams.get("from") || date
  const to = searchParams.get("to") || from

  try {
    // Built once per hourly refresh: the page passes the time of the latest refresh (?r=), so the
    // ad table changes together with the rest of the Daily Report and shows that refresh's time.
    // Once an hour, not on every refresh (owner, 18 Dec 2026: fewer Google Ads reads so the daily limit lasts all day)
    const refreshKey = String(Math.floor(Date.now() / 3_600_000))
    if (searchParams.get("view") === "products") {
      const baseDays = Math.min(62, Math.max(7, Number(searchParams.get("base")) || 7))
      try {
        const view = await unstable_cache(() => buildProductView(from, to, baseDays), [`ad-products-v6-${from}-${to}-${baseDays}-${refreshKey}`], { revalidate: 3600 })()
        return NextResponse.json({ from, to, ...view })
      } catch (e) {
        // Google refused the per-product numbers (e.g. its daily limit, 18 Dec 2026): our own changes still show (owner:
        // "products should take into account the product actions we did"), just without Google's clicks per product.
        // Not cached, so Google's numbers come back with the next load once it answers again.
        const view = await buildProductView(from, to, baseDays, false)
        return NextResponse.json({ from, to, ...view, google_error: e instanceof Error ? e.message : String(e) })
      }
    }
    // The ad table follows the page's refreshes again (?r=, its Google rows stay hourly through googlePerf)
    const cached = unstable_cache(() => buildAdPerformance(from, to), [`ad-perf-v5-${from}-${to}-${searchParams.get("r") || refreshKey}`], { revalidate: 3600 })
    const rows = await cached()
    return NextResponse.json({ date, rows })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
