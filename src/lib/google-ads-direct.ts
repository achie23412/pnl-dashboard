// Google Ads spend straight from the Google Ads API, without Windsor (Windsor's Basic plan serves a
// cached copy that runs hours behind). Server only.
//
// Everything here only READS: reporting queries (GoogleAdsService.searchStream with a SELECT). The one thing the dashboard
// changes in Google Ads is excluding an Item ID, on the owner's click (Exclude on Google Ads Scaling, 25 Dec 2026):
// google-exclude.ts sends it through googleMutate below. Don't use googleMutate for anything else.
//
// Setup. Google dropped developer tokens on 9 Sep 2026: access now comes from the Google Cloud project
// (Google Ads API enabled, access level Explorer or higher) that owns the OAuth client.
// Vercel environment variables:
//   GOOGLE_ADS_CLIENT_ID     = OAuth client id ("Web application" client in that Cloud project)
//   GOOGLE_ADS_CLIENT_SECRET = OAuth client secret
// Then the Owner clicks "Connect Google Ads" in Store Settings: the refresh token is stored server-side
// in app_secrets (or set GOOGLE_ADS_REFRESH_TOKEN instead). Optional overrides:
//   GOOGLE_ADS_LOGIN_CUSTOMER_ID = manager (MCC) account id (default: the Keano MCC below)
//   GOOGLE_ADS_ACCOUNTS          = "<customer id>=<account name>", comma-separated (default: the 3 stores below).
//                                  Names must match WINDSOR_ACCOUNT_MAP, so daily_spend rows stay the same as Windsor's.
//   GOOGLE_ADS_DEVELOPER_TOKEN   = only sent if set (Google ignores it now)
//   GOOGLE_ADS_API_VERSION       = e.g. "v25" (otherwise the newest of a few versions that answers)
// Without a client id/secret and a refresh token nothing here runs and the dashboard keeps using Windsor.
// If the API fails, Windsor is used.
import { WINDSOR_ACCOUNT_MAP, STORE_TIMEZONE } from "./constants"
import { zonedToUtc, dayIn, shiftDay } from "./windsor"
import { getServiceClient } from "./supabase"

type Account = { id: string; name: string }
type SpendOut = { date: string; channel: string; account: string; store: string; spend: number }
export type GooglePerfRow = { date: string; account_name: string; spend: number; clicks: number; impressions: number }

const env = (k: string) => (process.env[k] || "").trim()

// Not secrets: the Google Ads customer ids, as listed under the Keano manager account
const DEFAULT_LOGIN_CUSTOMER_ID = "4164788797"
const DEFAULT_ACCOUNTS = "4500572056=Carter & Collins,8598830443=Walsh & Farley,7876383349=Susan & Allen,5145197445=Helen Downey"
export const GOOGLE_ADS_SCOPE = "https://www.googleapis.com/auth/adwords"
export const REFRESH_TOKEN_KEY = "google_ads_refresh_token"

export function googleAdsClientConfigured(): boolean {
  return !!env("GOOGLE_ADS_CLIENT_ID") && !!env("GOOGLE_ADS_CLIENT_SECRET")
}

let cachedRefresh: { value: string | null; at: number } | null = null
async function refreshToken(): Promise<string | null> {
  if (env("GOOGLE_ADS_REFRESH_TOKEN")) return env("GOOGLE_ADS_REFRESH_TOKEN")
  if (cachedRefresh && Date.now() - cachedRefresh.at < 5 * 60_000) return cachedRefresh.value
  const { data } = await getServiceClient().from("app_secrets").select("value").eq("key", REFRESH_TOKEN_KEY).maybeSingle()
  cachedRefresh = { value: (data?.value as string) || null, at: Date.now() }
  return cachedRefresh.value
}
export function forgetCachedRefreshToken() {
  cachedRefresh = null
  cachedToken = null
}

export function googleAccounts(): Account[] {
  return (env("GOOGLE_ADS_ACCOUNTS") || DEFAULT_ACCOUNTS)
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const [rawId, ...rest] = x.split("=")
      return { id: rawId.replace(/\D/g, ""), name: rest.join("=").trim() }
    })
    .filter((a) => a.id && a.name && WINDSOR_ACCOUNT_MAP[a.name]?.channel === "Google")
}

