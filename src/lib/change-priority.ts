// Which product change to do first (shared by every page that asks you to change products).
// Score = euros per month at stake, from facts only (Google spend, Shopify sales, ROAS, break-even ROAS),
// made bigger when the trend says it is getting worse (or selling more) and smaller when it is improving.
// Same numbers on every page, so #1 on Price Suggestions means the same as #1 on Drafting System.
import type { ProductMetrics } from "@/lib/google-product-metrics"

export type ChangeAction = "draft" | "raise" | "lower" | "fix" | "republish"
export interface PriorityInput {
  action: ChangeAction
  m?: ProductMetrics | null // 7/14/30-day facts (Google stores); null = only 30-day numbers below
  spend30?: number | null
  revenue30?: number | null // EUR
  units30?: number | null
  roas30?: number | null
  beRoas?: number | null
  changePct?: number | null // price change, e.g. 10 or -8
}
export interface Priority { eur: number; score: number; reasons: string[]; trend: "worse" | "better" | null }

const r0 = (n: number) => Math.round(n)
const x2 = (n: number) => `${n.toFixed(2)}x`

export function scoreChange(i: PriorityInput): Priority {
  const m = i.m || null
  const spend = m ? m.spend_30d : i.spend30 ?? 0
  const rev = m ? m.revenue_30d : i.revenue30 ?? 0
  const units = m ? m.sales_30d : i.units30 ?? 0
  const roas = m ? m.roas_30d : i.roas30 ?? (spend > 0 ? rev / spend : 0)
  const be = i.beRoas && i.beRoas > 0 ? i.beRoas : null
  const reasons: string[] = []
  let eur = 0

  // Money lost on ads per month: everything when nothing sells, else the part under break-even
  const loss = units === 0 ? spend : be && roas < be ? spend * (1 - roas / be) : 0

  if (i.action === "draft") {
    eur = loss || spend * 0.25
    reasons.push(units === 0 ? `€${r0(spend)} ad spend, 0 sales in 30 days` : loss ? `losing ~€${r0(loss)}/month (ROAS ${x2(roas)} under break-even ${x2(be!)})` : `€${r0(spend)} spend at ROAS ${x2(roas)}`)
  } else if (i.action === "raise") {
    const pct = Math.abs(i.changePct ?? 10) / 100
    const gain = rev * pct
    eur = gain + loss
    reasons.push(`+${r0(pct * 100)}% on €${r0(rev)} sales/month ≈ €${r0(gain)} extra margin`)
    if (loss) reasons.push(`stops ~€${r0(loss)}/month loss under break-even`)
  } else if (i.action === "lower") {
    // Upside is a guess (more sales at a lower price), so it counts for less
    eur = spend * 0.25
    reasons.push(`€${r0(spend)} spend, only ${units} sale${units === 1 ? "" : "s"}: a lower price may sell more (uncertain)`)
  } else if (i.action === "republish") {
    // Back live: a product that sold is a draft now, so those sales stop while it stays offline
    eur = rev || spend
    reasons.push(rev ? `€${r0(rev)} sales in the last 30 days, none while it's a draft` : `€${r0(spend)} ad spend in 30 days`)
  } else {
    eur = rev || spend
    reasons.push(rev ? `€${r0(rev)} sales/month blocked while Google rejects it` : `€${r0(spend)} spend/month`)
  }

  // Trend (needs the 7-day facts and enough spend to mean something)
  let mult = 1
  let trend: Priority["trend"] = null
  // (not for Back live: its 7 days are low because it was offline)
  if (m && i.action !== "republish" && m.spend_7d >= 10 && m.roas_30d > 0) {
    if (m.roas_7d < m.roas_30d * 0.85) { mult *= 1.3; trend = "worse"; reasons.push(`getting worse: ROAS 7d ${x2(m.roas_7d)} vs 30d ${x2(m.roas_30d)}`) }
    else if (m.roas_7d > m.roas_30d * 1.15) { mult *= i.action === "draft" ? 0.6 : 0.9; trend = "better"; reasons.push(`improving: ROAS 7d ${x2(m.roas_7d)} vs 30d ${x2(m.roas_30d)}`) }
  }
  if (m && i.action === "raise" && m.sales_30d >= 3 && (m.sales_7d * 30) / 7 > m.sales_30d * 1.2) {
    mult *= 1.2; reasons.push(`selling more lately: ${m.sales_7d} in 7 days`)
  }
  eur = Math.round(eur)
  return { eur, score: eur * mult, reasons, trend }
}

// Key to find a product's facts from a page row: by Shopify product id, else by title
export const factKey = (store: string, idOrTitle: string) => `${store}|${String(idOrTitle).trim().toLowerCase()}`

// Ranks a list in place by score (highest first) and returns rank numbers by index key
export function rankBy<T>(rows: T[], score: (r: T) => number): Map<T, number> {
  const sorted = rows.slice().sort((a, b) => score(b) - score(a))
  return new Map(sorted.map((r, i) => [r, i + 1]))
}
