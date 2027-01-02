// GMC Health for the Google stores: daily sync of Merchant Center issues and price suggestions,
// and every feed change made from the dashboard (drafts, publishes, prices, titles) with the
// daily limit: at most feed_change_pct % of the store's feed products per day (and at most
// max_drafts_per_day drafts). Changes over the limit are queued for the next day.
import { revalidateTag, unstable_cache } from "next/cache"
import { selectAll } from "@/lib/opportunity-db"
import { memo, forget } from "@/lib/memo"
import { getServiceClient } from "./supabase"
import { listProducts, listPriceInsights, shopifyIds, productTitle } from "./merchant-api"
import { SHOPIFY_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { READ_BACK } from "./backcheck-rules"
import { near495 } from "./sale-cap"
import { laddersOf } from "./product-match-server"
import { GOOGLE_STORES } from "./store-products"
import { feedGap, cantCompare, type FeedGap, type LiveNow } from "./feed-gap"

export const GMC_STORES = ["Susan & Allen", "Carter & Collins", "Walsh & Farley", "Helen Downey"]
// A disapproval only counts when it blocks Shopping ads or free listings, the same as GMC's own
// "Niet goedgekeurd" count. Demand Gen / Discovery-only issues are left out. Rows synced before
// the contexts column existed (null) still count.
const SHOPPING_CONTEXTS = new Set(["SHOPPING_ADS", "FREE_LISTINGS", "UNKNOWN"])
export const blocksShopping = (i: { contexts?: string[] | null }) => !i.contexts || i.contexts.some((c) => SHOPPING_CONTEXTS.has(c))

// Account problem (owner, 11 Dec 2026: Helen Downey, all 300 products "Misrepresentation"): when one Google issue hits
// at least half of a store's feed (and 20+ products), it is about the store/account, not the products. Drafting
// would take the store offline and fix nothing, so these are never offered for drafting anywhere.
export const ACCOUNT_FIX = "Account problem: Google rejected the store itself, not these products. Don't draft them. Fix the store (contact page, address, returns/shipping policy, about us, no claims Google can't check), then request a review in Merchant Center."
export async function accountWideCodes(rows: { store: string; product_id: string | null; offer_id?: string; issue_code: string }[]): Promise<Set<string>> {
  const { data } = await getServiceClient().from("gmc_settings").select("store,feed_products")
  const feed: Record<string, number> = {}
  for (const r of (data || []) as { store: string; feed_products: number | null }[]) feed[r.store] = r.feed_products || 0
  const prods: Record<string, Set<string>> = {}
  for (const r of rows) (prods[`${r.store}|${r.issue_code}`] ||= new Set()).add(r.product_id || r.offer_id || "")
  const out = new Set<string>()
  for (const [k, set] of Object.entries(prods)) {
    const store = k.slice(0, k.lastIndexOf("|"))
    if (set.size >= 20 && feed[store] && set.size >= feed[store] * 0.5) out.add(k)
  }
  return out
}

// One row per disapproved product (Shopify parent), for every page that shows products:
// Listings, Product Alerts, the sidebar card. The fix lives on /gmc-health?product=<id>.
export interface DisapprovedProduct {
  store: string; product_id: string; title: string; reasons: string[]; codes: string[]
  variants: number; colours: string[]; first_seen: string; fix: string; fix_url: string; image_issue: boolean
  account?: boolean // every issue on it is an account problem (see accountWideCodes): never draft
}
// Shared for 5 minutes (Supabase disk IO + egress, 15 Dec 2026): the sidebar, Product Actions and Listings asked for this
// list on every page view and every minute, and each time it read all 9,000+ open issue rows (several MB, ~11 s). The GMC
// sync runs every 10 minutes and clears it (GMC_ISSUES_TAG). The live-in-Shopify filter still runs on every call.
export const GMC_ISSUES_TAG = "gmc-issues"
const cachedDisapproved = unstable_cache(() => buildDisapproved(), ["gmc-disapproved-v1"], { revalidate: 300, tags: [GMC_ISSUES_TAG] })
export async function disapprovedProducts(): Promise<DisapprovedProduct[]> {
  return onlyLiveProducts(await memo("gmc-disapproved", 60_000, () => cachedDisapproved()))
}
async function buildDisapproved(): Promise<DisapprovedProduct[]> {
  // Every row, in pages of 1,000 (owner, 15 Dec 2026: W&F and C&C rejections never reached Product Actions). Supabase
  // returns at most 1,000 rows per call whatever .limit() says, and Helen Downey's account-wide rejection alone has
  // 9,000+ rows, so the other stores' rows were cut off. Sorted on the table's key so no page skips or repeats a row.
  const data = await selectAll<{ store: string; product_id: string | null; offer_id: string; title: string | null; description: string | null; issue_code: string; attribute: string | null; contexts: string[] | null; first_seen: string }>(
    getServiceClient(), "gmc_issues", "store,product_id,offer_id,title,description,issue_code,attribute,contexts,first_seen",
    (q) => q.eq("severity", "DISAPPROVED").is("resolved_on", null).not("issue_code", "like", "pending%").order("store").order("offer_id").order("issue_code"))
  const by: Record<string, DisapprovedProduct & { offers: Set<string> }> = {}
  const acct = await accountWideCodes(((data || []) as { store: string; product_id: string | null; issue_code: string; contexts: string[] | null }[]).filter(blocksShopping))
  for (const r of (data || []) as { store: string; product_id: string | null; offer_id: string; title: string | null; description: string | null; issue_code: string; attribute: string | null; contexts: string[] | null; first_seen: string }[]) {
    if (!blocksShopping(r) || !r.product_id) continue
    const k = `${r.store}|${r.product_id}`
    const parts = (r.title || "").split(" / ")
    const head = parts.length > 1 ? parts.slice(0, -1).join(" / ") : parts[0]
    const m = head.match(/^(.*),\s*([^,]+)$/)
    const p = by[k] || (by[k] = {
      store: r.store, product_id: r.product_id, title: (m ? m[1] : head).trim(), reasons: [], codes: [], variants: 0, colours: [],
      first_seen: r.first_seen, fix: "", fix_url: `/gmc-health?product=${r.product_id}`, image_issue: false, offers: new Set(),
    })
    p.offers.add(r.offer_id)
    if (r.description && p.reasons.indexOf(r.description) < 0) p.reasons.push(r.description)
    if (p.codes.indexOf(r.issue_code) < 0) p.codes.push(r.issue_code)
    if (m && p.colours.indexOf(m[2].trim()) < 0) p.colours.push(m[2].trim())
    if (r.first_seen < p.first_seen) p.first_seen = r.first_seen
    if (/image/i.test(`${r.issue_code} ${r.description || ""} ${r.attribute || ""}`)) p.image_issue = true
  }
  const list = Object.values(by).map(({ offers, ...p }) => ({
    ...p,
    variants: offers.size,
    account: p.codes.every((c) => acct.has(`${p.store}|${c}`)),
  })).map((p) => ({
    ...p,
    fix: p.account ? ACCOUNT_FIX : (p.image_issue
      ? "0 sales in 30 days → draft it (never delete). Has sales → replace the flagged photo with a clean one (no text, logo, watermark or border)."
      : "0 sales in 30 days → draft it (never delete). Has sales → fix Google's issue.") + " Both on GMC Health.",
  })).sort((a, b) => b.variants - a.variants)
  return list
}

// Only products still live (active) in Shopify. A drafted, archived or deleted product leaves
// Google at the next feed sync, so it no longer counts as disapproved, wherever it was drafted.
// If Shopify can't be reached for a store, its products still count (no guessing).
export async function onlyLiveProducts<T extends { store: string; product_id: string | null }>(rows: T[]): Promise<T[]> {
  const ids: Record<string, Set<string>> = {}
  for (const r of rows) if (r.product_id) (ids[r.store] ||= new Set()).add(r.product_id)
  const notLive = new Set<string>()
  await Promise.all(Object.entries(ids).map(async ([store, set]) => {
    try {
      const st = await productStatuses(store, Array.from(set))
      set.forEach((id) => { if (st[id] !== "active") notLive.add(`${store}|${id}`) })
    } catch { /* Shopify unreachable: keep them */ }
  }))
  return rows.filter((r) => !r.product_id || !notLive.has(`${r.store}|${r.product_id}`))
}
export const amsterdamDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(d)
export function addDays(day: string, n: number) {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
// Monday of the week of `day` (the weekly disapproved check)
export function mondayOf(day: string) {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay()
  return addDays(day, -((dow + 6) % 7))
}

export interface GmcSettings {
  store: string
  merchant_id: string | null
  max_cog_pct: number
  feed_change_pct: number
  max_drafts_per_day: number
  feed_products: number | null
  feed_items: number | null
  last_sync_at: string | null
  last_sync_error: string | null
}

export async function getSettings(): Promise<GmcSettings[]> {
  const { data, error } = await getServiceClient().from("gmc_settings").select("*")
  if (error) throw new Error(error.message)
  const rows = (data || []) as GmcSettings[]
  return Promise.all(GMC_STORES.map(async (s) => {
    const r = rows.find((x) => x.store === s) || {
      store: s, merchant_id: null, max_cog_pct: 30, feed_change_pct: FEED_TARGET_PCT, max_drafts_per_day: 50,
      feed_products: null, feed_items: null, last_sync_at: null, last_sync_error: null,
    }
    return r.feed_products ? r : { ...r, feed_products: await liveCount(s) }
  }))
}

// The size of the feed for the 15% / 20% rule when Google can't give it: no Merchant Center linked, or nothing in it yet
// (Maeve & Shelby after the old Helen Downey account was unlinked, 27 Dec 2026). Every live product is meant for the feed,
// so it is the number of live products at the last hourly Shopify check. Not readable = null (not known), never a guess.
const liveCount = (store: string): Promise<number | null> => memo(`gmc-live-count:${store}`, 60_000, async () => {
  const rows = await selectAll<{ status: string }>(getServiceClient(), "feed_snapshot", "product_id,status", (q) => q.eq("store", store), "product_id")
  return rows.filter((r) => r.status !== "draft" && r.status !== "archived").length || null
}).catch(() => null)

export const isCounterfeit = (i: { issue_code?: string | null; description?: string | null }) =>
  /counterfeit/i.test(`${i.issue_code || ""} ${i.description || ""}`)

// Coach (2026-12-10): plan 15% of the feed per day (feed_change_pct, the daily target) and never go over 20%.
export const FEED_TARGET_PCT = 15
export const FEED_HARD_MAX_PCT = 20
// Daily target in products (what the daily batch plans). 0 = feed size not known yet (never synced).
export const dailyLimit = (s: GmcSettings) =>
  s.feed_products ? Math.max(1, Math.floor((s.feed_products * Math.min(Number(s.feed_change_pct), FEED_HARD_MAX_PCT)) / 100)) : 0
// Hard stop in products: nothing the dashboard does may push a store's feed changes past 20% in a day
export const hardLimit = (s: GmcSettings) =>
  s.feed_products ? Math.max(1, Math.floor((s.feed_products * FEED_HARD_MAX_PCT) / 100)) : 0

interface IssueRow {
  store: string; offer_id: string; issue_code: string; product_id: string | null; variant_id: string | null
  title: string | null; description: string | null; detail: string | null; resolution: string | null
  severity: string | null; attribute: string | null; countries: string[]; documentation: string | null
  // Where the issue has that severity: SHOPPING_ADS, FREE_LISTINGS, DEMAND_GEN_ADS, ...
  contexts: string[]
  first_seen: string; last_seen: string; resolved_on: string | null
}

export async function syncStore(s: GmcSettings) {
  if (!s.merchant_id) return { store: s.store, skipped: "No Merchant Center ID" }
  const db = getServiceClient()
  const today = amsterdamDay()
  const products = await listProducts(s.merchant_id)
  // Reading a feed takes a while: another account linked (or none) in the meantime = this answer is the old account's
  const { data: nowSet, error: setErr } = await db.from("gmc_settings").select("merchant_id").eq("store", s.store).maybeSingle()
  if (setErr) throw new Error(setErr.message)
  if ((nowSet as { merchant_id: string | null } | null)?.merchant_id !== s.merchant_id) return { store: s.store, skipped: "Another Merchant Center was linked during the sync" }

  const productKeys: Record<string, 1> = {}
  const pendingKeys: Record<string, 1> = {}
  const inGoogle = { ids: new Set<string>(), offers: 0, other: 0, cut: !!products.cut } // which Shopify products Google has (saveFeedGap)
  const current: Record<string, Omit<IssueRow, "first_seen">> = {}
  for (const p of products) {
    const offer = p.offerId || (p.name || "").split("~").pop() || ""
    if (!offer) continue
    const ids = shopifyIds(offer)
    productKeys[ids.productId || offer] = 1
    inGoogle.offers++
    if (ids.productId) inGoogle.ids.add(ids.productId)
    else inGoogle.other++
    for (const iss of p.productStatus?.itemLevelIssues || []) {
      if (iss.severity !== "DISAPPROVED" && iss.severity !== "DEMOTED") continue
      const code = iss.code || iss.description || "unknown"
      // "Pending initial review" (pending_initial_policy_review_*) is Google still checking a new feed, not a
      // rejection: never count it as disapproved, never offer to draft it (11 Dec 2026: 1880 new Helen Downey items
      // showed as 259 products "to draft"). Counted apart so the page can say how many wait for review.
      if (/^pending_/i.test(code)) { pendingKeys[ids.productId || offer] = 1; continue }
      const key = `${offer}|${code}`
      const countries = iss.applicableCountries || []
      const ctx = iss.reportingContext || "UNKNOWN"
      const ex = current[key]
      if (ex) {
        for (const c of countries) if (ex.countries.indexOf(c) < 0) ex.countries.push(c)
        if (iss.severity === "DISAPPROVED" && ex.severity !== "DISAPPROVED") { ex.severity = "DISAPPROVED"; ex.contexts = [ctx] }
        else if (iss.severity === ex.severity && ex.contexts.indexOf(ctx) < 0) ex.contexts.push(ctx)
        continue
      }
      current[key] = {
        store: s.store, offer_id: offer, issue_code: code, product_id: ids.productId, variant_id: ids.variantId,
        title: productTitle(p), description: iss.description || null, detail: iss.detail || null,
        resolution: iss.resolution || null, severity: iss.severity || null, attribute: iss.attribute || null,
        countries: countries.slice(), documentation: iss.documentation || null, contexts: [ctx], last_seen: today, resolved_on: null,
      }
    }
  }

  // Keep "since when" for issues that were already open
  const openSince: Record<string, string> = {}
  const seenToday = new Set<string>()
  for (let i = 0; ; i += 1000) {
    const { data, error } = await db.from("gmc_issues").select("offer_id,issue_code,first_seen,last_seen")
      .eq("store", s.store).is("resolved_on", null).range(i, i + 999)
    if (error) throw new Error(error.message)
    for (const r of data || []) {
      openSince[`${r.offer_id}|${r.issue_code}`] = r.first_seen
      if (r.last_seen === today) seenToday.add(`${r.offer_id}|${r.issue_code}`)
    }
    if (!data || data.length < 1000) break
  }
  // Only new issues, or open ones not written yet today (Supabase disk IO, 11 Dec 2026: the sync runs every
  // 10 minutes and rewrote all 9,340 Helen Downey issues each time, ~2 million writes)
  const rows: IssueRow[] = Object.keys(current).filter((k) => !seenToday.has(k)).map((k) => ({ ...current[k], first_seen: openSince[k] || today }))
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from("gmc_issues").upsert(rows.slice(i, i + 500), { onConflict: "store,offer_id,issue_code" })
    if (error) throw new Error(error.message)
  }
  // Old "pending review" rows from before they were left out: close them in one go (they were never rejections)
  // In small chunks: one update over thousands of rows hit the database statement timeout (HD, 11 Dec 2026)
  for (let round = 0; round < 50; round++) {
    const { data: pend, error: pSel } = await db.from("gmc_issues").select("offer_id,issue_code")
      .eq("store", s.store).like("issue_code", "pending%").is("resolved_on", null).limit(300)
    if (pSel) throw new Error(pSel.message)
    if (!pend?.length) break
    const byCode: Record<string, string[]> = {}
    for (const r of pend) (byCode[r.issue_code] ||= []).push(r.offer_id)
    for (const [code, offers] of Object.entries(byCode)) {
      const { error: pErr } = await db.from("gmc_issues").update({ resolved_on: today })
        .eq("store", s.store).eq("issue_code", code).in("offer_id", offers).is("resolved_on", null)
      if (pErr) throw new Error(pErr.message)
    }
  }
  // Close every open issue GMC no longer reports (also when it was still open at an earlier sync today)
  const resolved = await closeIssues(s.store, Object.keys(openSince).filter((k) => !current[k]), today)

  // New or closed issues: the cached disapproved list and GMC Health rows are read again
  if (rows.length || resolved.length) { try { revalidateTag(GMC_ISSUES_TAG) } catch { /* outside a request */ } forget("gmc-") }

  // Google's "lower price" suggestions; not every account/country gets them
  let insights = 0
  let insightsError: string | null = null
  try {
    // Once a day per store: Google updates these daily, and replacing them every 10 minutes was ~13 million writes
    const { data: fresh } = await db.from("gmc_price_insights").select("offer_id").eq("store", s.store).eq("fetched_on", today).limit(1)
    if (fresh?.length) throw new Error("__skip__")
    const list = (await listPriceInsights(s.merchant_id)).filter((x) => x.price != null && x.suggestedPrice != null && x.suggestedPrice < x.price)
    await db.from("gmc_price_insights").delete().eq("store", s.store)
    // Google can list the same offer twice (one per country): keep one row per offer (primary key store+offer)
    const seenOffer = new Set<string>()
    const ins = list.filter((x) => (seenOffer.has(x.offerId) ? false : (seenOffer.add(x.offerId), true))).map((x) => {
      const ids = shopifyIds(x.offerId)
      return {
        store: s.store, offer_id: x.offerId, product_id: ids.productId, variant_id: ids.variantId, title: x.title,
        price: x.price, suggested_price: x.suggestedPrice, currency: x.currency,
        predicted_impressions_change: x.impressions, predicted_clicks_change: x.clicks,
        predicted_conversions_change: x.conversions, effectiveness: x.effectiveness, fetched_on: today,
      }
    })
    for (let i = 0; i < ins.length; i += 500) {
      const { error } = await db.from("gmc_price_insights").insert(ins.slice(i, i + 500))
      if (error) throw new Error(error.message)
    }
    insights = ins.length
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (msg !== "__skip__") insightsError = msg
  }

  await db.from("gmc_settings").update({
    feed_products: Object.keys(productKeys).length, feed_items: products.length,
    last_sync_at: new Date().toISOString(), last_sync_error: insightsError ? `Price suggestions: ${insightsError}` : null,
  }).eq("store", s.store)

  // Products still in Google's first review (not rejected): shown as a note on GMC Health
  await db.from("sync_status").upsert({ key: `gmc-pending:${s.store}`, ran_at: new Date().toISOString(), ok: true, result: { products: Object.keys(pendingKeys).length } }, { onConflict: "key" })

  // Never a reason for the sync itself to fail: then the last good answer stays, and this run says why
  const gap = await saveFeedGap(s.store, s.merchant_id, inGoogle).catch((e) => `not compared: ${e instanceof Error ? e.message : String(e)}`)

  return {
    store: s.store, not_in_google: gap, items: products.length, products: Object.keys(productKeys).length, pending_review: Object.keys(pendingKeys).length,
    open_issues: rows.length, new_issues: rows.filter((r) => r.first_seen === today && !openSince[`${r.offer_id}|${r.issue_code}`]).length,
    resolved: (resolved || []).length, price_suggestions: insights, price_suggestions_error: insightsError,
  }
}

// Live products that are not in Google (lib/feed-gap.ts). One small row per store: which Shopify products Google has now,
// and the last good comparison with what is live in Shopify.
const FEED_KEY = (store: string) => `gmc-feed:${store}`
type SavedFeed = { merchant_id: string; ids: string[]; gap: FeedGap | null }

async function saveFeedGap(store: string, merchantId: string, google: { ids: Set<string>; offers: number; other: number; cut: boolean }): Promise<number | string> {
  const db = getServiceClient()
  const { data, error } = await db.from("sync_status").select("result").eq("key", FEED_KEY(store)).maybeSingle()
  if (error) throw new Error(error.message)
  const old = data?.result as SavedFeed | null | undefined
  const before = old?.merchant_id === merchantId ? old : null // another account's answer says nothing about this one
  const save = async (gap: FeedGap | null) => {
    const result: SavedFeed = { merchant_id: merchantId, ids: Array.from(google.ids), gap }
    const { error: e } = await db.from("sync_status").upsert({ key: FEED_KEY(store), ran_at: new Date().toISOString(), ok: true, result }, { onConflict: "key" })
    if (e) throw new Error(e.message)
  }
  let gap: FeedGap | null = null, why: string | null = null
  try {
    const { live, known } = await liveNow(store)
    why = cantCompare({ google: { products: google.ids.size, before: before?.ids.length ?? null, offers: google.offers, other: google.other, cut: google.cut }, live: live.length, known })
    if (!why) gap = feedGap(store, live, google.ids, new Date().toISOString())
  } catch (e) { why = e instanceof Error ? e.message : String(e) }
  // A list that was cut off is not what Google has: the one before stays for the next check
  if (!google.cut) await save(gap || before?.gap || null)
  return gap ? gap.missing : `not compared: ${why}`
}

// Every product that is live (active) in Shopify now: 2 short calls for a store of 430. Live since = the day it was published,
// or the day it was put live again when that is later (the hourly check keeps when the status changed).
async function liveNow(store: string): Promise<{ live: LiveNow[]; known: number | null }> {
  const snap = await selectAll<{ product_id: string; status: string; status_changed_at: string | null }>(getServiceClient(), "feed_snapshot", "product_id,status,status_changed_at", (q) => q.eq("store", store), "product_id")
  const changed = new Map(snap.map((r) => [r.product_id, r.status === "active" ? r.status_changed_at : null]))
  const live: LiveNow[] = []
  let since = 0
  for (let page = 0; ; page++) {
    if (page === 40) throw new Error("Shopify has more products than were read")
    const j = await shopify<{ products?: { id: number; title: string; handle: string; published_at: string | null }[] }>(store, `products.json?status=active&limit=250&since_id=${since}&fields=id,title,handle,published_at`)
    if (!Array.isArray(j.products)) throw new Error("Shopify gave no list of products")
    for (const p of j.products) {
      const again = changed.get(String(p.id))
      live.push({
        id: String(p.id), title: p.title, url: GOOGLE_STORES[store] && p.handle ? `https://${GOOGLE_STORES[store]}/products/${p.handle}` : null,
        since: again && (!p.published_at || Date.parse(again) > Date.parse(p.published_at)) ? again : p.published_at,
      })
    }
    if (j.products.length < 250) break
    since = j.products[j.products.length - 1].id
  }
  return { live, known: snap.length ? snap.filter((r) => r.status === "active").length : null }
}

// What the pages and the to-do show: one entry per store that could be compared with the account it has now. null = no store
// yet. unknown = linked to Google, but there is no answer yet (never "all in Google")
export async function loadFeedGap(settings: GmcSettings[]): Promise<{ feed_gap: FeedGap[] | null; unknown: string[] }> {
  const linked = settings.filter((s) => s.merchant_id)
  if (!linked.length) return { feed_gap: null, unknown: [] }
  const { data, error } = await getServiceClient().from("sync_status").select("key,result").in("key", linked.map((s) => FEED_KEY(s.store)))
  if (error) throw new Error(error.message)
  const gapOf = (s: GmcSettings) => { const r = (data || []).find((x) => x.key === FEED_KEY(s.store))?.result as SavedFeed | null | undefined; return r?.merchant_id === s.merchant_id ? r?.gap || null : null }
  const found = linked.map(gapOf).filter((g): g is FeedGap => !!g)
  return { feed_gap: found.length ? found : null, unknown: linked.filter((s) => !gapOf(s)).map((s) => s.store) }
}

// Close open issues, keys "offer|code". In parts of 200: one update over thousands of rows runs into the database's time limit
async function closeIssues(store: string, keys: string[], today: string): Promise<{ offer_id: string }[]> {
  const goneByCode: Record<string, string[]> = {}
  for (const k of keys) {
    const i = k.lastIndexOf("|")
    const code = k.slice(i + 1)
    if (!goneByCode[code]) goneByCode[code] = []
    goneByCode[code].push(k.slice(0, i))
  }
  const resolved: { offer_id: string }[] = []
  for (const [code, offers] of Object.entries(goneByCode)) {
    for (let i = 0; i < offers.length; i += 200) {
      const { data, error: resErr } = await getServiceClient().from("gmc_issues").update({ resolved_on: today })
        .eq("store", store).eq("issue_code", code).in("offer_id", offers.slice(i, i + 200)).is("resolved_on", null).select("offer_id")
      if (resErr) throw new Error(resErr.message)
      resolved.push(...(data || []))
    }
  }
  return resolved
}

// The store's Merchant Center was unlinked, or another one was linked: what the old account said is no longer about this
// store (owner, 27 Dec 2026: "uncouple the old Helen Downey parts"; the old account's 66 rejections kept counting).
// Its rejections are closed, not deleted. Its price suggestions and feed size go; the next sync fills them again.
export async function clearMerchantData(store: string): Promise<{ closed: number }> {
  const db = getServiceClient()
  const open = await selectAll<{ offer_id: string; issue_code: string }>(db, "gmc_issues", "offer_id,issue_code",
    (q) => q.eq("store", store).is("resolved_on", null).order("offer_id").order("issue_code"))
  const closed = await closeIssues(store, open.map((r) => `${r.offer_id}|${r.issue_code}`), amsterdamDay())
  const steps = [
    await db.from("gmc_price_insights").delete().eq("store", store),
    await db.from("gmc_settings").update({ feed_products: null, feed_items: null, last_sync_at: null, last_sync_error: null }).eq("store", store),
    await db.from("sync_status").upsert({ key: `gmc-pending:${store}`, ran_at: new Date().toISOString(), ok: true, result: { products: 0 } }, { onConflict: "key" }),
    await db.from("sync_status").delete().eq("key", FEED_KEY(store)), // what the old account had is no answer for this store
  ]
  for (const { error } of steps) if (error) throw new Error(error.message)
  try { revalidateTag(GMC_ISSUES_TAG) } catch { /* outside a request */ }
  forget("gmc-")
  forget("store-summary")
  return { closed: closed.length }
}

export async function markSyncError(store: string, message: string) {
  await getServiceClient().from("gmc_settings").update({ last_sync_at: new Date().toISOString(), last_sync_error: message }).eq("store", store)
}

// ---- Shopify changes ----

// Shopify allows 2 REST calls per second per store (a bucket of 40). Calls go one after another per store, at least
// 0.55 s apart, and slow down further when the bucket is almost full; a 429 ("Exceeded 2 calls per second") or a
// 5xx waits and tries again, up to 6 times (owner, 11 Dec 2026: a batch failed 17 times on 429).
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const lane = new Map<string, Promise<unknown>>()
const nextAt = new Map<string, number>()
async function paced<T>(domain: string, fn: () => Promise<T>): Promise<T> {
  const prev = lane.get(domain) || Promise.resolve()
  const run = prev.catch(() => {}).then(async () => {
    const wait = (nextAt.get(domain) || 0) - Date.now()
    if (wait > 0) await sleep(wait)
    try { return await fn() } finally { if ((nextAt.get(domain) || 0) < Date.now() + 550) nextAt.set(domain, Date.now() + 550) }
  })
  lane.set(domain, run)
  return run
}
export async function shopify<T>(store: string, path: string, init?: { method: string; body: unknown }): Promise<T> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) throw new Error(`Unknown store ${store}`)
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error(`No Shopify access for ${store}`)
  for (let attempt = 0; ; attempt++) {
    const { res, j } = await paced(cfg.domain, async () => {
      const res = await fetch(`https://${cfg.domain}/admin/api/2024-10/${path}`, {
        method: init?.method || "GET",
        headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
        body: init ? JSON.stringify(init.body) : undefined,
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
      })
      // Bucket almost full ("35/40"): give it a few seconds to drain
      const [used, max] = (res.headers.get("x-shopify-shop-api-call-limit") || "").split("/").map(Number)
      if (used && max && used >= max - 6) nextAt.set(cfg.domain, Date.now() + 3000)
      if (res.status === 429) nextAt.set(cfg.domain, Date.now() + Math.max(2, Number(res.headers.get("retry-after")) || 2) * 1000)
      return { res, j: await res.json().catch(() => ({})) }
    })
    if (res.ok) return j as T
    if ((res.status === 429 || res.status >= 500) && attempt < 6) { await sleep(res.status === 429 ? 500 : 1500 * (attempt + 1)); continue }
    throw new Error(`Shopify ${res.status}: ${JSON.stringify(j?.errors ?? j).slice(0, 160)}`)
  }
}

