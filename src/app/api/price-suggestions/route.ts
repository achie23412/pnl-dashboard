import { unstable_cache } from "next/cache"
import { end495, near495, cogsPrice, cogsPctOf, inCogsBand, bandTop, evenSteps, isNewQuote, bandFixAllowed, gridPrice, onGrid } from "@/lib/sale-cap"
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { SESSION_COOKIE } from "@/lib/session"
import { TRANSACTION_FEE_RATE } from "@/lib/constants"
import { STORE_CURRENCY, fetchLatestEurRatesStrict } from "@/lib/currency"
import { liveCompareAt, compareAtPlan, normTitle } from "@/lib/compare-at"
import { loadUsadropPrices, type UsadropPrice } from "@/lib/usadrop-prices"
import { loadRulePrices } from "@/lib/rule-prices"
import { loadSlackCosts, type SlackCost } from "@/lib/slack-costs"
import { waitsForQuote } from "@/lib/price-ladder-check"
import { selectAll } from "@/lib/opportunity-db"
import { allIds, alreadySaved, copyAddsMargin, lastMove, liveOf, priceWait, sameProduct, WAIT_DAYS, type Who } from "@/lib/product-match"
import { copiesMade, idsByName, laddersOf, priceMoves, weekAgo } from "@/lib/product-match-server"
import { catalogNotComplete, noGoogleAdvice } from "@/lib/catalog-save"
import { soldListPrice } from "@/lib/list-price"

export const maxDuration = 60

interface CatalogProduct {
  product_name: string
  store: string
  cogs_usd: number | null
  retail_price: string
  cog_pct: string
  category: string
  units_sold: number
  sales_revenue: number
  list_revenue?: number // the same sales before discount, only when a discount was given
  cogs_source: string
  ad_spend: number
  roas: number
  be_roas: number | null
  product_ids?: string[]
}

interface StoreSummary {
  store: string
  revenue: number
  ad_spend: number
  roas: number | null
  be_roas: number | null
}

export interface LadderStepDetail {
  step: number
  price: number
  change_pct: number
  cogs_pct: number | null
  estimated_date: string
}

export interface PriceSuggestion {
  product_name: string
  store: string
  // The exact Shopify product(s): the title alone can match two products after a GMC SEO rename (owner, 16 Dec 2026:
  // two S&A raises kept failing "not found in Shopify")
  product_ids?: string[]
  current_price: number
  suggested_price: number
  change_pct: number
  rule: string
  rule_id: string
  reason: string
  priority: "high" | "normal" | "low"
  metrics: {
    roas: number
    be_roas: number | null
    units_sold: number
    ad_spend: number
    cogs_usd: number | null
    cogs_local: number | null // COGS per unit in the store currency (same currency as the prices)
    margin_pct: number | null
  }
  cost_note?: string // where the cost comes from, the last sentence of the reason: kept when the live price changes the reason
  cooldown_until: string | null
  // Compare-at price to go with the change (live from the store; moves with the price, same % off, max 70%: lib/sale-cap.ts)
  compare_at_now?: number | null
  compare_at_new?: number | null
  compare_at_note?: string
  target_price: number | null
  steps_info: string
  all_steps: LadderStepDetail[]
}

const GOOGLE_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]

// Enough data before a price is judged on its ads: the Drafting System spend threshold (€30 in 30 days,
// converted to the store currency below).
const SPEND_THRESHOLD_EUR = 30

// TSA front-end course, BE-ROAS by market (FRONT_END.md 2.1): USA 1.3–1.4 (cost ×3.5–4.3), Europe ±1.5
// (cost ×3.0), "1.7 sounds safe but isn't". Product BE-ROAS = price ÷ (price − COGS − payment fees).
// Above the band = price too low for its cost (thin margin) → raise toward the target.
// Below the band = priced above the market multiplier → lower toward the band, only with enough data and
// no winner (30-day ROAS ≤ 2.2, the Drafting System review line).
// Google stores (owner, 2026-12-10): TSA's table is for Meta stores, and Kevin prices Google products from
// competitors. So a Google product is only raised when its own BE-ROAS is above Kevin's 1.9 keep-live line
// (kept live at ROAS 1.9 it would lose money), toward 1.9. Since 18 Dec 2026 (owner) a Google price under 28% COGS is
// cut to 28-32% too: bandFix below.
type Band = { low: number; target: number; high: number; market: string }
const US_BAND: Band = { low: 1.3, target: 1.35, high: 1.4, market: "USA (TSA)" }
const EU_BAND: Band = { low: 1.4, target: 1.5, high: 1.6, market: "Europe (TSA)" }
const GOOGLE_BAND: Band = { low: 0, target: 1.9, high: 1.9, market: "Google stores: Kevin's 1.9 keep-live line" }
const MARKET_BAND: Record<string, Band> = {
  LUMEGLASSES: US_BAND, Blinky: EU_BAND,
  "Susan & Allen": GOOGLE_BAND, "Walsh & Farley": GOOGLE_BAND, "Carter & Collins": GOOGLE_BAND, "Helen Downey": GOOGLE_BAND,
}
// Price at which a product's BE-ROAS equals t: price = cost ÷ (1 − fees − 1/t)
const priceForBe = (cost: number, fee: number, t: number) => cost / (1 - fee - 1 / t)
const MAX_LOWER_PCT = 10

// "104,95" / "1.234,56" / "$104.95" / "1,234.56" -> number. The launch sheets use a decimal comma,
// which the old parser turned into 10495.
function parseMoney(raw: string | undefined | null): number {
  if (!raw) return 0
  let t = raw.replace(/[^0-9.,]/g, "")
  if (t.includes(",") && t.includes(".")) {
    t = t.lastIndexOf(",") > t.lastIndexOf(".") ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "")
  } else if (t.includes(",")) {
    t = /,\d{1,2}$/.test(t) ? t.replace(",", ".") : t.replace(/,/g, "")
  }
  const n = parseFloat(t)
  return Number.isFinite(n) ? n : 0
}

// Prefer the price it really sold at (before discount); the launch-sheet price can be outdated.
const resolvePrice = (p: CatalogProduct): number => soldListPrice(p) ?? parseMoney(p.retail_price)

// --- Ladder stepping: price increases in small steps (like Price Ladder) ---
// The steps come from evenSteps (max 10%, or one 5.00 step on a cheap product; every step on …4.95/…9.95: owner, 21 Dec 2026; was +10% to the cent,
// e.g. 42.30 / 47.52 middle steps that stayed live for weeks)
function ladderStep(
  currentPrice: number,
  targetPrice: number,
): { price: number; pct: number; stepsInfo: string; targetFull: number } | null {
  if (targetPrice <= currentPrice) return null
  const steps = evenSteps(currentPrice, targetPrice)
  if (!steps.length) return null
  const price = steps[0]
  return { price, pct: Math.round(((price - currentPrice) / currentPrice) * 1000) / 10, stepsInfo: steps.length > 1 ? `Step 1 of ${steps.length}` : "", targetFull: targetPrice }
}

function generateAllSteps(
  currentPrice: number,
  targetPrice: number,
  cogsUsd: number | null,
): LadderStepDetail[] {
  if (targetPrice <= currentPrice) return []
  const now = new Date()
  const steps = evenSteps(currentPrice, targetPrice)
  return steps.map((price, i) => {
    const before = i ? steps[i - 1] : currentPrice
    return {
      step: i + 1,
      price,
      change_pct: Math.round(((price - before) / before) * 1000) / 10,
      cogs_pct: cogsUsd && price > 0 ? Math.round((cogsUsd / price) * 1000) / 10 : null,
      estimated_date: new Date(now.getTime() + i * 7 * 86400000).toISOString().split("T")[0],
    }
  })
}

