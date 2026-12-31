// "Why each store did this" on the Daily Report (owner, 18 Dec 2026: "add a section under in the page saying what
// the reason could be we performed this way per store"). Only facts from the page's own numbers: ROAS against
// break-even, what changed against the store's own days before (cost per click, click rate, conversion rate, order
// value, spend), where the Google spend went, refunds and costs that aren't final. Nothing is estimated.
// Our own product changes (changes log) are named with how the changed products did (owner, 18 Dec 2026).
// No "@/" imports: tests/store-reasons.test.mjs loads this file directly (the type import below is erased).
import type { StoreChanges, ChangeGroup, Totals, PriceItem } from "./change-effects"

// Google stores: COGS target 28-32% of revenue (Kevin's price rule). Same list as GMC_STORES in lib/gmc-health.ts,
// which can't be loaded in the browser.
export const COGS_TARGET_STORES = ["Susan & Allen", "Carter & Collins", "Walsh & Farley", "Helen Downey"]
export const COGS_TARGET: [number, number] = [28, 32]

export interface ReasonPeriod {
  days: number
  revenue: number // EUR
  orders: number
  spend: number // EUR, all channels (store table)
  sessions: number | null // visits by real people
  cvrOrders?: number // orders on the days that have visit data (else orders)
  adSpend: number | null // ad results (same platforms as clicks)
  clicks: number | null
  impressions: number | null
}

export interface ProductSpend {
  adTz?: string | null // the Google Ads account's time zone when it isn't the store's (Google has no hourly product split)
  spend: number // Google Shopping spend on these days
  count: number // products with spend
  zeroSpend: number // spend on products Google counted no conversion for
  zeroCount: number
  top: { pid?: string; title: string; spend: number; clicks: number; conversions: number }[]
}

export interface ReasonInput {
  now: ReasonPeriod
  base: ReasonPeriod | null // the days before, same store
  baseLabel: string // e.g. "the 7 days before"
  cogs: number
  refunds: number
  refundCount: number
  txnFee: number
  txnRate: number
  mbFee: number
  mbRate: number
  profit: number
  be: number | null // break-even ROAS
  cogsTarget: [number, number] | null // Google stores: 28-32 (% of revenue)
  notQuoted: number // USAdrop orders without a quote or invoice: their missing items count at $0
  notBilled: number // ShipGoods orders not billed yet: counted at EUR 0
  dayOpen: string | null // local time when the period includes the store's today (day not over)
  products: ProductSpend | null
  changes?: StoreChanges | null // our product changes in the period and in the days before (change-effects.ts)
  prevDay?: { label: string; changes: StoreChanges } | null // today is open: the day before, a full day
  recentConv?: boolean // the period ends today or in the last 2 days: Google can still add conversions
  sold?: SoldProduct[] | null // Shopify orders of the period per product, most sold first (null = still loading)
  cur?: string // the store's currency sign: product prices are in the shop's own currency
  changesKnown?: boolean // our changes log was read and covers this store (Google stores: feed watch logs every change)
}
export interface SoldProduct { title: string; units: number; revenue: number | null; ids?: string[] } // revenue in EUR; Shopify product ids

export type Tone = "bad" | "good" | "info"
export interface Reason { tone: Tone; text: string }
// main: at most 4 short lines (owner, 18 Dec 2026: "simplify to much text make it simple and clear"): the ads result,
// the biggest causes against the days before, then wasted Google spend, COGS, refunds. reasons = every fact (Details).
// products: short product lines under the main ones (owner, 18 Dec 2026: "also a bit about the product bestseller
// drafted. spend"): best seller (Shopify orders), the product with the most Google spend, what we drafted
// take: one line on the most likely cause and whether our own changes look like it (owner, 18 Dec 2026)
export interface StoreReasons { headline: string; tone: Tone; take: Reason | null; main: Reason[]; products: Reason[]; reasons: Reason[] }
const shortTitle = (t: string) => { const x = t.split(" – ")[0].trim(); return x.length > 48 ? `${x.slice(0, 47)}…` : x }
const MAIN_MAX = 4