// Shopify GraphQL (2024-10), paced in the same per-store lane as the REST calls. Needed for products with more than
// 100 variants: REST can't read or update those any more (owner, 11 Dec 2026: Shopify 422 on a Carter & Collins
// product). A THROTTLED answer or a 429/5xx waits and tries again, up to 6 times.
export async function shopifyGql<T>(store: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) throw new Error(`Unknown store ${store}`)
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error(`No Shopify access for ${store}`)
  for (let attempt = 0; ; attempt++) {
    const { res, j } = await paced(cfg.domain, async () => {
      const res = await fetch(`https://${cfg.domain}/admin/api/2024-10/graphql.json`, {
        method: "POST",
        headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
        cache: "no-store",
        signal: AbortSignal.timeout(25000),
      })
      return { res, j: (await res.json().catch(() => ({}))) as { data?: T; errors?: { message?: string; extensions?: { code?: string } }[] } }
    })
    // Refused as a whole (no access, shop closed) = `errors` is a plain text, not a list (22 Dec 2026)
    const throttled = res.status === 429 || (Array.isArray(j.errors) && j.errors.some((e) => e.extensions?.code === "THROTTLED"))
    if ((throttled || res.status >= 500) && attempt < 6) { await sleep(throttled ? 2000 : 1500 * (attempt + 1)); continue }
    if (!res.ok || j.errors?.length) throw new Error(`Shopify ${res.status}: ${JSON.stringify(j.errors || j).slice(0, 200)}`)
    return j.data as T
  }
}