// The 28-32% band rule for Google products with a real USAdrop price (owner, 18 Dec 2026: "fix so all products get
// pushed in product actions when cog is not in 28-32%. the products that did get sales but not in that 28-32 should be
// moved in the steps and these steps should be done automatically the usual way every 7 days. the ones without sale
// go direct in that 28-32% range" and "the price should be in 28-32% ... whichever one is more near 4.95 or 9.95").
// End price = cogsPrice: the 4.95/9.95 price nearest 30% COGS that keeps COGS in 28-32%. COGS above 32% goes up, under
// 28% goes down. Sold in the last 30 days = Price Ladder steps of at most 10% (the first is today's fix; applying it
// starts the ladder, every next step goes to Shopify by itself after 7 days if orders held: cron price-advance).
// No sales = one change straight to the end price. In the band = nothing (null).
function bandFix(cogs: number, price: number, sold: boolean) {
  if (!(cogs > 0) || !(price > 0) || inCogsBand(cogs, price)) return null
  const target = cogsPrice(cogs, GOOGLE_COGS_TARGET)
  const steps = sold ? evenSteps(price, target) : evenSteps(price, target, 1000)
  if (!steps.length) return null
  const up = target > price
  const now = cogsPctOf(cogs, price), end = cogsPctOf(cogs, target)
  const many = steps.length > 1
  const today = new Date()
  return {
    suggested_price: steps[0],
    change_pct: Math.round(((steps[0] - price) / price) * 1000) / 10,
    rule: sold ? `COGS ${up ? "above 32%" : "under 28%"}: steps to 28-32%` : `No sales yet: straight to 28-32%`,
    rule_id: sold ? "cogs_target" : "no_sales",
    // Short on purpose (owner, 18 Dec 2026: "simplify these clear and simple"): the steps and the compare-at are on the
    // card's Change line, so the why only says why.
    reason: `COGS is ${now.toFixed(1)}% (USAdrop ${cogs.toFixed(2)} of ${price.toFixed(2)}). 28-32% COGS = ${target.toFixed(2)} (${end.toFixed(1)}%). ${
      !sold ? "No sales in 30 days, so one change." : many ? `It sold, so in ${steps.length} steps of max 10% (at least one 5.00 step).` : "One small step, so one change."}`,
    target_price: many ? target : null,
    steps_info: many ? `Step 1 of ${steps.length}` : "",
    all_steps: many ? steps.map((x, i) => ({
      step: i + 1, price: x,
      change_pct: Math.round(((x - (i ? steps[i - 1] : price)) / (i ? steps[i - 1] : price)) * 1000) / 10,
      cogs_pct: cogsPctOf(cogs, x),
      estimated_date: new Date(today.getTime() + i * 7 * 86400000).toISOString().split("T")[0],
    })) as LadderStepDetail[] : [],
  }
}

// Coach Kevin (Slack, 10 Dec 2026): "your top 10 bestsellers you can duplicate at a higher price, with a slightly
// changed title and description. Say 10 products all sold 15x: duplicate them and list them at 28/30% COGS. Those
// often pick up too." Google stores, top 10 by units sold in the period (5+ sold), only when the 30% price is
// clearly above today's price. The copy is made as a draft (owner rule); the original stays as it is.
const DUP_MIN_UNITS = 5
const DUP_COGS_PCT = 30
type DuplicateIdea = {
  product_name: string; store: string; product_ids: string[]; units_sold: number; current_price: number; cogs_local: number
  cogs_pct_now: number; duplicate_price: number; rank: number
}
// Owner, 12 Dec 2026: "we only go based off usadrop prices now". A Google product's cost-based price rules use only a
// real USAdrop price (cogs_source "usadrop": a saved usadrop_prices row, incl. prices from uploaded invoices). The
// catalog's "estimate" (store COGS % x price) or any ShipGoods/sheet cost never moves a Google price.
const costForRules = (p: CatalogProduct): number | null =>
  GOOGLE_STORES.includes(p.store) && p.cogs_source !== "usadrop" ? null : p.cogs_usd
// Google COGS target (owner, 12 Dec 2026): 28-32% of the sale price, aim for 30% (bandFix)
const GOOGLE_COGS_TARGET = 0.30
function bestsellerDuplicates(products: CatalogProduct[], fx: { USD: number; GBP: number; AUD: number }, live: LiveMap): DuplicateIdea[] {
  const perEur = (c: string) => (c === "EUR" ? 1 : (fx as Record<string, number>)[c] || 1)
  const out: DuplicateIdea[] = []
  for (const store of GOOGLE_STORES) {
    const top = products.filter((p) => p.store === store && p.units_sold >= DUP_MIN_UNITS).sort((a, b) => b.units_sold - a.units_sold).slice(0, 10)
    top.forEach((p, i) => {
      // Today's price in the shop: right after a raise the 30-day average is still the old price, and a "higher priced"
      // copy at the original's own price was offered (audit, 22 Dec 2026)
      const ids = (p.product_ids || []).map(String)
      const price = liveOf(live.get(store), ids, p.product_name)?.price || resolvePrice(p)
      const cost = costForRules(p)
      const cogs = cost != null ? Math.round(cost * (perEur(STORE_CURRENCY[store] || "EUR") / perEur("USD")) * 100) / 100 : null
      if (!cogs || !price) return
      const dup = cogsPrice(cogs, DUP_COGS_PCT / 100)
      if (!copyAddsMargin(dup, price)) return // already near 30% COGS: a copy at the same price adds nothing
      out.push({ product_name: p.product_name, store, product_ids: ids, units_sold: p.units_sold, current_price: price, cogs_local: cogs, cogs_pct_now: Math.round((cogs / price) * 1000) / 10, duplicate_price: dup, rank: i + 1 })
    })
  }
  return out
}

// Owner, 12 Dec 2026: a Google product that hasn't had a sale has no momentum to lose, so it skips the +10% ladder:
// one change straight to the 28-32% price (bandFix; since 18 Dec 2026 also DOWN when COGS is under 28%). Only with a real USAdrop price (no estimate, no ShipGoods), live price
// from the store, COGS outside 28-32% now, no sale in the catalog period (30 days, about since these stores launched), and
// ad spend under the Drafting System threshold (EUR 30+ spend and 0 sales = draft it, not a raise).
const NO_SALE_COGS_PCT = 30
type LiveMap = Awaited<ReturnType<typeof liveCompareAt>>
async function noSaleRaises(products: CatalogProduct[], fx: { USD: number; GBP: number; AUD: number }, live: LiveMap, rows: UsadropPrice[]): Promise<PriceSuggestion[]> {
  const quoted = rows.filter((r) => GOOGLE_STORES.includes(r.store) && r.price_usd > 0 && r.title)
  if (!quoted.length) return []
  const perEur = (c: string) => (c === "EUR" ? 1 : (fx as Record<string, number>)[c] || 1)
  const out: PriceSuggestion[] = []
  for (const r of quoted) {
    const mine = products.filter((p) => p.store === r.store && (normTitle(p.product_name) === normTitle(r.title || "") || (p.product_ids || []).includes(String(r.product_id))))
    if (mine.some((p) => p.units_sold > 0)) continue // it sells: the normal rules and the ladder handle it
    const cur = STORE_CURRENCY[r.store] || "EUR"
    const spend = mine.reduce((sum, p) => sum + (p.ad_spend || 0), 0)
    if (spend >= SPEND_THRESHOLD_EUR * perEur(cur)) continue
    // By product id first: a new title (material fix, GMC SEO) left the product out here
    const hit = liveOf(live.get(r.store), r.product_id ? [String(r.product_id)] : [], r.title || "")
    const price = hit?.price
    if (!price) continue // not live (draft / not found): nothing to raise
    const cogs = Math.round(r.price_usd * (perEur(cur) / perEur("USD")) * 100) / 100
    // Out of 28-32% (owner, 18 Dec 2026): one change straight to the band price, up or down whatever the quote date
    // (owner, 18 Dec 2026 late: "Yes, cut them too")
    if (!bandFixAllowed(isNewQuote(r), cogs, price)) continue
    const fix = bandFix(cogs, price, false)
    if (!fix) continue
    out.push({
      product_name: hit?.title || r.title || "", store: r.store, product_ids: r.product_id ? [String(r.product_id)] : [], current_price: price,
      ...fix, priority: "high",
      metrics: { roas: 0, be_roas: null, units_sold: 0, ad_spend: spend, cogs_usd: r.price_usd, cogs_local: cogs, margin_pct: Math.round((1 - cogs / fix.suggested_price - (TRANSACTION_FEE_RATE[r.store] ?? 0.035)) * 1000) / 10 },
      cooldown_until: null,
    })
  }
  return out
}

