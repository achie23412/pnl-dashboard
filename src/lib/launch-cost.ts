// What a product without a USAdrop quote will probably cost us (owner, 26 Dec 2026: "make this work with our product launch
// so we know what it might cost cog"). Three kinds, the best one first:
//   - from another country: USAdrop already priced the same product link for another store. That price, with what they add
//     more or less for this store's country (owner, 28 Dec 2026, on what USAdrop adds per country and kind of product:
//     "take it into account for estimating cogs"). On 21 products with both: 90% within 25%, from 1688 62%
//   - from 1688: the exact same product found there, its middle price plus what USAdrop normally adds for that kind of
//     product and country (cheaper-rules.ts)
//   - rough: not looked up yet, or no exact match. The middle 1688 price of all our products of that kind
// Checked against USAdrop's own invoice of 12-26 Dec 2026: half are within 12% (rough: 16%), three out of four within 25%
// (rough: 7 out of 10). Never a COGS in the P&L, never a price by itself, never what gets ticked. One button uses it: "Set to
// 28-32%" on Product Launch puts drafts without a quote at the price it gives (estPriceFix), after a yes on the list.
import { costOf, fromCountry, isMatch, kindOf, type Facts, type Found, type Kind, type Offer } from "./cheaper-rules"
import { cogsPctOf, cogsPrice, inCogsBand } from "./sale-cap"
import { STORE_CURRENCY } from "./currency"
import { QUOTE_COUNTRIES, STORE_MARKET, type CountryPrices, type QuoteCountry } from "./quote-countries"

// Middle 1688 price in yuan per kind, over our 1,420 live products of 26 Dec 2026
const TYPICAL: Record<Kind, number> = { coat: 63.5, jacket: 47.5, dress: 42, top: 26.5, shoes: 38.6, bottoms: 35, knit: 33, set: 48 }
const TARGET = 0.3 // the sale price a quote gets (product-quotes.ts QUOTE_COGS_TARGET)

export type LaunchCost = {
  usd: number; cogs: number // at USAdrop, and in the store's currency
  sale: number // the sale price at 30% COGS
  rough: boolean
  searched: boolean // looked up on 1688 (rough + searched = no exact match there)
  link?: { offer: string; cny: number; n: number; facts?: Facts }
  from?: Priced[] // USAdrop's own prices for this product to other countries: the estimate comes from these, not from 1688
}
export type Priced = { country: QuoteCountry; usd: number }
type Quote = { store: string; status: string; unit_usd?: number | null; prices?: CountryPrices; in_stock?: boolean | null }
// Every country USAdrop gave a price for, over all stores' quotes of one product link. Not in stock = not a price
export function pricedFor(quotes: Quote[]): Priced[] {
  const out: CountryPrices = {}
  for (const q of quotes) {
    if (q.in_stock === false || q.status === "no_stock") continue
    const own = STORE_MARKET[q.store]
    const all: CountryPrices = { ...(q.prices || {}), ...(own && q.status === "quoted" && q.unit_usd ? { [own]: q.unit_usd } : {}) }
    for (const c of QUOTE_COUNTRIES) if (Number(all[c]) > 0) out[c] = Number(all[c])
  }
  return QUOTE_COUNTRIES.filter((c) => out[c]).map((c) => ({ country: c, usd: out[c]! }))
}
type Rates = { all: Record<string, number> }
export const canEstimate = (store: string): boolean => costOf("top", 1, STORE_MARKET[store], 1) != null