// Shopify status of products (active / draft / archived), by product id
export async function productStatuses(store: string, ids: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (let i = 0; i < ids.length; i += 250) {
    const j = await shopify<{ products?: { id: number; status: string }[] }>(store, `products.json?ids=${ids.slice(i, i + 250).join(",")}&fields=id,status&limit=250`)
    for (const p of j.products || []) out[String(p.id)] = p.status
  }
  return out
}

// The photo Google sees for a variant (its own photo, else the product's first photo)
export async function variantImage(store: string, variantId: string) {
  const v = await shopify<{ variant: { product_id: number; image_id: number | null } }>(store, `variants/${variantId}.json`)
  const p = await shopify<{ product: { title: string; images: { id: number; position: number; src: string }[] } }>(store, `products/${v.variant.product_id}.json?fields=id,title,images`)
  const images = [...(p.product.images || [])].sort((a, b) => a.position - b.position)
  const img = images.find((i) => i.id === v.variant.image_id) || images[0]
  if (!img) throw new Error("This product has no photo")
  return { product_id: String(v.variant.product_id), title: p.product.title, image_id: String(img.id), src: img.src }
}

// GMC image fix: put a clean photo on every variant that shows the flagged photo (the whole colour),
// in the same spot in the gallery, then delete the flagged photo. Google re-checks within a few days.
export async function replaceVariantImage(store: string, variantId: string, attachment: string, filename: string) {
  type Img = { id: number; position: number; variant_ids: number[]; src: string }
  type Var = { id: number; image_id: number | null; title: string }
  const v = await shopify<{ variant: { id: number; product_id: number; image_id: number | null } }>(store, `variants/${variantId}.json`)
  const pid = String(v.variant.product_id)
  const p = await shopify<{ product: { title: string; images: Img[]; variants: Var[] } }>(store, `products/${pid}.json?fields=id,title,images,variants`)
  const images = [...(p.product.images || [])].sort((a, b) => a.position - b.position)
  // A variant without its own photo shows the product's first photo
  const oldId = v.variant.image_id || images[0]?.id || null
  const usesOld = (x: Var) => (x.image_id || images[0]?.id || null) === oldId
  const variantIds = oldId ? p.product.variants.filter(usesOld).map((x) => x.id) : [v.variant.id]
  const position = images.find((i) => i.id === oldId)?.position
  const created = await shopify<{ image: { id: number; src: string } }>(store, `products/${pid}/images.json`, {
    method: "POST",
    body: { image: { attachment, filename, variant_ids: variantIds, alt: p.product.title, ...(position ? { position } : {}) } },
  })
  if (oldId) await shopify(store, `products/${pid}/images/${oldId}.json`, { method: "DELETE", body: undefined })
  return {
    product_id: pid, title: p.product.title, variants: variantIds.length, variant_ids: variantIds.map(String),
    colours: p.product.variants.filter(usesOld).map((x) => x.title.split(" / ")[0]).filter((c, i, a) => a.indexOf(c) === i),
    old_image_id: oldId ? String(oldId) : null, old_src: images.find((i) => i.id === oldId)?.src || null,
    new_image_id: String(created.image.id), src: created.image.src,
  }
}