export async function googleAdsDirectConfigured(): Promise<boolean> {
  if (!googleAdsClientConfigured() || googleAccounts().length === 0) return false
  return !!(await refreshToken().catch(() => null))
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
      refresh_token: (await refreshToken()) || "",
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

const VERSIONS = () => [env("GOOGLE_ADS_API_VERSION"), "v26", "v25", "v24", "v23"].filter(Boolean)
let workingVersion: string | null = null

// Google's daily limit on API reads (18 Dec 2026: used up by the evening, "429 Resource has been exhausted ... Retry in 41372
// seconds", so Daily Report, Product Actions and the live spend sync failed until it reset). After a 429 that says when
// to retry, no more calls until then: each would fail anyway. Callers fall back to Windsor where they can.
let quotaUntil = 0
const amsTime = (ms: number) => new Date(ms).toLocaleTimeString("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit" })
// The day's read budget (owner, 18 Dec 2026: "do it less times a day so full day is scanned"). The Cloud project
// pnl-dashboard-gmc has Explorer access: 2,880 reads a day, per Google day (it resets at midnight Pacific time). Every
// read is counted in sync_status "google-ads-reads". Pages (Daily Report, Google Ads Scaling, drafted spend) stop at
// PAGE_CAP, so the live spend sync, which P&L needs all day, always has reads left; everything stops at HARD_CAP.
export const GOOGLE_DAILY_READS = 2880
const PAGE_CAP = 2300
const HARD_CAP = 2800
const READS_KEY = "google-ads-reads"
const googleDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })
const googleDayEnds = () => {
  const [h, m, s] = new Date().toLocaleTimeString("en-GB", { timeZone: "America/Los_Angeles", hour12: false }).split(":").map(Number)
  return amsTime(Date.now() + (((24 - (h % 24)) * 3600 - m * 60 - s) * 1000))
}
export async function googleReadsToday(): Promise<number> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", READS_KEY).maybeSingle()
  if (error) throw new Error(`Google Ads read counter: ${error.message}`)
  const r = (data?.result || {}) as { day?: string; count?: number }
  return r.day === googleDay() ? Number(r.count) || 0 : 0
}
// One count at a time per server (review, 18 Dec 2026: reads in parallel each wrote the same "used + 1", so the counter
// fell behind); a counter that can't be read is left alone instead of being reset to 1
let countChain: Promise<unknown> = Promise.resolve()
// n: a read is 1; a change counts every operation in it (Google's API limits page)
function countRead(spend: boolean, n = 1): Promise<void> {
  const run = countChain.then(() => countReadNow(spend, n))
  countChain = run.catch(() => null)
  return run
}
async function countReadNow(spend: boolean, n: number) {
  let used: number
  try {
    used = await googleReadsToday()
  } catch {
    return
  }
  if (used + n > HARD_CAP || (!spend && used + n > PAGE_CAP)) {
    throw new Error(`Google Ads API: ${used} of ${GOOGLE_DAILY_READS} reads used today${spend ? "" : ", the rest is kept for the live spend sync"}. Back at ${googleDayEnds()} (Amsterdam)`)
  }
  await getServiceClient().from("sync_status").upsert({ key: READS_KEY, ran_at: new Date().toISOString(), ok: true, result: { day: googleDay(), count: used + n } }, { onConflict: "key" })
}
const quotaError = () => new Error(`Google Ads API: Google's daily limit is used up, it answers again at ${amsTime(quotaUntil)} (Amsterdam). Google spend comes in through Windsor until then`)

