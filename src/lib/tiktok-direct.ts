// TikTok ad spend straight from the TikTok Business (Marketing) API, without Windsor. Server only.
//
// READ ONLY: only reporting and account-info GET calls. Nothing here creates, changes or pauses ads.
//
// Setup:
//   1. A developer app on business-api.tiktok.com with the "Reporting" and "Ad Account Management"
//      read permissions, redirect URL https://<dashboard>/api/tiktok/callback
//   2. Vercel: TIKTOK_APP_ID and TIKTOK_APP_SECRET (from that app), redeploy
//   3. Store Settings → "Connect TikTok Ads" (Owner). The long-term access token is stored
//      server-side in app_secrets; it doesn't expire unless access is removed in TikTok.
// The TikTok advertiser names must match the TikTok names in WINDSOR_ACCOUNT_MAP
// (e.g. "Lumé_udxtx5"), so rows in daily_spend stay the same as with Windsor.
// Without the setup, or when the API fails, Windsor is used.
import { WINDSOR_ACCOUNT_MAP, STORE_TIMEZONE } from "./constants"
import { zonedToUtc, dayIn, shiftDay } from "./windsor"
import { getServiceClient } from "./supabase"

const API = "https://business-api.tiktok.com/open_api/v1.3"
export const TIKTOK_TOKEN_KEY = "tiktok_access_token"
type SpendOut = { date: string; channel: string; account: string; store: string; spend: number }
export type TikTokPerfRow = { date: string; account_name: string; spend: number; clicks: number; impressions: number }

const env = (k: string) => (process.env[k] || "").trim()
export const tiktokAppConfigured = () => !!env("TIKTOK_APP_ID") && !!env("TIKTOK_APP_SECRET")

let cachedToken: { value: string | null; at: number } | null = null
async function accessToken(): Promise<string | null> {
  if (cachedToken && Date.now() - cachedToken.at < 5 * 60_000) return cachedToken.value
  const { data } = await getServiceClient().from("app_secrets").select("value").eq("key", TIKTOK_TOKEN_KEY).maybeSingle()
  cachedToken = { value: (data?.value as string) || null, at: Date.now() }
  return cachedToken.value
}
export const forgetTikTokToken = () => { cachedToken = null; cachedAccounts = null }

export async function tiktokDirectConfigured(): Promise<boolean> {
  return tiktokAppConfigured() && !!(await accessToken().catch(() => null))
}

async function get(path: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const token = await accessToken()
  if (!token) throw new Error("TikTok not connected")
  const url = new URL(`${API}${path}`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v))
  const res = await fetch(url, { headers: { "Access-Token": token }, cache: "no-store", signal: AbortSignal.timeout(20000) })
  const json = await res.json().catch(() => null)
  // Never include the URL or token in an error
  if (!res.ok || !json || json.code !== 0) throw new Error(`TikTok API ${res.status}: ${json?.message || "no response"}`)
  return (json.data || {}) as Record<string, unknown>
}

type Account = { id: string; name: string; tz: string }
let cachedAccounts: { list: Account[]; at: number } | null = null
// The ad accounts this token can read, kept to the ones the dashboard knows (WINDSOR_ACCOUNT_MAP)
export async function tiktokAccounts(): Promise<Account[]> {
  if (cachedAccounts && Date.now() - cachedAccounts.at < 60 * 60_000) return cachedAccounts.list
  const adv = await get("/oauth2/advertiser/get/", { app_id: env("TIKTOK_APP_ID"), secret: env("TIKTOK_APP_SECRET") })
  const ids = ((adv.list as { advertiser_id: string }[]) || []).map((a) => String(a.advertiser_id))
  const list: Account[] = []
  if (ids.length) {
    const info = await get("/advertiser/info/", { advertiser_ids: ids, fields: ["advertiser_id", "name", "timezone", "display_timezone"] })
    for (const a of (info.list as Record<string, string>[]) || []) {
      const name = String(a.name || "")
      if (WINDSOR_ACCOUNT_MAP[name]?.channel !== "TikTok") continue
      list.push({ id: String(a.advertiser_id), name, tz: a.display_timezone || a.timezone || "Europe/Amsterdam" })
    }
  }
  cachedAccounts = { list, at: Date.now() }
  return list
}

type ReportRow = { dimensions?: Record<string, string>; metrics?: Record<string, string> }
async function report(advertiserId: string, dims: string[], metrics: string[], start: string, end: string): Promise<ReportRow[]> {
  const out: ReportRow[] = []
  for (let page = 1; page <= 20; page++) {
    const d = await get("/report/integrated/get/", {
      advertiser_id: advertiserId,
      report_type: "BASIC",
      data_level: "AUCTION_ADVERTISER",
      dimensions: dims,
      metrics,
      start_date: start,
      end_date: end,
      page,
      page_size: 1000,
    })
    out.push(...((d.list as ReportRow[]) || []))
    const info = d.page_info as { total_page?: number } | undefined
    if (!info?.total_page || page >= info.total_page) break
  }
  return out
}