export async function accessScopes(store: string): Promise<string[]> {
  const cfg = SHOPIFY_STORES[store]
  const token = cfg ? await getShopifyToken(cfg.domain, cfg.envKey) : null
  if (!cfg || !token) return []
  const res = await fetch(`https://${cfg.domain}/admin/oauth/access_scopes.json`, { headers: { "X-Shopify-Access-Token": token }, cache: "no-store" })
  const j = await res.json().catch(() => ({}))
  return (j.access_scopes || []).map((s: { handle: string }) => s.handle)
}

// settings: variant (size) settings on a live product, e.g. charge taxes / continue selling (owner, 17 Dec 2026:
// "count those size changes to feed %")
export type ChangeKind = "draft" | "publish" | "price" | "title" | "image" | "settings"
export interface ChangeRequest {
  store: string
  product_id: string
  variant_id?: string | null
  title?: string | null
  kind: ChangeKind
  new_value?: string | null // price or title
  reason: string
}

// A draft that is asked for when Shopify has the product off already (someone drafted, archived or deleted it): done, with
// nothing changed (owner, 23 Dec 2026: "1 not applied: Not live in Shopify (status: draft)", "go fix")
const offText = (off: string) => (off === "deleted" ? "Already deleted in Shopify" : off === "archived" ? "Already archived in Shopify" : "Already a draft in Shopify")
class AlreadyOff extends Error { off: string; constructor(off: string) { super(offText(off)); this.off = off } }