// One account Google refuses (no access, billing, a server error) must not stop the other stores, and must not be silent
// (audit, 22 Dec 2026: Helen Downey's errors were skipped, so her ad spend stayed at €0 or old and nothing said so).
// Give a reader a `failed` list: a refused account is added to it and the others are still read. Without that list, or
// when every account is refused, the read throws. Google's daily limit, a timeout or a sign-in error always throws: it
// isn't about one account.
export type GoogleAccountFail = { account: string; store: string; error: string; notEur?: boolean }
export const googleFailText = (f: GoogleAccountFail) => `Google Ads ${f.account}: ${f.error}`
class AccountError extends Error {
  notEur = false
}
// Every amount from Google is counted as euros (checked for the first three accounts on 25 Nov 2026, not for one added
// later). An account in another currency is an error, never a wrong amount (audit, 22 Dec 2026).
function mustBeEur(currency: unknown) {
  if (!currency || currency === "EUR") return
  const e = new AccountError(`this ad account runs in ${String(currency)}, not in euros, so its ad spend isn't read`)
  e.notEur = true
  throw e
}
async function eachAccount<T>(failed: GoogleAccountFail[] | undefined, read: (acc: Account, store: string) => Promise<T[]>): Promise<T[]> {
  const out: T[] = []
  const accounts = googleAccounts()
  const bad: GoogleAccountFail[] = []
  for (const acc of accounts) {
    const store = WINDSOR_ACCOUNT_MAP[acc.name].store
    try {
      for (const r of await read(acc, store)) out.push(r)
    } catch (e) {
      if (!failed || !(e instanceof AccountError)) throw e
      bad.push({ account: acc.name, store, error: e.message, ...(e.notEur ? { notEur: true } : {}) })
      if (bad.length === accounts.length) throw e
    }
  }
  failed?.push(...bad)
  return out
}

type Result = { customer?: { timeZone?: string; currencyCode?: string }; segments?: { date?: string; hour?: number }; metrics?: { costMicros?: string; clicks?: string; impressions?: string } }

