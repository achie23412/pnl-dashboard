// Product Launch: which products to put live first (owner, 17 Dec 2026: "always 10 a day … I can just manually [pick]
// what 10 products to put live but still rank them in what order is recommended most based on data").
// The same signals and multipliers as the batch planner (UploadPlanner), per product instead of per product type:
//  - the product idea (Product Ideas): commercial × evidence score, high priority ×1.5. Evidence = competitors selling
//    how strong the competitor is (visits, growth) and the product's place in its bestsellers; commercial = launch timing,
//    gap in our catalogue, market fit. Checked and not a strong competitor's bestseller = score 0, red label and held
//    (owner, 22 Dec 2026: "we don't just take products of competitors that have low visits"; 23 Dec: "only if it says MoM
//    or high visitors or high MoM they should get picked")
//  - the store's own Google results for this product type, last 30 days (from €20 spend): ROAS ≥ 2.5 ×1.4,
//    ROAS under 1.8 ×0.5, spend without a sale ×0.4 (OAK Google Ads SOP thresholds: 2.5 target, under 1.8 excluded).
//    Season's ×1.6 may never put types this store loses money on above types that sell (owner, 19 Dec 2026: "fix the
//    most optimal ranking"; S&A tops at ROAS 1.3 above a jumper that sells). From €60 spend = held
//  - how products around its price do here (±15%, from €60 spend): 20%+ better than the store's average ×1.4, 20%+
//    worse ×0.7 (lib/own-results.ts, with the test on 804 products; owner, 29 Dec 2026)
//  - what sells in the store: this gender + type's share of the store's units sold, last 30 days (sellsBoost ×1 to ×1.9,
//    from 3 units)
//    ROAS and what sells are per gender + type when that has €20 spend, else per type (22 Dec 2026: W&F men's trousers
//    3.09, women's 0.58)
//  - season (lib/launch-fit.ts, 22 Dec 2026): the searches for this exact kind of product; no search data for it = the
//    season of its type (Seasons page)
//  - held: not from a validated competitor, a type with ROAS under 1.8 here, or (lib/launch-fit.ts) out of season, season
//    over or a price far above what sells here = at the bottom with a red label and never ticked by itself. The first pick
//    (UploadPlanner) leaves the same products out
//  - all open drafts of the store in one list, whatever batch they came from (owner, 29 Dec 2026: "overall and not per batch")
//  - a tie = the one more competitors sell first (the evidence score stops counting at 4 competitors)
//  - then mixed (lib/launch-mix.ts): the next product of a type already higher up counts ×0.6 per earlier one, so the
//    day's 10 aren't all jackets (owner, 19 Dec 2026: "still mix and match")
// Missing data is left out, never guessed: a product without a Product Ideas record has no idea score and is ranked
// after the ones that have one (by the other signals).
import { salesMix, sellsBoost, exactType, productGender, GENDER_LABEL, type MixGender } from "@/lib/sales-mix"
import { ownResults, typeFit, typeLine, priceBand, TARGET_ROAS, LOW_ROAS, type OwnProduct } from "@/lib/own-results"
import { seasonWeight, type CategorySeason } from "@/lib/season-keywords"
import { mixOrder, signalTone, type SignalTone } from "@/lib/launch-mix"
import { seasonFit, priceFit, PRICE_TIMES, type SearchKind, type SeasonDates } from "@/lib/launch-fit"
import { soldListPrice } from "@/lib/list-price"
import { isStrongPick, isNotStrong, pickLine, pickRank, weakSource } from "@/lib/competitor-rules"

export type LaunchIdea = {
  id: number; priority: "high" | "medium" | "low" | null; priority_reason: string | null
  evidence_score: number | null; commercial_score: number | null; competitor_count: number | null
  category: string | null; gender: string | null; launch_by: string | null
}
// tag = the short word shown on Product Launch, in its tone (signalTone); text + tip = the numbers on hover
// hold = why it isn't ticked by itself (null = fine)
export type LaunchRank = { idea: number | null; mult: number; score: number; category: string; competitors: number; hold: string | null; why: { tag: string; text: string; tone: SignalTone; tip?: string }[] }

const x = (n: number) => `×${n.toFixed(1).replace(/\.0$/, "")}`