const eur = (n: number) => `€${Math.round(n).toLocaleString("en-IE")}`
const pct = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n)}%`
const x2 = (n: number) => `${n.toFixed(2)}x`
const change = (a: number, b: number) => (b > 0 ? (a / b - 1) * 100 : null)
const BIG = 15 // a change counts from 15% up or down
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const conv = (n: number) => `${+n.toFixed(1)} conv.`
const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
// "6 under 3 sales + low ROAS, 2 drafting rule 1, 1 other": the most common first, the rest as "other"
function tally(list: string[], max = 2): string {
  const m = new Map<string, number>()
  for (const x of list) m.set(x, (m.get(x) || 0) + 1)
  const all = Array.from(m.entries()).sort((a, b) => b[1] - a[1])
  const shown = all.slice(0, max).map(([k, v]) => `${v} ${k}`)
  const rest = all.slice(max).reduce((a, [, v]) => a + v, 0)
  return rest ? `${shown.join(", ")}, ${rest} other` : shown.join(", ")
}
// Why a product was drafted or repriced, short: the rule saved with the change (Product Actions / Price Suggestions)
export function whyShort(reason: string | null): string {
  const raw = reason || ""
  if (/hourly check|changed in shopify/i.test(raw)) return "changed in Shopify by hand"
  if (/USAdrop issue/i.test(raw)) return "supplier issue"
  const r = raw.replace(/^(Product Actions|Price Suggestions)\s*:\s*/i, "").replace(/^Owner:\s*/i, "").trim()
  let m = r.match(/^under (\d+) sales/i)
  if (m) return `under ${m[1]} sales + low ROAS`
  if (/season/i.test(r)) return "season over"
  m = r.match(/^COGS (?:above )?(\d+)%/i)
  if (m) return `COGS over ${m[1]}%`
  m = r.match(/drafting sop rule (\d+)/i)
  if (m) return `drafting rule ${m[1]}`
  if (/match competitor/i.test(r)) return "competitor's price"
  if (/^one price for every variant/i.test(r)) return "one price for all sizes"
  if (!r) return "no reason saved"
  const t = /^[A-Z][a-z]/.test(r) ? r.charAt(0).toLowerCase() + r.slice(1) : r
  return t.length > 40 ? `${t.slice(0, 39)}…` : t
}
const per100 = (t: Totals) => (t.clicks > 0 ? (t.conversions / t.clicks) * 100 : null)
// Chance of k or fewer events when lam are expected (Poisson)
export function poissonAtMost(k: number, lam: number): number {
  if (k < 0) return 0
  let term = Math.exp(-lam), sum = term
  for (let i = 1; i <= k; i++) { term *= lam / i; sum += term }
  return Math.min(1, sum)
}
// Did these clicks bring clearly fewer (-1) or more (+1) conversions than the rate before gives, or neither (0)?
// "Clearly" = less than a 5% chance by luck.
export function convShift(before: Totals, now: Totals): -1 | 0 | 1 {
  if (before.clicks <= 0 || now.clicks <= 0) return 0
  // No conversions before: a rate of 0.5 per (clicks + 1) instead of 0, so one sale on a few clicks isn't "clearly more"
  // (review, 18 Dec 2026: 0 from 15 clicks, then 1 from 3 read as "our new prices worked")
  const expected = now.clicks * (before.conversions > 0 ? before.conversions / before.clicks : 0.5 / (before.clicks + 1))
  const got = Math.round(now.conversions)
  if (expected > 0 && poissonAtMost(got, expected) < 0.05) return -1
  if (got > 0 && 1 - poissonAtMost(got - 1, expected) < 0.05) return 1
  return 0
}

function groupText(g: ChangeGroup): string {
  const avg = g.avgPct !== null ? ` (avg ${pct(g.avgPct)})` : ""
  switch (g.kind) {
    case "raise": return `${plural(g.products, "price raise")}${avg}`
    case "lower": return `${plural(g.products, "price cut")}${avg}`
    case "price": return plural(g.products, "other price change")
    case "draft": return `${g.products} drafted`
    case "live": return `${g.products} put live`
    case "sizes": return plural(g.products, "size format")
    case "title": return plural(g.products, "title fix", "title fixes")
    case "settings": return plural(g.products, "product setting")
    default: return plural(g.products, "other change")
  }
}
const groupsText = (gs: ChangeGroup[]) => gs.map(groupText).join(", ")

// The products with a new price: Google's conversions per 100 clicks now vs the 7 days before their change, what the
// old rate gives for these clicks, and the products we didn't change on the same days
function pricedLine(c: StoreChanges, lead: string, when: string, baseLabel: string, perDayDays: number | null, recent: boolean): Reason | null {
  const p = c.priced
  if (!p || p.before.clicks + p.now.clicks <= 0) return null
  const rn = per100(p.now), rb = per100(p.before)
  const rate = (r: number | null) => (r === null ? "no clicks" : `${r.toFixed(1)} per 100 clicks`)
  let text = `${lead}: ${conv(p.now.conversions)} from ${p.now.clicks} clicks ${when} (${rate(rn)}) vs ${conv(p.before.conversions)} from ${p.before.clicks} clicks in the 7 days before the change (${rate(rb)})`
  if (rb !== null && p.now.clicks > 0) text += `; ${+((p.now.clicks * p.before.conversions) / p.before.clicks).toFixed(1)} were due at the old rate`
  if (perDayDays) text += `; Google spend ${eur(p.now.spend / perDayDays)} vs ${eur(p.before.spend / 7)} a day`
  text += "."
  // The products we didn't change, same store: was it the day, or the changed products?
  const u = c.unchanged
  const un = u ? per100(u.now) : null, ub = u ? per100(u.before) : null
  if (u && un !== null && ub !== null) text += un === 0 && ub === 0 ? ` Products we didn't change: no conversions, now or in ${baseLabel}.` : ` Products we didn't change: ${rate(un)} vs ${rate(ub)} in ${baseLabel}.`
  if (recent) text += " Google can still add conversions to these recent clicks."
  // Red / green only when the changed products clearly fell / rose against their own rate before (under a 5% chance
  // by luck) and the products we didn't change didn't move the same way (then it was the day, not our change)
  const shift = convShift(p.before, p.now)
  const dayShift = u ? convShift(u.before, u.now) : 0
  return { tone: shift !== 0 && shift !== dayShift ? (shift < 0 ? "bad" : "good") : "info", text }
}

// Our own changes and how the changed products did in Google (Google's clicks and conversions per product)
function changeReasons(c: StoreChanges, i: ReasonInput): Reason[] {
  const n = i.now
  const out: Reason[] = []
  const when = n.days === 1 ? (i.dayOpen ? "today so far" : "on this day") : "in this period"
  if (c.during) {
    const t = c.during.firstTime && c.during.lastTime ? (c.during.firstTime === c.during.lastTime ? ` at ${c.during.lastTime}` : ` between ${c.during.firstTime} and ${c.during.lastTime}`) : ""
    out.push({ tone: "info", text: `We changed ${plural(c.during.products, "product")} ${n.days === 1 ? `on this day${t}` : "in this period"}: ${groupsText(c.during.groups)}.${t ? " Only the hours after a change can show its effect." : ""}` })
  }
  if (c.earlier) out.push({ tone: "info", text: `Our changes in ${i.baseLabel}: ${groupsText(c.earlier.groups)} (${plural(c.earlier.products, "product")}).` })
  const pl = pricedLine(c, `The ${plural(c.priced?.products ?? 0, "product")} with a new price`, when, i.baseLabel, !i.dayOpen && n.days > 0 ? n.days : null, !!i.recentConv)
  if (pl) out.push(pl)
  const d = c.drafted
  if (d && (d.before.spend > 0 || d.after.spend > 0)) {
    let text = `The ${plural(d.products, "drafted product")} took ${eur(d.before.spend / 7)} a day of Google spend with ${(d.before.conversions / 7).toFixed(1)} conv. a day in the 7 days before the draft.`
    if (d.after.spend >= 1) text += ` Google still spent ${eur(d.after.spend)} on them after the draft day.`
    out.push({ tone: d.after.spend >= 5 ? "bad" : "info", text })
  }
  // Today isn't over: the last full day's verdict on the products with a new price (owner, 18 Dec 2026: "do note this")
  if (i.prevDay?.changes.priced) {
    const y = pricedLine(i.prevDay.changes, `${i.prevDay.label}, a full day. The ${plural(i.prevDay.changes.priced.products, "product")} with a new price`, "that day", "the 7 days before", 1, true)
    if (y) out.push(y)
  }
  const l = c.live
  if (l) out.push({ tone: l.now.conversions > 0 ? "good" : "info", text: `The ${plural(l.products, "product")} put live: ${eur(l.now.spend)} Google spend and ${conv(l.now.conversions)} ${when}.` })
  return out
}

type Shifts = { cpc: number | null; ctr: number | null; cvr: number | null; aov: number | null }

// Our new prices judged on Google's conversions per product: shift -1 clearly fewer, +1 clearly more, 0 no clear
// change; held = the products we didn't change are known and didn't move (null = no data on them); null without
// Google clicks on both sides
function priceVerdict(c: StoreChanges | null | undefined) {
  const p = c?.priced
  if (!p || p.before.clicks <= 0 || p.now.clicks <= 0) return null
  const shift = convShift(p.before, p.now)
  const u = c!.unchanged
  const day = u ? convShift(u.before, u.now) : null
  // the products we didn't change moved the same way: it was the day, not our prices
  const same = day !== null && day !== 0 && shift === day
  return { shift: same ? 0 : shift, same, held: day === null ? null : day === 0, now: per100(p.now) ?? 0, before: per100(p.before) ?? 0, products: p.products }
}

// "Our take" (owner, 18 Dec 2026: "anything that may cause bad roas good roas give your take on it based on all data we
// have and things we changed or fixed"): one line, from the facts on this card only. Our own changes are named as the
// cause only when Google's numbers per product show the changed products moved (and, when known, the products we
// didn't change didn't). Review of 18 Dec 2026: every kind of change counts (cuts too), "missing" only when Google's
// per-product numbers really are missing, the last full day when today is too thin, and the result's direction decides
// the wording.
function takeOf(i: ReasonInput, roas: number | null, s: Shifts): Reason | null {
  const n = i.now
  const bRoas = i.base && i.base.spend > 0 ? i.base.revenue / i.base.spend : null
  const ref = bRoas ?? i.be
  if (n.spend <= 0 || roas === null || ref === null) return null
  const down = roas < ref
  const abs = (x: number) => `${Math.round(Math.abs(x))}%`
  // The biggest move in the result's direction (cost per click, click rate, conversion rate, order value)
  const moves: { w: number; text: string }[] = []
  if (s.cpc !== null && Math.abs(s.cpc) >= BIG && (s.cpc > 0) === down) moves.push({ w: Math.abs(s.cpc), text: `clicks cost ${abs(s.cpc)} ${s.cpc > 0 ? "more" : "less"}` })
  if (s.cvr !== null && Math.abs(s.cvr) >= BIG && (s.cvr < 0) === down) moves.push({ w: Math.abs(s.cvr), text: `${s.cvr < 0 ? "fewer" : "more"} visitors bought (CVR ${pct(s.cvr)})` })
  if (s.ctr !== null && Math.abs(s.ctr) >= BIG && (s.ctr < 0) === down) moves.push({ w: Math.abs(s.ctr), text: `${s.ctr < 0 ? "fewer" : "more"} people clicked the ads (CTR ${pct(s.ctr)})` })
  if (s.aov !== null && Math.abs(s.aov) >= BIG && (s.aov < 0) === down) moves.push({ w: Math.abs(s.aov), text: `${s.aov < 0 ? "smaller" : "bigger"} orders (AOV ${pct(s.aov)})` })
  moves.sort((a, b) => b.w - a.w)
  const top = moves[0]?.text || null
  const Top = top ? `${top.charAt(0).toUpperCase()}${top.slice(1)}` : null

  // Everything we changed in the days before and today: raises and cuts (latest per product), drafted, put live, and
  // the other kinds (other price changes, size formats, titles, settings)
  const c = i.changes
  const prices = c?.prices || []
  const raises = prices.filter((p) => p.new > p.old), cuts = prices.filter((p) => p.new < p.old)
  const avg = (l: PriceItem[]) => pct(l.reduce((a, p) => a + p.pct, 0) / l.length)
  const groups = [...(c?.earlier?.groups || []), ...(c?.during?.groups || [])]
  const count = (k: string[]) => groups.filter((g) => k.includes(g.kind)).reduce((a, g) => a + g.products, 0)
  const drafted = count(["draft"]), live = count(["live"]), other = count(["price", "sizes", "title", "settings", "other"])
  const ours = [
    raises.length ? `${plural(raises.length, "price raise")} (avg ${avg(raises)})` : "",
    cuts.length ? `${plural(cuts.length, "price cut")} (avg ${avg(cuts)})` : "",
    drafted ? `${drafted} drafted` : "", live ? `${live} put live` : "", other ? plural(other, "other change") : "",
  ].filter(Boolean).join(", ")

  // The repriced products: this period's verdict, or the last full day's when this one shows no clear change
  const vNow = priceVerdict(c), vPrev = priceVerdict(i.prevDay?.changes)
  const v = vNow && vNow.shift !== 0 ? vNow : vPrev && vPrev.shift !== 0 ? vPrev : vNow ?? vPrev
  const when = v && v === vPrev && v !== vNow ? `${i.prevDay!.label}: ` : ""
  const rates = v ? `${v.now.toFixed(1)} vs ${v.before.toFixed(1)} per 100 clicks before` : ""
  const repriced = v ? `the ${plural(v.products, "repriced product")}` : ""
  let text: string
  let tone: Tone = down ? "bad" : "good"
  if (v && v.shift < 0) {
    text = `${when}${down ? "Likely our new prices" : "ROAS held up, but our new prices cost sales"}: ${repriced} converted ${rates}${v.held ? ", the products we didn't change held" : ""}`
    tone = "bad"
  } else if (v && v.shift > 0) {
    text = `${when}${down ? `${Top || "ROAS fell"}, not our new prices` : "Our new prices helped"}: ${repriced} converted ${rates}`
    tone = down ? "bad" : "good"
  } else if (v?.same) {
    text = `${when}Not our new prices: the products we didn't change moved the same way (${repriced} converted ${rates})${top ? `; ${top}` : ""}`
  } else if (v) {
    text = `${when}No clear sign it was our new prices: ${repriced} converted ${rates}${top ? `; ${top}` : ""}`
  } else if (ours) {
    const span = `${i.baseLabel} and ${i.dayOpen ? "today" : n.days === 1 ? "this day" : "this period"}`
    const why = !i.products ? "Google's numbers per product are missing" : "the changed products have too few Google clicks yet"
    text = `${Top || (down ? "ROAS fell" : "ROAS rose")} after our ${ours} in ${span}; ${why}, so it can't be shown whether those products did it`
  } else if (i.changesKnown) {
    text = `Not from a product change of ours (none in ${i.baseLabel})${top ? `: ${top}` : ""}`
  } else if (Top) {
    text = Top
  } else return null
  // Spend that still leaks to drafted products, and new products that took spend without a sale
  if (c?.drafted && c.drafted.after.spend >= 5) text += `; Google still spent ${eur(c.drafted.after.spend)} on drafted products`
  if (c?.live && c.live.now.spend >= 10 && c.live.now.conversions <= 0) text += `; the new products took ${eur(c.live.now.spend)} without a sale`
  if (n.orders <= 3) text += ` (only ${plural(n.orders, "order")}, too few to be sure)`
  return { tone, text: `${text}.` }
}

