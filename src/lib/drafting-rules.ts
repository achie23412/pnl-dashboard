// The Drafting panel's own rules (Ascend SOP 4 to 11 with Kevin's 1.9 line) on 7 / 14 / 30-day numbers. Moved out of
// api/drafting-products so they can be tested (audit, 22 Dec 2026). Tests: tests/drafting-rules.test.mjs.
import type { ProductMetrics } from "@/lib/google-product-metrics"
import type { Priority } from "@/lib/change-priority"

const SPEND_THRESHOLD_EUR = 30
const round2 = (n: number) => Math.round(n * 100) / 100

export interface DraftingCandidate {
  store: string
  product_id: string
  product_title: string
  rule_number: number
  rule_type: "hard" | "review"
  action: "draft" | "raise_price" | "duplicate" | "keep" // duplicate = the price is right already (drafting-price.ts)
  reason: string
  metrics: ProductMetrics
  // 15% feed rule: fits in today's room, or waits until tomorrow (Google stores)
  when?: "today" | "tomorrow"
  // Which to do first (lib/change-priority): euros per month at stake + trend; rank within the list
  priority?: Priority
  rank?: number
}

// 0 sales in 30 days on real ad spend: rule 1, 4 or 5 depends on its sales since live, which these 30-day numbers don't
// have. No advice from here: the To do list knows them (audit, 22 Dec 2026: this list said "don't draft" where To do said
// "draft now").
export function noSalesIn30Days(m: ProductMetrics): boolean {
  return m.sales_30d <= 0 && (m.spend_30d >= SPEND_THRESHOLD_EUR || (m.spend_30d >= 10 && m.cpc_30d > 1.05))
}

// 7 and 14 days both red on a product that sells: Kevin's draft rule (22 Dec 2026). To do decides it: it counts whole days and
// knows the last price change. This list said "don't draft" to the same product (31 Dec 2026). Both periods need €30+ ad
// spend (owner, 1 Jan 2027: "otherwise not enough data yet"); the 7 days lie in the 30, so those have it too.
export function twoReds(m: ProductMetrics): boolean {
  const red = (spend: number, roas: number) => spend >= SPEND_THRESHOLD_EUR && roas < 1
  return m.sales_30d > 0 && m.spend_30d >= SPEND_THRESHOLD_EUR && red(m.spend_7d, m.roas_7d) && red(m.spend_14d, m.roas_14d)
}