// Owner, 13 Dec 2026: "we need to be at the price range of our 500k+ / 1M monthly visitor competitors ... exact
// products". competitor_price_targets holds our products that are the exact same item (same photo) as a product of a
// 500k+ competitor in the Competitor Tracker, with the median price of ALL those competitors combined, whatever their
// market (owner, 13 Dec 2026: "look at all the stores combined"), in our currency (ECB) as the target. Competitors =
// every 100k+ visit fashion store in the tracker, and at least 2 of them must sell the item ("so no only harperwells"),
// ending in 4.95 / 9.95. One straight raise to that price (like the 30% COGS raise), only up, never down. Under ROAS 1.9
// it is raised too (Kevin, 14 Dec 2026: price change instead of a draft). Live price check, the 7-day wait
// and compare-at (same % off, max 70%) are handled in GET like every other suggestion.
// Owner, 13 Dec 2026: "only for now unquoted products get a estimate raise". The competitor price is a stand-in for
// products USAdrop hasn't quoted yet: a product with a USAdrop price (saved row or invoice, cogs_source "usadrop")
// stays on the 30% COGS rule and gets no competitor raise.
async function competitorRaises(products: CatalogProduct[]): Promise<PriceSuggestion[]> {
  const { data, error } = await getServiceClient().from("competitor_price_targets").select("store, product_id, title, price_at_check, target_price, competitor_median, basis, matches, checked_at")
  if (error || !data?.length) return []
  const { map: quoted, rows: quotedRows } = await loadUsadropPrices()
  const quotedTitles = new Set(quotedRows.filter((q) => q.price_usd > 0 && q.title).map((q) => `${q.store}|${normTitle(q.title || "")}`))
  const out: PriceSuggestion[] = []
  for (const r of data) {
    const mine = products.filter((p) => p.store === r.store && ((p.product_ids || []).includes(String(r.product_id)) || normTitle(p.product_name) === normTitle(r.title)))
    // USAdrop quoted it: the 30% COGS rule decides its price, not the competitor
    if ((quoted.get(`${r.store}|${r.product_id}`) ?? 0) > 0 || quotedTitles.has(`${r.store}|${normTitle(r.title)}`) || mine.some((p) => p.cogs_source === "usadrop" && (p.cogs_usd ?? 0) > 0)) continue
    const units = mine.reduce((a, p) => a + (p.units_sold || 0), 0)
    const spend = mine.reduce((a, p) => a + (p.ad_spend || 0), 0)
    const revenue = mine.reduce((a, p) => a + (p.ad_spend || 0) * (p.roas || 0), 0)
    const roas = spend > 0 ? revenue / spend : 0
    // Under ROAS 1.9 the raise goes in too (Kevin, 14 Dec 2026: a price change instead of a draft; owner, 15 Dec 2026:
    // "add them to today's batch"). Where the drafting rules still say draft (season over, SOP hard rules), that draft
    // wins in Product Actions (one action per product).
    const price = Number(r.price_at_check), target = Number(r.target_price)
    if (!(target > price)) continue
    const cur = STORE_CURRENCY[r.store] || "EUR"
    const m = (Array.isArray(r.matches) ? r.matches : []) as { domain: string; currency: string; price: number }[]
    // Owner, 13 Dec 2026: "the one with sales should increase price same ways as with cog in small steps": a product
    // that sold goes up in Price Ladder steps (max +10% a step, 7 days on each price, next step only if orders held);
    // a product with no sales goes straight to the competitor price in one change.
    const step = units > 0 ? ladderStep(price, target) : null
    if (units > 0 && !step) continue
    const stepped = !!step?.stepsInfo
    const next = step ? step.price : target
    out.push({
      product_name: r.title, store: r.store, product_ids: r.product_id ? [String(r.product_id)] : [], current_price: price, suggested_price: next,
      change_pct: Math.round(((next - price) / price) * 1000) / 10,
      rule: "Match competitor price", rule_id: "competitor_price",
      reason: `Same item (same photo) sells for ${Number(r.competitor_median).toFixed(2)} ${cur} (median of ${m.length === 1 ? "1 store" : `${m.length} stores`}: ${m.slice(0, 3).map((x) => `${x.domain} ${x.currency} ${Number(x.price).toFixed(2)}`).join(", ")}${m.length > 3 ? ` +${m.length - 3} more` : ""}; checked ${String(r.checked_at).slice(0, 10)}). ${stepped ? "It sold, so in steps of max 10% (at least one 5.00 step)." : units > 0 ? "It sold; one small step, so one change." : "No sales yet, so one change."} No USAdrop price yet: the 28-32% rule takes over once they quote it.`,
      priority: "normal",
      metrics: { roas, be_roas: null, units_sold: units, ad_spend: spend, cogs_usd: null, cogs_local: null, margin_pct: null },
      cooldown_until: null, target_price: stepped ? target : null, steps_info: step?.stepsInfo || "", all_steps: stepped ? generateAllSteps(price, target, null) : [],
    })
  }
  return out
}