export function storeReasons(i: ReasonInput): StoreReasons {
  const n = i.now
  const reasons: Reason[] = []
  const roas = n.spend > 0 ? n.revenue / n.spend : null
  const aov = n.orders > 0 ? n.revenue / n.orders : null
  // Short lines in order of weight: [ads result, biggest causes, wasted spend, COGS / not quoted, refunds, few orders]
  const short: { tone: Tone; text: string; rank: number }[] = []
  const brief = (tone: Tone, text: string, rank: number) => short.push({ tone, text, rank })
  // "(was 2.60x)": the store's own days before, so the causes under it read as what changed since then
  const was = i.base && i.base.days > 0 && i.base.spend > 0 ? ` (was ${x2(i.base.revenue / i.base.spend)})` : ""

  if (i.dayOpen) reasons.push({ tone: "info", text: `Day not over here yet (${i.dayOpen}): orders keep coming in, so the rates below say more than the totals.` })
  if (i.dayOpen) brief("info", `Day not over yet (${i.dayOpen})`, 0)

  // 1. Did the ads pay back?
  if (n.spend <= 0) { reasons.push({ tone: "info", text: "No ad spend in this period." }); brief("info", "No ad spend", 1) }
  else if (n.revenue <= 0) { reasons.push({ tone: "bad", text: `${eur(n.spend)} on ads and no sales.` }); brief("bad", `${eur(n.spend)} on ads, no sales`, 1) }
  else if (i.be !== null && roas !== null) {
    if (roas < i.be) {
      const needed = i.be * n.spend
      reasons.push({ tone: "bad", text: `Ads didn't pay back: ROAS ${x2(roas)}, break-even ${x2(i.be)}. ${eur(n.spend)} on ads brought ${eur(n.revenue)}; break-even needed ${eur(needed)} (${eur(needed - n.revenue)} short).` })
      brief("bad", `ROAS ${x2(roas)}${was}, needs ${x2(i.be)} to break even`, 1)
    } else {
      reasons.push({ tone: "good", text: `Ads paid back: ROAS ${x2(roas)}, break-even ${x2(i.be)} (${pct((roas / i.be - 1) * 100)}).` })
      brief("good", `ROAS ${x2(roas)}${was}, above break-even ${x2(i.be)}`, 1)
    }
  }

  // 2. What changed against the store's own days before
  const shifts: Shifts = { cpc: null, ctr: null, cvr: null, aov: null }
  const b = i.base
  if (b && b.days > 0 && (b.orders > 0 || b.spend > 0)) {
    const moved: { tone: Tone; text: string; weight: number; short: string }[] = []
    const cpc = n.clicks && n.adSpend ? n.adSpend / n.clicks : null
    const bCpc = b.clicks && b.adSpend ? b.adSpend / b.clicks : null
    if (cpc !== null && bCpc !== null) {
      const c = change(cpc, bCpc)
      shifts.cpc = c
      if (c !== null && Math.abs(c) >= BIG) moved.push({ tone: c > 0 ? "bad" : "good", weight: Math.abs(c), text: c > 0 ? `Clicks cost more: CPC €${cpc.toFixed(2)} vs €${bCpc.toFixed(2)} (${pct(c)}), so the same spend bought fewer visits.` : `Clicks were cheaper: CPC €${cpc.toFixed(2)} vs €${bCpc.toFixed(2)} (${pct(c)}).`, short: `${c > 0 ? "Clicks cost more" : "Clicks cheaper"}: €${cpc.toFixed(2)} vs €${bCpc.toFixed(2)}` })
    }
    const ctr = n.clicks && n.impressions ? (n.clicks / n.impressions) * 100 : null
    const bCtr = b.clicks && b.impressions ? (b.clicks / b.impressions) * 100 : null
    if (ctr !== null && bCtr !== null) {
      const c = change(ctr, bCtr)
      shifts.ctr = c
      if (c !== null && Math.abs(c) >= BIG) moved.push({ tone: c < 0 ? "bad" : "good", weight: Math.abs(c), text: c < 0 ? `Fewer people clicked the ads: CTR ${ctr.toFixed(2)}% vs ${bCtr.toFixed(2)}% (${pct(c)}).` : `More people clicked the ads: CTR ${ctr.toFixed(2)}% vs ${bCtr.toFixed(2)}% (${pct(c)}).`, short: `${c < 0 ? "Fewer" : "More"} people clicked the ads: ${ctr.toFixed(2)}% vs ${bCtr.toFixed(2)}%` })
    }
    const cvr = n.sessions && n.sessions > 0 ? ((n.cvrOrders ?? n.orders) / n.sessions) * 100 : null
    const bCvr = b.sessions && b.sessions > 0 ? ((b.cvrOrders ?? b.orders) / b.sessions) * 100 : null
    if (cvr !== null && bCvr !== null && bCvr > 0) {
      const c = change(cvr, bCvr)
      shifts.cvr = c
      if (c !== null && Math.abs(c) >= BIG) moved.push({ tone: c < 0 ? "bad" : "good", weight: Math.abs(c), text: c < 0 ? `Fewer visitors bought: CVR ${cvr.toFixed(2)}% vs ${bCvr.toFixed(2)}% (${pct(c)}).` : `More visitors bought: CVR ${cvr.toFixed(2)}% vs ${bCvr.toFixed(2)}% (${pct(c)}).`, short: `${c < 0 ? "Fewer" : "More"} visitors bought: ${cvr.toFixed(2)}% vs ${bCvr.toFixed(2)}%` })
    }
    const bAov = b.orders > 0 ? b.revenue / b.orders : null
    if (aov !== null && bAov !== null) {
      const c = change(aov, bAov)
      shifts.aov = c
      if (c !== null && Math.abs(c) >= BIG) moved.push({ tone: c < 0 ? "bad" : "good", weight: Math.abs(c), text: c < 0 ? `Smaller orders: AOV ${eur(aov)} vs ${eur(bAov)} (${pct(c)}).` : `Bigger orders: AOV ${eur(aov)} vs ${eur(bAov)} (${pct(c)}).`, short: `${c < 0 ? "Smaller" : "Bigger"} orders: ${eur(aov)} vs ${eur(bAov)}` })
    }
    // Totals per day only for finished days (a day that isn't over has fewer orders by nature)
    if (!i.dayOpen && n.days > 0) {
      const sp = n.spend / n.days, bSp = b.spend / b.days
      const c = change(sp, bSp)
      if (c !== null && Math.abs(c) >= BIG) moved.push({ tone: "info", weight: Math.abs(c) / 2, text: `${c > 0 ? "Spent more" : "Spent less"} than usual: ${eur(sp)} vs ${eur(bSp)} a day (${pct(c)}).`, short: `${c > 0 ? "Spent more" : "Spent less"}: ${eur(sp)} vs ${eur(bSp)} a day` })
      const or = n.orders / n.days, bOr = b.orders / b.days
      const co = change(or, bOr)
      if (co !== null && Math.abs(co) >= BIG) moved.push({ tone: co < 0 ? "bad" : "good", weight: Math.abs(co) / 2, text: `${co < 0 ? "Fewer" : "More"} orders: ${or.toFixed(or % 1 ? 1 : 0)} vs ${bOr.toFixed(1)} a day (${pct(co)}).`, short: `${co < 0 ? "Fewer" : "More"} orders: ${or.toFixed(or % 1 ? 1 : 0)} vs ${bOr.toFixed(1)} a day` })
    }
    const bRoas = b.spend > 0 ? b.revenue / b.spend : null
    const head = roas !== null && bRoas !== null ? `ROAS ${x2(roas)} vs ${x2(bRoas)} in ${i.baseLabel}` : null
    if (moved.length) {
      moved.sort((p, q) => (p.tone === "bad" ? 0 : 1) - (q.tone === "bad" ? 0 : 1) || q.weight - p.weight)
      if (head) reasons.push({ tone: roas! >= bRoas! ? "good" : "bad", text: `${head}. What changed:` })
      else reasons.push({ tone: "info", text: `Against ${i.baseLabel}:` })
      for (const m of moved.slice(0, 4)) reasons.push({ tone: m.tone, text: m.text })
      // The two biggest causes, in the result's direction (a loss: what got worse; a gain: what got better)
      const lost = roas !== null && bRoas !== null && roas < bRoas
      for (const m of moved.filter((x) => x.tone === (lost ? "bad" : "good")).slice(0, 2)) brief(m.tone, m.short, 2)
    } else if (head) {
      reasons.push({ tone: "info", text: `${head}; cost per click, click rate, conversion rate and order value all within 15% of then.` })
    }
  } else if (b) {
    reasons.push({ tone: "info", text: `No sales or ad spend in ${i.baseLabel} to compare with.` })
  }

  // 2b. Our own product changes (changes log)
  if (i.changes) reasons.push(...changeReasons(i.changes, i))
  else if (i.prevDay) reasons.push(...changeReasons({ store: i.prevDay.changes.store, during: null, earlier: null, priced: null, drafted: null, live: null, unchanged: null, prices: null }, i))

  // 3. Few orders: one order more or less moves ROAS a lot
  if (n.orders > 0 && n.orders <= 3 && n.spend > 0 && aov !== null) {
    brief("info", `Only ${plural(n.orders, "order")}: too few to judge ${n.days === 1 ? "one day" : "these days"}`, 6)
    reasons.push({ tone: "info", text: `Only ${n.orders} order${n.orders === 1 ? "" : "s"}: one order more or less moves ROAS by ${x2(aov / n.spend)}, so ${n.days === 1 ? "one day says little on its own" : "these days say little on their own"}.` })
  }

  // 4. Where the Google spend went (Google's own conversion count)
  const p = i.products
  if (p && p.spend > 0) {
    const days = p.adTz ? ` Days as Google Ads counts them (${p.adTz.split("/").pop()!.replace(/_/g, " ")} time).` : ""
    const top = p.top.slice(0, 3).map((t) => `${t.title} ${eur(t.spend)} (${t.conversions > 0 ? `${+t.conversions.toFixed(1)} conv.` : "0 conv."})`).join(" · ")
    if (p.zeroSpend > 0) {
      if (p.zeroSpend / p.spend >= 0.5) brief("bad", `${Math.round((p.zeroSpend / p.spend) * 100)}% of Google spend on products with no sale`, 3)
      reasons.push({ tone: p.zeroSpend / p.spend >= 0.5 ? "bad" : "info", text: `${eur(p.zeroSpend)} of ${eur(p.spend)} Google Shopping spend (${Math.round((p.zeroSpend / p.spend) * 100)}%) went to ${p.zeroCount} of ${p.count} products with no conversion in Google. Most spend: ${top}.${days}` })
    } else {
      reasons.push({ tone: "good", text: `Every product with Google Shopping spend had a conversion in Google. Most spend: ${top}.${days}` })
    }
  }

  // 5. Refunds (booked on the day of the refund, not the order day)
  if (i.refunds > 0) {
    if (n.revenue > 0 && i.refunds / n.revenue >= 0.1) brief("bad", `Refunds ${eur(i.refunds)} (${Math.round((i.refunds / n.revenue) * 100)}% of revenue)`, 5)
    reasons.push({ tone: "bad", text: `Refunds ${eur(i.refunds)} (${i.refundCount} refund${i.refundCount === 1 ? "" : "s"}${n.revenue > 0 ? `, ${Math.round((i.refunds / n.revenue) * 100)}% of revenue` : ""}). A refund counts on the day it was made; the order can be older.` })
  }

  // 6. Supplier costs
  if (n.revenue > 0 && n.orders > 0) {
    const cp = (i.cogs / n.revenue) * 100
    const notFinal = i.notQuoted > 0 || i.notBilled > 0
    if (i.cogsTarget && cp > i.cogsTarget[1]) brief("bad", `COGS ${Math.round(cp)}% of revenue (target ${i.cogsTarget[0]}-${i.cogsTarget[1]}%)${notFinal ? ", costs still missing" : ""}`, 4)
    else if (notFinal) brief("bad", i.notQuoted > 0 ? `${plural(i.notQuoted, "order")} with an item not quoted: real profit is lower` : `${plural(i.notBilled, "order")} not billed yet: real profit is lower`, 4)
    if (i.cogsTarget && cp > i.cogsTarget[1] && !notFinal) reasons.push({ tone: "bad", text: `COGS ${cp.toFixed(1)}% of revenue, above the ${i.cogsTarget[0]}-${i.cogsTarget[1]}% target.` })
    else if (i.cogsTarget && cp > i.cogsTarget[1]) reasons.push({ tone: "bad", text: `COGS already ${cp.toFixed(1)}% of revenue (target ${i.cogsTarget[0]}-${i.cogsTarget[1]}%), with costs still missing.` })
    else if (i.cogsTarget && !notFinal && cp >= i.cogsTarget[0]) reasons.push({ tone: "good", text: `COGS ${cp.toFixed(1)}% of revenue, inside the ${i.cogsTarget[0]}-${i.cogsTarget[1]}% target.` })
    if (i.notQuoted > 0) reasons.push({ tone: "bad", text: `${i.notQuoted} order${i.notQuoted === 1 ? "" : "s"} with an item USAdrop hasn't quoted yet: the items without a price count at $0, so the real profit is lower than shown.` })
    if (i.notBilled > 0) reasons.push({ tone: "bad", text: `${i.notBilled} order${i.notBilled === 1 ? "" : "s"} not billed by ShipGoods yet: counted at €0, so the real profit is lower than shown.` })
  }

  // 7. Fees
  if (i.txnFee + i.mbFee > 0) {
    const parts: string[] = []
    if (i.txnFee > 0) parts.push(`transaction fee ${eur(i.txnFee)} (${Math.round(i.txnRate * 1000) / 10}% of revenue)`)
    if (i.mbFee > 0) parts.push(`media buyer fee ${eur(i.mbFee)} (${Math.round(i.mbRate * 1000) / 10}% of ad spend)`)
    reasons.push({ tone: "info", text: `Fees ${eur(i.txnFee + i.mbFee)}: ${parts.join(" + ")}.` })
  }

  // Product lines: best seller, most Google spend, our price changes, drafted (owner, 18 Dec 2026: "why is this drafted
  // then" + "also take into account any product actions for example our bestseller got price raise since cog to high")
  const prod: Reason[] = []
  const pr = i.changes?.prices || []
  const cur = i.cur || ""
  const priceOf = (ids: string[] | undefined) => (ids && ids.length ? pr.find((p) => ids.includes(p.pid)) : undefined)
  const priceNote = (p: PriceItem | undefined) => p ? `; price ${p.new > p.old ? "raised" : "cut"} ${cur}${p.old.toFixed(2)} → ${cur}${p.new.toFixed(2)} ${p.during ? (i.dayOpen ? "today" : n.days === 1 ? "on this day" : "in this period") : `on ${dayName(p.day)}`} (${whyShort(p.reason)})` : ""
  const sold = (i.sold || []).filter((x) => x.units > 0)
  if (sold.length) {
    const top = sold[0]
    const tied = sold.filter((x) => x.units === top.units).length - 1
    prod.push({ tone: "good", text: `Best seller: ${shortTitle(top.title)}, ${top.units} sold${top.revenue !== null ? ` (${eur(top.revenue)})` : ""}${tied ? `, tied with ${plural(tied, "other")}` : ""}${priceNote(priceOf(top.ids))}` })
  }
  const pt = i.products?.top[0]
  if (pt && pt.spend >= 1) prod.push({ tone: pt.conversions > 0 ? "good" : "bad", text: `Most spend: ${shortTitle(pt.title)} ${eur(pt.spend)}, ${pt.conversions > 0 ? `${+pt.conversions.toFixed(1)} sale${pt.conversions === 1 ? "" : "s"}` : "no sale"} in Google${priceNote(priceOf(pt.pid ? [pt.pid] : undefined))}` })
  if (pr.length) {
    const up = pr.filter((p) => p.new > p.old), down = pr.filter((p) => p.new < p.old)
    const avg = (l: PriceItem[]) => pct(l.reduce((a, p) => a + p.pct, 0) / l.length)
    const parts: string[] = []
    if (up.length) parts.push(`${up.length} raised (avg ${avg(up)}: ${tally(up.map((p) => whyShort(p.reason)))})`)
    if (down.length) parts.push(`${down.length} cut (avg ${avg(down)}: ${tally(down.map((p) => whyShort(p.reason)))})`)
    prod.push({ tone: "info", text: `Prices in ${i.baseLabel} and ${i.dayOpen ? "today" : n.days === 1 ? "this day" : "this period"}: ${parts.join(", ")}` })
  }
  // What we did the day before and today (owner, 18 Dec 2026: "also what we did day before"), with each product's reason
  const db = i.changes?.dayBefore
  if (db) {
    const why = db.items.filter((x) => x.kind === "raise" || x.kind === "lower" || x.kind === "draft").map((x) => whyShort(x.reason))
    prod.push({ tone: "info", text: `Day before (${dayName(db.day)}): ${groupsText(db.groups)}${why.length ? ` (${tally(why)})` : ""}` })
  }
  const du = i.changes?.during
  if (du) prod.push({ tone: "info", text: `${i.dayOpen ? "Today so far" : n.days === 1 ? "On this day" : "In this period"}: ${groupsText(du.groups)}` })
  const dr = i.changes?.drafted
  if (dr && dr.before.spend > 0) {
    // Each product's rule, so "3 sales" never reads as "we drafted sellers": the sales are all drafted products together
    const items = dr.items || []
    let t = `Drafted ${plural(dr.products, "product")} in ${i.baseLabel}${items.length ? ` (${tally(items.map((d) => whyShort(d.reason)), 3)})` : ""}: they took ${eur(dr.before.spend / 7)} a day, ${dr.before.conversions > 0 ? `${+dr.before.conversions.toFixed(1)} Google sales together in their last week` : "no sale in their last week"}`
    if (dr.after.spend >= 5) {
      const most = items.slice().sort((a, b) => b.after.spend - a.after.spend)[0]
      t += `. Google still spent ${eur(dr.after.spend)} on them after${most && most.after.spend >= 1 ? ` (most: ${shortTitle(most.title || most.pid)} ${eur(most.after.spend)})` : ""}`
    }
    prod.push({ tone: dr.after.spend >= 5 ? "bad" : "info", text: t })
    // The drafted products that still had Google sales in their last week: which ones, and the rule that drafted them
    const selling = items.filter((d) => d.before.conversions > 0).sort((a, b) => b.before.conversions - a.before.conversions)
    if (selling.length) prod.push({ tone: "info", text: `Had sales before the draft: ${selling.slice(0, 3).map((d) => `${shortTitle(d.title || d.pid)} ${plural(+d.before.conversions.toFixed(1), "sale")}, ${eur(d.before.spend)} spend (${whyShort(d.reason)})`).join("; ")}${selling.length > 3 ? `; ${selling.length - 3} more` : ""}` })
  } else if (dr) {
    // No Google numbers per product (not in yet, or Google refused): still say what we drafted and why
    prod.push({ tone: "info", text: `Drafted ${plural(dr.products, "product")} in ${i.baseLabel}${dr.items?.length ? ` (${tally(dr.items.map((d) => whyShort(d.reason)), 3)})` : ""}` })
  }

  const margin = n.revenue > 0 ? ` (${((i.profit / n.revenue) * 100).toFixed(1)}% of revenue)` : ""
  return {
    headline: i.profit >= 0 ? `Made ${eur(i.profit)}${margin}` : `Lost ${eur(-i.profit)}`,
    tone: i.profit >= 0 ? "good" : "bad",
    take: takeOf(i, roas, shifts),
    // "Day not over yet" comes on top of the 4
    products: prod,
    main: short.sort((a, b) => a.rank - b.rank).slice(0, MAIN_MAX + (i.dayOpen ? 1 : 0)).map(({ tone, text }) => ({ tone, text })),
    reasons,
  }
}
