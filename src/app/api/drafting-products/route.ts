import { NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { productStatusMap } from "@/lib/feed-watch"
import { feedRoomToday, type FeedRoom } from "@/lib/gmc-health"
import { googleProductMetrics, type ProductMetrics } from "@/lib/google-product-metrics"
import { scoreChange, type Priority } from "@/lib/change-priority"
import { cronLogged } from "@/lib/cron-health"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const SPEND_THRESHOLD_EUR = 30

const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
const round2 = (n: number) => Math.round(n * 100) / 100


export interface DraftingCandidate {
  store: string
  product_id: string
  product_title: string
  rule_number: number
  rule_type: "hard" | "review"
  action: "draft" | "raise_price" | "keep"
  reason: string
  metrics: ProductMetrics
  // 15% feed rule: fits in today's room, or waits until tomorrow (Google stores)
  when?: "today" | "tomorrow"
  // Which to do first (lib/change-priority): euros per month at stake + trend; rank within the list
  priority?: Priority
  rank?: number
}

function evaluateRules(
  store: string,
  productId: string,
  title: string,
  m: ProductMetrics,
): DraftingCandidate[] {
  const results: DraftingCandidate[] = []
  const base = { store, product_id: productId, product_title: title, metrics: m }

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
  }

  // --- Review rules: only products with 30d spend >= threshold AND 30d ROAS <= 2.2 ---
  if (m.spend_30d < SPEND_THRESHOLD_EUR || m.roas_30d > 2.2) return results

  // Coach Kevin (14 Dec 2026): sells with 30d ROAS under 1.9 and €30+ spend → price change or duplicate, not a draft
  // (rules 7 and 10 below can only flag 1.9+ products now, so they say "keep" instead of "draft").
  if (m.roas_30d < 1.9) {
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

async function run() {
  const m = await googleProductMetrics()
  const rows = m.rows
  const errors = [...m.errors]
  const from30 = day(29)
  const to = day(0)
  const candidates: DraftingCandidate[] = []
  // Half the sales = no advice (owner, 19 Dec 2026; audit, 20 Dec 2026): a store whose Shopify sales or ROAS couldn't all
  // be read gets no draft or price advice, so a seller never shows "0 sales in 14 days → Draft now"
  const incomplete = new Set(m.incomplete)
  for (const s of Array.from(incomplete)) errors.push(`${s}: no draft or price advice until its sales are complete (tried again on the next load)`)

  for (const r of rows) {
    if (incomplete.has(r.store)) continue
    const metrics = r.metrics
    const flags = evaluateRules(r.store, r.id, r.title, metrics)
    for (const f of flags) candidates.push(f)
  }

  // Facts from Shopify (hourly feed check): a product already drafted / archived is done, not a to-do
  const [facts, room] = await Promise.all([
    productStatusMap().catch(() => ({} as Record<string, { status: string; since: string | null }>)),
    feedRoomToday().catch(() => ({} as Record<string, FeedRoom>)),
  ])
  const isLive = (c: DraftingCandidate) => { const st = facts[`${c.store}|${c.product_id}`]?.status; return st !== "draft" && st !== "archived" }
  const alreadyDone = candidates.filter((c) => c.action !== "keep" && !isLive(c))
  const actionable = candidates.filter((c) => c.action !== "keep" && isLive(c))
  for (const c of actionable) c.priority = scoreChange({ action: c.action === "draft" ? "draft" : "raise", m: c.metrics, changePct: 10 })
  actionable.sort((a, b) => (b.priority?.score || 0) - (a.priority?.score || 0)) // most money at stake first
  actionable.forEach((c, i) => { c.rank = i + 1 })
  // Room left today per store: changed products (15% of the feed) and, for drafts, the daily draft limit
  const left: Record<string, { any: number; drafts: number }> = {}
  for (const c of actionable) {
    const r = room[c.store]
    if (!r || !r.limit) continue
    const l = left[c.store] || (left[c.store] = { any: r.left, drafts: r.draftsLeft })
    const fits = l.any > 0 && (c.action !== "draft" || l.drafts > 0)
    c.when = fits ? "today" : "tomorrow"
    if (fits) { l.any--; if (c.action === "draft") l.drafts-- }
  }
  const byStore: Record<string, DraftingCandidate[]> = {}
  for (const c of actionable) {
    if (!byStore[c.store]) byStore[c.store] = []
    byStore[c.store].push(c)
  }

  // Try to store in Supabase (non-blocking: table may not exist yet)
  let stored = false
  try {
    const db = getServiceClient()
    const rows = actionable.map((c) => ({
      store: c.store,
      product_id: c.product_id,
      product_title: c.product_title,
      rule_number: c.rule_number,
      rule_type: c.rule_type,
      action: c.action,
      reason: c.reason,
      metrics: c.metrics,
    }))
    if (rows.length > 0) {
      await db.from("drafting_candidates").delete().neq("id", 0).eq("dismissed", false)
      const { error } = await db.from("drafting_candidates").insert(rows)
      if (error) errors.push(`Supabase: ${error.message}`)
      else stored = true
    }
  } catch (e) {
    errors.push(`Supabase: ${e instanceof Error ? e.message : String(e)}`)
  }

  return NextResponse.json({
    generated_at: new Date().toISOString(),
    period: { from: from30, to },
    summary: {
      total_products: rows.length,
      actionable: actionable.length,
      draft: actionable.filter((c) => c.action === "draft").length,
      raise_price: actionable.filter((c) => c.action === "raise_price").length,
      by_rule: Object.fromEntries(
        [4, 5, 6, 7, 8, 9, 10].map((r) => [r, actionable.filter((c) => c.rule_number === r).length]),
      ),
    },
    by_store: byStore,
    feed_room: room,
    already_done: alreadyDone.map((c) => ({ store: c.store, product_id: c.product_id, product_title: c.product_title, status: facts[`${c.store}|${c.product_id}`]?.status, since: facts[`${c.store}|${c.product_id}`]?.since })),
    all_candidates: candidates,
    stored,
    errors,
    notes: [
      "Rules 1-3 need product published date (not available from Windsor/Shopify). Check those manually in Adgain.",
      "Spend is EUR (all Google accounts billed in EUR). Revenue is converted from store currency to EUR at the latest ECB rate, so ROAS is EUR ÷ EUR.",
    ],
  })
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("drafting-products", run)