export function rankLaunch(a: { store: string; items: { id: number; title: string; price?: number | null; idea?: LaunchIdea | null }[]; catalog: OwnProduct[] | null; prices?: Map<string, number> | null; seasons: CategorySeason[] | null; kinds: SearchKind[] | null; dates: SeasonDates; today: string }): Map<number, LaunchRank> {
  const out = new Map<number, LaunchRank>()
  const rows = (a.catalog || []).filter((p) => p.store === a.store)
  const own = ownResults(rows, a.prices)
  const mix = salesMix(rows, a.store, exactType)
  // The price each product sold at (before discount), in the store's own currency (as the draft's price)
  const sold = rows.filter((p) => p.units_sold > 0).map((p) => ({ price: soldListPrice(p), units: p.units_sold }))
  const mixRow = new Map(mix.rows.map((r) => [`${r.gender}|${r.category}`, r]))
  const seasonOf = new Map((a.seasons || []).map((s) => [s.category, s]))
  for (const it of a.items) {
    const why: LaunchRank["why"] = []
    const o = it.idea
    let idea: number | null = null
    let hold: string | null = null
    if (o && o.commercial_score != null && o.evidence_score != null) {
      idea = (o.commercial_score / 100) * (o.evidence_score / 100) * (o.priority === "high" ? 1.5 : 1)
      if (isStrongPick(o.priority_reason)) why.push({ tag: `Bestseller #${pickRank(o.priority_reason)}`, text: pickLine(o.priority_reason), tone: "green", tip: `Evidence ${o.evidence_score}/100, potential ${o.commercial_score}/100 · sold by ${o.competitor_count ?? 0} tracked stores` })
      else if (isNotStrong(o.priority_reason)) {
        const weak = weakSource(o.priority_reason)
        idea = 0
        hold = weak ? `Weak competitor: ${weak.domain}, ${weak.visits} visits a month, ${weak.growth || "growth not known yet"}` : "Not a bestseller of a validated competitor"
        why.push({ tag: weak ? "Weak competitor" : "Not a validated bestseller", text: weak ? hold : o.priority_reason!, tone: "red", tip: "Not ticked by itself. Delete it, or tick it yourself if you still want it." })
      }
      else why.push({ tag: o.priority === "high" ? "Strong idea" : o.priority === "low" ? "Weak idea" : "Medium idea", text: `Idea ${o.priority || "-"} · ${o.competitor_count ?? 0} competitor${o.competitor_count === 1 ? "" : "s"}`, tone: o.priority === "high" ? "green" : o.priority === "low" ? "red" : "orange", tip: o.priority_reason || `Evidence ${o.evidence_score}/100, potential ${o.commercial_score}/100` })
    } else why.push({ tag: "No idea data", text: "No Product Ideas data", tone: "orange", tip: "Not found on Product Ideas, so no idea score: ranked after the products that have one" })
    const byTitle = exactType(it.title)
    const category = byTitle !== "Other" ? byTitle : o?.category || byTitle
    const g: MixGender = o?.gender === "men" || o?.gender === "women" ? o.gender : productGender(it.title)
    let mult = 1
    const t = typeFit(own, g, category)
    if (t) {
      const tip = `Your Google results for ${t.name.toLowerCase()} in ${a.store}, last 30 days: €${Math.round(t.spend)} spent, ROAS ${t.roas.toFixed(2)} (target ${TARGET_ROAS}, under ${LOW_ROAS} is too low)`
      if (t.mult > 1) why.push({ tag: "Good ROAS here", text: `${t.name}: ROAS ${t.roas.toFixed(1)} here ${x(t.mult)}`, tone: signalTone(t.mult), tip })
      else if (t.mult < 1) {
        why.push({ tag: t.revenue <= 0 ? "No sales here" : "Low ROAS here", text: `${typeLine(t)} ${x(t.mult)}`, tone: signalTone(t.mult), tip: t.weak ? `${tip}\nNot ticked by itself. Delete it, or tick it yourself if you still want it.` : tip })
        if (t.weak) hold = hold || `Too low here. ${typeLine(t)}`
      }
      mult *= t.mult
    }
    const sells = mixRow.get(`${g}|${category}`)
    const boost = sellsBoost(sells)
    if (boost > 1 && sells) { mult *= boost; why.push({ tag: "Sells well here", text: `Sells: ${sells.units} ${GENDER_LABEL[g].toLowerCase()} ${category.toLowerCase()} ${x(boost)}`, tone: signalTone(boost), tip: `${Math.round(sells.share * 100)}% of the units ${a.store} sold in the last 30 days` }) }
    const fit = seasonFit({ title: it.title, kinds: a.kinds, dates: a.dates, today: a.today })
    const pb = priceBand(own, it.price)
    if (pb && pb.mult !== 1) {
      mult *= pb.mult
      why.push({ tag: pb.mult > 1 ? "Price sells well here" : "Price does worse here", text: `Products of ${pb.from.toFixed(0)} to ${pb.to.toFixed(0)}: ROAS ${pb.roas.toFixed(1)} here, ${pb.avg.toFixed(1)} on average ${x(pb.mult)}`, tone: signalTone(pb.mult), tip: `${pb.products} products around this price in ${a.store}, last 30 days` })
    }
    const pf = priceFit(it.price, sold)
    if (pf?.hold) { hold = "Price far above what sells here"; why.unshift({ tag: "Price too high here", text: `${Number(it.price).toFixed(2)}, the highest price sold here in 30 days is ${pf.top.toFixed(2)}`, tone: "red", tip: `Over ${PRICE_TIMES}x that price: not ticked by itself. Tick it yourself if you want to try it.` }) }
    if (fit?.hold) { hold = fit.text; why.unshift({ tag: fit.tag, text: fit.text, tone: "red", tip: "Not ticked by itself. Tick it yourself if you want it live anyway." }) }
    else if (fit) {
      mult *= fit.mult
      if (fit.mult !== 1) why.push({ tag: fit.tag, text: `${fit.text} ${x(fit.mult)}`, tone: signalTone(fit.mult), tip: `Google searches in ${a.store}'s market (Seasons page)` })
    } else if (a.seasons?.length) {
      // No searches for this exact product: its type's season, with the same mild cut as above (22 Dec 2026: "off-season"
      // and "ending" types sold as well as the rest, so ×0.4 and ×0.3 put hoodies at the bottom for nothing)
      const ty = seasonOf.get(category)
      const sw = seasonWeight(ty)
      const m = sw.mult >= 1 ? sw.mult : ty && ty.growth <= -0.1 ? 0.7 : 1
      mult *= m
      if (m !== 1) why.push({ tag: m >= 1.6 ? "Season starts soon" : m > 1 ? "In season" : "Searches falling", text: `Season of ${category.toLowerCase()}: ${sw.why} ${x(m)}`, tone: signalTone(m), tip: `${category} in ${a.store}'s market (Seasons page)` })
    }
    out.set(it.id, { idea, mult, score: (idea ?? 0) * mult, category, competitors: o?.competitor_count ?? 0, hold, why })
  }
  return out
}