// One read-only GAQL query for one ad account (searchStream returns every row in one answer)
async function search(customerId: string, query: string, spend = false): Promise<Result[]> {
  const json = await ask(customerId, "searchStream", { query }, { spend })
  return (Array.isArray(json) ? json : [json]).flatMap((b: { results?: Result[] }) => b?.results || [])
}
async function ask(customerId: string, method: "searchStream" | "mutate", body: unknown, { spend = false, count = 1 } = {}): Promise<unknown> {
  if (Date.now() < quotaUntil) throw quotaError()
  await countRead(spend, count)
  const token = await accessToken()
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
  if (env("GOOGLE_ADS_DEVELOPER_TOKEN")) headers["developer-token"] = env("GOOGLE_ADS_DEVELOPER_TOKEN")
  const login = (env("GOOGLE_ADS_LOGIN_CUSTOMER_ID") || DEFAULT_LOGIN_CUSTOMER_ID).replace(/\D/g, "")
  if (login) headers["login-customer-id"] = login
  let lastErr = ""
  for (const v of workingVersion ? [workingVersion] : VERSIONS()) {
    const res = await fetch(`https://googleads.googleapis.com/${v}/customers/${customerId}/googleAds:${method}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    })
    if (res.status === 404) { lastErr = `API version ${v} not found`; continue }
    const json = await res.json().catch(() => null)
    if (!res.ok) {
      const e = Array.isArray(json) ? json[0]?.error : json?.error
      const retry = res.status === 429 ? JSON.stringify(e || "").match(/Retry in (\d+) seconds/) : null
      if (retry) {
        quotaUntil = Date.now() + Number(retry[1]) * 1000
        throw quotaError()
      }
      // The top message is often only "Request contains an invalid argument"; Google's own reason sits in details
      const why = (e?.details || []).flatMap((d: { errors?: { message?: string; location?: { fieldPathElements?: { fieldName?: string }[] } }[] }) => d?.errors || []).map((x: { message?: string; location?: { fieldPathElements?: { fieldName?: string }[] } }) => `${x.message || ""}${x.location?.fieldPathElements?.length ? ` (${x.location.fieldPathElements.map((f) => f.fieldName).join(".")})` : ""}`).filter(Boolean).join("; ")
      const text = `Google Ads API ${res.status}: ${e?.message || "no response"}${why ? ` ${why}` : ""}`
      throw res.status === 429 ? new Error(text) : new AccountError(text) // 429 = too many reads, for all accounts
    }
    workingVersion = v
    return json
  }
  throw new Error(`Google Ads API: ${lastErr || "no version answered"}`)
}

// Only for google-exclude.ts (see the top of this file). Without partialFailure Google does every operation or none.
export const googleRows = (customerId: string, query: string) => search(customerId, query) as Promise<unknown[]>
export async function googleMutate(customerId: string, mutateOperations: unknown[], validateOnly: boolean): Promise<void> {
  await ask(customerId, "mutate", { mutateOperations, validateOnly }, { count: mutateOperations.length })
}
export const googleAccountOf = (store: string): string | null => googleAccounts().find((a) => WINDSOR_ACCOUNT_MAP[a.name].store === store)?.id || null

// Ad spend per STORE day, same shape and logic as Windsor's fetchGoogleAdsSpend: spend per hour in the
// ad account's timezone, booked on the store's own calendar day. Amounts in EUR (another currency is refused).
export async function fetchGoogleAdsSpendDirect(dateFrom: string, dateTo: string, failed?: GoogleAccountFail[]): Promise<SpendOut[]> {
  return eachAccount(failed, async (acc, store) => {
    const sums = new Map<string, SpendOut>()
    const rows = await search(
      acc.id,
      `SELECT customer.time_zone, customer.currency_code, segments.date, segments.hour, metrics.cost_micros FROM customer WHERE segments.date BETWEEN '${shiftDay(dateFrom, -1)}' AND '${shiftDay(dateTo, 1)}'`,
      true, // spend: first claim on the day's reads
    )
    for (const r of rows) {
      mustBeEur(r.customer?.currencyCode)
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
    return Array.from(sums.values()).map((x) => ({ ...x, spend: Math.round(x.spend * 100) / 100 }))
  })
}

// Spend, clicks and impressions per STORE day (Daily Report's ad table), in Windsor's row shape.
// Hourly data is shifted from the ad-account timezone to the store's timezone, same as daily_spend.
export async function fetchGooglePerformanceDirect(dateFrom: string, dateTo: string, failed?: GoogleAccountFail[]): Promise<GooglePerfRow[]> {
  return eachAccount(failed, async (acc, store) => {
    const storeTz = STORE_TIMEZONE[store] || "Europe/Amsterdam"
    const rows = await search(
      acc.id,
      `SELECT customer.time_zone, customer.currency_code, segments.date, segments.hour, metrics.cost_micros, metrics.clicks, metrics.impressions FROM customer WHERE segments.date BETWEEN '${shiftDay(dateFrom, -1)}' AND '${shiftDay(dateTo, 1)}'`,
    )
    const byDay = new Map<string, GooglePerfRow>()
    for (const r of rows) {
      mustBeEur(r.customer?.currencyCode)
      if (!r.segments?.date) continue
      const adTz = String(r.customer?.timeZone || "Europe/Amsterdam")
      const day = dayIn(storeTz, zonedToUtc(String(r.segments.date), Number(r.segments.hour) || 0, adTz))
      if (day < dateFrom || day > dateTo) continue
      const cur = byDay.get(day) || { date: day, account_name: acc.name, spend: 0, clicks: 0, impressions: 0 }
      cur.spend += (Number(r.metrics?.costMicros) || 0) / 1e6
      cur.clicks += Number(r.metrics?.clicks) || 0
      cur.impressions += Number(r.metrics?.impressions) || 0
      byDay.set(day, cur)
    }
    return Array.from(byDay.values())
  })
}

// ---- Google Ads Scaling: campaign and product rows, in Windsor's google_ads row shape ----
type AnyResult = Record<string, Record<string, unknown> | undefined>
const n = (v: unknown) => Number(v) || 0

// ---- Budget history ----
// campaign_budget.amount_micros is always TODAY's budget, also on rows for older days. The real budget per
// day is rebuilt from Google's change history (change_event, read-only, kept by Google for 30 days):
// a day shows the budget in effect at the end of that day; days before the first change in the window
// show that change's old amount. Times are in the ad account's time zone, like segments.date.
type BudgetChange = { day: string; op: string; old: number | null; now: number | null }
// Ad-account date + hour → the store's own calendar day
const storeDay = (date: string, hour: number, adTz: string, storeTz: string) => dayIn(storeTz, zonedToUtc(date, hour, adTz))
const microsOrNull = (v: unknown) => (v == null || v === "" ? null : n(v) / 1e6)

async function budgetChanges(customerId: string, adTz: string, storeTz: string): Promise<Map<string, BudgetChange[]>> {
  const since = new Date(Date.now() - 28 * 86400000).toISOString().slice(0, 10)
  const until = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const rows = (await search(
    customerId,
    `SELECT change_event.change_date_time, change_event.change_resource_name, change_event.resource_change_operation, change_event.old_resource, change_event.new_resource FROM change_event WHERE change_event.change_date_time >= '${since}' AND change_event.change_date_time <= '${until}' AND change_event.change_resource_type = 'CAMPAIGN_BUDGET' ORDER BY change_event.change_date_time ASC LIMIT 10000`,
  )) as unknown as { changeEvent?: { changeDateTime?: string; changeResourceName?: string; resourceChangeOperation?: string; oldResource?: { campaignBudget?: { amountMicros?: string } }; newResource?: { campaignBudget?: { amountMicros?: string } } } }[]
  const byBudget = new Map<string, BudgetChange[]>()
  for (const r of rows) {
    const e = r.changeEvent
    if (!e?.changeResourceName || !e.changeDateTime) continue
    const op = String(e.resourceChangeOperation || "")
    const old = microsOrNull(e.oldResource?.campaignBudget?.amountMicros)
    const now = microsOrNull(e.newResource?.campaignBudget?.amountMicros)
    // only events that set or change the amount (other budget fields are ignored)
    if (op !== "REMOVE" && (now == null || (old != null && Math.abs(old - now) < 0.005))) continue
    const list = byBudget.get(e.changeResourceName) || []
    // change time is in the ad account's timezone; book it on the store's own day
    list.push({ day: storeDay(e.changeDateTime.slice(0, 10), Number(e.changeDateTime.slice(11, 13)) || 0, adTz, storeTz), op, old, now })
    byBudget.set(e.changeResourceName, list)
  }
  return byBudget
}

function budgetOnDay(changes: BudgetChange[], current: number | null, day: string): number | null {
  let val: number | null | undefined
  let next: BudgetChange | undefined
  for (const c of changes) {
    if (c.day <= day) val = c.op === "REMOVE" ? null : c.now
    else { next = c; break }
  }
  if (val !== undefined) return val
  if (!next) return current // no change in the last 30 days
  if (next.op === "CREATE") return null
  return next.old ?? current
}

// An ad account's time zone, asked once per account (it was one extra API call per account on every campaign and
// product read, against Google's daily limit). The same read checks that the account runs in euros.
const tzCache = new Map<string, string>()
async function accountTz(customerId: string): Promise<string> {
  const known = tzCache.get(customerId)
  if (known !== undefined) return known
  const tzRow = (await search(customerId, "SELECT customer.time_zone, customer.currency_code FROM customer LIMIT 1")) as unknown as AnyResult[]
  mustBeEur(tzRow[0]?.customer?.currencyCode)
  const tz = String(tzRow[0]?.customer?.timeZone || "")
  if (tz) tzCache.set(customerId, tz)
  return tz
}

// Per campaign per STORE day (the store's own timezone, same days as daily_spend and the Daily Report):
// name, type, status, daily budget, spend, clicks, conversions, value. Hourly rows are moved from the
// ad account's timezone (Europe/Amsterdam) to the store's day.
export async function fetchGoogleCampaignRowsDirect(dateFrom: string, dateTo: string, failed?: GoogleAccountFail[]): Promise<Record<string, unknown>[]> {
  return eachAccount(failed, async (acc, store) => {
    const out: Record<string, unknown>[] = []
    const storeTz = STORE_TIMEZONE[store] || "Europe/Amsterdam"
    const adTz = (await accountTz(acc.id)) || "Europe/Amsterdam"
    const [rows, changes] = await Promise.all([
      search(
        acc.id,
        `SELECT segments.date, segments.hour, campaign.name, campaign.advertising_channel_type, campaign.status, campaign.campaign_budget, campaign_budget.amount_micros, metrics.cost_micros, metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE segments.date BETWEEN '${shiftDay(dateFrom, -1)}' AND '${shiftDay(dateTo, 1)}'`,
      ) as unknown as Promise<AnyResult[]>,
      budgetChanges(acc.id, adTz, storeTz).catch((e) => {
        console.error("Google Ads budget history failed:", e instanceof Error ? e.message : String(e))
        return null
      }),
    ])
    type Agg = { camp: string; type: string; status: string; budgetRes: string; currentBudget: number | null; spend: number; clicks: number; conv: number; value: number }
    const byKey = new Map<string, Agg>()
    for (const r of rows) {
      if (!r.segments?.date) continue
      const day = storeDay(String(r.segments.date), Number(r.segments.hour) || 0, adTz, storeTz)
      if (day < dateFrom || day > dateTo) continue
      const campName = String(r.campaign?.name || "(no name)")
      const k = `${day}\0${campName}`
      const cur = byKey.get(k)
      const currentBudget = r.campaignBudget?.amountMicros != null ? n(r.campaignBudget.amountMicros) / 1e6 : null
      if (cur) {
        cur.spend += n(r.metrics?.costMicros) / 1e6
        cur.clicks += n(r.metrics?.clicks)
        cur.conv += n(r.metrics?.conversions)
        cur.value += n(r.metrics?.conversionsValue)
        if (r.campaign?.status) cur.status = String(r.campaign.status)
        if (currentBudget != null) cur.currentBudget = currentBudget
      } else {
        byKey.set(k, {
          camp: campName,
          type: String(r.campaign?.advertisingChannelType || ""),
          status: String(r.campaign?.status || ""),
          budgetRes: String(r.campaign?.campaignBudget || ""),
          currentBudget,
          spend: n(r.metrics?.costMicros) / 1e6,
          clicks: n(r.metrics?.clicks),
          conv: n(r.metrics?.conversions),
          value: n(r.metrics?.conversionsValue),
        })
      }
    }
    for (const [k, e] of Array.from(byKey)) {
      const day = k.split("\0")[0]
      out.push({
        date: day,
        account_name: acc.name,
        campaign: e.camp,
        campaign_type: e.type,
        campaign_status: e.status,
        budget_amount: changes ? budgetOnDay(changes.get(e.budgetRes) || [], e.currentBudget, day) : e.currentBudget,
        budget_history: !!changes,
        spend: e.spend,
        clicks: e.clicks,
        conversions: e.conv,
        conversion_value: e.value,
      })
    }
    return out
  })
}

// Per Shopping product (offer id) per day. Google has no hourly split for Shopping products ("Cannot select or filter
// on segments.hour … SHOPPING_PERFORMANCE_VIEW", 18 Dec 2026: this query failed every time, so Google Ads Scaling
// used Windsor), so these are the ad account's own days; ad_tz says the account's time zone when it isn't the store's.
export async function fetchGoogleProductRowsDirect(dateFrom: string, dateTo: string, failed?: GoogleAccountFail[]): Promise<Record<string, unknown>[]> {
  return eachAccount(failed, async (acc, store) => {
    const out: Record<string, unknown>[] = []
    const storeTz = STORE_TIMEZONE[store] || "Europe/Amsterdam"
    const adTz = await accountTz(acc.id)
    const rows = (await search(
      acc.id,
      `SELECT segments.date, segments.product_item_id, segments.product_title, metrics.cost_micros, metrics.clicks, metrics.conversions, metrics.conversions_value FROM shopping_performance_view WHERE segments.date BETWEEN '${dateFrom}' AND '${dateTo}'`,
    )) as unknown as AnyResult[]
    for (const r of rows) {
      if (!r.segments?.date) continue
      out.push({
        date: String(r.segments.date),
        account_name: acc.name,
        ad_tz: adTz && adTz !== storeTz ? adTz : null,
        product_item_id: r.segments?.productItemId,
        product_title: r.segments?.productTitle,
        spend: n(r.metrics?.costMicros) / 1e6,
        clicks: n(r.metrics?.clicks),
        conversions: n(r.metrics?.conversions),
        conversion_value: n(r.metrics?.conversionsValue),
      })
    }
    return out
  })
}