// Owner, 21 Dec 2026: "all products should end on it 4.95/…9.95". Every live Google product whose price ends another way
// (90 that day: middle steps of older ladders, hand-set prices, ladders marked done too early) gets one change to the
// nearest …4.95/…9.95 (gridPrice: with a USAdrop price, the nearest that keeps COGS in 28-32%). Only products that no
// other price rule changes (those changes end on 4.95/9.95 already). A product on an active Price Ladder drops off in
// GET (its next step does it). The 7-day wait after a price change holds for products that sold, like every change.
const shortName = (t: string) => normTitle(t.split(/\s[–—-]\s/)[0])
function priceEndings(products: CatalogProduct[], live: LiveMap, taken: PriceSuggestion[], fx: { USD: number; GBP: number; AUD: number }): PriceSuggestion[] {
  const perEur = (c: string) => (c === "EUR" ? 1 : (fx as Record<string, number>)[c] || 1)
  const has = new Set<string>()
  for (const t of taken) {
    has.add(`${t.store}::${normTitle(t.product_name)}`)
    has.add(`${t.store}::${shortName(t.product_name)}`)
    for (const id of t.product_ids || []) has.add(`${t.store}#${id}`)
  }
  const out: PriceSuggestion[] = []
  for (const store of GOOGLE_STORES) {
    const m = live.get(store)
    if (!m) continue
    const seen = new Set<string>()
    for (const l of Array.from(m.values())) {
      const id = l.id || ""
      const title = l.title || ""
      if (!id || !title || seen.has(id)) continue
      seen.add(id)
      if (!(l.price > 0) || onGrid(l.price)) continue
      if (has.has(`${store}#${id}`) || has.has(`${store}::${normTitle(title)}`) || has.has(`${store}::${shortName(title)}`)) continue
      const mine = products.filter((p) => p.store === store && ((p.product_ids || []).map(String).includes(id) || normTitle(p.product_name) === normTitle(title) || shortName(p.product_name) === shortName(title)))
      const cost = mine.map(costForRules).find((c) => c != null && c > 0) ?? null
      const cur = STORE_CURRENCY[store] || "EUR"
      const cogs = cost != null ? Math.round(cost * (perEur(cur) / perEur("USD")) * 100) / 100 : null
      const target = gridPrice(l.price, cogs)
      if (Math.abs(target - l.price) < 0.005) continue
      const units = mine.reduce((a, p) => a + (p.units_sold || 0), 0)
      const spend = mine.reduce((a, p) => a + (p.ad_spend || 0), 0)
      const revenue = mine.reduce((a, p) => a + (p.ad_spend || 0) * (p.roas || 0), 0)
      out.push({
        product_name: title, store, product_ids: [id], current_price: l.price, suggested_price: target,
        change_pct: Math.round(((target - l.price) / l.price) * 1000) / 10,
        rule: "Price ending …4.95/…9.95", rule_id: "price_ending",
        reason: endingReason(l.price, target, cogs),
        priority: "normal",
        metrics: { roas: spend > 0 ? revenue / spend : 0, be_roas: null, units_sold: units, ad_spend: spend, cogs_usd: cost, cogs_local: cogs, margin_pct: null },
        cooldown_until: null, target_price: null, steps_info: "", all_steps: [],
      })
    }
  }
  return out
}
// A Google price fix that turns out done (or not needed) at the live price, while that live price doesn't end in
// …4.95/…9.95, becomes the price-ending fix instead of dropping off (21 Dec 2026: W&F Three-Piece Suit live €76.95
// got neither, its raise was already done). Off the 4.95/9.95 list = false.
function asEnding(s: PriceSuggestion, livePrice: number): boolean {
  if (!GOOGLE_STORES.includes(s.store) || !(livePrice > 0) || onGrid(livePrice)) return false
  const cogs = s.metrics?.cogs_local ?? null
  const t = gridPrice(livePrice, cogs)
  if (Math.abs(t - livePrice) < 0.005) return false
  Object.assign(s, {
    current_price: livePrice, suggested_price: t, change_pct: Math.round(((t - livePrice) / livePrice) * 1000) / 10,
    rule: "Price ending …4.95/…9.95", rule_id: "price_ending", reason: endingReason(livePrice, t, cogs), priority: "normal",
    target_price: null, steps_info: "", all_steps: [],
  })
  return true
}
const endingReason = (price: number, target: number, cogs: number | null) =>
  `Live price ${price.toFixed(2)} doesn't end in …4.95/…9.95: the nearest is ${target.toFixed(2)}.${cogs ? ` COGS ${cogsPctOf(cogs, target).toFixed(1)}% at that price${inCogsBand(cogs, target) ? " (inside 28-32%)" : ""}.` : " No USAdrop price yet."}`

// One price suggestion per product: when two raise rules hit the same product, the higher price wins (both reasons shown)
function onePerProduct(list: PriceSuggestion[]): PriceSuggestion[] {
  const best = new Map<string, PriceSuggestion>()
  for (const s of list) {
    const k = `${s.store}::${normTitle(s.product_name)}`
    const prev = best.get(k)
    if (!prev) { best.set(k, s); continue }
    if (prev.change_pct > 0 && s.change_pct > 0) {
      const [hi, lo] = s.suggested_price > prev.suggested_price ? [s, prev] : [prev, s]
      best.set(k, { ...hi, priority: hi.priority === "high" || lo.priority === "high" ? "high" : hi.priority, reason: `${hi.reason} Also: ${lo.rule} would give ${lo.suggested_price.toFixed(2)}.` })
    } else if (s.change_pct > 0) best.set(k, s) // a raise beats a cut
  }
  return Array.from(best.values())
}

