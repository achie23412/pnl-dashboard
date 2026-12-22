import { NextResponse } from "next/server"
import { unstable_cache } from "next/cache"
import { fetchWindsor } from "@/lib/windsor"
import { metaDirectConfigured, fetchMetaPerformanceDirect, isNotEur } from "@/lib/meta-direct"
import { googleAdsDirectConfigured, fetchGooglePerformanceDirect, fetchGoogleProductRowsDirect, googleFailText, type GoogleAccountFail } from "@/lib/google-ads-direct"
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

type Rows = Awaited<ReturnType<typeof fetchWindsor>>
interface ChannelRead { rows: Rows; errors: string[] } // errors = what couldn't be read, in words for the page
const windsor = (source: string, from: string, to: string) => fetchWindsor(source, ["date", "account_name", "spend", "clicks", "impressions"], from, to)

// Google Ads API, Windsor when that fails. An account Google refuses is filled from Windsor; not there either (or the
// account isn't in euros) = named in errors, and the other stores' rows are kept.
async function readGoogle(from: string, to: string): Promise<ChannelRead> {
  if (!(await googleAdsDirectConfigured().catch(() => false))) return { rows: await windsor("google_ads", from, to), errors: [] }
  const failed: GoogleAccountFail[] = []
  let rows: Rows
  try { rows = (await fetchGooglePerformanceDirect(from, to, failed)) as unknown as Rows }
  catch { return { rows: await windsor("google_ads", from, to), errors: [] } }
  const ask = failed.filter((f) => !f.notEur).map((f) => f.account)
  const fill = ask.length ? (await windsor("google_ads", from, to).catch(() => [] as Rows)).filter((r) => ask.includes(r.account_name)) : []
  return { rows: [...rows, ...fill], errors: failed.filter((f) => !fill.some((r) => r.account_name === f.account)).map((f) => `Google (${f.store})`) }
}
// Meta from the Marketing API when configured (Windsor if that fails, but not for an account that isn't in euros: Windsor
// gives the same amounts; audit, 22 Dec 2026)
const readMeta = async (from: string, to: string): Promise<ChannelRead> => ({
  rows: metaDirectConfigured() ? await fetchMetaPerformanceDirect(from, to).then((r) => r as unknown as Rows).catch((e) => { if (isNotEur(e)) throw e; return windsor("facebook", from, to) }) : await windsor("facebook", from, to),
  errors: [],
})
const readTikTok = async (from: string, to: string): Promise<ChannelRead> => ({
  rows: (await tiktokDirectConfigured().catch(() => false)) ? await fetchTikTokPerformanceDirect(from, to).then((r) => r as unknown as Rows).catch(() => windsor("tiktok", from, to)) : await windsor("tiktok", from, to),
  errors: [],
})

// A good read is kept for an hour (with the names of the stores Google refused, if any). A channel that couldn't be read
// at all is an error, not "no ads" (audit, 22 Dec 2026: the empty list was kept for up to an hour and nothing said so).
// The error is never stored; it is remembered here for 5 minutes, so open tabs don't use up Google's daily reads. Not a
// second unstable_cache around the first: inside another one Next never reads the saved answer, so it asked every time.
const failedAt = new Map<string, number>()
const FAIL_MS = 5 * 60_000
async function readChannel(channel: string, key: string, read: () => Promise<ChannelRead>): Promise<ChannelRead> {
  const k = `${channel}-${key}`, now = Date.now()
  for (const [old, at] of Array.from(failedAt)) if (now - at >= FAIL_MS) failedAt.delete(old)
  if (failedAt.has(k)) return { rows: [], errors: [channel] }
  try { return await unstable_cache(read, [`ad-perf-read-v1-${k}`], { revalidate: 3600 })() }
  catch (e) {
    console.error(`Ad results ${channel}:`, e instanceof Error ? e.message : String(e))
    failedAt.set(k, Date.now())
    return { rows: [], errors: [channel] }
  }
}

