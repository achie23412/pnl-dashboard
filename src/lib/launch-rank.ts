// Product Launch: which products to put live first (owner, 17 Dec 2026: "always 10 a day … I can just manually [pick]
// what 10 products to put live but still rank them in what order is recommended most based on data").
// The same signals and multipliers as the batch planner (UploadPlanner), per product instead of per product type:
//  - the product idea (Product Ideas): commercial × evidence score, high priority ×1.5. Evidence = competitors selling
//    it, best-seller collections, repeat sightings; commercial = launch timing, gap in our catalogue, market fit.
//  - the store's own Google results for this product type, last 30 days (from €20 spend): ROAS ≥ 2.5 ×1.4,
//    ROAS under 1.8 ×0.5, spend without a sale ×0.4 (OAK Google Ads SOP thresholds: 2.5 target, under 1.8 excluded).
//    Was ×0.8 / ×0.5 (as the planner): season's ×1.6 then put types this store loses money on above types that sell
//    (owner, 19 Dec 2026: "fix the most optimal ranking"; S&A tops at ROAS 1.3 above a jumper that sells)
//  - what sells in the store: this gender + type's share of the store's units sold, last 30 days (sellsBoost ×1 to ×1.9,
//    from 3 units)
//  - season timing in the store's market (Seasons page: starts next month ×1.6, in season ×1.4, at peak ×0.7,
//    off-season ×0.4, ending ×0.3)
//  - then mixed (lib/launch-mix.ts): the next product of a type already higher up counts ×0.6 per earlier one, so the
//    day's 10 aren't all jackets (owner, 19 Dec 2026: "still mix and match")
// Missing data is left out, never guessed: a product without a Product Ideas record has no idea score and is ranked
// after the ones that have one (by the other signals).
import { salesMix, sellsBoost, productCategory, productGender, GENDER_LABEL, type MixProduct, type MixGender } from "@/lib/sales-mix"
import { seasonWeight, type CategorySeason } from "@/lib/season-keywords"
import { mixOrder, signalTone, type SignalTone } from "@/lib/launch-mix"

export type LaunchIdea = {
  id: number; priority: "high" | "medium" | "low" | null; priority_reason: string | null
  evidence_score: number | null; commercial_score: number | null; competitor_count: number | null
  category: string | null; gender: string | null; launch_by: string | null
}
// tag = the short word shown on Product Launch, in its tone (signalTone); text + tip = the numbers on hover
export type LaunchRank = { idea: number | null; mult: number; score: number; category: string; why: { tag: string; text: string; tone: SignalTone; tip?: string }[] }

const TARGET_ROAS = 2.5
const x = (n: number) => `×${n.toFixed(1).replace(/\.0$/, "")}`