// Ad spend per STORE day, booked hour by hour like Windsor's fetchTikTokSpend. TikTok only gives
// hourly data one day at a time, so this reads the last few days only (enough for the hourly
// refresh); older days already in daily_spend are left as they are.
export async function fetchTikTokSpendDirect(dateFrom: string, dateTo: string): Promise<SpendOut[]> {
  const start = dateFrom > shiftDay(dateTo, -3) ? dateFrom : shiftDay(dateTo, -3)
  const sums = new Map<string, SpendOut>()
  for (const acc of await tiktokAccounts()) {
    const store = WINDSOR_ACCOUNT_MAP[acc.name].store
    const storeTz = STORE_TIMEZONE[store] || acc.tz
    const todayAd = dayIn(acc.tz, Date.now())
    for (let d = shiftDay(start, -1); d <= shiftDay(dateTo, 1) && d <= todayAd; d = shiftDay(d, 1)) {
      const rows = await report(acc.id, ["stat_time_hour"], ["spend"], d, d)
      for (const r of rows) {
        const spend = Number(r.metrics?.spend) || 0
        if (!spend) continue
        const t = String(r.dimensions?.stat_time_hour || "") // "YYYY-MM-DD HH:00:00", ad account's timezone
        const day = dayIn(storeTz, zonedToUtc(t.slice(0, 10), parseInt(t.slice(11, 13), 10) || 0, acc.tz))
        if (day < start || day > dateTo) continue
        const k = `${day}|${acc.name}`
        const cur = sums.get(k) || { date: day, channel: "TikTok", account: acc.name, store, spend: 0 }
        cur.spend += spend
        sums.set(k, cur)
      }
    }
  }
  return Array.from(sums.values()).map((x) => ({ ...x, spend: Math.round(x.spend * 100) / 100 }))
}

// Spend, clicks and impressions per STORE day (Daily Report's ad table), in Windsor's row shape.
// TikTok gives hourly data one day per call, so ranges up to 14 days are booked hour by hour on the
// store's own day (same as daily_spend); longer ranges use the ad account's days.
export async function fetchTikTokPerformanceDirect(dateFrom: string, dateTo: string): Promise<TikTokPerfRow[]> {
  const out: TikTokPerfRow[] = []
  const short = Date.parse(dateTo) - Date.parse(dateFrom) <= 13 * 86400000
  for (const acc of await tiktokAccounts()) {
    if (short) {
      const store = WINDSOR_ACCOUNT_MAP[acc.name].store
      const storeTz = STORE_TIMEZONE[store] || acc.tz
      const todayAd = dayIn(acc.tz, Date.now())
      const byDay = new Map<string, TikTokPerfRow>()
      for (let d = shiftDay(dateFrom, -1); d <= shiftDay(dateTo, 1) && d <= todayAd; d = shiftDay(d, 1)) {
        for (const r of await report(acc.id, ["stat_time_hour"], ["spend", "clicks", "impressions"], d, d)) {
          const t = String(r.dimensions?.stat_time_hour || "") // "YYYY-MM-DD HH:00:00", ad account's timezone
          const day = dayIn(storeTz, zonedToUtc(t.slice(0, 10), parseInt(t.slice(11, 13), 10) || 0, acc.tz))
          if (day < dateFrom || day > dateTo) continue
          const cur = byDay.get(day) || { date: day, account_name: acc.name, spend: 0, clicks: 0, impressions: 0 }
          cur.spend += Number(r.metrics?.spend) || 0
          cur.clicks += Number(r.metrics?.clicks) || 0
          cur.impressions += Number(r.metrics?.impressions) || 0
          byDay.set(day, cur)
        }
      }
      out.push(...Array.from(byDay.values()))
      continue
    }
    // the daily report takes at most 30 days per call
    for (let s = dateFrom; s <= dateTo; s = shiftDay(s, 30)) {
      const e = shiftDay(s, 29) < dateTo ? shiftDay(s, 29) : dateTo
      for (const r of await report(acc.id, ["stat_time_day"], ["spend", "clicks", "impressions"], s, e)) {
        out.push({
          date: String(r.dimensions?.stat_time_day || "").slice(0, 10),
          account_name: acc.name,
          spend: Number(r.metrics?.spend) || 0,
          clicks: Number(r.metrics?.clicks) || 0,
          impressions: Number(r.metrics?.impressions) || 0,
        })
      }
    }
  }
  return out
}