async function applyChange(c: ChangeRequest): Promise<{ old_value: string | null; new_value: string | null; title?: string }> {
  if (c.kind === "draft" || c.kind === "publish") {
    const target = c.kind === "draft" ? "draft" : "active"
    const j = await shopify<{ product: { status: string } }>(c.store, `products/${c.product_id}.json?fields=id,status`)
      .catch((e: unknown) => { if (c.kind === "draft" && /Shopify 404/.test(String(e))) throw new AlreadyOff("deleted"); throw e })
    const old = j.product?.status
    if (c.kind === "draft" && (old === "draft" || old === "archived")) throw new AlreadyOff(old)
    if (c.kind === "draft" && old !== "active") throw new Error(`Not live in Shopify (status: ${old || "unknown"})`)
    if (old === target) return { old_value: old, new_value: target }
    await shopify(c.store, `products/${c.product_id}.json`, { method: "PUT", body: { product: { id: Number(c.product_id), status: target } } })
    // Live again = every sales channel and every catalog (owner, 17 Dec 2026)
    if (target === "active") await import("./product-settings").then((m) => m.publishEverywhere(c.store, c.product_id, false))
    return { old_value: old || null, new_value: target }
  }
  if (c.kind === "price") {
    // One price on EVERY variant with one aligned compare-at (max 70% off), read back: setPrice, like every other price
    // change (audit, 20 Dec 2026: this changed only the flagged variant, so the other sizes kept the old price)
    if (!c.new_value || !(Number(c.new_value) > 0)) throw new Error("New price needed")
    // GMC Health rounds to …4.95/…9.95 before it asks; a change queued before that (Google's raw price) isn't written
    if (Math.abs(near495(Number(c.new_value)) - Number(c.new_value)) > 0.005) throw new Error(`${Number(c.new_value).toFixed(2)} isn't a …4.95/…9.95 price: choose it again on GMC Health (Price suggestions)`)
    const j = await shopify<{ product: { title: string; variants: { id: number; price: string }[] } }>(c.store, `products/${c.product_id}.json?fields=id,title,variants`)
    const vs = j.product?.variants || []
    const old = (vs.find((v) => String(v.id) === String(c.variant_id)) || vs[0])?.price ?? null
    const newP = Number(c.new_value)
    // Shopify took only some variants ("Only partly changed"): the price still changed, so it is logged and a running
    // Price Ladder stopped before the error goes on (audit review, 20 Dec 2026), as setPriceLogged does elsewhere
    await import("./product-apply").then((m) => m.setPriceLogged(c.store, c.product_id, Number(old) || newP, newP,
      () => logPriceChange(c, old, newP.toFixed(2), j.product?.title || null)))
    return { old_value: old, new_value: newP.toFixed(2), ...(j.product?.title ? { title: j.product.title } : {}) }
  }
  if (c.kind !== "title") throw new Error(`${c.kind} changes go through their own action`)
  if (!c.new_value) throw new Error("New title needed")
  const j = await shopify<{ product: { title: string } }>(c.store, `products/${c.product_id}.json?fields=id,title`)
  await shopify(c.store, `products/${c.product_id}.json`, { method: "PUT", body: { product: { id: Number(c.product_id), title: c.new_value } } })
  return { old_value: j.product?.title ?? null, new_value: c.new_value }
}

interface Usage { products: Record<string, 1>; drafts: number; outside: number }

// Start of today in Amsterdam as an ISO time with offset, e.g. 2026-11-26T00:00:00+01:00
function amsterdamDayStartIso(day: string) {
  const off = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Amsterdam", timeZoneName: "shortOffset" })
    .formatToParts(new Date(`${day}T12:00:00Z`)).find((p) => p.type === "timeZoneName")?.value || "GMT+1"
  const m = off.match(/GMT([+-])(\d{1,2})/)
  const sign = m ? m[1] : "+", hh = m ? m[2].padStart(2, "0") : "01"
  return `${day}T00:00:00${sign}${hh}:00`
}

