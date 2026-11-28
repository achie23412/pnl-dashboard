// Google Ads spend straight from the Google Ads API, without Windsor (Windsor's Basic plan serves a
// cached copy that runs hours behind). Server only.
//
// READ ONLY. This file only sends reporting queries (GoogleAdsService.searchStream with a SELECT).
// It never creates, changes, pauses or removes anything in the ad accounts, and there is no
// "mutate" call anywhere in the dashboard. Do not add one here.
//
// Setup (Vercel environment variables):
//   GOOGLE_ADS_DEVELOPER_TOKEN  = developer token from the manager (MCC) account's API Center
//   GOOGLE_ADS_CLIENT_ID        = OAuth client id (Google Cloud project, "Desktop app" or "Web" client)
//   GOOGLE_ADS_CLIENT_SECRET    = OAuth client secret
//   GOOGLE_ADS_REFRESH_TOKEN    = refresh token for a Google user with access to the ad accounts
//   GOOGLE_ADS_LOGIN_CUSTOMER_ID = the manager (MCC) account id, digits only (when access goes via the MCC)
//   GOOGLE_ADS_ACCOUNTS         = "<customer id>=<account name>", comma-separated, e.g.
//                                 "1234567890=Carter & Collins,2345678901=Walsh & Farley,3456789012=Susan & Allen"
//                                 The names must be the ones in WINDSOR_ACCOUNT_MAP, so rows in daily_spend
//                                 stay the same as with Windsor and nothing is counted twice.
//   GOOGLE_ADS_API_VERSION      = optional, e.g. "v22" (otherwise the newest of a few known versions that answers)
// Without these, nothing here runs and the dashboard keeps using Windsor. If the API fails, Windsor is used.
import { WINDSOR_ACCOUNT_MAP, STORE_TIMEZONE } from "./constants"
import { zonedToUtc, dayIn, shiftDay } from "./windsor"

type Account = { id: string; name: string }
type SpendOut = { date: string; channel: string; account: string; store: string; spend: number }
export type GooglePerfRow = { date: string; account_name: string; spend: number; clicks: number; impressions: number }

const env = (k: string) => (process.env[k] || "").trim()

function googleAccounts(): Account[] {
  return env("GOOGLE_ADS_ACCOUNTS")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const [rawId, ...rest] = x.split("=")
      return { id: rawId.replace(/\D/g, ""), name: rest.join("=").trim() }
    })
    .filter((a) => a.id && a.name && WINDSOR_ACCOUNT_MAP[a.name]?.channel === "Google")
}

export function googleAdsDirectConfigured(): boolean {
  return (
    !!env("GOOGLE_ADS_DEVELOPER_TOKEN") &&
    !!env("GOOGLE_ADS_CLIENT_ID") &&
    !!env("GOOGLE_ADS_CLIENT_SECRET") &&
    !!env("GOOGLE_ADS_REFRESH_TOKEN") &&
    googleAccounts().length > 0
  )
}

let cachedToken: { value: string; until: number } | null = null
async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.until > Date.now() + 60_000) return cachedToken.value
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: env("GOOGLE_ADS_CLIENT_ID"),
      client_secret: env("GOOGLE_ADS_CLIENT_SECRET"),
      refresh_token: env("GOOGLE_ADS_REFRESH_TOKEN"),
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  })
  const json = await res.json().catch(() => null)
  // Never put the token or secrets in an error
  if (!res.ok || !json?.access_token) throw new Error(`Google OAuth ${res.status}: ${json?.error || "no token"}`)
  cachedToken = { value: json.access_token, until: Date.now() + (Number(json.expires_in) || 3000) * 1000 }
  return cachedToken.value
}

const VERSIONS = () => [env("GOOGLE_ADS_API_VERSION"), "v23", "v22", "v21"].filter(Boolean)
let workingVersion: string | null = null

type Result = { customer?: { timeZone?: string }; segments?: { date?: string; hour?: number }; metrics?: { costMicros?: string; clicks?: string; impressions?: string } }

