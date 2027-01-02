import { memo, forget } from "@/lib/memo"
import { NextRequest, NextResponse } from "next/server"
import { unstable_cache } from "next/cache"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { daysAgo } from "@/lib/product-complaints"
import { fetchLatestEurRatesStrict, STORE_CURRENCY } from "@/lib/currency"
import { loadRulePrices } from "@/lib/rule-prices"
import { merchantConfigured, serviceAccountEmail, registerGcp } from "@/lib/merchant-api"
import {
  GMC_STORES, amsterdamDay, mondayOf, getSettings, dailyLimit, hardLimit, FEED_HARD_MAX_PCT, FEED_TARGET_PCT, usageToday, syncStore, markSyncError, clearMerchantData,
  isCounterfeit, blocksShopping, accountWideCodes, ACCOUNT_FIX, onlyLiveProducts, disapprovedProducts, replaceVariantImage, variantImage, productStatuses, accessScopes, requestChanges, howToFix, feedRoom, logFeedChange, loadFeedGap, type GmcSettings, type ChangeRequest, type ChangeResult,
} from "@/lib/gmc-health"
import { gmcSuggestedPrice, cogsPctOf } from "@/lib/sale-cap"
import { productStats30d, storeUnits30d } from "@/lib/gmc-health-stats"
import { unreadText, type StatsRead } from "@/lib/product-stats"
import { packIssues } from "@/lib/gmc-issues"
import { analyseOverlay, analyseOverlayData, generateProductPhoto } from "@/lib/gmc-image-fix"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// Only a complete read is kept for the hour (audit, 22 Dec 2026: a store Shopify didn't answer for showed 0 sales everywhere)
class StatsNotComplete { read: StatsRead; constructor(read: StatsRead) { this.read = read } }
const cachedStats = unstable_cache(async () => {
  const read = await productStats30d()
  if (unreadText(read)) throw new StatsNotComplete(read)
  return read.stats
}, ["gmc-health-stats-v2"], { revalidate: 3600 })
const cachedScopes = unstable_cache(async () => {
  const out: Record<string, boolean> = {}
  for (const s of GMC_STORES) out[s] = (await accessScopes(s).catch(() => [] as string[])).indexOf("write_products") >= 0
  return out
}, ["gmc-health-scopes"], { revalidate: 3600 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function selectAll(table: string, build: (q: any) => any, max = 10000, columns = "*") {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = []
  // 5 pages of 1,000 at a time (one after another, the 9,000+ GMC issues took ~10 pages x ~0.7 s; 16 Dec 2026).
  // Same rows in the same order: pages are put back in order and reading stops at the first short page.
  for (let i = 0; i < max; i += 5000) {
    const starts = [0, 1, 2, 3, 4].map((k) => i + k * 1000).filter((st) => st < max)
    const pages = await Promise.all(starts.map((st) => build(getServiceClient().from(table).select(columns)).range(st, st + 999)))
    let short = false
    for (const { data, error } of pages) {
      if (error) throw new Error(error.message)
      if (short) continue
      out.push(...(data || []))
      if (!data || data.length < 1000) short = true
    }
    if (short) break
  }
  return out
}

// Only the columns GMC Health uses (contexts for the Shopping filter only, not sent to the page)
const ISSUE_COLUMNS = "store,offer_id,issue_code,product_id,variant_id,title,description,detail,resolution,attribute,countries,documentation,first_seen,contexts"
interface PriceRow {
  store: string; offer_id: string; product_id: string | null; variant_id: string | null; title: string | null
  price: number; suggested_price: number; currency: string; clicks: number | null; conversions: number | null
  effectiveness: string | null; cogs_local: number | null; cogs_source: string | null
  cog_pct_now: number | null; cog_pct_new: number | null; status: "ok" | "blocked" | "no_cogs"
}

// Google's lower-price suggestions with the COG% each new price would reach.
// COGS (USD) comes from the 90-day product catalog and is converted to the price's currency. USAdrop's quote goes over it,
// as on Product Actions: on the billed price a lower price passed here that Product Actions had to raise again (31 Dec 2026).
async function buildPriceRows(settings: GmcSettings[], origin: string, cookie: string): Promise<{ rows: PriceRow[]; error: string | null }> {
  // Google refreshes these once a day (synced once a day per store): kept 10 minutes in memory
  const insights = await memo("gmc-price-insights", 600_000, () => selectAll("gmc_price_insights", (q) => q.order("store")))
  if (!insights.length) return { rows: [], error: null }
  const errors: string[] = []
  let cogs: Record<string, { usd: number; source: string }> = {}
  try {
    const r = await fetch(`${origin}/api/product-catalog?store=all&from=${daysAgo(89)}&to=${daysAgo(0)}`, { headers: { cookie }, cache: "no-store", signal: AbortSignal.timeout(40000) })
    const j = await r.json()
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
    for (const p of j.products || []) {
      if (p.cogs_usd == null || !(p.cogs_usd > 0)) continue
      for (const id of p.product_ids || []) cogs[`${p.store}|${id}`] = { usd: p.cogs_usd, source: p.cogs_source }
    }
  } catch (e) {
    errors.push(`COGS couldn't be loaded: ${e instanceof Error ? e.message : String(e)}`)
  }
  const rule = await loadRulePrices(true)
  // Not read = no cost is sure, so no price is "OK to apply"
  if (rule.error) { cogs = {}; errors.push(`USAdrop's prices couldn't be read, so no suggestion can be checked: ${rule.error}`) }
  else for (const r of rule.rows) if (r.price_usd > 0) cogs[`${r.store}|${r.product_id}`] = { usd: r.price_usd, source: "usadrop" }
  const usdTo: Record<string, number> = { USD: 1 }
  try {
    const rates = await fetchLatestEurRatesStrict()
    Object.assign(usdTo, { EUR: 1 / rates.USD, GBP: rates.GBP / rates.USD, AUD: rates.AUD / rates.USD })
  } catch (e) {
    errors.push(`${e instanceof Error ? e.message : String(e)}: only the US dollar prices can be checked`)
  }
  const rows: PriceRow[] = insights.map((x) => {
    const s = settings.find((y) => y.store === x.store)
    const cur = x.currency || STORE_CURRENCY[x.store] || "EUR"
    const c = x.product_id ? cogs[`${x.store}|${x.product_id}`] : undefined
    const local = c && usdTo[cur] ? c.usd * usdTo[cur] : null
    const pctNew = local != null ? Math.round((local / Number(x.suggested_price)) * 1000) / 10 : null
    const pctNow = local != null ? Math.round((local / Number(x.price)) * 1000) / 10 : null
    const max = Number(s?.max_cog_pct ?? 30)
    return {
      store: x.store, offer_id: x.offer_id, product_id: x.product_id, variant_id: x.variant_id, title: x.title,
      price: Number(x.price), suggested_price: Number(x.suggested_price), currency: cur,
      clicks: x.predicted_clicks_change, conversions: x.predicted_conversions_change, effectiveness: x.effectiveness,
      cogs_local: local != null ? Math.round(local * 100) / 100 : null, cogs_source: c?.source ?? null,
      cog_pct_now: pctNow, cog_pct_new: pctNew,
      status: pctNew == null ? "no_cogs" : pctNew <= max ? "ok" : "blocked",
    }
  })
  return { rows, error: errors.join(" · ") || null }
}

export async function GET(req: NextRequest) {
  try {
    const db = getServiceClient()
    const today = amsterdamDay()
    const settings = await getSettings()
    // Light: only today's feed change counter per store (for the confirm dialogs on other pages)
    if (req.nextUrl.searchParams.has("usage")) {
      const usage = await Promise.all(settings.map(async (s) => ({ store: s.store, limit: dailyLimit(s), hard_limit: hardLimit(s), max_drafts: s.max_drafts_per_day, ...(await usageToday(s.store)) })))
      return NextResponse.json({ today, stores: usage })
    }
    // Google's price suggestions and the change log come on their own, after the page is there (2.9 MB of the 6.8 MB)
    const part = req.nextUrl.searchParams.get("part")
    // Live products that are not in Google: what the last Merchant Center sync saved (Product Launch; owner, 2 Jan 2027)
    if (part === "feed-gap") return NextResponse.json(await loadFeedGap(settings))
    if (part === "price") {
      const price = await buildPriceRows(settings, req.nextUrl.origin, req.headers.get("cookie") || "")
      return NextResponse.json({ price_rows: price.rows, price_error: price.error })
    }
    if (part === "log") return NextResponse.json({ changes: await selectAll("feed_changes", (q) => q.gte("planned_for", daysAgo(14)).order("created_at", { ascending: false }), 2000) })
    const [issues, changes, queued] = await Promise.all([
      // Kept 2 minutes in memory (the page reloads every few minutes; 9,000+ full rows each time was most of the Supabase egress, 15 Dec 2026)
      memo("gmc-health-issues", 120_000, () => selectAll("gmc_issues", (q) => q.is("resolved_on", null).eq("severity", "DISAPPROVED").not("issue_code", "like", "pending%").order("first_seen"), 10000, ISSUE_COLUMNS)).then((r) => onlyLiveProducts(r.filter(blocksShopping))),
      selectAll("feed_changes", (q) => q.gte("planned_for", daysAgo(14)).order("created_at", { ascending: false }), 2000),
      selectAll("feed_changes", (q) => q.eq("status", "queued")),
    ])
    const acct = await accountWideCodes(issues)
    // First sync day per store never changes once set: read once an hour
    const firstSync = await memo("gmc-first-sync", 3_600_000, async () => {
      const out: Record<string, string> = {}
      for (const s of GMC_STORES) {
        const { data } = await db.from("gmc_issues").select("first_seen").eq("store", s).order("first_seen").limit(1)
        if (data?.[0]) out[s] = data[0].first_seen
      }
      return out
    })
    const stores = await Promise.all(settings.map(async (s) => ({
      ...s,
      limit: dailyLimit(s),
      ...(await usageToday(s.store)),
      queued: queued.filter((q) => q.store === s.store).length,
      pending_review: Number(((await db.from("sync_status").select("result").eq("key", `gmc-pending:${s.store}`).maybeSingle()).data?.result as { products?: number } | null)?.products) || 0,
    })))

    let stats: Record<string, { spend: number; units: number; revenue_eur: number }> = {}
    let statsError: string | null = null
    if (issues.length) {
      try { stats = await cachedStats() } catch (e) {
        // What was read still shows; a store without its sales has no numbers, and without Google's spend there are none
        if (e instanceof StatsNotComplete) { statsError = unreadText(e.read); stats = e.read.spendError ? {} : e.read.stats }
        else statsError = e instanceof Error ? e.message : String(e)
      }
    }

    // Counterfeit: one row per product, with its Shopify status and whether a draft is already logged
    const cf: Record<string, { store: string; product_id: string; title: string | null; offers: string[]; first_seen: string; description: string | null }> = {}
    for (const i of issues) {
      if (!isCounterfeit(i) || !i.product_id) continue
      const k = `${i.store}|${i.product_id}`
      const ex = cf[k]
      if (ex) { if (ex.offers.indexOf(i.offer_id) < 0) ex.offers.push(i.offer_id); if (i.first_seen < ex.first_seen) ex.first_seen = i.first_seen; continue }
      cf[k] = { store: i.store, product_id: i.product_id, title: i.title, offers: [i.offer_id], first_seen: i.first_seen, description: i.description }
    }
    const cfList = Object.keys(cf).map((k) => cf[k])
    const statuses: Record<string, string> = {}
    let statusError: string | null = null
    for (const s of GMC_STORES) {
      const ids = cfList.filter((c) => c.store === s).map((c) => c.product_id)
      if (!ids.length) continue
      try {
        const st = await productStatuses(s, ids)
        for (const id of Object.keys(st)) statuses[`${s}|${id}`] = st[id]
      } catch (e) { statusError = e instanceof Error ? e.message : String(e) }
    }
    const draftLog = changes.filter((c) => c.kind === "draft" && (c.status === "queued" || c.status === "applied"))
    const counterfeit = cfList.map((c) => {
      const log = draftLog.find((d) => d.store === c.store && d.product_id === c.product_id)
      return { ...c, shopify_status: statuses[`${c.store}|${c.product_id}`] || null, draft: log ? { status: log.status, planned_for: log.planned_for } : null, stats: stats[`${c.store}|${c.product_id}`] || null }
    })

    const scopes = await cachedScopes().catch(() => ({} as Record<string, boolean>))

    return NextResponse.json({
      configured: merchantConfigured(),
      service_account: serviceAccountEmail(),
      today, monday: mondayOf(today),
      stores: stores.map((s) => ({ ...s, write_products: scopes[s.store] ?? null, first_sync: firstSync[s.store] || null })),
      issues: packIssues(issues.map((i) => ({ ...i, account: acct.has(`${i.store}|${i.issue_code}`), fix: acct.has(`${i.store}|${i.issue_code}`) ? ACCOUNT_FIX : howToFix(i.issue_code, i.description), counterfeit: isCounterfeit(i), stats: i.product_id ? stats[`${i.store}|${i.product_id}`] || null : null }))),
      stats_error: statsError,
      counterfeit, status_error: statusError,
      // Live products that are not in Google, per store (lib/feed-gap.ts). null = not known, never "all in Google"
      feed_gap: await loadFeedGap(settings).then((g) => g.feed_gap, () => null),
      // Of the change log only what the lists need: how many, and which products already have a draft, photo or price change
      change_counts: Object.fromEntries(GMC_STORES.map((s) => [s, changes.filter((c) => c.store === s).length])),
      change_marks: changes.filter((c) => ["draft", "image", "price"].includes(c.kind) && (c.status === "queued" || c.status === "applied"))
        .map((c) => ({ store: c.store, product_id: c.product_id, kind: c.kind, status: c.status, planned_for: c.planned_for, applied_at: c.applied_at, new_value: c.kind === "image" ? c.new_value : null })),
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const missing = /gmc_|feed_changes/.test(msg) && /not find|does not exist|schema cache/i.test(msg)
    return NextResponse.json({ error: missing ? "The GMC Health tables don't exist yet. Run supabase/gmc-health.sql in Supabase." : msg }, { status: 500 })
  }
}

// Owner actions: settings, sync, register, draft, price, cancel
export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = await req.json().catch(() => ({}))
  const db = getServiceClient()
  forget("gmc-") // any action here can change the issues: the next read is fresh
  try {
    if (b.action === "settings") {
      if (GMC_STORES.indexOf(b.store) < 0) return NextResponse.json({ error: "Unknown store" }, { status: 400 })
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
      let was: string | null = null
      if (b.merchant_id !== undefined) {
        const { data: cur, error: curErr } = await db.from("gmc_settings").select("merchant_id").eq("store", b.store).maybeSingle()
        if (curErr) throw new Error(curErr.message)
        was = (cur as { merchant_id: string | null } | null)?.merchant_id ?? null
        const id = String(b.merchant_id || "").replace(/\D/g, "")
        patch.merchant_id = id || null
      }
      if (b.max_cog_pct !== undefined) { const v = Number(b.max_cog_pct); if (!(v > 0 && v < 100)) return NextResponse.json({ error: "COG% must be between 0 and 100" }, { status: 400 }); patch.max_cog_pct = v }
      if (b.feed_change_pct !== undefined) { const v = Number(b.feed_change_pct); if (!(v > 0 && v <= FEED_HARD_MAX_PCT)) return NextResponse.json({ error: `Feed target must be between 0 and ${FEED_HARD_MAX_PCT}% (never over ${FEED_HARD_MAX_PCT}%)` }, { status: 400 }); patch.feed_change_pct = v }
      if (b.max_drafts_per_day !== undefined) { const v = Math.round(Number(b.max_drafts_per_day)); if (!(v >= 0)) return NextResponse.json({ error: "Max drafts must be 0 or more" }, { status: 400 }); patch.max_drafts_per_day = v }
      // A store added later (Helen Downey) has no row yet: update() would change nothing, so create it
      const { data: hit, error } = await db.from("gmc_settings").update(patch).eq("store", b.store).select("store")
      if (error) throw new Error(error.message)
      if (!hit?.length) {
        const { error: e2 } = await db.from("gmc_settings").insert({ store: b.store, max_cog_pct: 30, feed_change_pct: FEED_TARGET_PCT, max_drafts_per_day: 50, ...patch })
        if (e2) throw new Error(e2.message)
      }
      // Unlinked, or another account linked: the old account's rejections go. Saving "none" again finishes a clean-up that
      // stopped halfway
      if (b.merchant_id !== undefined && (!patch.merchant_id || patch.merchant_id !== was)) return NextResponse.json({ ok: true, ...(await clearMerchantData(b.store)) })
      return NextResponse.json({ ok: true })
    }
    if (b.action === "sync") {
      const settings = (await getSettings()).filter((s) => s.merchant_id)
      if (!settings.length) return NextResponse.json({ error: "Fill in the Merchant Center IDs first" }, { status: 400 })
      const results = await Promise.all(settings.map((s) => syncStore(s).catch(async (e) => {
        const msg = e instanceof Error ? e.message : String(e)
        await markSyncError(s.store, msg)
        return { store: s.store, error: msg }
      })))
      return NextResponse.json({ ok: true, results })
    }
    if (b.action === "register") {
      const s = (await getSettings()).find((x) => x.store === b.store)
      const email = String(b.email || "").trim()
      if (!s?.merchant_id) return NextResponse.json({ error: "Fill in this store's Merchant Center ID first" }, { status: 400 })
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return NextResponse.json({ error: "That email doesn't look right" }, { status: 400 })
      await registerGcp(s.merchant_id, email || null)
      return NextResponse.json({ ok: true })
    }
    if (b.action === "draft") {
      const items: { store: string; product_id: string; title?: string }[] = Array.isArray(b.items) ? b.items.slice(0, 200) : []
      // Only products with an open counterfeit disapproval
      const ok: typeof items = []
      for (const it of items) {
        const { data } = await db.from("gmc_issues").select("issue_code,description").eq("store", it.store)
          .eq("product_id", String(it.product_id)).is("resolved_on", null)
        if ((data || []).some((d) => isCounterfeit(d))) ok.push(it)
      }
      const results = await requestChanges(ok.map((it) => ({ store: it.store, product_id: String(it.product_id), title: it.title || null, kind: "draft" as const, reason: "GMC: counterfeit" })), "owner")
      return NextResponse.json({ ok: true, results, skipped: items.length - ok.length })
    }
    if (b.action === "price") {
      const items: { store: string; offer_id: string }[] = Array.isArray(b.items) ? b.items.slice(0, 200) : []
      const settings = await getSettings()
      const { rows, error: unread } = await buildPriceRows(settings, req.nextUrl.origin, req.headers.get("cookie") || "")
      const allowed = items.map((it) => rows.find((r) => r.store === it.store && r.offer_id === it.offer_id)).filter((r): r is PriceRow => !!r && r.status === "ok" && !!r.product_id && !!r.variant_id)
      if (!allowed.length && unread) return NextResponse.json({ error: `Nothing changed. ${unread}` }, { status: 502 })
      // The owner's price rules (audit, 20 Dec 2026): Google's raw price goes to the nearest …4.95/…9.95, rounded up only
      // when COGS would go over 32% (or the store's lower max); then setPrice puts it on every variant with one aligned
      // compare-at (max 70% off). A row that can't meet that is refused with the reason.
      const refused: ChangeResult[] = []
      const byProduct = new Map<string, { price: number; req: ChangeRequest }>()
      for (const r of allowed) {
        const label = r.title || r.product_id
        const shopCur = STORE_CURRENCY[r.store]
        if (shopCur && r.currency !== shopCur) { refused.push({ product_id: r.product_id as string, status: "failed", error: `${label}: Google's price is in ${r.currency}, the store sells in ${shopCur}` }); continue }
        const max = Math.min(32, Number(settings.find((x) => x.store === r.store)?.max_cog_pct ?? 30))
        const p = gmcSuggestedPrice(r.suggested_price, r.price, r.cogs_local, max)
        if ("error" in p) { refused.push({ product_id: r.product_id as string, status: "failed", error: `${label}: not applied, ${p.error}` }); continue }
        // One price per product: two sizes of the same product with a suggestion get one change, the higher price
        const k = `${r.store}|${r.product_id}`
        const prev = byProduct.get(k)
        if (prev && prev.price >= p.price) continue
        byProduct.set(k, { price: p.price, req: {
          store: r.store, product_id: r.product_id as string, variant_id: r.variant_id, title: r.title, kind: "price" as const,
          new_value: p.price.toFixed(2), reason: `GMC price suggestion ${r.suggested_price.toFixed(2)} → ${p.price.toFixed(2)}${r.cogs_local != null ? ` (COG% ${cogsPctOf(r.cogs_local, p.price)}%)` : ""}`,
        } })
      }
      const reqs = Array.from(byProduct.values()).map((x) => x.req)
      const results = [...refused, ...(await requestChanges(reqs, "owner"))]
      return NextResponse.json({ ok: true, results, skipped: items.length - allowed.length + (allowed.length - refused.length - reqs.length) })
    }
    if (b.action === "draft-disapproved") {
      // Coach Kevin: disapproved in GMC + 0 sales → draft (never delete). Has sales → fix the photo.
      const items: { store: string; product_id: string; title?: string }[] = Array.isArray(b.items) ? b.items.slice(0, 200) : []
      const open = await disapprovedProducts()
      const units: Record<string, Record<string, number>> = {}
      const reqs: { store: string; product_id: string; title: string | null; kind: "draft"; reason: string }[] = []
      const skipped: string[] = []
      for (const it of items) {
        const pid = String(it.product_id || "")
        const d = open.find((x) => x.store === it.store && x.product_id === pid)
        if (!d) { skipped.push(`${it.title || pid}: no open disapproval`); continue }
        if (d.account) { skipped.push(`${d.title}: account problem, fix the store in Merchant Center instead of drafting`); continue }
        if (!units[it.store]) units[it.store] = await storeUnits30d(it.store) // throws if sales can't be read fully
        const sold = units[it.store][pid] || 0
        if (sold > 0) { skipped.push(`${d.title}: ${sold} sold in 30 days, fix the photo instead`); continue }
        reqs.push({ store: it.store, product_id: pid, title: d.title, kind: "draft", reason: `GMC disapproved (${d.reasons.join(", ") || d.codes.join(", ")}), 0 sales in 30 days` })
      }
      const results = await requestChanges(reqs, "owner")
      return NextResponse.json({ ok: true, results, skipped: skipped.length, skipped_reasons: skipped })
    }
    if (b.action === "analyse-image") {
      // Step 1 of "Fix automatically": can the overlay be cropped off? (never brand watermarks)
      if (GMC_STORES.indexOf(b.store) < 0) return NextResponse.json({ error: "Unknown store" }, { status: 400 })
      const variantId = String(b.variant_id || "").replace(/\D/g, "")
      if (!variantId) return NextResponse.json({ error: "variant_id required" }, { status: 400 })
      const img = await variantImage(b.store, variantId)
      const verdict = await analyseOverlay(img.src)
      return NextResponse.json({ ok: true, ...img, ...verdict })
    }
    if (b.action === "generate-image") {
      // Generate photo: a photo the user owns → Gemini on-model studio shot in this colour (preview only)
      if (GMC_STORES.indexOf(b.store) < 0) return NextResponse.json({ error: "Unknown store" }, { status: 400 })
      const source = String(b.image || "")
      if (!/^[A-Za-z0-9+/=]+$/.test(source) || source.length < 2000) return NextResponse.json({ error: "No valid photo received" }, { status: 400 })
      if (source.length > 4_000_000) return NextResponse.json({ error: "Photo too large (max ~3 MB)" }, { status: 400 })
      const src = await analyseOverlayData(source)
      if (src.kind === "brand_watermark") return NextResponse.json({ error: `This photo has another brand's watermark (${src.overlay}). Start from a photo you own: a sample shot or your supplier's clean photo.` }, { status: 400 })
      const out = await generateProductPhoto(source, { title: String(b.title || "").slice(0, 200), colour: b.colour ? String(b.colour).slice(0, 40) : null })
      return NextResponse.json({ ok: true, ...out })
    }
    if (b.action === "replace-image") {
      // Fix for image disapprovals: a clean photo for the flagged variant's whole colour
      if (GMC_STORES.indexOf(b.store) < 0) return NextResponse.json({ error: "Unknown store" }, { status: 400 })
      const variantId = String(b.variant_id || "").replace(/\D/g, "")
      const image = String(b.image || "")
      if (!variantId) return NextResponse.json({ error: "variant_id required" }, { status: 400 })
      if (!/^[A-Za-z0-9+/=]+$/.test(image) || image.length < 2000) return NextResponse.json({ error: "No valid image received" }, { status: 400 })
      if (image.length > 4_000_000) return NextResponse.json({ error: "Image too large (max ~3 MB)" }, { status: 400 })
      const { data: open } = await db.from("gmc_issues").select("product_id,title").eq("store", b.store).eq("variant_id", variantId).is("resolved_on", null).limit(1)
      if (!open?.length) return NextResponse.json({ error: "This variant has no open GMC issue" }, { status: 400 })
      const pid = String(open[0].product_id)
      // GMC pre-check: the new photo must be clean. Another brand's watermark is never accepted;
      // other overlays can be overridden after a warning (Claude can be wrong).
      const check = await analyseOverlayData(image)
      if (check.kind === "brand_watermark") return NextResponse.json({ error: `This photo has another brand's watermark (${check.overlay}). Use a photo you own.`, code: "brand" }, { status: 400 })
      if (check.kind !== "none" && !b.override) return NextResponse.json({ error: `Google will likely reject this photo too: ${check.overlay}.`, code: "overlay" }, { status: 409 })
      const room = await feedRoom(b.store, pid, "image")
      if (!room.ok) return NextResponse.json({ error: room.error }, { status: 429 })
      const filename = String(b.filename || "photo.jpg").toLowerCase().replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").slice(0, 100)
      const r = await replaceVariantImage(b.store, variantId, image, filename)
      await logFeedChange({ store: b.store, product_id: r.product_id, variant_id: variantId, title: r.title, kind: "image",
        old_value: r.old_image_id ? `photo ${r.old_image_id}${r.old_src ? ` ${r.old_src.split("?")[0]}` : ""}` : null, new_value: `photo ${r.new_image_id} on variants ${r.variant_ids.join(",")}`, reason: `GMC fix: new photo for ${r.colours.join(", ") || "variant"} (${r.variants} variants)` }, "owner")
      return NextResponse.json({ ok: true, ...r })
    }
    if (b.action === "log") {
      // A change made outside GMC Health (e.g. a price applied from Price Suggestions / Ladder)
      if (GMC_STORES.indexOf(b.store) < 0) return NextResponse.json({ ok: true, skipped: "not a Google store" })
      const kind = ["price", "title", "draft", "publish"].indexOf(b.kind) >= 0 ? b.kind : "price"
      const pid = String(b.product_id || "").slice(0, 200)
      // Only a real Shopify product id can be read back; a name (Price Suggestions only logs the price, it doesn't
      // change Shopify) isn't counted: the Shopify check counts it once the price really changes there (18 Dec 2026)
      if (!/^\d+$/.test(pid)) return NextResponse.json({ ok: true, skipped: "no Shopify product id: counted once Shopify shows the change" })
      const room = await feedRoom(b.store, pid, kind)
      if (!room.ok) return NextResponse.json({ error: room.error }, { status: 429 })
      await logFeedChange({ store: b.store, product_id: pid, title: b.title ? String(b.title).slice(0, 300) : null, kind, old_value: b.old_value ?? null, new_value: b.new_value ?? null, reason: String(b.reason || "Logged from another page").slice(0, 200) }, "owner")
      return NextResponse.json({ ok: true })
    }
    if (b.action === "cancel") {
      const { error } = await db.from("feed_changes").update({ status: "cancelled" }).eq("id", Number(b.id)).eq("status", "queued")
      if (error) throw new Error(error.message)
      return NextResponse.json({ ok: true })
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