// Google's rows once an hour (18 Dec 2026: Google's daily limit on reads); Meta and TikTok with every refresh as before
// (review, 18 Dec 2026: the hourly key had frozen their numbers for up to an hour too)
async function buildAdPerformance(from: string, to: string, refresh: string): Promise<{ rows: AdPerfRow[]; errors: string[] }> {
  const [google, meta, tiktok] = await Promise.all([
    readChannel("Google", `${from}-${to}-${Math.floor(Date.now() / 3_600_000)}`, () => readGoogle(from, to)),
    readChannel("Meta", `${from}-${to}-${refresh}`, () => readMeta(from, to)),
    readChannel("TikTok", `${from}-${to}-${refresh}`, () => readTikTok(from, to)),
  ])

  const byKey = new Map<string, { spend: number; clicks: number; impressions: number; store: string; channel: string }>()

  // Windsor's /all endpoint can return every connector's accounts on each call, so keep
  // only the accounts of the channel that call was for (else each store is counted 3×).
  const tagged = [
    ...google.rows.map((r) => ({ r, channel: "Google" })),
    ...meta.rows.map((r) => ({ r, channel: "Meta" })),
    ...tiktok.rows.map((r) => ({ r, channel: "TikTok" })),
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

  const rows = Array.from(byKey.values()).map((r) => ({
    ...r,
    ctr: r.impressions > 0 ? (r.clicks / r.impressions) * 100 : 0,
    cpc: r.clicks > 0 ? r.spend / r.clicks : 0,
  }))
  return { rows, errors: [...google.errors, ...meta.errors, ...tiktok.errors] }
}

// Daily Report "Why each store did this": where each store's Google Shopping spend went on these days, per product
// (variants added up), with Google's own conversion count. Google Ads API only; nothing when it isn't connected.
interface ProductSpend { store: string; adTz: string | null; spend: number; count: number; zeroSpend: number; zeroCount: number; top: { pid: string; title: string; spend: number; clicks: number; conversions: number }[] }
// Google spend per product on these days, plus our own product changes in these days and the baseDays before, with
// how the changed products did (Google rows from BEFORE_DAYS before the earliest change; change-effects.ts)
async function buildProductView(from: string, to: string, baseDays: number, withGoogle = true): Promise<{ products: ProductSpend[]; changes: StoreChanges[]; google_error?: string }> {
  const wideFrom = shiftDay(from, -(baseDays + BEFORE_DAYS))
  const failed: GoogleAccountFail[] = [] // accounts Google refused: named in google_error, the other stores still show
  const [allRows, changes] = await Promise.all([
    (async () => (withGoogle && (await googleAdsDirectConfigured().catch(() => false)) ? fetchGoogleProductRowsDirect(wideFrom, to, failed) : []))(),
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
    ...(failed.length ? { google_error: failed.map(googleFailText).join("; ") } : {}),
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
        const view = await unstable_cache(() => buildProductView(from, to, baseDays), [`ad-products-v7-${from}-${to}-${baseDays}-${refreshKey}`], { revalidate: 3600 })()
        return NextResponse.json({ from, to, ...view })
      } catch (e) {
        // Google refused the per-product numbers (e.g. its daily limit, 18 Dec 2026): our own changes still show (owner:
        // "products should take into account the product actions we did"), just without Google's clicks per product.
        // Not cached, so Google's numbers come back with the next load once it answers again.
        const view = await buildProductView(from, to, baseDays, false)
        return NextResponse.json({ from, to, ...view, google_error: e instanceof Error ? e.message : String(e) })
      }
    }
    // The ad table follows the page's refreshes again (?r=, its Google rows stay hourly)
    // errors = the channels (or one Google store) that couldn't be read: the rows are not everything then
    return NextResponse.json({ date, ...(await buildAdPerformance(from, to, searchParams.get("r") || refreshKey)) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