export function launchCost(store: string, title: string, found: Found | undefined, rates: Rates, priced: Priced[] = []): LaunchCost | null {
  const m = isMatch(found) ? found : null
  const type = kindOf(title)
  const rate = rates.all[STORE_CURRENCY[store] || "USD"]
  const to = STORE_MARKET[store]
  const from = priced.filter((p) => p.country !== to && fromCountry(type, p.usd, p.country, to) != null)
  const usd = from.length ? from.reduce((sum, p) => sum + fromCountry(type, p.usd, p.country, to)!, 0) / from.length
    : type ? costOf(type, m ? m.mid : TYPICAL[type], to, rates.all.CNY) : null
  if (usd == null || !rate) return null // Australia (USAdrop has given no price there), an unclear title or no rate
  const cogs = Math.round(usd * rate * 100) / 100
  return {
    usd: Math.round(usd * 100) / 100, cogs, sale: cogsPrice(cogs, TARGET), rough: !m && !from.length, searched: !!found,
    ...(from.length ? { from } : {}),
    ...(m ? { link: { offer: m.offer, cny: m.cny, n: m.n, ...(m.facts ? { facts: m.facts } : {}) } } : {}),
  }
}
// A draft without a USAdrop quote whose price isn't 28-32% COGS on this estimate, and the price that is (owner, 28 Dec 2026:
// "the prices should sync to 28-32% go make button to fix that"; until then the price was the competitor's). Up and down.
// null = nothing to change: no estimate, not looked up on 1688 yet and no USAdrop price elsewhere (it can still move), a price that isn't known, already in
// the band, or already the nearest …4.95/…9.95 to it (cheap items can end just under 28%, never over 32%).
export type EstFix = { from: number; to: number; pct: number; newPct: number }
export function estPriceFix(j: { cost_est?: LaunchCost | null; shop_price?: { min: number; max: number } | null; price?: number | null }): EstFix | null {
  const c = j.cost_est, from = j.shop_price?.min ?? j.price
  if (!c || !(c.searched || c.from) || !from || !(from > 0)) return null
  const mixed = !!j.shop_price && j.shop_price.max - j.shop_price.min >= 0.005 // sizes with different prices
  if (!mixed && (inCogsBand(c.cogs, from) || Math.abs(from - c.sale) < 0.005)) return null
  return { from, to: c.sale, pct: cogsPctOf(c.cogs, from), newPct: cogsPctOf(c.cogs, c.sale) }
}
// Green up to 32% (the COGS band), orange up to 40%: an estimate can be a quarter off, red above that
export const costTone = (pct: number): "green" | "orange" | "red" => (pct <= 32 ? "green" : pct <= 40 ? "orange" : "red")

// The best supplier of the ones that sell the exact same product (owner, 26 Dec 2026: "always check reviews or how many times
// it has sold, since we still need to ship quality items", "the best link/supplier we can use"). 1688 gives no reviews to
// AlphaShop, so: at least 100 sold in the past year, no refund or service warning, no price far under the ones that really
// sell; then the most sold, with a plus for a 0% refund rate, a good service score, repeat buyers and a known factory.
const noted = (o: Offer, re: RegExp): { value: number | null; warned: boolean } => {
  for (const n of o.notes || []) {
    if (!re.test(n)) continue
    const m = n.match(/(\d+(?:\.\d+)?)\s*%/) || n.match(/is (\d+(?:\.\d+)?)/)
    if (m) return { value: Number(m[1]), warned: n.startsWith("❗") }
  }
  return { value: null, warned: false }
}
const refundOf = (o: Offer) => noted(o, /quality refund rate/i), serviceOf = (o: Offer) => noted(o, /service score/i)
const middle = (list: number[]) => { const p = list.slice().sort((a, b) => a - b); return (p[(p.length - 1) >> 1] + p[p.length >> 1]) / 2 }
export const MIN_SOLD = 100

export function bestSupplier(same: Offer[]): { best: Offer; mid: number; n: number; facts: Facts } | null {
  if (!same.length) return null
  const mid = middle(same.map((o) => o.cny))
  const sells = same.filter((o) => (o.sold || 0) >= MIN_SOLD)
  const normal = sells.length ? middle(sells.map((o) => o.cny)) : mid
  const fine = (o: Offer) => o.cny >= 0.6 * normal && !refundOf(o).warned && !serviceOf(o).warned
  const score = (o: Offer) => {
    const service = serviceOf(o).value || 0, tags = o.tags || [], sent = noted(o, /fulfil/i), repeat = noted(o, /\d-?\s*days?.*return rate|return rate in|day return rate/i)
    return Math.log10(Math.max(o.sold || 0, 1)) + (refundOf(o).value === 0 ? 0.15 : 0) + (service >= 4 ? 0.3 : service >= 3.5 ? 0.15 : 0) - (sent.warned ? 0.4 : 0)
      + (repeat.value && !repeat.warned ? 0.15 : 0) + (tags.includes("Super factory") || tags.includes("Powerful merchants") ? 0.2 : tags.includes("Source factory") ? 0.1 : 0)
      - 0.6 * Math.log2(Math.max(o.cny / normal, 0.6))
  }
  const pool = [sells.filter(fine), same.filter(fine), same].find((l) => l.length)!
  const best = pool.slice().sort((a, b) => score(b) - score(a))[0]
  const tags = best.tags || [], sent = noted(best, /fulfil/i)
  return {
    best, mid, n: same.length,
    facts: {
      sold: best.sold ?? null, refund: refundOf(best).value, service: serviceOf(best).value,
      seller: tags.includes("Super factory") ? "Super factory" : tags.includes("Source factory") ? "Factory" : tags.includes("Powerful merchants") ? "Top seller" : null,
      warning: refundOf(best).warned ? "Bad quality refund rate" : serviceOf(best).warned ? "Bad service score" : sent.warned ? "Often ships late" : (best.sold || 0) < MIN_SOLD ? `Fewer than ${MIN_SOLD} sold in the past year` : null,
    },
  }
}
