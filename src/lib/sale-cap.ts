// Owner rules (11 Dec 2026): every variant of a product has one price; a sale may never show more than 70% off
// (compare-at at most price ÷ 0.3, x.95 ending); and when the price changes, the compare-at moves WITH it so the
// "% off" stays the same ("make the compare at price go with it so it stays the same").
// Risk flag (MARKETING_PSYCHOLOGY.md DP-05, High): raising a "was" price you never charged can break EU (lowest
// price of the last 30 days) and US former-price rules. The owner chose this; it is not legal advice.
export const MAX_OFF = 0.7

// Highest allowed compare-at for a price, ending in .95 (49.95 → 165.95 = 69.9% off)
export const compareAtCap = (price: number) => Math.floor(price / (1 - MAX_OFF)) - 0.05

// x.95 ending, the nearest one
const end95 = (n: number) => Math.max(0.95, Math.round(n) - 0.05)

// The compare-at after a price change from oldPrice to newPrice: same % off as now (compare-at moves with the
// price), at most 70% off, null when there is no sale now (compare-at empty or not higher than the old price).
export function followCompareAt(oldPrice: number, compareAt: number | null | undefined, newPrice: number): number | null {
  const c = Number(compareAt) || 0
  if (!(oldPrice > 0) || c <= oldPrice + 0.005) return null
  let next = end95(newPrice * (c / oldPrice))
  next = Math.min(next, compareAtCap(newPrice))
  return next > newPrice + 0.005 ? next : null
}

// Only the 70% cap, no move (imports): kept while higher and within 70%, lowered to the cap when over,
// cleared (null) when it isn't higher than the price.
export function cappedCompareAt(price: number, compareAt: number | null | undefined): number | null {
  const c = Number(compareAt) || 0
  if (c <= price + 0.005) return null
  return Math.min(c, compareAtCap(price))
}

export const offPct = (price: number, compareAt: number | null | undefined) => {
  const c = Number(compareAt) || 0
  return c > price ? (1 - price / c) * 100 : 0
}

// Owner, 12 Dec 2026: "when raising price the last ladder should end up the same as 4.95 or 9.95". The final price of
// a raise ends in …4.95 or …9.95 (29.95, 34.95, 39.95…), never 38.45 or 42.95. end495 rounds UP to the next one.
// Still used where a price may not go under a limit (Kevin's "straight to 32% COGS", a BE-ROAS target).
export const end495 = (raw: number) => Math.round((Math.ceil(Math.round((raw + 0.05) * 100) / 500 - 1e-9) * 5 - 0.05) * 100) / 100

// Owner, 17 Dec 2026: "the price should round to the nearest 4.95 or 9.95, whichever one is closer, when pricing
// products". 61.99 → 59.95, 65.99 → 64.95, 53.95 → 54.95; exactly halfway goes up.
export const near495 = (raw: number) => {
  const up = end495(raw)
  const down = Math.round((up - 5) * 100) / 100
  return down > 0 && raw - down < up - raw ? down : up
}

// A price at a COGS target, ending in 4.95/9.95, with COGS inside 28-32% (owner): the nearest 4.95/9.95 to the target
// (owner, 17 Dec 2026), unless that puts COGS outside 28-32%, then the other one when that is inside. Neither inside
// (very cheap items) = the one above, so COGS never goes over the band.
export function cogsPrice(cogs: number, targetPct: number, lo = 0.28, hi = 0.32): number {
  const raw = cogs / targetPct
  const up = end495(raw)
  const down = Math.round((up - 5) * 100) / 100
  const inBand = (p: number) => p > 0 && cogs / p >= lo && cogs / p <= hi
  const order = down > 0 && raw - down < up - raw ? [down, up] : [up, down]
  return order.find(inBand) ?? up
}

// Google band check (owner, 18 Dec 2026: "the price should be in 28-32%"): COGS % with one decimal, like Supplier Costs
// and the COGS to-do show it (32.04% = 32.0% = in the band).
export const cogsPctOf = (cogs: number, price: number) => Math.round((cogs / price) * 1000) / 10
export const inCogsBand = (cogs: number, price: number, lo = 28, hi = 32) => {
  const pct = cogsPctOf(cogs, price)
  return pct >= lo && pct <= hi
}