// Best first: held products last; then products with an idea score by score × the other signals, then the ones without, by the other signals
export function byRank(r: Map<number, LaunchRank>) {
  return (a: { id: number }, b: { id: number }) => {
    const x1 = r.get(a.id), y1 = r.get(b.id)
    if (!x1 || !y1) return x1 ? -1 : y1 ? 1 : 0
    if (!x1.hold !== !y1.hold) return x1.hold ? 1 : -1
    if ((x1.idea == null) !== (y1.idea == null)) return x1.idea == null ? 1 : -1
    return y1.score - x1.score || y1.mult - x1.mult || y1.competitors - x1.competitors || a.id - b.id
  }
}

// Best first and mixed: sorted by byRank, held products at the bottom, then the products with an idea score are mixed by type on score, and after
// them the ones without, mixed on the other signals
export function mixedByRank<T extends { id: number }>(list: T[], r: Map<number, LaunchRank>): T[] {
  const sorted = list.slice().sort(byRank(r))
  const type = (t: T) => r.get(t.id)?.category || "Other"
  const free = sorted.filter((t) => !r.get(t.id)?.hold)
  const withIdea = free.filter((t) => r.get(t.id)?.idea != null)
  const without = free.filter((t) => r.get(t.id)?.idea == null)
  return [...mixOrder(withIdea, (t) => r.get(t.id)!.score, type), ...mixOrder(without, (t) => r.get(t.id)?.mult ?? 0, type), ...sorted.filter((t) => r.get(t.id)?.hold)]
}