export function rankLaunch(a: { store: string; items: { id: number; title: string; idea?: LaunchIdea | null }[]; catalog: MixProduct[] | null; seasons: CategorySeason[] | null }): Map<number, LaunchRank> {
  const out = new Map<number, LaunchRank>()
  const rows = (a.catalog || []).filter((p) => p.store === a.store)
  // Own Google results per product type (EUR when the catalog has it)
  const own = new Map<string, { spend: number; revenue: number }>()
  for (const p of rows) {
    const c = productCategory(p.product_name)
    const o = own.get(c) || { spend: 0, revenue: 0 }
    o.spend += p.eur?.ad_spend ?? p.ad_spend ?? 0
    o.revenue += p.eur?.revenue ?? p.sales_revenue ?? 0
    own.set(c, o)
  }
  const mix = salesMix(rows, a.store)
  const mixRow = new Map(mix.rows.map((r) => [`${r.gender}|${r.category}`, r]))
  const seasonOf = new Map((a.seasons || []).map((s) => [s.category, s]))
  for (const it of a.items) {
    const why: LaunchRank["why"] = []
    const o = it.idea
    let idea: number | null = null
    if (o && o.commercial_score != null && o.evidence_score != null) {
      idea = (o.commercial_score / 100) * (o.evidence_score / 100) * (o.priority === "high" ? 1.5 : 1)
      why.push({ tag: o.priority === "high" ? "Strong idea" : o.priority === "low" ? "Weak idea" : "Medium idea", text: `Idea ${o.priority || "-"} · ${o.competitor_count ?? 0} competitor${o.competitor_count === 1 ? "" : "s"}`, tone: o.priority === "high" ? "green" : o.priority === "low" ? "red" : "orange", tip: o.priority_reason || `Evidence ${o.evidence_score}/100, potential ${o.commercial_score}/100` })
    } else why.push({ tag: "No idea data", text: "No Product Ideas data", tone: "orange", tip: "Not found on Product Ideas, so no idea score: ranked after the products that have one" })
    const category = o?.category || productCategory(it.title)
    const g: MixGender = o?.gender === "men" || o?.gender === "women" ? o.gender : productGender(it.title)
    let mult = 1
    const ow = own.get(category)
    if (ow && ow.spend >= 20) {
      const roas = ow.spend > 0 ? ow.revenue / ow.spend : null
      if (roas != null && roas >= TARGET_ROAS) { mult *= 1.4; why.push({ tag: "Good ROAS here", text: `${category}: ROAS ${roas.toFixed(1)} here ${x(1.4)}`, tone: signalTone(1.4), tip: `Your Google results for ${category.toLowerCase()} in ${a.store}, last 30 days: ROAS ${roas.toFixed(2)} (target ${TARGET_ROAS})` }) }
      else if (ow.revenue === 0) { mult *= 0.4; why.push({ tag: "No sales here", text: `${category}: €${Math.round(ow.spend)} spent, no sales ${x(0.4)}`, tone: signalTone(0.4), tip: `Last 30 days in ${a.store}` }) }
      else if (roas != null && roas < 1.8) { mult *= 0.5; why.push({ tag: "Low ROAS here", text: `${category}: ROAS ${roas.toFixed(1)} here ${x(0.5)}`, tone: signalTone(0.5), tip: `Last 30 days in ${a.store}: under 1.8, the SOP's exclude line` }) }
    }
    const sold = mixRow.get(`${g}|${category}`)
    const boost = sellsBoost(sold)
    if (boost > 1 && sold) { mult *= boost; why.push({ tag: "Sells well here", text: `Sells: ${sold.units} ${GENDER_LABEL[g].toLowerCase()} ${category.toLowerCase()} ${x(boost)}`, tone: signalTone(boost), tip: `${Math.round(sold.share * 100)}% of the units ${a.store} sold in the last 30 days` }) }
    if (a.seasons?.length) {
      const sw = seasonWeight(seasonOf.get(category))
      mult *= sw.mult
      if (sw.mult !== 1) why.push({ tag: sw.mult >= 1.6 ? "Season starts soon" : sw.mult > 1 ? "In season" : sw.mult >= 0.7 ? "Season at peak" : sw.mult >= 0.4 ? "Off-season" : "Season ending", text: `Season: ${sw.why} ${x(sw.mult)}`, tone: signalTone(sw.mult), tip: `${category} in ${a.store}'s market (Seasons page)` })
    }
    out.set(it.id, { idea, mult, score: (idea ?? 0) * mult, category, why })
  }
  return out
}

// Best first: products with an idea score by score × the other signals, then the ones without, by the other signals
export function byRank(r: Map<number, LaunchRank>) {
  return (a: { id: number }, b: { id: number }) => {
    const x1 = r.get(a.id), y1 = r.get(b.id)
    if (!x1 || !y1) return x1 ? -1 : y1 ? 1 : 0
    if ((x1.idea == null) !== (y1.idea == null)) return x1.idea == null ? 1 : -1
    return y1.score - x1.score || y1.mult - x1.mult || a.id - b.id
  }
}

// Best first and mixed: sorted by byRank, then the products with an idea score are mixed by type on score, and after
// them the ones without, mixed on the other signals
export function mixedByRank<T extends { id: number }>(list: T[], r: Map<number, LaunchRank>): T[] {
  const sorted = list.slice().sort(byRank(r))
  const type = (t: T) => r.get(t.id)?.category || "Other"
  const withIdea = sorted.filter((t) => r.get(t.id)?.idea != null)
  const without = sorted.filter((t) => r.get(t.id)?.idea == null)
  return [...mixOrder(withIdea, (t) => r.get(t.id)!.score, type), ...mixOrder(without, (t) => r.get(t.id)?.mult ?? 0, type)]
}