function generateSuggestions(products: CatalogProduct[], stores: StoreSummary[], fx: { USD: number; GBP: number; AUD: number }, newQuoted: Set<string>, live: LiveMap): PriceSuggestion[] {
  const suggestions: PriceSuggestion[] = []
  // COGS are USD, prices are in the store currency: convert before comparing
  const perEur = (cur: string) => (cur === "EUR" ? 1 : fx[cur as "USD" | "GBP" | "AUD"] || 1)
  const storeBeRoas = new Map(stores.map(s => [s.store, s.be_roas]))

  for (const p of products) {
    const price = resolvePrice(p)
    if (!price || price <= 0) continue
    if (p.units_sold < 1) continue

    const isGoogle = GOOGLE_STORES.includes(p.store)
    const hasSpend = p.ad_spend != null && p.ad_spend > 0
    const hasRoas = p.roas != null && p.roas > 0
    const txnRate = TRANSACTION_FEE_RATE[p.store] ?? 0.035
    const beRoas = p.be_roas ?? storeBeRoas.get(p.store) ?? null
    const roas = p.roas ?? 0
    const spend = p.ad_spend ?? 0

    const cost = costForRules(p)
    const cogs = cost != null ? Math.round(cost * (perEur(STORE_CURRENCY[p.store] || "EUR") / perEur("USD")) * 100) / 100 : null
    let productMargin: number | null = null
    if (cogs !== null && cogs > 0 && price > 0) {
      productMargin = 1 - (cogs / price) - txnRate
    }

    const spendThreshold = SPEND_THRESHOLD_EUR * perEur(STORE_CURRENCY[p.store] || "EUR")
    const band = MARKET_BAND[p.store] || EU_BAND
    // This product's own BE-ROAS from its price, COGS and fees (null without COGS)
    const productBe = cogs !== null && cogs > 0 && price > cogs ? 1 / (1 - cogs / price - txnRate) : null
    const metrics = { roas, be_roas: beRoas, units_sold: p.units_sold, ad_spend: spend, cogs_usd: p.cogs_usd, cogs_local: cogs, margin_pct: productMargin != null ? Math.round(productMargin * 1000) / 10 : null }

    // Coach Kevin (Slack, 14 Dec 2026): a Google product that sells under ROAS 1.9 is NOT drafted on a beginning store:
    // change the price where possible (or duplicate). So the raise rules below apply at any ROAS (was: from 1.9 only).
    const googleUnder19 = false

    // Rule K: Coach Kevin (Slack, 10 Dec 2026): "products with 70% COGS, just put them straight to 32%.
    // You only lose money on those" (even if it costs momentum). Google stores, one change, no ladder.
    // Google COGS rules (70%+ and 28-32%) on the LIVE price (owner, 18 Dec 2026: "if a cog % is not between 28-32% make
    // it automatically get pushed to product actions"; W&F Cable Knit Jumper Dress sold at €64.45 on average = 29.3%,
    // but live at €88.95 = 21.2%, so it never got a card). The sold price only when the live price can't be read.
    const nowPrice = isGoogle ? liveOf(live.get(p.store), (p.product_ids || []).map(String), p.product_name)?.price || price : price
    if (isGoogle && !googleUnder19 && cogs !== null && cogs > 0 && nowPrice > 0 && cogs / nowPrice >= 0.70) {
      const newPrice = end495(cogs / 0.32) // straight to 32% COGS, ending in 4.95 / 9.95 (owner): COGS at most 32%
      suggestions.push({
        product_name: p.product_name, store: p.store, product_ids: p.product_ids?.length === 1 ? p.product_ids : [], current_price: nowPrice,
        suggested_price: Math.round(newPrice * 100) / 100,
        change_pct: Math.round(((newPrice - nowPrice) / nowPrice) * 1000) / 10,
        rule: "COGS 70%+: straight to 32%", rule_id: "cogs_70",
        reason: `COGS is ${Math.round((cogs / nowPrice) * 100)}% (${cogs.toFixed(2)} of ${nowPrice.toFixed(2)}): every sale loses money. Kevin: one change to 32% COGS, no ladder.`,
        priority: "high", metrics, cooldown_until: null,
        target_price: null, steps_info: "", all_steps: [],
      })
      continue
    }

    // Rule G: the 28-32% band (bandFix). Owner, 12 Dec 2026 put it at one straight change to 30% COGS; owner, 18 Dec
    // 2026: a product that sold goes to the band price IN STEPS (max 10%, one per 7 days, next only if orders held), and
    // COGS under 28% comes down the same way. Kevin's 70%+ rule above stays one change to 32% (it loses money per sale).
    // Every quote date, both ways (owner, 18 Dec 2026 late: "Yes, cut them too"); a COGS over 32% on a quote from before
    // 18 Dec also goes to USAdrop as a lower-price request (daily PRICES list).
    const newQuote = (p.product_ids || []).some((id) => newQuoted.has(`${p.store}|${id}`)) || newQuoted.has(`${p.store}|${normTitle(p.product_name)}`)
    if (isGoogle && !googleUnder19 && cogs !== null && cogs > 0 && !inCogsBand(cogs, nowPrice)) {
      const fix = bandFixAllowed(newQuote, cogs, nowPrice) ? bandFix(cogs, nowPrice, true) : null
      if (fix) suggestions.push({
        product_name: p.product_name, store: p.store, product_ids: p.product_ids?.length === 1 ? p.product_ids : [], current_price: nowPrice,
        ...fix, priority: "high", metrics, cooldown_until: null,
      })
      continue // outside 28-32%: no other price rule either (the review +10% never reached these)
    }

    // Rule 0: On Review (owner, 9 Dec 2026, with coach Kevin's 1.9 rule): a Google product with sales and a
    // 30-day ROAS of 1.9–2.2 is kept live (never drafted), so raise the price 10% once first to get a better
    // margin. Under 1.9 the price rules above apply (Kevin, 14 Dec 2026: price change instead of a draft). The raise has a 7-day cooldown; after that it drops off.
    // With a USAdrop price it stops at the top of 28-32% (owner, 18 Dec 2026: "the price should be in 28-32%"), so the
    // band rule doesn't take it back down a week later.
    if (isGoogle && hasRoas && roas >= 1.9 && roas <= 2.2 && spend >= spendThreshold && p.units_sold > 0) {
      // The nearest …4.95/…9.95 to +10% (owner, 17 Dec 2026; audit, 20 Dec 2026: was +10% to the cent, e.g. 34.95 → 38.45)
      const newPrice = Math.min(near495(price * 1.10), cogs ? bandTop(cogs) : Infinity)
      if (newPrice <= price + 0.01) continue
      suggestions.push({
        product_name: p.product_name, store: p.store, product_ids: p.product_ids?.length === 1 ? p.product_ids : [], current_price: price,
        suggested_price: newPrice, change_pct: Math.round(((newPrice - price) / price) * 1000) / 10,
        rule: "Review: raise price first", rule_id: "before_draft",
        reason: `ROAS ${roas.toFixed(2)}x is in review (1.9-2.2, stays live): one raise of about 10% (nearest …4.95/…9.95) for more margin (COGS stays 28%+). Check again after 7 days.`,
        priority: "high", metrics, cooldown_until: null,
        target_price: null, steps_info: "", all_steps: [],
      })
      continue
    }

    // Rule 1: Price under the market multiplier (TSA): product BE-ROAS above the market band → raise toward
    // the target BE-ROAS, max +10% per step (Price Ladder for more). Google: not under 30-day ROAS 1.9.
    // (Google products with a USAdrop price above 32% COGS are handled by rule G above.)
    // Not for Google (owner, 18 Dec 2026): a Google price only moves on a new USAdrop quote (28-32% rule above), and this
    // BE-ROAS raise would reprice older-quoted products another way.
    if (!isGoogle && !googleUnder19 && productBe !== null && productBe > band.high && cogs !== null) {
      // The ladder's last step ends in 4.95 / 9.95 (owner, 12 Dec 2026), rounded up so the BE-ROAS target still holds
      const targetPrice = end495(priceForBe(cogs, txnRate, band.target))
      const step = ladderStep(price, targetPrice)
      if (step) {
        const losing = hasRoas && spend >= spendThreshold && beRoas !== null && roas < beRoas
        const allSteps = step.stepsInfo ? generateAllSteps(price, targetPrice, cogs) : []
        suggestions.push({
          product_name: p.product_name, store: p.store, product_ids: p.product_ids?.length === 1 ? p.product_ids : [], current_price: price,
          suggested_price: step.price, change_pct: step.pct,
          rule: "Under market price", rule_id: "under_market",
          reason: `Break-even ROAS is ${productBe.toFixed(2)}x at this price (COGS ${cogs.toFixed(2)} + ${(txnRate * 100).toFixed(1)}% fees); the ${band.market} target is ${band.low}-${band.high}x, so the goal is ${(Math.ceil(targetPrice * 100) / 100).toFixed(2)}.${losing ? ` Losing money now: ROAS ${roas.toFixed(2)}x is under break-even.` : ""}`,
          priority: losing ? "high" : "normal", metrics, cooldown_until: null,
          target_price: step.stepsInfo ? Math.ceil(targetPrice * 100) / 100 : null,
          steps_info: step.stepsInfo, all_steps: allSteps,
        })
        continue
      }
    }

    // Rule 2: Price above the market multiplier (TSA: "you price yourself out of the market"): product
    // BE-ROAS under the band, with enough data (spend ≥ threshold) and not a winner (30-day ROAS ≤ 2.2;
    // Google 1.9+, under that it's drafted) → lower toward the band's low edge, max −10% per change.
    if (!isGoogle && productBe !== null && productBe < band.low && cogs !== null && hasRoas && spend >= spendThreshold && roas <= 2.2) {
      const floor = priceForBe(cogs, txnRate, band.low)
      // Same buyers at a lower price = a lower ROAS. Never cut so far that the ROAS would drop under the line
      // that keeps it live (Google 1.9, Kevin) or under the market band (other stores).
      const roasFloor = band.high
      const keepLive = Math.ceil(price * (roasFloor / roas) * 100) / 100
      // On …4.95/…9.95, rounded up so the floors above still hold (owner, 21 Dec 2026: every price ends that way)
      const newPrice = end495(Math.max(Math.ceil(floor * 100) / 100, Math.ceil(price * (1 - MAX_LOWER_PCT / 100) * 100) / 100, keepLive))
      const pct = Math.round(((newPrice - price) / price) * 1000) / 10
      if (pct <= -3) {
        suggestions.push({
          product_name: p.product_name, store: p.store, product_ids: p.product_ids?.length === 1 ? p.product_ids : [], current_price: price,
          suggested_price: newPrice, change_pct: pct,
          rule: "Over market price", rule_id: "over_market",
          reason: `Break-even ROAS is only ${productBe.toFixed(2)}x: the price is high for the ${band.market} market (target ${band.low}-${band.high}x) and it's not a winner (ROAS ${roas.toFixed(2)}x). Lower it to sell more, never so far that ROAS drops under ${isGoogle ? "1.9" : band.high + "x"}. Check again after 7 days.`,
          priority: "normal", metrics, cooldown_until: null,
          target_price: null, steps_info: "", all_steps: [],
        })
      }
    }
  }

  const rank = { high: 0, normal: 1, low: 2 }
  return suggestions.sort((a, b) => rank[a.priority] - rank[b.priority])
}