// Products published in Shopify today that the dashboard didn't log (e.g. Kopy drafts published
// in Shopify admin): they change the Google feed too, so they count toward the 15%.
// Products that went live today (new imports put live count as feed changes), with title and time for the day log
async function publishedTodayFull(store: string, day: string): Promise<{ id: string; title: string; at: string }[]> {
  if (!isGoogleStore(store)) return []
  try {
    const out: { id: string; title: string; at: string }[] = []
    let path: string | null = `products.json?status=active&published_at_min=${encodeURIComponent(amsterdamDayStartIso(day))}&fields=id,title,published_at&limit=250`
    for (let i = 0; path && i < 5; i++) {
      const j: { products?: { id: number; title?: string; published_at?: string }[] } = await shopify(store, path)
      for (const p of j.products || []) out.push({ id: String(p.id), title: p.title || "", at: p.published_at || "" })
      path = (j.products || []).length === 250 ? `${path.split("&since_id=")[0]}&since_id=${(j.products || [])[249].id}` : null
    }
    return out
  } catch {
    return [] // Shopify unreachable: count only the dashboard's own changes
  }
}
async function publishedToday(store: string, day: string): Promise<string[]> {
  return (await publishedTodayFull(store, day)).map((p) => p.id)
}

// What changed today per Google store, one row per product (the same products the counter counts), newest first
// (owner, 17 Dec 2026: "make it clickable to see what has been done that day and the new product imports live are
// counted right?"). Going live comes from Shopify itself, so products put live anywhere are in it.
// counted false = the read-back right after the change found it missing in Shopify; problem = what the read-back found
export type FeedLogRow = { product_id: string; title: string; at: string; outside: boolean; counted: boolean; changes: { kind: string; old: string | null; new: string | null; by: string | null; at: string | null; reason: string | null; counted: boolean; problem: string | null }[] }
export async function feedLogToday(): Promise<Record<string, FeedLogRow[]>> {
  const day = amsterdamDay()
  const settings = await getSettings()
  const out: Record<string, FeedLogRow[]> = {}
  await Promise.all(settings.map(async (s) => {
    const cols = "product_id,title,kind,old_value,new_value,reason,created_by,applied_at,created_at,status,error"
    const [{ data: applied, error }, { data: missing }, pub] = await Promise.all([
      getServiceClient().from("feed_changes").select(cols).eq("store", s.store).eq("planned_for", day).eq("status", "applied"),
      // Not counted: the read-back right after the change didn't find it in Shopify
      getServiceClient().from("feed_changes").select(cols).eq("store", s.store).eq("planned_for", day).eq("status", "failed").like("error", `${READ_BACK_PREFIX}%`),
      publishedTodayFull(s.store, day),
    ])
    if (error) throw new Error(error.message)
    const data = [...(applied || []), ...(missing || [])]
    const by = new Map<string, FeedLogRow>()
    type FC = { product_id: string; title: string | null; kind: string; old_value: string | null; new_value: string | null; reason: string | null; created_by: string | null; applied_at: string | null; created_at: string; status: string; error: string | null }
    for (const r of (data || []) as FC[]) {
      const at = r.applied_at || r.created_at
      const counted = r.status === "applied"
      const row = by.get(r.product_id) || { product_id: r.product_id, title: r.title || "", at, outside: r.created_by === OUTSIDE_BY, counted: false, changes: [] }
      if (!row.title && r.title) row.title = r.title
      if (at > row.at) row.at = at
      row.outside = row.outside && r.created_by === OUTSIDE_BY
      row.counted = row.counted || counted
      const problem = r.error && r.error.startsWith(READ_BACK_PREFIX) ? r.error.slice(READ_BACK_PREFIX.length) : null
      row.changes.push({ kind: r.kind, old: r.old_value, new: r.new_value, by: r.created_by, at, reason: r.reason, counted, problem })
      by.set(r.product_id, row)
    }
    for (const p of pub) {
      const row = by.get(p.id)
      if (row) { if (!row.changes.some((c) => c.kind === "publish" && c.counted)) row.changes.push({ kind: "publish", old: null, new: null, by: "Shopify", at: p.at, reason: "went live", counted: true, problem: null }); row.counted = true; if (!row.title) row.title = p.title; continue }
      by.set(p.id, { product_id: p.id, title: p.title, at: p.at, outside: true, counted: true, changes: [{ kind: "publish", old: null, new: null, by: "Shopify", at: p.at, reason: "went live", counted: true, problem: null }] })
    }
    out[s.store] = Array.from(by.values()).sort((a, b) => String(b.at).localeCompare(String(a.at)))
  }))
  return out
}

async function usageFor(store: string, day: string): Promise<Usage> {
  const [{ data, error }, published] = await Promise.all([
    getServiceClient().from("feed_changes").select("product_id,kind,created_by").eq("store", store).eq("planned_for", day).eq("status", "applied"),
    publishedToday(store, day),
  ])
  if (error) throw new Error(error.message)
  const u: Usage = { products: {}, drafts: 0, outside: 0 }
  for (const r of data || []) {
    if (!u.products[r.product_id] && r.created_by === OUTSIDE_BY) u.outside++
    u.products[r.product_id] = 1
    if (r.kind === "draft") u.drafts++
  }
  for (const id of published) if (!u.products[id]) { u.products[id] = 1; u.outside++ }
  return u
}
// Who made a change that the hourly Shopify check found (made in Shopify admin, Kopy, an app…)
export const OUTSIDE_BY = "Shopify (outside dashboard)"
const READ_BACK_PREFIX = READ_BACK

// Room left today per Google store: products that can still change (15% rule) and drafts left
// limit/left = the 15% target (what the batch plans); hard/hardLeft = the 20% stop
export type FeedRoom = { limit: number; used: number; left: number; drafts: number; draftsLeft: number; outside: number; pct: number; hard: number; hardLeft: number; hardPct: number }
export async function feedRoomToday(): Promise<Record<string, FeedRoom>> {
  const settings = await getSettings()
  const out: Record<string, FeedRoom> = {}
  await Promise.all(settings.map(async (s) => {
    const limit = dailyLimit(s)
    const u = await usageFor(s.store, amsterdamDay()).catch(() => null)
    if (!u) return
    const used = Object.keys(u.products).length
    out[s.store] = {
      limit, used, left: limit ? Math.max(0, limit - used) : 0, drafts: u.drafts,
      draftsLeft: Math.max(0, s.max_drafts_per_day - u.drafts), outside: u.outside, pct: Math.min(Number(s.feed_change_pct), FEED_HARD_MAX_PCT),
      hard: hardLimit(s), hardLeft: Math.max(0, hardLimit(s) - used), hardPct: FEED_HARD_MAX_PCT,
    }
  }))
  return out
}

export async function usageToday(store: string) {
  const u = await usageFor(store, amsterdamDay())
  return { changed: Object.keys(u.products).length, drafts: u.drafts, outside: u.outside }
}

// cap "target" = plan to 15% (queued changes wait for tomorrow above it); "hard" = a change you start yourself may go up to 20%
const fits = (u: Usage, s: GmcSettings, c: { product_id: string; kind: string }, cap: "target" | "hard" = "target") =>
  (u.products[c.product_id] === 1 || Object.keys(u.products).length < (cap === "hard" ? hardLimit(s) : dailyLimit(s))) &&
  (c.kind !== "draft" || u.drafts < s.max_drafts_per_day)

