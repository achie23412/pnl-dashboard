// Google Ads Scaling: the OAK Media × Ascend SOP turned into a per-store to-do list.
// Read-only: pulls Google Ads data from the Google Ads API (Windsor as fallback) (campaign and product level), Shopify
// orders/sales and GMC status, and says what to do today. It never changes Google Ads: the page's Exclude button does,
// through google-exclude.ts.
// Spend, revenue and ROAS per day are the dashboard's numbers (Daily Report / Main Hub): Shopify revenue ÷
// Google spend on the store's own calendar day, EUR at each day's ECB rate. The ROAS rules use those.
//
// SOP numbers (USD in the SOP; the Google Ads accounts run in EUR, so USD amounts are
// converted at today's ECB rate):
//   target ROAS 2.5 · scale +20% after 2–3 on-target days in a row (small budgets 50→80→120→180)
//   50%+ dip after scaling → budget −15% · PMax days 1–4: change nothing · CPC > $1.50 → don't scale
//   exclude: no sizes, only a whole colour with €40+ and 0 sales (coach Kevin, 31 Dec 2026; replaces the SOP's rules per
//   Item ID, see scaling-marks.ts) · ROAS 1.8–2.2 optimise · winner campaign from ~€250/day: ROAS ≥ 2.2, 14d,
//   ≥ 3 conversions · brand search: Google-only stores from ~$400/day
import { fetchWindsor } from "./windsor"
import { googleAdsDirectConfigured, fetchGoogleCampaignRowsDirect, fetchGoogleProductRowsDirect, googleFailText, type GoogleAccountFail } from "./google-ads-direct"

// Campaign/product rows straight from the Google Ads API (read-only) when it's connected;
// Windsor when it isn't, or when the API fails. One account Google refuses: only its rows come from Windsor (never of an
// account that isn't in euros); not there either = added to `unread`, and its store says so (audit, 22 Dec 2026)
type GRow = Awaited<ReturnType<typeof fetchWindsor>>[number]
async function googleRows(kind: "campaign" | "product", from: string, to: string, windsor: () => Promise<GRow[]>, unread: GoogleAccountFail[]): Promise<GRow[]> {
  const failed: GoogleAccountFail[] = []
  let rows: GRow[] | null = null
  if (await googleAdsDirectConfigured().catch(() => false)) {
    try {
      rows = (kind === "campaign" ? await fetchGoogleCampaignRowsDirect(from, to, failed) : await fetchGoogleProductRowsDirect(from, to, failed)) as unknown as GRow[]
    } catch (e) {
      console.error(`Google Ads API (${kind}) failed, Windsor used:`, e instanceof Error ? e.message : String(e))
    }
  }
  if (!rows) return windsor()
  const ask = failed.filter((f) => !f.notEur).map((f) => f.account)
  const fill = ask.length ? (await windsor().catch(() => [] as GRow[])).filter((r) => ask.includes(r.account_name)) : []
  unread.push(...failed.filter((f) => !fill.some((r) => r.account_name === f.account)))
  return [...rows, ...fill]
}
import { WINDSOR_ACCOUNT_MAP, SHOPIFY_STORES, STORE_TIMEZONE } from "./constants"
import { fetchLatestEurRatesStrict, fetchEurRates, toEur, STORE_CURRENCY, AD_SPEND_CURRENCY } from "./currency"
import { fetchGooglePerformanceDirect } from "./google-ads-direct"
import { getServiceClient } from "./supabase"
import { getShopifyToken } from "./shopify-sessions"
import { productStats30d } from "./gmc-health-stats"
import { unitsIn30Days, type StatsRead } from "./product-stats"
import { EXCLUDE_ROAS, excludeAction, LEARNING_DAYS, NOTHING_TODAY, TARGET_ROAS } from "./scaling-marks"
import { wastedIn } from "./scaling-colours"
import { LOSS_DAYS, lossOver, lossText, type Costs } from "./scaling-loss"
import { orderCogsChecked } from "./order-cogs"
import { loadFeeSettings } from "./fee-settings-server"
import { withTimeLimit } from "./time-limit"
import { GMC_STORES, amsterdamDay, addDays, disapprovedProducts } from "./gmc-health"

export const SOP = {
  targetRoas: TARGET_ROAS,
  excludeRoas: EXCLUDE_ROAS,
  optimiseRoas: 2.2,
  excludeSpendUsd: 25,
  cpcMaxUsd: 1.5,
  learningDays: LEARNING_DAYS,
  testDays: 2,
  minStreak: 2,
  safeStreak: 3,
  stepPct: 20,
  smallLadder: [50, 80, 120, 180],
  dipPct: 50,
  rollbackPct: 15,
  winnerSpendEur: 250,
  winnerRoas: 2.2,
  winnerDays: 14,
  winnerConversions: 3,
  brandSpendUsd: 400,
}

export type Level = "do" | "wait" | "warn" | "ok"
export interface Action { level: Level; title: string; detail: string; rule: string }