// The catalog behind this (Shopify orders, Windsor spend, ShipGoods, quote sheet) takes ~8 s and
// only changes with the daily data, so the suggestions are saved for 30 minutes. The cookie is part
// of the key because the catalog route needs the logged-in session.
// A store whose Shopify sales are incomplete gets no price advice (a seller would look like "no sales" and jump straight to
// its new price). That answer isn't saved, so the next page load tries again (owner, 19 Dec 2026).
type Advice = { suggestions: PriceSuggestion[]; duplicates: ReturnType<typeof bestsellerDuplicates>; period: unknown; not_ready: string[] }
class Incomplete { value: Advice; constructor(value: Advice) { this.value = value } } // written out: the tests run this file as it is
const cachedSuggestions = unstable_cache(
  async (origin: string, cookie: string) => {
    const catalogRes = await fetch(`${origin}/api/product-catalog?store=all`, {
      signal: AbortSignal.timeout(50000),
      headers: { cookie },
      cache: "no-store",
    })
    if (!catalogRes.ok) throw new Error("Failed to fetch product catalog")
    const catalog = await catalogRes.json()
    let products: CatalogProduct[] = catalog.products || []
    const stores: StoreSummary[] = catalog.stores || []
    // Today's ECB rate or no advice (audit, 20 Dec 2026): USD COGS and the €30 spend line are converted with it in every
    // store, so a guessed rate would put guessed prices on the list. Not saved: the next load tries again.
    const fx = await fetchLatestEurRatesStrict().catch(() => null)
    if (!fx) throw new Incomplete({ suggestions: [], duplicates: [], period: catalog.period, not_ready: stores.map((s) => s.store) })
    // Live prices of the Google stores, read once: the COGS rules work on today's live price (not the sold average)
    const live: LiveMap = await liveCompareAt(GOOGLE_STORES).catch(() => new Map())
    // Products whose first USAdrop price came in from 18 Dec 2026 on (since "cut them too" the fix no longer depends on it)
    // with USAdrop's quote where they billed another price first, the same cost as on Ready for Quotation (owner, 23 Dec 2026)
    const { rows: quotedRows, error: quotesUnread, quotes } = await loadRulePrices(true)
    const quoteOf = (store: string, ids: string[]) => ids.map((id) => quotes.get(`${store}|${id}`)).find(Boolean)
    // The supplier's cost said in Slack, for a Google product with no USAdrop price yet (owner, 21 Dec 2026: USAdrop "The
    // COG for this product is $52.90, and the selling price is $59" on #51124 → raise the price). Price rules only.
    const hasQuote = new Set(quotedRows.map((r) => `${r.store}|${r.product_id}`))
    const slack = (await loadSlackCosts().then((r) => r.items).catch(() => [] as SlackCost[])).filter((c) => !hasQuote.has(`${c.store}|${c.product_id}`))
    const slackOf = (store: string, ids: string[], name: string) => slack.find((c) => c.store === store && (ids.includes(c.product_id) || normTitle(c.title) === normTitle(name)))
    products = products.map((p) => {
      if (!GOOGLE_STORES.includes(p.store)) return p
      const q = quoteOf(p.store, (p.product_ids || []).map(String))
      if (q) return { ...p, cogs_usd: q.usd, cogs_source: "usadrop" }
      if (p.cogs_source === "usadrop") return p
      const c = slackOf(p.store, (p.product_ids || []).map(String), p.product_name)
      return c ? { ...p, cogs_usd: c.usd, cogs_source: "usadrop" } : p
    })
    const noSale = await noSaleRaises(products, fx, live, [...quotedRows, ...slack.map((c) => ({ store: c.store, product_id: c.product_id, title: c.title, price_usd: c.usd, updated_at: c.at, updated_by: "slack" }))]).catch(() => [] as PriceSuggestion[])
    const newQuoted = new Set(quotedRows.filter((r) => isNewQuote(r)).flatMap((r) => [`${r.store}|${r.product_id}`, `${r.store}|${normTitle(r.title || "")}`]))
    const comp = await competitorRaises(products).catch(() => [] as PriceSuggestion[])
    // Google's ad spend per product, the fee, the USAdrop prices or start orders not read = the same (audit, 22 Dec 2026)
    const skip = new Set<string>([...(catalog.incomplete_sales || []), ...(quotesUnread || noGoogleAdvice(catalog) ? GOOGLE_STORES : [])])
    const all = (x: { store: string }) => !skip.has(x.store)
    const shortDay = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
    const said = (x: PriceSuggestion) => {
      const q = quoteOf(x.store, (x.product_ids || []).map(String))
      const noted = (cost_note: string) => ({ ...x, reason: `${x.reason}${cost_note}`, cost_note })
      if (q && q.before != null) return noted(` Cost = USAdrop's quote${q.quoted_at ? ` of ${shortDay(q.quoted_at)}` : ""}: $${q.usd.toFixed(2)} (${q.by === "invoice" ? "billed" : "agreed"} before: $${q.before.toFixed(2)}).`)
      const c = slackOf(x.store, (x.product_ids || []).map(String), x.product_name)
      return c ? noted(` Cost from ${c.supplier === "usadrop" ? "USAdrop" : "the supplier"} in Slack: $${c.usd.toFixed(2)} (${c.order ? `#${c.order}, ` : ""}${shortDay(c.at)}); not in their order list yet.`) : x
    }
    const ruled = onePerProduct([...generateSuggestions(products, stores, fx, newQuoted, live), ...noSale, ...comp])
    const out = { suggestions: [...ruled, ...priceEndings(products, live, ruled, fx)].filter(all).map(said), duplicates: bestsellerDuplicates(products, fx, live).filter(all), period: catalog.period, not_ready: Array.from(skip) }
    // Any catalog that isn't saved itself (e.g. our own products not read) doesn't stay here for 30 minutes either
    if (skip.size || catalogNotComplete(catalog)) throw new Incomplete(out)
    return out
  },
  ["price-suggestions-v27"], // v27: the cost is USAdrop's quote, also when they billed another price first (owner, 23 Dec 2026); v26: price before discount, nothing saved from a half-read catalog (22 Dec 2026); v25: bestseller copies on today's live price, no Google advice without its ad spend (audit, 22 Dec 2026); v24: ladder steps max 10% wherever a 5.00 step allows it (21 Dec 2026); v23: price ending …4.95/…9.95 for every live product, ladder steps on 4.95/9.95 (21 Dec 2026); v22: supplier cost said in Slack for unquoted products; v21: review raise on 4.95/9.95, strict ECB rate; v20: complete sales only; v19: COGS rules on the live price; v18: cuts under 28% for every quote date (18 Dec 2026)
  { revalidate: 1800, tags: ["price-suggestions"] },
)

export async function GET(req: NextRequest) {
  const origin = req.nextUrl.origin

  try {
    // Only the session cookie, so other cookies don't split the cache
    const session = req.cookies.get(SESSION_COOKIE)?.value
    const base = await cachedSuggestions(origin, session ? `${SESSION_COOKIE}=${session}` : "").catch((e) => { if (e instanceof Incomplete) return e.value; throw e })
    const suggestions: PriceSuggestion[] = base.suggestions.map((s) => ({ ...s }))
    const catalog = { period: base.period }

    const sb = getServiceClient()
    // What was changed, is on a ladder or was copied before, read in full. One failed read is an error on the page, never
    // "no price changed this week" (audit, 22 Dec 2026)
    type Named = { product_name: string; store: string; product_ids?: string[] }
    const notRead = (e: unknown): never => { throw new Error(`The last price changes, Price Ladders or copies could not be read (${e instanceof Error ? e.message : String(e)}), so there is no price advice now. Reload to try again`) }
    const [olderRaises, activeLadders, moves, copies] = await Promise.all([
      // "Raise before draft" is one raise only: raised 7–45 days ago → off the list (then it's a duplicate or Kevin's call)
      suggestions.some((s) => s.rule_id === "before_draft") ? selectAll<Named>(sb, "price_changes", "product_name,store,created_at", (q) => q.neq("rule", "duplicate")
        .eq("status", "applied").gte("created_at", new Date(Date.now() - 45 * 86400000).toISOString()).lt("created_at", weekAgo()), "created_at") : [],
      selectAll<Named>(sb, "price_ladders", "id,product_name,store", (q) => q.eq("status", "active"), "id"),
      priceMoves(weekAgo()),
      copiesMade(),
    ]).catch(notRead)
    // Matched on the Shopify product id, so a renamed product keeps its wait, its ladder and its copy
    const known = (r: Named) => (r.product_ids || []).map(String)
    const idsOf = await idsByName([...suggestions, ...(base.duplicates || []), ...olderRaises, ...activeLadders, ...copies].filter((r: Named) => !known(r).length).map((r) => ({ store: r.store, name: r.product_name }))).catch(notRead)
    const who = (r: Named): Who => ({ store: r.store, name: r.product_name, ids: known(r).length ? known(r) : allIds(idsOf(r.store, r.product_name)) })
    const raised = olderRaises.map(who), climbing = activeLadders.map(who), copied = copies.map(who)
    for (let i = suggestions.length - 1; i >= 0; i--) {
      if (suggestions[i].rule_id === "before_draft" && raised.some((r) => sameProduct(r, who(suggestions[i])))) {
        // Its one raise is done; a live price off …4.95/…9.95 still gets the price-ending fix (the live check below)
        if (GOOGLE_STORES.includes(suggestions[i].store)) Object.assign(suggestions[i], { rule_id: "price_ending", rule: "Price ending …4.95/…9.95", change_pct: 0 })
        else suggestions.splice(i, 1)
      }
    }

    // A product on an active Price Ladder: the ladder takes it the rest of the way, one step per 7 days by itself (cron
    // price-advance; since 18 Dec 2026 Google ladders too, aimed at the 28-32% price: lib/google-ladder.ts), so the
    // band steps and the BE-1.9 under-market raise don't show again. Kevin's 70%+ and "no sales" still do (one change,
    // which ends the ladder).
    if (climbing.length) {
      // A ladder waiting for a USAdrop price doesn't step, so its product does get the price-ending fix (owner, 21 Dec
      // 2026: "Add these 4"); applying it ends that ladder, and the 28-32% rule takes over once USAdrop quotes it.
      // Prices or competitor prices not read = no exception: a ladder that does step is never crossed.
      const [quotes, comp] = await Promise.all([loadRulePrices(), sb.from("competitor_price_targets").select("store, title")])
      const waits = (l: Who, s: PriceSuggestion) => !quotes.error && !comp.error &&
        waitsForQuote({ store: l.store, product_name: l.name }, String(s.product_ids?.[0] || ""), quotes.rows, (comp.data || []) as { store: string; title: string | null }[], normTitle)
      for (let i = suggestions.length - 1; i >= 0; i--) {
        const s = suggestions[i]
        // Price ending: its next ladder step ends on 4.95/9.95
        if (!["under_market", "cogs_target", "price_ending"].includes(s.rule_id)) continue
        const p = who(s)
        if (climbing.some((l) => sameProduct(l, p) && !(s.rule_id === "price_ending" && waits(l, s)))) suggestions.splice(i, 1)
      }
    }

    // The 7-day wait after a price change: made here, or in Shopify itself (owner, 14 Dec 2026: found by the hourly check
    // and logged in the feed log). The latest change sets it.
    for (const s of suggestions) {
      // No sales in the last 30 days: no orders to protect, so no 7-day wait (owner, 15 Dec 2026: "skip for
      // no-sales"). Products with sales keep the wait and the small steps.
      if (!((s.metrics?.units_sold || 0) > 0)) continue
      const last = lastMove(moves, who(s))
      if (last) s.cooldown_until = new Date(new Date(last.at).getTime() + WAIT_DAYS * 86400000).toISOString()
    }

    // Compare-at: read live per store, then what to do with it at the new price
    const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
    const live: LiveMap = await liveCompareAt(suggestions.map((s) => s.store)).catch(() => new Map())
    // Already done in Shopify (owner, 11 Dec 2026: C&C suit live £149.95 and W&F overcoat €200.95 still showed
    // "raise £54.95 → £149.95"): the sale price lags behind the live price, so a raise whose live price is already at or
    // above the target (or a cut already at or below it) is dropped, and a live price that moved part of the way is used.
    for (let i = suggestions.length - 1; i >= 0; i--) {
      const s = suggestions[i]
      const livePrice = liveOf(live.get(s.store), (s.product_ids || []).map(String), s.product_name)?.price
      // Price ending: only on a live price read now (never changed blind)
      if (!livePrice) { if (s.rule_id === "price_ending") suggestions.splice(i, 1); continue }
      // Price ending: worked out again on the live price; on 4.95/9.95 by now = done
      if (s.rule_id === "price_ending") {
        if (!asEnding(s, livePrice)) suggestions.splice(i, 1)
        continue
      }
      // The 28-32% band rule is worked out again on the LIVE price (the sold price lags behind it; owner rule: real
      // numbers only): in the band at the live price = nothing to do; otherwise the steps start from the live price.
      if ((s.rule_id === "cogs_target" || s.rule_id === "no_sales") && s.metrics?.cogs_local) {
        const fix = bandFix(s.metrics.cogs_local, livePrice, s.rule_id === "cogs_target")
        // The live price turned a raise into a cut (or back): dropped, the next read works it out again with the quote date
        if (!fix && asEnding(s, livePrice)) continue // inside 28-32% at the live price, but not on 4.95/9.95
        if (!fix || (fix.change_pct > 0) !== (s.change_pct > 0)) { suggestions.splice(i, 1); continue }
        Object.assign(s, fix, { current_price: livePrice, reason: `${fix.reason}${s.cost_note || ""}` })
        continue
      }
      const up = s.change_pct > 0
      // Ladder rules are done only when the live price reached the ladder's goal, not just this step
      const ladderGoal = s.rule_id === "under_market" || s.rule_id === "competitor_price" ? (s.target_price ?? s.suggested_price) : s.suggested_price
      if (up ? livePrice >= ladderGoal - 0.01 : livePrice <= s.suggested_price + 0.01) { if (!asEnding(s, livePrice)) suggestions.splice(i, 1); continue }
      if (Math.abs(livePrice - s.current_price) > 0.01) {
        s.current_price = livePrice
        // A ladder rule's step is +10% of the LIVE price (12 Dec 2026: S&A Waffle Knit Pants live $29.95 got a
        // $47.10 "step" worked out from its higher average sold price): recompute the step and the ladder from it.
        const goal = s.target_price ?? (s.rule_id === "under_market" ? s.suggested_price : null)
        if (goal != null && (s.rule_id === "under_market" || (s.rule_id === "competitor_price" && s.target_price != null))) {
          const step = ladderStep(livePrice, goal)
          if (!step) { suggestions.splice(i, 1); continue }
          s.suggested_price = step.price
          s.steps_info = step.stepsInfo
          s.target_price = step.stepsInfo ? goal : null
          s.all_steps = step.stepsInfo ? generateAllSteps(livePrice, goal, s.metrics.cogs_local ?? null) : []
        }
        s.change_pct = Math.round(((s.suggested_price - livePrice) / livePrice) * 1000) / 10
      }
    }
    for (const s of suggestions) {
      const m = live.get(s.store)
      const hit = liveOf(m, (s.product_ids || []).map(String), s.product_name)
      Object.assign(s, compareAtPlan(m && m.size ? (hit ? hit.compareAt : undefined) : undefined, s.suggested_price, SIGN[STORE_CURRENCY[s.store] || "EUR"] || "", hit?.price || s.current_price))
    }

    // Bestseller duplicates already made (any time) drop off the list
    const duplicates = (base.duplicates || []).filter((d) => !copied.some((c) => sameProduct(c, who(d))))

    const increases = suggestions.filter(s => s.change_pct > 0).length
    const decreases = suggestions.filter(s => s.change_pct < 0).length
    const avgImpact = suggestions.length > 0
      ? suggestions.reduce((a, s) => a + s.change_pct, 0) / suggestions.length
      : 0

    return NextResponse.json({
      suggestions,
      duplicates,
      summary: {
        total: suggestions.length,
        increases,
        decreases,
        avg_change_pct: Math.round(avgImpact * 10) / 10,
        high_priority: suggestions.filter(s => s.priority === "high").length,
      },
      period: catalog.period,
      on_ladder: climbing.map(({ store, name, ids }) => ({ store, name, ids })), // goes by itself: said on Ready for Quotation
      not_ready: base.not_ready, // stores without price advice now: not all their sales, ad spend or the exchange rate were read
      generated_at: new Date().toISOString(),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json()
  // From Approve and apply: price_live = Shopify has the new price already (the 7-day wait was checked before that),
  // repeat = this same change was tried before
  const { product_name, store, product_id, old_price, new_price, change_pct, rule, target_price, all_steps, urgent, no_sales, price_live, repeat } = body

  if (!product_name || !store || !old_price || !new_price) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 })
  }

  const sb = getServiceClient()

  // The product by its Shopify id, so a change or a ladder under its old name counts too. Not readable = not saved, never
  // "no change this week" (audit, 22 Dec 2026)
  let moves: Awaited<ReturnType<typeof priceMoves>>, running: Awaited<ReturnType<typeof laddersOf>>
  const who: Who = { store, name: String(product_name), ids: product_id ? [String(product_id)] : [] }
  try {
    if (!who.ids.length) who.ids = allIds((await idsByName([{ store, name: who.name }]))(store, who.name))
    moves = await priceMoves(weekAgo(), store)
    running = await laddersOf(who, ["active", "paused"])
  } catch (e) {
    return NextResponse.json({ error: `The last price changes and Price Ladders could not be read (${e instanceof Error ? e.message : String(e)}). Try again.` }, { status: 500 })
  }
  // A second try of a change that was saved: saving it again would restart its 7 days and its Price Ladder
  if (price_live && repeat && alreadySaved(moves, who, Number(new_price))) return NextResponse.json({ success: true, ladder_id: null, message: "Already saved." })

  // Check cooldown
  // Urgent (loses money on every sale) skips the 7-day wait: the Shopify price is already written when this logs it
  // No sales in 30 days skips it too (owner, 15 Dec 2026)
  // Put in Shopify by hand first and not saved here yet: this saves that same change, it isn't a second one (audit, 22 Dec 2026)
  const wait = priceWait(moves, who, Number(new_price))
  const finishes = wait.state === "repeat" && !alreadySaved(moves, who, Number(new_price))
  if (wait.state !== "free" && !finishes && !price_live && !urgent && !no_sales) {
    const cooldownEnd = new Date(new Date(wait.at).getTime() + WAIT_DAYS * 86400000)
    return NextResponse.json({
      error: `Price was changed on ${new Date(wait.at).toLocaleDateString()}. Cooldown until ${cooldownEnd.toLocaleDateString()}.`,
      cooldown_until: cooldownEnd.toISOString(),
    }, { status: 429 })
  }

  // Log the first step
  const { data: change, error: insertErr } = await sb
    .from("price_changes")
    .insert({
      product_name,
      store,
      old_price,
      new_price,
      change_pct,
      rule: rule || "manual",
      status: "applied",
      applied_at: new Date().toISOString(),
    })
    .select()
    .single()

  if (insertErr) {
    if (insertErr.message?.includes("relation") && insertErr.message?.includes("does not exist")) {
      return NextResponse.json({ error: "Price changes table not set up yet. Run the migration in Supabase SQL editor.", setup_needed: true }, { status: 500 })
    }
    return NextResponse.json({ error: insertErr.message }, { status: 500 })
  }

  // A new price replaces any running ladder for this product (else tomorrow's automatic step would undo it)
  // A paused one too (18 Dec 2026: ladders paused by "only new quotes", restarted by a new step 1 on Product Actions)
  if (running.length) {
    const { error: stopErr } = await sb.from("price_ladders").update({ status: "cancelled", updated_at: new Date().toISOString() }).in("id", running.map((l) => l.id))
    if (stopErr) return NextResponse.json({ error: `The price is saved, but its old Price Ladder could not be stopped (${stopErr.message}): cancel it on the Price Ladder page` }, { status: 500 })
  }

  // Multi-step: create a price_ladder entry (the Price Ladder page checks orders after 7 days; you click Next step)
  let ladder_id: number | null = null
  if (Array.isArray(all_steps) && all_steps.length > 1 && target_price) {
    const steps = [old_price, ...all_steps.map((s: { price: number }) => s.price)]
    try {
      const { data: ladderRow } = await sb.from("price_ladders").insert({
        store, product_name, start_price: old_price, target_price,
        steps, current_step: 1, max_drop_pct: 15, status: "active",
      }).select("id").single()
      ladder_id = ladderRow?.id ?? null

      if (ladder_id) {
        await sb.from("price_ladder_log").insert({
          ladder_id, step_from: 0, step_to: 1,
          old_price, new_price, orders_day_before: null,
        })
      }
    } catch { /* price_ladders table may not exist yet */ }
  }

  return NextResponse.json({
    success: true, change,
    ladder_id,
    message: ladder_id
      ? `Step 1 logged (Shopify push coming when tokens are set up). ${all_steps.length - 1} more steps are on the Price Ladder page: after 7 days it checks orders, then you click Next step.`
      : "Logged. Shopify push coming when tokens are set up.",
  })
}