// One read-only GAQL query for one ad account (searchStream returns every row in one answer)
async function search(customerId: string, query: string): Promise<Result[]> {
  const token = await accessToken()
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "developer-token": env("GOOGLE_ADS_DEVELOPER_TOKEN"),
    "Content-Type": "application/json",
  }
  const login = env("GOOGLE_ADS_LOGIN_CUSTOMER_ID").replace(/\D/g, "")
  if (login) headers["login-customer-id"] = login
  let lastErr = ""
  for (const v of workingVersion ? [workingVersion] : VERSIONS()) {
    const res = await fetch(`https://googleads.googleapis.com/${v}/customers/${customerId}/googleAds:searchStream`, {
      method: "POST",
      headers,
      body: JSON.stringify({ query }),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    })
    if (res.status === 404) { lastErr = `API version ${v} not found`; continue }
    const json = await res.json().catch(() => null)
    if (!res.ok) {
      const e = Array.isArray(json) ? json[0]?.error : json?.error
      throw new Error(`Google Ads API ${res.status}: ${e?.message || "no response"}`)
    }
    workingVersion = v
    return (Array.isArray(json) ? json : [json]).flatMap((b: { results?: Result[] }) => b?.results || [])
  }
  throw new Error(`Google Ads API: ${lastErr || "no version answered"}`)
}

// Ad spend per STORE day, same shape and logic as Windsor's fetchGoogleAdsSpend: spend per hour in the
// ad account's timezone, booked on the store's own calendar day. Amounts in the ad account's currency.
export async function fetchGoogleAdsSpendDirect(dateFrom: string, dateTo: string): Promise<SpendOut[]> {
  const sums = new Map<string, SpendOut>()
  for (const acc of googleAccounts()) {
    const store = WINDSOR_ACCOUNT_MAP[acc.name].store
    const rows = await search(
      acc.id,
      `SELECT customer.time_zone, segments.date, segments.hour, metrics.cost_micros FROM customer WHERE segments.date BETWEEN '${shiftDay(dateFrom, -1)}' AND '${shiftDay(dateTo, 1)}'`,
    )
    for (const r of rows) {
      const spend = (Number(r.metrics?.costMicros) || 0) / 1e6
      if (!spend || !r.segments?.date) continue
      const adTz = r.customer?.timeZone || "Europe/Amsterdam"
      const storeTz = STORE_TIMEZONE[store] || adTz
      const day = dayIn(storeTz, zonedToUtc(r.segments.date, Number(r.segments.hour) || 0, adTz))
      if (day < dateFrom || day > dateTo) continue
      const k = `${day}|${acc.name}`
      const cur = sums.get(k) || { date: day, channel: "Google", account: acc.name, store, spend: 0 }
      cur.spend += spend
      sums.set(k, cur)
    }
  }
  return Array.from(sums.values()).map((x) => ({ ...x, spend: Math.round(x.spend * 100) / 100 }))
}

// Spend, clicks and impressions per ad-account day (Daily Report's ad table), in Windsor's row shape.
export async function fetchGooglePerformanceDirect(dateFrom: string, dateTo: string): Promise<GooglePerfRow[]> {
  const out: GooglePerfRow[] = []
  for (const acc of googleAccounts()) {
    const rows = await search(
      acc.id,
      `SELECT segments.date, metrics.cost_micros, metrics.clicks, metrics.impressions FROM customer WHERE segments.date BETWEEN '${dateFrom}' AND '${dateTo}'`,
    )
    for (const r of rows) {
      if (!r.segments?.date) continue
      out.push({
        date: r.segments.date,
        account_name: acc.name,
        spend: (Number(r.metrics?.costMicros) || 0) / 1e6,
        clicks: Number(r.metrics?.clicks) || 0,
        impressions: Number(r.metrics?.impressions) || 0,
      })
    }
  }
  return out
}