export interface DayRow { date: string; budget: number | null; prevBudget: number | null; spend: number; clicks: number; conversions: number; value: number; roas: number | null; cpc: number | null; onTarget: boolean }
export interface CampaignInfo { name: string; type: string; status: string; kind: "test" | "main" | "winner" | "brand" | "other"; namedTest?: boolean; firstDay: string; budget: number | null; spend7: number; roas7: number | null }
export interface ProductRow {
  itemId: string // as Google shows it, e.g. shopify_US_<product>_<variant>
  productId: string
  title: string
  spend30: number; clicks30: number; conv30: number; value30: number; roas30: number | null; cpc30: number | null
  spend7: number; roas7: number | null
  spend14: number; conv14: number; roas14: number | null
  spendLast3: number
  shopifyUnits30: number | null
  reason: string
  // Put on when the page opens (scaling-marks.ts), not kept with the numbers; null = Shopify didn't answer
  image?: string | null
  status?: string | null // of the whole product: active, draft, archived, deleted
  variants?: number | null // how many sizes and colours the product has
  variant?: string | null // this size and colour as the store names it
  // On the Exclude list a row is one colour in all its sizes: its name and every Item ID of it, also sizes without spend
  colour?: string
  items?: string[]
}
// Calendar day in a timezone (the store's own day, same as daily_revenue / daily_spend)
const dayInTz = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())

export interface StoreScaling {
  today: string // the store's own calendar day (its timezone)
  store: string
  url: string | null
  stage: string
  stageStep: number // SOP step 1–8
  losing?: boolean // the stage says "Losing money" (scaling-loss.ts)
  breakEvenUnread?: boolean // the store's COGS or fees weren't read: whether it loses money isn't known
  actions: Action[]
  main: { name: string; budget: number | null; launchDay: string; dayN: number; launchKnown: boolean; streak: number; lastChange: string | null; nextBudget: number | null; plusTwenty: number | null } | null
  campaigns: CampaignInfo[]
  days: DayRow[] // whole account, last 14 complete days + today
  budgetHistory: boolean // false: no change history (Windsor fallback), only today's budget is known
  avgSpend3: number
  avgSpend7: number
  cpc3: number | null
  tracking: { googleConv: number; shopifyOrders: number; convOverClicks: number } // last 3 full days
  gmc: { lastSync: string | null; error: string | null; disapproved: number }
  exclude: ProductRow[]
  optimise: ProductRow[]
  recheck: ProductRow[] // on the page: only what is excluded in Google Ads (scaling-marks.ts)
  recheckNote?: string // what Re-check couldn't look at
  winners: ProductRow[]
  winnerReady: boolean
  brandReady: boolean
  excludeOff?: { excluded: number; offline: number } // left out of the Exclude list: excluded in Google Ads, not live in Shopify
  unmarked?: string[] // "Shopify", "Google Ads": not read just now, so photos or what is off already are missing
}
export interface ScalingData { today: string; usdPerEur: number; thresholds: { excludeSpend: number; cpcMax: number; brandSpend: number }; stores: StoreScaling[]; error?: string; stale?: { at: string; error: string }; salesUnread?: string[]; googleUnread?: string[] } // salesUnread: stores Shopify gave no (complete) sales for; googleUnread: stores whose Google Ads account wasn't read

const num = (v: unknown) => Number(v) || 0
const roasOf = (value: number, spend: number) => (spend > 0 ? value / spend : null)
const round2 = (n: number) => Math.round(n * 100) / 100
// Google shows Item IDs with an upper-case country: shopify_US_…, Windsor returns shopify_us_…
const googleItemId = (id: string) => id.replace(/^shopify_([a-z]+)_/i, (_m, c: string) => `shopify_${c.toUpperCase()}_`)

function kindOf(name: string, type: string): CampaignInfo["kind"] {
  if (/test/i.test(name)) return "test"
  if (/winner/i.test(name)) return "winner"
  if (/brand/i.test(name) || type === "SEARCH") return "brand"
  if (type === "PERFORMANCE_MAX" || type === "SHOPPING") return "main"
  return "other"
}

function nextBudget(b: number): { ladder: number; plusTwenty: number } {
  const plusTwenty = Math.round(b * (1 + SOP.stepPct / 100))
  const step = SOP.smallLadder.find((x) => x > b + 0.5)
  return { ladder: b < SOP.smallLadder[SOP.smallLadder.length - 1] && step ? step : plusTwenty, plusTwenty }
}

async function publicUrl(store: string): Promise<string | null> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) return null
  try {
    const token = await getShopifyToken(cfg.domain, cfg.envKey)
    if (!token) return null
    const r = await fetch(`https://${cfg.domain}/admin/api/2024-10/shop.json?fields=domain`, { headers: { "X-Shopify-Access-Token": token }, next: { revalidate: 86400 }, signal: AbortSignal.timeout(8000) })
    if (!r.ok) return null
    const d = await r.json()
    return d?.shop?.domain ? `https://${d.shop.domain}` : null
  } catch {
    return null
  }
}