// name = the product's Shopify title (the name Price Suggestions and the ladders use; Google's title has colour/size in it)
// Returns what could not be saved, null = all saved. It never throws: the new price is in Shopify already, so the change
// itself stays "applied" and the note shows under it on GMC Health (audit, 22 Dec 2026)
async function logPriceChange(c: ChangeRequest, old: string | null, now: string | null, name?: string | null): Promise<string | null> {
  const o = Number(old), n = Number(now)
  if (!(o > 0) || !(n > 0)) return null
  const product_name = name || c.title || c.product_id
  const db = getServiceClient()
  const open: string[] = []
  // Same table as Price Suggestions, so its 7-day cooldown sees this change
  const { error } = await db.from("price_changes").insert({
    product_name, store: c.store, old_price: o, new_price: n,
    change_pct: Math.round(((n - o) / o) * 1000) / 10, rule: "gmc_price_suggestion", status: "applied", applied_at: new Date().toISOString(),
  })
  if (error) open.push(`it isn't saved in the price changes list (${error.message})`)
  // A new price replaces a running Price Ladder for this product, as a saved Price Suggestion does: else its next
  // automatic step would build on the old price (audit, 20 Dec 2026). Found by product id too: a ladder saved under the
  // product's old name kept running (audit, 22 Dec 2026)
  try {
    const ladders = await laddersOf({ store: c.store, name: product_name, ids: [String(c.product_id)] }, ["active", "paused"])
    if (ladders.length) {
      const { error: notStopped } = await db.from("price_ladders").update({ status: "cancelled", updated_at: new Date().toISOString() }).in("id", ladders.map((l) => l.id))
      if (notStopped) throw new Error(notStopped.message)
    }
  } catch (e) {
    open.push(`a Price Ladder of this product may still run: stop it on Price Ladder (${e instanceof Error ? e.message : String(e)})`)
  }
  if (!open.length) return null
  const note = `Price changed, but ${open.join("; ")}`
  console.error(`${c.store} ${product_name}: ${note}`)
  return note
}
// After the read-back, which can save its own problem on the same row: both stay readable
async function saveNote(rowId: number | null, note: string | null) {
  if (!note || rowId == null) return
  const db = getServiceClient()
  const { data } = await db.from("feed_changes").select("error").eq("id", rowId).maybeSingle()
  await db.from("feed_changes").update({ error: [(data as { error: string | null } | null)?.error, note].filter(Boolean).join(" · ") }).eq("id", rowId)
}

// ---- The 15% / 20% feed rule for every other dashboard feature that changes a Google store's feed ----
// (listing title fixes, publishing, imports). Check before the change, log after it, so the
// daily counter on GMC Health includes everything the dashboard changes.
export const isGoogleStore = (store: string) => GMC_STORES.indexOf(store) >= 0

// cap "hard" (default) = a change you start yourself, up to 20%; "target" = automatic changes stay within the 15%
export async function feedRoom(store: string, productId: string, kind: ChangeKind, cap: "target" | "hard" = "hard"): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isGoogleStore(store)) return { ok: true }
  const s = (await getSettings()).find((x) => x.store === store)
  const limit = s ? dailyLimit(s) : 0
  if (!s || !limit) return { ok: false, error: `${store}: the daily feed limit isn't known yet (GMC Health hasn't synced). Sync GMC Health first.` }
  const u = await usageFor(store, amsterdamDay())
  if (cap === "target" && !fits(u, s, { product_id: productId, kind }, "target")) {
    return { ok: false, error: `${store}: today's ${s.feed_change_pct}% feed target is used (${Object.keys(u.products).length}/${limit}). Automatic changes wait until tomorrow.` }
  }
  if (!fits(u, s, { product_id: productId, kind }, "hard")) {
    const used = Object.keys(u.products).length
    return { ok: false, error: `${store}: today's feed changes reached the ${FEED_HARD_MAX_PCT}% maximum (${used}/${hardLimit(s)} products${kind === "draft" ? `, drafts ${u.drafts}/${s.max_drafts_per_day}` : ""}). Never go over ${FEED_HARD_MAX_PCT}%: try again tomorrow.` }
  }
  return { ok: true }
}

export async function logFeedChange(c: { store: string; product_id: string; variant_id?: string | null; title?: string | null; kind: ChangeKind; old_value?: string | null; new_value?: string | null; reason: string }, by = "dashboard") {
  if (!isGoogleStore(c.store)) return
  let rowId: number | null = null
  try {
    const { data } = await getServiceClient().from("feed_changes").insert({
      store: c.store, product_id: c.product_id, variant_id: c.variant_id || null, title: c.title || null, kind: c.kind,
      old_value: c.old_value ?? null, new_value: c.new_value ?? null, reason: c.reason, status: "applied",
      planned_for: amsterdamDay(), applied_at: new Date().toISOString(), created_by: by,
    }).select("id").single()
    rowId = (data as { id: number } | null)?.id ?? null
  } catch { /* logging never stops the change itself */ }
  await readBack(rowId, { store: c.store, product_id: c.product_id, title: c.title ?? null, kind: c.kind, new_value: c.new_value ?? null, reason: c.reason })
}

// Every change is read back from the live store the moment it's made (owner, 18 Dec 2026: "when we change something
// back check it for all things we changed it should be accurate immediate"): a change Shopify doesn't show stops
// counting, and the product's status is up to date on every page at once. Returns the problem when it isn't there.
async function readBack(rowId: number | null, c: { store: string; product_id: string; title: string | null; kind: string; new_value: string | null; reason: string | null }): Promise<string | null> {
  const v = await import("./backcheck").then((m) => m.readBackChange(rowId, { ...c, applied_at: null })).catch(() => null)
  return v && v.notThere ? v.problem : null
}

// "already" = the product was off the store before we came: done, but no feed change and not one of today's drafts
export interface ChangeResult { product_id: string; status: "applied" | "already" | "queued" | "failed" | "skipped"; planned_for?: string; error?: string }

// Every page works from the saved status: put it right, so the product leaves the lists
const seenOff = (c: { store: string; product_id: string; title?: string | null }, off: string): Promise<void> => off === "deleted"
  ? Promise.resolve(getServiceClient().from("feed_snapshot").delete().eq("store", c.store).eq("product_id", c.product_id)).then(() => undefined, () => undefined)
  : import("./backcheck").then((m) => m.readBackChange(null, { store: c.store, product_id: c.product_id, title: c.title || null, kind: "draft", new_value: off, reason: null, applied_at: null }))
    .then(() => undefined, () => undefined)

// Apply now when the store still has room today, otherwise queue for tomorrow
export async function requestChanges(reqs: ChangeRequest[], by: string): Promise<ChangeResult[]> {
  const db = getServiceClient()
  const today = amsterdamDay()
  const settings = await getSettings()
  const usage: Record<string, Usage> = {}
  const out: ChangeResult[] = []
  for (const c of reqs) {
    const s = settings.find((x) => x.store === c.store)
    if (!s) { out.push({ product_id: c.product_id, status: "failed", error: "Not a Google store" }); continue }
    if (!dailyLimit(s)) { out.push({ product_id: c.product_id, status: "failed", error: "Sync GMC first, so the feed size (and the daily limit) is known" }); continue }
    const { data: open } = await db.from("feed_changes").select("id").eq("store", c.store).eq("product_id", c.product_id)
      .eq("kind", c.kind).eq("status", "queued").limit(1)
    if (open && open.length) { out.push({ product_id: c.product_id, status: "skipped", error: "Already queued" }); continue }
    const u = usage[c.store] || (usage[c.store] = await usageFor(c.store, today))
    const base = { store: c.store, product_id: c.product_id, variant_id: c.variant_id || null, title: c.title || null, kind: c.kind, reason: c.reason, created_by: by }
    if (!fits(u, s, c)) {
      const planned = addDays(today, 1)
      await db.from("feed_changes").insert({ ...base, new_value: c.new_value || null, status: "queued", planned_for: planned })
      out.push({ product_id: c.product_id, status: "queued", planned_for: planned })
      continue
    }
    try {
      const r = await applyChange(c)
      const { data: row } = await db.from("feed_changes").insert({ ...base, ...r, status: "applied", planned_for: today, applied_at: new Date().toISOString() }).select("id").single()
      const rowId = (row as { id: number } | null)?.id ?? null
      const note = c.kind === "price" ? await logPriceChange(c, r.old_value, r.new_value, r.title) : null
      u.products[c.product_id] = 1
      if (c.kind === "draft") u.drafts++
      const missing = await readBack(rowId, { store: c.store, product_id: c.product_id, title: c.title || null, kind: c.kind, new_value: r.new_value, reason: c.reason })
      await saveNote(rowId, note)
      out.push(missing ? { product_id: c.product_id, status: "failed", error: `Shopify doesn't show it: ${missing}` } : { product_id: c.product_id, status: "applied", planned_for: today, ...(note ? { error: `${r.title || c.title || c.product_id}: ${note}` } : {}) })
    } catch (e) {
      if (e instanceof AlreadyOff) {
        await seenOff(c, e.off)
        out.push({ product_id: c.product_id, status: "already", error: e.message })
        continue
      }
      const msg = e instanceof Error ? e.message : String(e)
      // Some variants did change (setPrice: "Only partly changed"): the feed changed, so it counts (audit, 20 Dec 2026)
      const partly = /^Only partly changed/.test(msg)
      await db.from("feed_changes").insert({ ...base, new_value: c.new_value || null, status: partly ? "applied" : "failed", planned_for: today, error: msg, ...(partly ? { applied_at: new Date().toISOString() } : {}) })
      if (partly) u.products[c.product_id] = 1
      out.push({ product_id: c.product_id, status: "failed", error: msg })
    }
  }
  return out
}