// A first USAdrop price from 18 Dec 2026 on (owner, 18 Dec 2026: "Only new quotes get repriced", since replaced: every
// product outside 28-32% gets its price fix, see bandFixAllowed). Still used for one thing: a COGS over 32% on a quote
// from BEFORE 18 Dec also goes to USAdrop as a request for a lower price (daily PRICES list, case-costs.ts). The first price is locked (owner, 13 Dec 2026), so updated_at is when it came
// in; an "agreed" row follows the agreed list, so a change there never counts as a new quote.
export const NEW_QUOTES_FROM = "2026-12-17T23:00:00Z" // 18 Dec 2026 00:00 Amsterdam
export const isNewQuote = (r: { updated_at?: string | null; updated_by?: string | null } | null | undefined) =>
  !!r && r.updated_by !== "agreed" && !!r.updated_at && Date.parse(r.updated_at) >= Date.parse(NEW_QUOTES_FROM)
// Owner, 18 Dec 2026 evening: "ok do what kevin said". Kevin (Slack, 10 Dec 2026), asked about raising products with
// sales in small steps: "Ja kan of je wacht af wat momentum doet" ... "Afwachten" "Niet te snel"; 70% COGS "direct naar
// 32%". So a COGS ABOVE 32% is raised whatever the quote date (sellers in steps of max 10%, 7 days and orders held
// between steps; no sales one change), and USAdrop is still asked for a lower price (daily PRICES list).
// Owner, 18 Dec 2026 late ("Yes, cut them too"): a COGS UNDER 28% is cut to 28-32% whatever the quote date as well
// (was: first quotes from 18 Dec only). So every product outside 28-32% gets its fix; the quote date no longer matters.
export const bandFixAllowed = (_newQuote: boolean, cogs: number, price: number) => !inCogsBand(cogs, price)

// Google's lower-price suggestion (GMC Health) in the owner's price format (audit, 20 Dec 2026): the nearest …4.95/…9.95
// (near495); when that puts COGS over the limit (32%, or the store's lower max), the one above (end495: rounding up only
// for that hard limit). Still over it, or not lower than the price now = not applied, with the reason. No COGS = no check.
export function gmcSuggestedPrice(suggested: number, current: number, cogs: number | null, maxPct = 32): { price: number } | { error: string } {
  if (!(suggested > 0) || !(current > 0)) return { error: "no price" }
  const over = (p: number) => cogs != null && cogs > 0 && cogsPctOf(cogs, p) > maxPct
  let price = near495(suggested)
  if (over(price)) price = end495(suggested)
  if (over(price)) return { error: `COGS would be ${cogsPctOf(cogs as number, price).toFixed(1)}% at ${price.toFixed(2)} (max ${maxPct}%)` }
  if (price >= current - 0.005) return { error: `on …4.95/…9.95 it is ${price.toFixed(2)}, not lower than the price now (${current.toFixed(2)})` }
  return { price }
}

// The highest price ending in 4.95/9.95 that keeps COGS at 28% or more (a raise may not take COGS under the band)
export function bandTop(cogs: number, lo = 0.28): number {
  const raw = cogs / lo
  const up = end495(raw)
  return up > raw + 1e-9 ? Math.round((up - 5) * 100) / 100 : up
}

// Price Ladder steps from one price to another, up or down (owner, 18 Dec 2026: products that sold go to the 28-32%
// price "in the steps"); the last step is the end price. Every step ends in …4.95/…9.95 too (owner, 21 Dec 2026: "all
// products should end on it 4.95/…9.95"; a ladder left on its €61.11 middle step was the reason). Each step is the
// furthest …4.95/…9.95 within max 10% (stepAllowed: 10.5%, so 49.95 → 54.95 = 10.01% counts); when there is none (under
// about 50) it's the next one, at most 5.00 away. Same price = no steps.
export const STEP_SLACK_PCT = 0.5
export const stepAllowed = (from: number, to: number, maxPct = 10) =>
  Math.abs(to / from - 1) * 100 <= maxPct + STEP_SLACK_PCT + 1e-9 || Math.abs(to - from) <= 5.005
export function evenSteps(from: number, to: number, maxPct = 10): number[] {
  if (!(from > 0) || !(to > 0) || Math.abs(to - from) < 0.005) return []
  const up = to > from
  const end = Math.round(to * 100) / 100
  const cents = (n: number) => Math.round(n * 100) / 100
  const out: number[] = []
  let prev = from
  while (!stepAllowed(prev, end, maxPct)) {
    // The next …4.95/…9.95 in this direction, then on by 5.00 while that stays within the maximum
    let s = up ? end495(prev + 0.01) : cents(end495(prev) - 5)
    for (let n = cents(s + (up ? 5 : -5)); (up ? n < end : n > end) && stepAllowed(prev, n, maxPct); n = cents(n + (up ? 5 : -5))) s = n
    out.push(s)
    prev = s
  }
  out.push(end)
  return out
}