export async function buildScaling(): Promise<ScalingData> {
  // Fetch window: Amsterdam's date ±1; every row comes back on its store's own day (store timezone)
  const today = amsterdamDay()
  const yesterday = addDays(today, -1)
  const from30 = addDays(today, -30)
  const from35 = addDays(today, -35)

  const unread: GoogleAccountFail[] = [] // accounts whose campaigns or products couldn't be read
  const sb = getServiceClient()
  // For "Losing money": supplier costs of the last 14 full days, side by side with the rest (they take 10-20 s). Not read or
  // too late = no claim, the page still comes
  const costsRead = withTimeLimit(Promise.all([
    orderCogsChecked(addDays(today, -LOSS_DAYS - 1), today, true), loadFeeSettings(),
    sb.from("daily_cogs").select("date,store,cogs").in("store", GMC_STORES).gte("date", addDays(today, -LOSS_DAYS - 1)).lte("date", today).limit(1000),
  ]), 35_000).then(([o, fees, saved]): Omit<Costs, "rates"> => {
    if (saved.error) throw new Error(saved.error.message)
    return { rows: o.rows, failed: o.usadrop_failed, fees, saved: (saved.data || []).map((r) => ({ store: String(r.store), date: String(r.date).slice(0, 10), cogs: num(r.cogs) })) }
  }).catch((e) => { console.error("Google Ads Scaling, COGS not read:", e instanceof Error ? e.message : String(e)); return null })
  const [rates, campRows, prodRows, shopifyStats] = await Promise.all([
    // Today's ECB rate or an error (audit, 20 Dec 2026): no guessed rate for the SOP's dollar limits; the route then shows
    // the last good build with the error (google-scaling route)
    fetchLatestEurRatesStrict(),
    googleRows("campaign", from35, addDays(today, 1), () => fetchWindsor("google_ads", ["date", "account_name", "campaign", "campaign_type", "campaign_status", "budget_amount", "spend", "clicks", "conversions", "conversion_value"], from35, today, 900), unread),
    // up to Amsterdam's today: Sydney's yesterday can be Amsterdam's today; each store cuts at its own yesterday
    googleRows("product", from30, today, () => fetchWindsor("google_ads", ["date", "account_name", "product_item_id", "product_title", "spend", "clicks", "conversions", "conversion_value"], from30, yesterday, 900), unread),
    // Not read at all = no store's sales are known (null), never 0 sales (audit, 22 Dec 2026)
    productStats30d().catch((e): StatsRead => { console.error("product stats:", e instanceof Error ? e.message : String(e)); return { stats: {}, unread: [...GMC_STORES], spendError: null } }),
  ])
  const usd = rates.USD
  const fromUsd = (x: number) => x / usd
  const th = { excludeSpend: round2(fromUsd(SOP.excludeSpendUsd)), cpcMax: round2(fromUsd(SOP.cpcMaxUsd)), brandSpend: Math.round(fromUsd(SOP.brandSpendUsd)) }

  // The same numbers as the Daily Report and Main Hub: Shopify revenue and Google spend per STORE day
  // (each store's own timezone), converted to EUR at each day's ECB rate. ROAS = revenue ÷ spend.
  const dashTo = addDays(today, 1)
  const [gmcSetRes, disList, spendRes, revRes, dayRates, perfRows] = await Promise.all([
    sb.from("gmc_settings").select("store,last_sync_at,last_sync_error"),
    // One row per disapproved live product, every page of gmc_issues (audit, 20 Dec 2026: one unpaged read stopped at
    // 1,000 rows, mostly Helen Downey's 9,000+, so the other stores showed about 0, and it counted issue rows)
    disapprovedProducts().catch(() => [] as Awaited<ReturnType<typeof disapprovedProducts>>),
    sb.from("daily_spend").select("date,store,channel,spend").in("store", GMC_STORES).eq("channel", "Google").gte("date", from35).lte("date", dashTo).limit(5000),
    sb.from("daily_revenue").select("date,store,revenue,orders").in("store", GMC_STORES).gte("date", from35).lte("date", dashTo).limit(5000),
    fetchEurRates(from35, dashTo),
    // clicks per store day (shifted to the store's timezone, like the Daily Report's ad table). A refused account doesn't
    // empty the other stores' clicks; its own come from the campaign rows below
    fetchGooglePerformanceDirect(from35, dashTo, []).catch(() => [] as Awaited<ReturnType<typeof fetchGooglePerformanceDirect>>),
  ])
  const dash: Record<string, Record<string, { spend: number; revenue: number; orders: number; clicks: number | null }>> = {}
  const dashDay = (store: string, d: string) => ((dash[store] ||= {})[d] ||= { spend: 0, revenue: 0, orders: 0, clicks: null })
  for (const r of (spendRes.data || []) as { date: string; store: string; spend: number }[]) {
    const d = String(r.date).slice(0, 10)
    dashDay(r.store, d).spend += toEur(num(r.spend), AD_SPEND_CURRENCY, d, dayRates)
  }
  for (const r of (revRes.data || []) as { date: string; store: string; revenue: number; orders: number }[]) {
    const d = String(r.date).slice(0, 10)
    const e = dashDay(r.store, d)
    e.revenue += toEur(num(r.revenue), STORE_CURRENCY[r.store] || "EUR", d, dayRates)
    e.orders += num(r.orders)
  }
  for (const r of perfRows) {
    const store = WINDSOR_ACCOUNT_MAP[r.account_name]?.store
    if (!store || !GMC_STORES.includes(store)) continue
    const e = dashDay(store, r.date)
    e.clicks = (e.clicks || 0) + num(r.clicks)
  }
  const gmcSet: Record<string, { last_sync_at: string | null; last_sync_error: string | null }> = {}
  for (const r of (gmcSetRes.data || []) as { store: string; last_sync_at: string | null; last_sync_error: string | null }[]) gmcSet[r.store] = r
  const disapproved: Record<string, number> = {}
  for (const r of disList) disapproved[r.store] = (disapproved[r.store] || 0) + 1

  const urls = await Promise.all(GMC_STORES.map((s) => publicUrl(s)))

  // ---- budget history, kept for good ----
  // Google keeps budget changes for 30 days only, so every run (the hourly warm cron calls this page's
  // API) saves each campaign's budget per day in google_budget_history. Days older than Google's change
  // window, or all days when the API is down (Windsor fallback), are read back from there.
  const budgetWindow = addDays(today, -27)
  const hasHistory = (r: GRow) => (r as Record<string, unknown>).budget_history === true
  const snapshot = new Map<string, { store: string; campaign: string; budget_date: string; budget: number }>()
  for (const r of campRows) {
    const acc = WINDSOR_ACCOUNT_MAP[r.account_name]
    const d = String(r.date).slice(0, 10)
    if (acc?.channel !== "Google" || !hasHistory(r) || d < budgetWindow || r.budget_amount == null || r.budget_amount === "") continue
    const row = { store: acc.store, campaign: String(r.campaign || "(no name)"), budget_date: d, budget: round2(num(r.budget_amount)) }
    snapshot.set(`${row.store}|${row.campaign}|${d}`, row)
  }
  if (snapshot.size) {
    const { error } = await sb.from("google_budget_history").upsert(Array.from(snapshot.values()).map((r) => ({ ...r, updated_at: new Date().toISOString() })), { onConflict: "store,campaign,budget_date" })
    if (error) console.error("google_budget_history save failed:", error.message)
  }
  const savedBudget = new Map<string, number>()
  {
    const { data } = await sb.from("google_budget_history").select("store,campaign,budget_date,budget").gte("budget_date", from35)
    for (const r of (data || []) as { store: string; campaign: string; budget_date: string; budget: number }[]) savedBudget.set(`${r.store}|${r.campaign}|${String(r.budget_date).slice(0, 10)}`, num(r.budget))
  }

  // Each Item ID (a size of a colour) with its numbers over the store's last 30 full days
  const itemRows = GMC_STORES.map((store) => {
    const today = dayInTz(STORE_TIMEZONE[store] || "Europe/Amsterdam"), yesterday = addDays(today, -1)
    const pr = prodRows.filter((r) => WINDSOR_ACCOUNT_MAP[r.account_name]?.channel === "Google" && WINDSOR_ACCOUNT_MAP[r.account_name]?.store === store)
    const items: Record<string, ProductRow & { _v7: number; _v14: number; _firstSpend: string }> = {}
    for (const r of pr) {
      const raw = String(r.product_item_id || "")
      const m = raw.match(/^shopify_[a-z]+_(\d+)_/i)
      if (!m) continue
      const d = String(r.date).slice(0, 10)
      if (d > yesterday) continue // full store days only
      const it = items[raw] || (items[raw] = {
        itemId: googleItemId(raw), productId: m[1], title: String(r.product_title || ""),
        spend30: 0, clicks30: 0, conv30: 0, value30: 0, roas30: null, cpc30: null,
        spend7: 0, roas7: null, spend14: 0, conv14: 0, roas14: null, spendLast3: 0,
        shopifyUnits30: null, reason: "", _v7: 0, _v14: 0, _firstSpend: d,
      })
      const sp = num(r.spend), v = num(r.conversion_value), cv = num(r.conversions)
      it.spend30 += sp; it.clicks30 += num(r.clicks); it.conv30 += cv; it.value30 += v
      if (d >= addDays(today, -7)) { it.spend7 += sp; it._v7 += v }
      if (d >= addDays(today, -SOP.winnerDays)) { it.spend14 += sp; it.conv14 += cv; it._v14 += v }
      if (d >= addDays(today, -3)) it.spendLast3 += sp
      if (sp > 0 && d < it._firstSpend) it._firstSpend = d
    }
    return Object.keys(items).map((k) => {
      const it = items[k]
      return {
        ...it,
        spend30: round2(it.spend30), value30: round2(it.value30), conv30: round2(it.conv30), spend7: round2(it.spend7), spend14: round2(it.spend14), conv14: round2(it.conv14), spendLast3: round2(it.spendLast3),
        roas30: roasOf(it.value30, it.spend30), cpc30: it.clicks30 > 0 ? it.spend30 / it.clicks30 : null,
        roas7: roasOf(it._v7, it.spend7), roas14: roasOf(it._v14, it.spend14),
        shopifyUnits30: unitsIn30Days(shopifyStats, store, it.productId), // null = not read
      }
    })
  })
  const wasted = await Promise.all(GMC_STORES.map((store, si) => (shopifyStats.unread.includes(store) ? null : wastedIn(store, itemRows[si], addDays(today, 1)))))

  const read = await costsRead, costs: Costs | null = read && { ...read, rates: dayRates }

  const stores = GMC_STORES.map((store, si): StoreScaling => {
    // Every day on this page is the store's own calendar day, same as the Daily Report and Main Hub
    const today = dayInTz(STORE_TIMEZONE[store] || "Europe/Amsterdam")
    const yesterday = addDays(today, -1)
    const dd = dash[store] || {}
    const rows = campRows.filter((r) => WINDSOR_ACCOUNT_MAP[r.account_name]?.channel === "Google" && WINDSOR_ACCOUNT_MAP[r.account_name]?.store === store)
    // Budget per day: Google's change history (google-ads-direct.ts) for the last 4 weeks, the saved
    // history (google_budget_history) before that. Without either (Windsor fallback) every row carries
    // today's budget, so such days show no budget instead of a wrong one.
    const liveHistory = rows.length > 0 && rows.every(hasHistory)
    const budgetHistory = liveHistory || rows.some((r) => savedBudget.has(`${store}|${String(r.campaign || "(no name)")}|${String(r.date).slice(0, 10)}`))

    // ---- campaigns ----
    const byCamp: Record<string, { type: string; status: string; days: Record<string, { budget: number | null; spend: number; clicks: number; conv: number; value: number }> }> = {}
    for (const r of rows) {
      const name = String(r.campaign || "(no name)")
      const c = byCamp[name] || (byCamp[name] = { type: String(r.campaign_type || ""), status: String(r.campaign_status || ""), days: {} })
      const d = String(r.date).slice(0, 10)
      const e = c.days[d] || (c.days[d] = { budget: null, spend: 0, clicks: 0, conv: 0, value: 0 })
      const saved = savedBudget.get(`${store}|${name}|${d}`)
      const apiBudget = r.budget_amount != null && r.budget_amount !== "" ? num(r.budget_amount) : null
      if (liveHistory && apiBudget != null && (d >= budgetWindow || saved == null)) e.budget = apiBudget
      else if (saved != null) e.budget = saved
      else if (d === today && apiBudget != null) e.budget = apiBudget
      e.spend += num(r.spend); e.clicks += num(r.clicks); e.conv += num(r.conversions); e.value += num(r.conversion_value)
      c.status = String(r.campaign_status || c.status)
    }
    const campaigns: CampaignInfo[] = Object.keys(byCamp).map((name) => {
      const c = byCamp[name]
      const dates = Object.keys(c.days).filter((d) => c.days[d].spend > 0).sort()
      const last7 = Object.keys(c.days).filter((d) => d >= addDays(today, -7) && d <= yesterday)
      const sp7 = last7.reduce((a, d) => a + c.days[d].spend, 0)
      const v7 = last7.reduce((a, d) => a + c.days[d].value, 0)
      const allDates = Object.keys(c.days).sort()
      const latest = allDates[allDates.length - 1]
      return { name, type: c.type, status: c.status, kind: kindOf(name, c.type), firstDay: dates[0] || latest, budget: latest ? c.days[latest].budget : null, spend7: round2(sp7), roas7: roasOf(v7, sp7) }
    }).sort((a, b) => b.spend7 - a.spend7)
    // A "TEST" campaign that is the only PMax and has run past the 2 test days is the store's
    // main campaign (kept running instead of launching a separate PMax).
    if (!campaigns.some((c) => c.status === "ENABLED" && c.kind === "main")) {
      for (const c of campaigns) {
        if (c.status !== "ENABLED" || c.kind !== "test") continue
        const full = Object.keys(byCamp[c.name].days).filter((d) => d <= yesterday && byCamp[c.name].days[d].spend > 0).length
        if (full > SOP.testDays) { c.kind = "main"; c.namedTest = true }
      }
    }
    const enabled = campaigns.filter((c) => c.status === "ENABLED")
    const mainC = enabled.find((c) => c.kind === "main") || null
    const testC = enabled.find((c) => c.kind === "test") || null
    const winnerC = enabled.find((c) => c.kind === "winner") || null
    const brandC = enabled.find((c) => c.kind === "brand") || null

    // ---- whole-account days ----
    const dayMap: Record<string, DayRow> = {}
    const newRow = (d: string): DayRow => ({ date: d, budget: null, prevBudget: null, spend: 0, clicks: 0, conversions: 0, value: 0, roas: null, cpc: null, onTarget: false })
    // Budget and Google's conversion count come from the campaigns (Google's own days)
    const googleClicks: Record<string, number> = {}
    for (const name of Object.keys(byCamp)) {
      const c = byCamp[name]
      for (const d of Object.keys(c.days)) {
        const e = c.days[d]
        const row = dayMap[d] || (dayMap[d] = newRow(d))
        // a campaign's budget counts on days it ran (paused campaigns still count on their old days)
        if (e.budget != null && (c.status === "ENABLED" || e.spend > 0)) row.budget = (row.budget || 0) + e.budget
        row.conversions += e.conv
        googleClicks[d] = (googleClicks[d] || 0) + e.clicks
      }
    }
    // Spend, revenue (value) and clicks: the dashboard's numbers on the store's own day
    for (const d of Object.keys(dd)) if (d <= today) dayMap[d] ||= newRow(d)
    for (const d of Object.keys(dayMap)) {
      const e = dd[d]
      dayMap[d].spend = e ? e.spend : 0
      dayMap[d].value = e ? e.revenue : 0
      dayMap[d].clicks = e && e.clicks != null ? e.clicks : googleClicks[d] || 0
    }
    const sortedDays = Object.keys(dayMap).sort()
    const days = sortedDays.filter((d) => d >= addDays(today, -14)).map((d) => {
      const r = dayMap[d]
      const roas = roasOf(r.value, r.spend)
      const prev = dayMap[sortedDays[sortedDays.indexOf(d) - 1]]
      return { ...r, prevBudget: prev ? prev.budget : null, spend: round2(r.spend), value: round2(r.value), conversions: round2(r.conversions), roas, cpc: r.clicks > 0 ? r.spend / r.clicks : null, onTarget: roas != null && roas >= SOP.targetRoas }
    })
    const complete = (n: number) => Object.keys(dayMap).filter((d) => d >= addDays(today, -n) && d <= yesterday)
    const sum = (ds: string[], k: "spend" | "clicks" | "conversions" | "value") => ds.reduce((a, d) => a + dayMap[d][k], 0)
    const last3 = complete(3), last7 = complete(7)
    const avgSpend3 = sum(last3, "spend") / 3
    const avgSpend7 = sum(last7, "spend") / 7

    // ---- main campaign: learning, CPC, streak, dip ----
    const actions: Action[] = []
    let main: StoreScaling["main"] = null
    const mc = mainC ? byCamp[mainC.name] : null
    const mainDays = mc ? Object.keys(mc.days).sort() : []
    const cpcDays = mc ? mainDays.filter((d) => d >= addDays(today, -3) && d <= yesterday) : last3
    const cpcSpend = mc ? cpcDays.reduce((a, d) => a + mc.days[d].spend, 0) : sum(last3, "spend")
    const cpcClicks = mc ? cpcDays.reduce((a, d) => a + mc.days[d].clicks, 0) : sum(last3, "clicks")
    const cpc3 = cpcClicks > 0 ? cpcSpend / cpcClicks : null
    const cpcTooHigh = cpc3 != null && cpc3 > th.cpcMax

    // ---- tracking check (SOP step 1) ----
    // Only the last 3 full days, so a tracking fix shows up here within 3 days
    // (older days keep the old conversions in Google's data for good).
    const googleConv = Math.round(sum(last3, "conversions"))
    const shopifyOrders = last3.reduce((a, d) => a + (dd[d]?.orders || 0), 0)
    const convOverClicks = prodRows.filter((r) => WINDSOR_ACCOUNT_MAP[r.account_name]?.store === store && String(r.date).slice(0, 10) >= addDays(today, -3) && num(r.conversions) > Math.max(1, num(r.clicks))).length
    if (rows.length > 0 && (googleConv > shopifyOrders * 1.5 + 2 || convOverClicks > 0)) {
      actions.push({
        level: "warn",
        title: "Check your tracking first",
        detail: `Google counted ${googleConv} conversions in the last 3 full days, Shopify has ${shopifyOrders} orders${convOverClicks ? `, and ${convOverClicks} product(s) show more conversions than clicks` : ""}. The primary conversion is probably not only the WeTracked purchase, so Google's conversion count (and its ROAS, if those extra conversions carry a value) is too high. In Google Ads → Goals → Conversions, keep only the WeTracked purchase as primary, then place a test order with a 99% discount code. Until then, trust Shopify orders over Google's numbers.`,
        rule: "SOP 1: WeTracked purchase = primary conversion, confirm with a 99% test order",
      })
    }

    const gmcInfo = { lastSync: gmcSet[store]?.last_sync_at || null, error: gmcSet[store]?.last_sync_error || null, disapproved: disapproved[store] || 0 }
    let stage = "", stageStep = 1

    // Google refused this store's account: say so. No rows is not "no campaigns yet" then (audit, 22 Dec 2026)
    const notRead = Array.from(new Set(unread.filter((f) => f.store === store).map(googleFailText)))
    if (notRead.length) actions.push({ level: "warn", title: "Google Ads not read", detail: `${notRead.join(" · ")}. No advice on what is missing; the page tries again by itself.`, rule: "Never advise on half the numbers" })

    if (rows.length === 0 && notRead.length) {
      stage = "Google Ads not read"
      stageStep = 0
    } else if (rows.length === 0 || (!mainC && !testC)) {
      stage = "Not live yet"
      stageStep = 1
      actions.push({ level: "do", title: "Set up tracking, then launch the test campaign", detail: "Install WeTracked, connect it to Google Ads, set the WeTracked purchase as the primary conversion and confirm it with a 99% discount test order. Only then launch the test campaign exactly as in the video.", rule: "SOP 1–2" })
    } else if (!mainC && testC) {
      const tDays = Object.keys(byCamp[testC.name].days).filter((d) => d <= yesterday && byCamp[testC.name].days[d].spend > 0).length
      stage = `Test campaign, day ${tDays + 1}`
      stageStep = 2
      if (tDays < SOP.testDays) {
        actions.push({ level: "wait", title: `Let the test campaign run: ${tDays} of ${SOP.testDays} full days done`, detail: `Leave "${testC.name}" alone. Check daily that the ads keep spending and that Merchant Center stays live.`, rule: "SOP 2: 2 full days, GMC must stay live" })
      } else {
        const gmcOk = !gmcInfo.error
        actions.push({
          level: gmcOk ? "do" : "warn",
          title: gmcOk ? "Launch your PMax campaign today" : "Check Merchant Center before launching PMax",
          detail: `"${testC.name}" has spent on ${tDays} full days${gmcOk ? ` and Merchant Center is connected (${gmcInfo.disapproved} disapproved item(s), see GMC Health)` : `, but the last Merchant Center sync failed`}. The SOP says: if the ads keep spending and GMC is still live, launch the real PMax campaign on day 3. If you keep this campaign running as your main one instead, this page treats it as the main campaign from tomorrow.`,
          rule: "SOP 2–3: PMax on day 3",
        })
      }
    }

    if (mainC && mc) {
      const spendDays = mainDays.filter((d) => mc.days[d].spend > 0)
      const launchDay = spendDays[0] || mainDays[0]
      const launchKnown = launchDay > addDays(from35, 1)
      const dayN = Math.round((Date.parse(today) - Date.parse(launchDay)) / 86400000) + 1
      // latest budget change (budget differs from the day before)
      let lastChange: string | null = null
      let prevBudget: number | null = null
      let changeFrom: number | null = null
      for (const d of mainDays) {
        const b = mc.days[d].budget
        if (b == null) continue
        if (prevBudget != null && Math.abs(b - prevBudget) > 0.5) { lastChange = d; changeFrom = prevBudget }
        prevBudget = b
      }
      const budget = prevBudget
      // on-target days in a row, counting back from yesterday, only days after the last budget change
      let streak = 0
      for (let d = yesterday; d >= launchDay && (!lastChange || d > lastChange); d = addDays(d, -1)) {
        const e = dayMap[d]
        const r = e ? roasOf(e.value, e.spend) : null
        if (r != null && r >= SOP.targetRoas) streak++
        else break
      }
      const nb = budget != null ? nextBudget(budget) : null
      main = { name: mainC.name, budget, launchDay, dayN, launchKnown, streak, lastChange, nextBudget: nb ? nb.ladder : null, plusTwenty: nb ? nb.plusTwenty : null }

      if (dayN <= SOP.learningDays) {
        stage = `PMax learning, day ${dayN} of ${SOP.learningDays}`
        stageStep = 3
        actions.push({ level: "wait", title: `Change nothing: day ${dayN} of ${SOP.learningDays}`, detail: `"${mainC.name}" launched ${launchDay}. ROAS can jump around while Google learns the store. Don't touch budget, products or settings until day ${SOP.learningDays + 1}${testC ? `. The test campaign "${testC.name}" is still on` : ""}.`, rule: "SOP 3: days 1–4 after launch, do nothing" })
      } else {
        stage = budget != null && changeFrom != null && budget > changeFrom ? "Scaling" : "Ready to scale on consistency"
        stageStep = 4
      }

      if (cpcTooHigh) {
        actions.push({ level: "warn", title: `CPC too high: €${cpc3!.toFixed(2)} a click`, detail: `The last 3 days averaged €${cpc3!.toFixed(2)} per click, above the ~$${SOP.cpcMaxUsd.toFixed(2)} (€${th.cpcMax.toFixed(2)}) limit. Don't scale. Talk to your coach about a possible domain switch.`, rule: "SOP 3: CPC above ~$1.50 = too high" })
      }

      if (dayN > SOP.learningDays && budget != null) {
        // 50%+ dip after the last raise → −15%
        let dipped = false
        if (lastChange && changeFrom != null && budget > changeFrom && lastChange >= addDays(today, -10)) {
          const pre = [1, 2, 3].map((i) => addDays(lastChange!, -i)).filter((d) => dayMap[d])
          const post = Object.keys(dayMap).filter((d) => d > lastChange! && d <= yesterday)
          const preSp = pre.reduce((a, d) => a + dayMap[d].spend, 0), preV = pre.reduce((a, d) => a + dayMap[d].value, 0)
          const postSp = post.reduce((a, d) => a + dayMap[d].spend, 0), postV = post.reduce((a, d) => a + dayMap[d].value, 0)
          const preR = roasOf(preV, preSp), postR = roasOf(postV, postSp)
          if (post.length >= 2 && preR != null && postR != null && postR <= preR * (1 - SOP.dipPct / 100)) {
            dipped = true
            const back = Math.round(budget * (1 - SOP.rollbackPct / 100))
            actions.push({ level: "do", title: `Scale back: budget €${budget} → €${back}`, detail: `Since the raise on ${lastChange} (€${changeFrom} → €${budget}) ROAS is ${postR.toFixed(2)} vs ${preR.toFixed(2)} in the 3 days before: a dip of ${Math.round((1 - postR / preR) * 100)}%. Lower the daily budget by ${SOP.rollbackPct}%.`, rule: "SOP 4: 50%+ dip after scaling → budget −15%" })
          }
        }
        if (!dipped && !cpcTooHigh) {
          if (streak >= SOP.minStreak) {
            actions.push({
              level: "do",
              title: `Scale budget €${budget} → €${nb!.ladder}`,
              detail: `${streak} days in a row on ROAS ≥ ${SOP.targetRoas}${lastChange ? ` since the last change on ${lastChange}` : ""}. ${nb!.ladder !== nb!.plusTwenty ? `Small budget, so the SOP's bigger step (50 → 80 → 120 → 180). The standard +${SOP.stepPct}% would be €${nb!.plusTwenty}.` : `+${SOP.stepPct}%.`}${streak < SOP.safeStreak ? " 2 days is the minimum; wait 1 more on-target day if you want to be safe." : ""} After this, wait for 2–3 on-target days again before the next step.`,
              rule: "SOP 4: 2–3 on-target days → +20% (small budgets harder)",
            })
          } else {
            const y = dayMap[yesterday]
            const yr = y ? roasOf(y.value, y.spend) : null
            actions.push({
              level: "wait",
              title: `Keep budget at €${budget}: ${streak} of ${SOP.minStreak} on-target days`,
              detail: `Scale only after ${SOP.minStreak}–${SOP.safeStreak} days in a row at ROAS ≥ ${SOP.targetRoas}. Yesterday: ${yr != null ? `ROAS ${yr.toFixed(2)}` : "no spend"}${yr != null && yr < SOP.targetRoas ? " (below target, so the count restarts)" : ""}. Need ${SOP.minStreak - streak} more on-target day(s).`,
              rule: "SOP 4: scale on consistency, not one good day",
            })
          }
        }
      }
    }

    // Under its own break-even ROAS over the last 14 full days: the stage says so, whatever the budget did (owner, 2 Jan 2027).
    // No other advice: the SOP has no step for it
    const loss = stageStep === 4 ? lossOver(store, Array.from({ length: LOSS_DAYS }, (_, i) => addDays(today, i - LOSS_DAYS)).map((d) => ({ date: d, spend: dd[d]?.spend || 0, revenue: dd[d]?.revenue || 0, orders: dd[d]?.orders || 0 })), costs) : null
    const losing = loss !== null && loss !== "unknown"
    if (losing) stage = lossText(loss)

    // ---- products (SOP 5, 6, 7) ----
    const list = itemRows[si]
    const strip = (p: (typeof list)[number], reason: string): ProductRow => {
      const { _v7, _v14, _firstSpend, ...rest } = p
      void _v7; void _v14; void _firstSpend
      return { ...rest, reason }
    }
    const exclude = wasted[si] || [], optimise: ProductRow[] = [], recheck: ProductRow[] = [], winners: ProductRow[] = []
    for (const p of list) {
      const r = p.roas30 ?? 0
      if (p.spend30 >= th.excludeSpend && r >= SOP.excludeRoas && r < SOP.optimiseRoas) optimise.push(strip(p, `ROAS ${r.toFixed(2)}: between ${SOP.excludeRoas} and ${SOP.optimiseRoas}, optimise first`))
      // spent before, nothing in the last 3 days, and back above target: maybe excluded too early. scaling-marks.ts looks up
      // which ones really are and makes the to-do line, so all of them are kept here
      if (p.spendLast3 === 0 && p.spend30 > 0 && r >= SOP.targetRoas && p.conv30 >= 1) recheck.push(strip(p, `No spend in the last 3 days, 30-day ROAS ${r.toFixed(2)}`))
      if ((p.roas14 ?? 0) >= SOP.winnerRoas && p.conv14 >= SOP.winnerConversions) winners.push(strip(p, `ROAS ${(p.roas14 ?? 0).toFixed(2)} over 14 days, ${Math.round(p.conv14)} conversions`))
    }
    optimise.sort((a, b) => b.spend30 - a.spend30)
    recheck.sort((a, b) => (b.roas30 ?? 0) - (a.roas30 ?? 0))
    winners.sort((a, b) => (b.roas14 ?? 0) - (a.roas14 ?? 0))

    // Shopify didn't give this store's sales or colours: say so, never "nothing to exclude" (audit, 22 Dec 2026)
    if (list.length && !wasted[si]) {
      actions.push({ level: "warn", title: "Shopify sales not read", detail: "So the page can't say which colour to exclude for this store. It tries again within the hour.", rule: "Never advise on half the sales" })
    }
    if (exclude.length) {
      actions.push(excludeAction(exclude.length))
    }
    const winnerReady = avgSpend3 >= SOP.winnerSpendEur
    if (winnerReady && !winnerC && !notRead.length) { // campaigns not read: it may be live already
      actions.push({ level: "do", title: "Launch the winner campaign", detail: `You're at €${Math.round(avgSpend3)}/day (≥ €${SOP.winnerSpendEur}). Add the ${winners.length} winner(s) below (ROAS ≥ ${SOP.winnerRoas}, last 14 days, ≥ ${SOP.winnerConversions} conversions).`, rule: "SOP 7: winner campaign from ~€250/day" })
    } else if (winnerC) {
      actions.push({ level: "ok", title: `Winner campaign live: "${winnerC.name}"`, detail: `Add new winners every 4 days; remove a SKU only on at least 2 days of data. ${winners.length} current winner(s) below.`, rule: "SOP 7" })
    }
    const brandReady = avgSpend7 >= th.brandSpend
    if (brandReady && !brandC && !notRead.length) {
      actions.push({ level: "do", title: "Launch brand search", detail: `You average €${Math.round(avgSpend7)}/day over 7 days (≥ $${SOP.brandSpendUsd} ≈ €${th.brandSpend}). Build the ad group with the prompt at the bottom of this page.`, rule: "SOP 8: Google-only stores from ~$400/day" })
    }
    if (!actions.some((a) => a.level === "do" || a.level === "warn")) {
      actions.push(NOTHING_TODAY)
    }
    const order: Record<Level, number> = { warn: 0, do: 1, wait: 2, ok: 3 }
    actions.sort((a, b) => order[a.level] - order[b.level])

    return {
      store, today, url: urls[si], stage, stageStep, ...(losing ? { losing } : {}), ...(loss === "unknown" ? { breakEvenUnread: true } : {}), actions, main, campaigns, days, budgetHistory,
      avgSpend3: round2(avgSpend3), avgSpend7: round2(avgSpend7), cpc3,
      tracking: { googleConv, shopifyOrders, convOverClicks }, gmc: gmcInfo,
      exclude, optimise: optimise.slice(0, 50), recheck, winners: winners.slice(0, 50), winnerReady, brandReady,
    }
  })

  const googleUnread = Array.from(new Set(unread.map((f) => f.store)))
  const salesUnread = GMC_STORES.filter((_, i) => !wasted[i])
  return { today, usdPerEur: usd, thresholds: th, stores, ...(salesUnread.length ? { salesUnread } : {}), ...(googleUnread.length ? { googleUnread } : {}) }
}