// Every hour: a waiting draft whose product is off in Shopify already has nothing left to do, so it stops waiting (27 Dec
// 2026: the range swap was finished in Shopify itself, and 189 drafts of Maeve & Shelby kept waiting for "tomorrow").
// Not a feed change. A product Shopify doesn't name is left to the normal run: a short answer isn't a deleted product.
export async function closeDoneDrafts(): Promise<{ closed: number; errors: string[] }> {
  const db = getServiceClient()
  const waiting = await selectAll<{ id: number; store: string; product_id: string }>(db, "feed_changes", "id,store,product_id", (q) => q.eq("status", "queued").eq("kind", "draft"), "id")
  const out = { closed: 0, errors: [] as string[] }
  for (const store of Array.from(new Set(waiting.map((w) => w.store)))) {
    try {
      const mine = waiting.filter((w) => w.store === store)
      const status = await productStatuses(store, Array.from(new Set(mine.map((w) => w.product_id))))
      for (const off of ["draft", "archived"]) {
        const ids = mine.filter((w) => status[w.product_id] === off).map((w) => w.id)
        for (let i = 0; i < ids.length; i += 200) {
          const { error } = await db.from("feed_changes").update({ status: "cancelled", planned_for: amsterdamDay(), error: offText(off) }).in("id", ids.slice(i, i + 200)).eq("status", "queued")
          if (error) throw new Error(error.message)
          out.closed += ids.slice(i, i + 200).length
        }
      }
    } catch (e) { out.errors.push(`${store}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return out
}

// Cron: apply queued changes that are due, as far as today's limit allows; the rest move a day
export async function processQueue() {
  const db = getServiceClient()
  const today = amsterdamDay()
  const settings = await getSettings()
  const { data, error } = await db.from("feed_changes").select("*").eq("status", "queued").lte("planned_for", today).order("created_at")
  if (error) throw new Error(error.message)
  const usage: Record<string, Usage> = {}
  let applied = 0, moved = 0, failed = 0
  for (const row of data || []) {
    const s = settings.find((x) => x.store === row.store)
    const u = usage[row.store] || (usage[row.store] = await usageFor(row.store, today))
    if (!s || !dailyLimit(s) || !fits(u, s, row)) {
      await db.from("feed_changes").update({ planned_for: addDays(today, 1) }).eq("id", row.id)
      moved++
      continue
    }
    const c: ChangeRequest = { store: row.store, product_id: row.product_id, variant_id: row.variant_id, title: row.title, kind: row.kind, new_value: row.new_value, reason: row.reason }
    try {
      const r = await applyChange(c)
      await db.from("feed_changes").update({ ...r, status: "applied", planned_for: today, applied_at: new Date().toISOString() }).eq("id", row.id)
      const note = c.kind === "price" ? await logPriceChange(c, r.old_value, r.new_value, r.title) : null
      u.products[row.product_id] = 1
      if (row.kind === "draft") u.drafts++
      if (await readBack(row.id, { store: c.store, product_id: c.product_id, title: c.title || null, kind: c.kind, new_value: r.new_value, reason: c.reason })) failed++
      else applied++
      await saveNote(row.id, note)
    } catch (e) {
      if (e instanceof AlreadyOff) {
        // Not "applied" (that counts in the feed) and not "failed": the draft isn't needed any more
        await db.from("feed_changes").update({ status: "cancelled", planned_for: today, error: e.message }).eq("id", row.id)
        await seenOff(c, e.off)
        continue
      }
      const msg = e instanceof Error ? e.message : String(e)
      const partly = /^Only partly changed/.test(msg) // some variants changed: it counts in the feed (audit, 20 Dec 2026)
      await db.from("feed_changes").update({ status: partly ? "applied" : "failed", planned_for: today, error: msg, ...(partly ? { applied_at: new Date().toISOString() } : {}) }).eq("id", row.id)
      if (partly) u.products[row.product_id] = 1
      failed++
    }
  }
  return { applied, moved_to_tomorrow: moved, failed }
}

// The morning run in plain words when waiting changes failed (also one that was only partly done); null = none did.
// Changes that wait for tomorrow's places are no failure. Not too long: the sidebar shows 120 characters.
export const queueProblem = (q: { applied: number; failed: number }): string | null =>
  q.failed ? `${q.failed} of ${q.applied + q.failed} waiting feed change${q.applied + q.failed === 1 ? "" : "s"} failed. The reason is on GMC Health, tab Change log.` : null

// Short "how to fix" per type of GMC issue (my notes, based on Google's help pages; Google's own
// resolution text and help link are shown next to it)
export function howToFix(code: string, description: string | null): string {
  const t = `${code} ${description || ""}`.toLowerCase()
  if (/counterfeit/.test(t)) return "Policy: counterfeit goods. Don't appeal unless you can prove the item is genuine. Draft the product (Draft now tab); repeated strikes can suspend the account."
  if (/price/.test(t) && /mismatch|differ|incorrect/.test(t)) return "Feed price differs from the product page. Check the sale/compare-at price, currency and the Simprosys sync, then wait for Google to re-crawl."
  if (/availability|out of stock|stock/.test(t)) return "Stock on the page and in the feed differ. Check Shopify inventory and the Simprosys sync."
  if (/image/.test(t)) return "Replace the main image: no text, logos, watermarks or borders; at least 250×250 px for apparel; product clearly shown."
  if (/gtin|identifier|mpn|brand/.test(t)) return "Product identifiers: add brand + MPN, or set identifier_exists = no in Simprosys when there is no GTIN."
  if (/landing|page|crawl|url|redirect/.test(t)) return "Product page can't be reached: check that it loads, isn't password-protected and doesn't redirect to another page."
  if (/shipping|delivery/.test(t)) return "Shipping is missing or wrong for this country. Check the shipping settings in Merchant Center."
  if (/size|color|colour|gender|age_group|age group|apparel/.test(t)) return "Apparel attribute missing: fill size, colour, gender and age group in Simprosys."
  if (/title|description|capital|promotional/.test(t)) return "Title or description breaks the rules: no promo words, ALL CAPS or claims. Fix it in Shopify/Simprosys."
  if (/policy|misrepresentation|claim|restricted|adult|dangerous/.test(t)) return "Policy issue: read Google's note below, fix the product page or listing, then request a review in Merchant Center."
  return "See Google's resolution and help link below."
}