// Ends in …4.95 or …9.95 (owner: every price of every product)
export const onGrid = (price: number) => price > 0 && Math.round(price * 100) % 500 === 495
// The …4.95/…9.95 price for a live price that doesn't end that way (owner, 21 Dec 2026): the nearest one (halfway goes
// up). With a USAdrop COGS: the nearest that keeps COGS in 28-32%; when neither is in it, the nearest that keeps COGS at
// 32% or under (else the one above), so a rounding never takes COGS over the band.
export function gridPrice(price: number, cogs: number | null = null, lo = 28, hi = 32): number {
  if (!(price > 0) || onGrid(price)) return price
  const up = end495(price)
  const down = Math.round((up - 5) * 100) / 100
  const order = (down > 0 && price - down < up - price ? [down, up] : [up, down]).filter((p) => p > 0)
  if (!(cogs && cogs > 0)) return order[0]
  return order.find((p) => inCogsBand(cogs, p, lo, hi)) ?? order.find((p) => cogsPctOf(cogs, p) <= hi) ?? up
}

// One compare-at for every variant (owner, 13 Dec 2026: "the same it had in the beginning but then upscaled so it's
// still the same %"). Price moves never change a variant's % off, so each variant still carries the % it started
// with; the product's original % is the one most variants show (a tie takes the smaller sale, "no sale" smallest).
// That % is scaled to the new price (ends in .95, max 70% off) and every variant gets it.
export function alignedCompareAt(variants: { price: number; compareAt: number | null | undefined }[], newPrice: number): number | null {
  const count = new Map<number | null, number>()
  for (const v of variants) {
    if (!(v.price > 0)) continue
    const x = followCompareAt(v.price, v.compareAt, newPrice)
    count.set(x, (count.get(x) || 0) + 1)
  }
  if (!count.size) return null
  const ranked = Array.from(count.entries()).sort((a, b) => b[1] - a[1] || (a[0] ?? 0) - (b[0] ?? 0))
  return ranked[0][0]
}

// New products (owner, 15 Dec 2026): the compare-at is exactly 40%, 50%, 60% or 70% off, or none, from what the
// competitor we copy shows: their % off goes to the nearest of none/40/50/60/70 (under 20% off = none, over 70% = 70).
// Competitor has no compare-at = we have none. Ends in .95, never over 70% off.
// Risk flag (MARKETING_PSYCHOLOGY.md DP-05, High): a "was" price a new product was never sold at; the owner chose this.
export const LAUNCH_OFF = [0, 40, 50, 60, 70]
export function launchOffPct(srcPrice: number | null | undefined, srcCompareAt: number | null | undefined): number {
  const pct = offPct(Number(srcPrice) || 0, srcCompareAt)
  if (!(Number(srcPrice) > 0) || pct <= 0) return 0
  return LAUNCH_OFF.reduce((best, x) => (Math.abs(x - pct) < Math.abs(best - pct) ? x : best), 0)
}
// Owner, 16 Dec 2026: "do it randomly add a compare price 40/50/60/70% and none and keep in mind what competitors have
// also". With a seed (the product's source link + store) the step is picked at random, weighted towards the
// competitor's: their step 3, the steps next to it 2, the rest 1 (so every option can come up, theirs the most).
// The seed makes it the same pick every time for that product (card, draft and re-imports agree).
export function launchOffPick(srcPrice: number | null | undefined, srcCompareAt: number | null | undefined, seed: string): number {
  const c = LAUNCH_OFF.indexOf(launchOffPct(srcPrice, srcCompareAt))
  const w = LAUNCH_OFF.map((_, i) => (i === c ? 3 : Math.abs(i - c) === 1 ? 2 : 1))
  let h = 2166136261 // FNV-1a
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
  let r = (h / 4294967296) * w.reduce((a, b) => a + b, 0)
  for (let i = 0; i < w.length; i++) { if (r < w[i]) return LAUNCH_OFF[i]; r -= w[i] }
  return LAUNCH_OFF[c]
}
export function launchCompareAt(price: number, srcPrice: number | null | undefined, srcCompareAt: number | null | undefined, seed?: string): number | null {
  const pct = seed ? launchOffPick(srcPrice, srcCompareAt, seed) : launchOffPct(srcPrice, srcCompareAt)
  if (!pct || !(price > 0)) return null
  const c = Math.min(end95(price / (1 - pct / 100)), compareAtCap(price))
  return c > price + 0.005 ? c : null
}
