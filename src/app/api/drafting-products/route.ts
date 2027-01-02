import { NextRequest, NextResponse } from "next/server"
import { productStatusMap } from "@/lib/feed-watch"
import { feedRoomToday, type FeedRoom } from "@/lib/gmc-health"
import { googleProductMetrics } from "@/lib/google-product-metrics"
import { evaluateRules, noSalesIn30Days, twoReds, type DraftingCandidate } from "@/lib/drafting-rules"
import { priceAdvice, readPriceFacts } from "@/lib/drafting-price"
import { scoreChange } from "@/lib/change-priority"
import { cronLogged, recordRun } from "@/lib/cron-health"
import { learnPattern } from "@/lib/draft-pattern-server"
import { reasonOf } from "@/lib/reason-of"

export const dynamic = "force-dynamic"
export const maxDuration = 120 // the morning run also checks how the owner drafts (about 60 s at most, side by side)

const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)

async function run() {
  let m: Awaited<ReturnType<typeof googleProductMetrics>>
  // The page showed only "500" when Google or Windsor didn't answer (audit, 22 Dec 2026)
  try { m = await googleProductMetrics() } catch (e) { return NextResponse.json({ error: `Google's numbers per product were not read: ${reasonOf(e)}` }, { status: 500 }) }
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
  const isLive = (c: { store: string; product_id: string }) => { const st = facts[`${c.store}|${c.product_id}`]?.status; return st !== "draft" && st !== "archived" }
  // 0 sales in 30 days: named on the page, the To do list decides
  const noSales = rows.filter((r) => !incomplete.has(r.store) && noSalesIn30Days(r.metrics)).map((r) => ({ store: r.store, product_id: r.id, product_title: r.title })).filter(isLive)
  // 7 and 14 days red: the same, unless rule 4 or 5 already says draft here
  const named = new Set(candidates.map((c) => `${c.store}|${c.product_id}`))
  const reds = rows.filter((r) => !incomplete.has(r.store) && twoReds(r.metrics) && !named.has(`${r.store}|${r.id}`)).map((r) => ({ store: r.store, product_id: r.id, product_title: r.title })).filter(isLive)
  const alreadyDone = candidates.filter((c) => c.action !== "keep" && !isLive(c))
  let actionable = candidates.filter((c) => c.action !== "keep" && isLive(c))
  // On a Price Ladder or changed in the last 7 days = its price waits, as in Product Actions; at 28-32% COGS = duplicate only
  // (owner, 2 Jan 2027). Not readable = no price advice at all, and the page says so
  let waiting: DraftingCandidate[] = []
  const prices = actionable.filter((c) => c.action === "raise_price")
  if (prices.length) {
    try {
      const facts = await readPriceFacts(prices)
      waiting = prices.filter((c) => !priceAdvice(c, facts))
      actionable = actionable.map((c) => priceAdvice(c, facts)).filter((c): c is DraftingCandidate => !!c)
    } catch (e) {
      actionable = actionable.filter((c) => c.action !== "raise_price")
      errors.push(`No price advice for ${prices.length} product${prices.length === 1 ? "" : "s"}: it isn't known which prices are busy or right already (${reasonOf(e)})`)
    }
  }
  // A copy comes in as a draft: no feed change now, and no "+10% on sales" to rank it by
  for (const c of actionable) if (c.action !== "duplicate") c.priority = scoreChange({ action: c.action === "draft" ? "draft" : "raise", m: c.metrics, changePct: 10 })
  actionable.sort((a, b) => (b.priority?.score || 0) - (a.priority?.score || 0)) // most money at stake first
  actionable.forEach((c, i) => { c.rank = i + 1 })
  // Room left today per store: changed products (15% of the feed) and, for drafts, the daily draft limit
  const left: Record<string, { any: number; drafts: number }> = {}
  for (const c of actionable) {
    const r = room[c.store]
    if (!r || !r.limit || c.action === "duplicate") continue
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

  return NextResponse.json({
    generated_at: new Date().toISOString(),
    period: { from: from30, to },
    summary: {
      total_products: rows.length,
      actionable: actionable.length,
      draft: actionable.filter((c) => c.action === "draft").length,
      raise_price: actionable.filter((c) => c.action === "raise_price").length,
      duplicate: actionable.filter((c) => c.action === "duplicate").length,
      by_rule: Object.fromEntries(
        [4, 5, 6, 7, 8, 9, 10].map((r) => [r, actionable.filter((c) => c.rule_number === r).length]),
      ),
    },
    by_store: byStore,
    feed_room: room,
    already_done: alreadyDone.map((c) => ({ store: c.store, product_id: c.product_id, product_title: c.product_title, status: facts[`${c.store}|${c.product_id}`]?.status, since: facts[`${c.store}|${c.product_id}`]?.since })),
    no_sales: noSales,
    two_reds: reds,
    price_waiting: waiting.map((c) => ({ store: c.store, product_id: c.product_id, product_title: c.product_title })),
    all_candidates: candidates,
    errors,
    notes: [
      "Rules 1-3 need the date a product went live, which this list doesn't have. Product Actions checks those rules by itself.",
      "Spend is EUR (all Google accounts billed in EUR). Revenue is converted from store currency to EUR at the latest ECB rate, so ROAS is EUR ÷ EUR.",
    ],
  })
}

// Every morning, next to the list: the owner's newest drafts against what he kept (owner, 1 Jan 2027: "keep learning"). Its own
// line on Automations, and it never stops the list. Only for the scheduler: opening the page doesn't start it.
async function learn(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) return
  const error = await learnPattern().then(() => null, (e: unknown) => reasonOf(e))
  await recordRun("draft-pattern", !error, error).catch(() => {})
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("drafting-products", async (req: NextRequest) => (await Promise.all([run(), learn(req)]))[0])