/** What the rules say about one product: one answer, the first rule that matches decides (none = nothing to say). */
export function evaluateRules(
  store: string,
  productId: string,
  title: string,
  m: ProductMetrics,
): DraftingCandidate[] {
  const results: DraftingCandidate[] = []
  const base = { store, product_id: productId, product_title: title, metrics: m }
  if (m.sales_30d <= 0) return results // To do decides (noSalesIn30Days)

  // --- Hard rules (rules 1-3 need published_at, skipped) ---

  // Rule 4: Has sold + spend >= €50 + ROAS < 1 (approximated with 30d data) = draft, a hard rule (owner, 18 Dec 2026:
  // back to the SOP; Kevin's "don't draft a seller" is for products under ROAS 1.9, not ROAS under 1)
  if (m.sales_30d > 0 && m.spend_30d >= 50 && m.roas_30d < 1 && m.roas_30d > 0) {
    results.push({
      ...base,
      rule_number: 4,
      rule_type: "hard",
      action: "draft",
      reason: `Has ${m.sales_30d} sales but ROAS ${m.roas_30d.toFixed(2)} on €${round2(m.spend_30d)} spend (30d)`,
    })
    return results // a draft is the answer: no second line saying "don't draft"
  }

  // Rule 5: 30d spend >= €10 + ROAS < 1 + CPC > €1.05 + no sale in 14d
  if (m.spend_30d >= 10 && m.roas_30d < 1 && m.cpc_30d > 1.05 && m.sales_14d === 0) {
    results.push({
      ...base,
      rule_number: 5,
      rule_type: "hard",
      action: "draft",
      reason: `CPC €${m.cpc_30d.toFixed(2)} + ROAS ${m.roas_30d.toFixed(2)} + 0 sales in 14d`,
    })
    return results
  }

  if (twoReds(m)) return results // To do decides

  // --- Review rules: only products with 30d spend >= threshold AND 30d ROAS <= 2.2 ---
  if (m.spend_30d < SPEND_THRESHOLD_EUR || m.roas_30d > 2.2) return results

  // Coach Kevin (14 Dec 2026): sells with 30d ROAS under 1.9 and €30+ spend → price change or duplicate, not a draft
  // (rules 7 and 10 below can only flag 1.9+ products now, so they say "keep" instead of "draft").
  if (m.sales_30d > 0 && m.roas_30d < 1.9) {
    results.push({
      ...base,
      rule_number: 8,
      rule_type: "review",
      action: "raise_price",
      reason: `30d ROAS ${m.roas_30d.toFixed(2)} < 1.9 on €${round2(m.spend_30d)} spend: change the price or duplicate, don't draft (Kevin)`,
    })
    return results
  }

  // Rule 6: Uptrend (ROAS rises 30→14→7d) → Keep
  if (m.roas_7d > m.roas_14d && m.roas_14d > m.roas_30d && m.roas_7d > 0) {
    results.push({
      ...base,
      rule_number: 6,
      rule_type: "review",
      action: "keep",
      reason: `ROAS uptrend: 30d ${m.roas_30d.toFixed(2)} → 14d ${m.roas_14d.toFixed(2)} → 7d ${m.roas_7d.toFixed(2)}`,
    })
    return results
  }

  // Rule 7: ROAS < 2 over 7d or 14d + >= €100 spend → Draft
  // SOP: the €100 spend must be in the same window as the low ROAS
  if ((m.roas_7d < 2 && m.spend_7d >= 100) || (m.roas_14d < 2 && m.spend_14d >= 100)) {
    results.push({
      ...base,
      rule_number: 7,
      rule_type: "review",
      action: "keep",
      reason: `Keep (30d ROAS ${m.roas_30d.toFixed(2)} is 1.9+, coach rule), watch: ROAS 7d ${m.roas_7d.toFixed(2)} on €${round2(m.spend_7d)} / 14d ${m.roas_14d.toFixed(2)} on €${round2(m.spend_14d)} spend`,
    })
    return results
  }

  // Rule 9: Downtrend + 30d ROAS 1.9-2.2 → Raise price
  const downtrend = m.roas_7d < m.roas_14d && m.roas_14d < m.roas_30d
  if (downtrend && m.roas_30d >= 1.9 && m.roas_30d <= 2.2) {
    results.push({
      ...base,
      rule_number: 9,
      rule_type: "review",
      action: "raise_price",
      reason: `Downtrend: 30d ${m.roas_30d.toFixed(2)} → 14d ${m.roas_14d.toFixed(2)} → 7d ${m.roas_7d.toFixed(2)}. Raise price ≥10%`,
    })
    return results
  }

  // Rule 10: No sale in 14d + 7d spend not rising → Draft
  const spend7dDaily = m.spend_7d / 7
  const spend14dDaily = m.spend_14d / 14
  if (m.sales_14d === 0 && spend7dDaily <= spend14dDaily) {
    results.push({
      ...base,
      rule_number: 10,
      rule_type: "review",
      action: "keep",
      reason: `Keep (30d ROAS ${m.roas_30d.toFixed(2)} is 1.9+, coach rule), watch: no sale in 14d, 7d avg spend €${round2(spend7dDaily)}/d vs 14d avg €${round2(spend14dDaily)}/d`,
    })
    return results
  }

  // Rule 11: None of above → Keep
  results.push({
    ...base,
    rule_number: 11,
    rule_type: "review",
    action: "keep",
    reason: "No review rule triggered → keep",
  })
  return results
}
