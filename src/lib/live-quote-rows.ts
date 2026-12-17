// Every live (published) product of the USAdrop stores with its USAdrop price, USAdrop's answer and its priority (server
// only). Ready for Quotation's Live products tab, and the quotation alert: live products that sold in the last 30 days
// without a USAdrop price go to USAdrop after the new listings (owner, 17 Dec 2026: "also add these to the need quote …
// but first the new listings have prio").
import { usdRates, LIVE_STORES, fetchLiveProducts, loadLiveAnswers } from "@/lib/product-quotes"
import { loadUsadropPrices } from "@/lib/usadrop-prices"
import { googleProductMetrics } from "@/lib/google-product-metrics"

export async function liveQuoteRows(role: string | null) {
  const [feeds, prices, answers, facts] = await Promise.all([
    Promise.all(Object.keys(LIVE_STORES).map((s) => fetchLiveProducts(s))),
    loadUsadropPrices(),
    loadLiveAnswers(),
    googleProductMetrics().catch((e) => ({ rows: [], errors: [`Sales and ad spend: ${e instanceof Error ? e.message : String(e)}`] })),
  ])
  // Priority (owner, 12 Dec 2026: "more prio first in list"): products that sell matter most for COGS. Real numbers
  // only, last 30 days: Shopify orders, then Google ad spend (EUR). High = sold, Medium = ad spend but no sale yet.
  const fact = new Map(facts.rows.map((f) => [`${f.store}|${f.id}`, f.metrics]))
  // COGS % of our price at today's ECB rate (owner only; no rate = no %)
  const rates = role === "supplier" ? null : await usdRates().catch(() => null)
  const CUR: Record<string, "EUR" | "GBP" | "USD" | "AUD"> = { "Walsh & Farley": "EUR", "Carter & Collins": "GBP", "Susan & Allen": "USD", "Helen Downey": "AUD" }
  const byKey = new Map(prices.rows.map((r) => [`${r.store}|${r.product_id}`, r]))
  const ans = new Map(answers.map((a) => [`${a.store}|${a.id}`, a]))
  const rows = feeds.flatMap((f) => f.products).map((p) => {
    const up = byKey.get(`${p.store}|${p.id}`)
    const a = ans.get(`${p.store}|${p.id}`)
    const status = a && !a.in_stock ? "no_stock" : up ? "has_price" : "needs_quote"
    const source = !up ? null : up.updated_by === "invoice" ? "billed" : up.updated_by === "agreed" ? "agreed" : "quote"
    const m = fact.get(`${p.store}|${p.id}`)
    const sales = m ? m.sales_30d : 0
    const spend = m ? Math.round(m.spend_30d * 100) / 100 : 0
    const priority = sales > 0 ? "high" : spend > 0 ? "medium" : "low"
    return {
      store: p.store, id: p.id, title: p.title, url: p.url, image: p.image, variants: p.variants, status,
      priority, sales_30d: sales, ...(role === "supplier" ? {} : { spend_30d: spend, revenue_30d: m ? Math.round(m.revenue_30d * 100) / 100 : 0 }),
      usadrop_usd: up ? up.price_usd : null, usadrop_source: source, usadrop_at: up?.updated_at || null,
      in_stock: a ? a.in_stock : null, note: a?.note || "", quoted_at: a?.quoted_at || null, quoted_by: a?.quoted_by || null,
      size_chart: a?.size_chart || "", photos: a?.photos || [], chart_images: a?.chart_images || [], prices: a?.prices || {},
      ...(role === "supplier" ? {} : {
        price: p.price, compare_at: p.compare_at,
        cogs_pct: up && rates && p.price > 0 ? Math.round(((up.price_usd * rates[CUR[p.store]]) / p.price) * 1000) / 10 : null,
      }),
    }
  })
  // Rank: most orders first, then most ad spend (both 30 days); #1 = quote this first
  const ranked = [...rows].sort((a, b) => b.sales_30d - a.sales_30d || (fact.get(`${b.store}|${b.id}`)?.spend_30d || 0) - (fact.get(`${a.store}|${a.id}`)?.spend_30d || 0) || a.title.localeCompare(b.title))
  const rank = new Map(ranked.map((r, i) => [`${r.store}|${r.id}`, i + 1]))
  const out = ranked.map((r) => ({ ...r, rank: rank.get(`${r.store}|${r.id}`)! }))
  return { rows: out, errors: [...feeds.map((f) => f.error).filter(Boolean) as string[], ...facts.errors], price_error: prices.error }
}

// Sold in the last 30 days (priority High) and no USAdrop price yet, most sales first: USAdrop quotes these after the new listings
export type LiveQuoteRow = Awaited<ReturnType<typeof liveQuoteRows>>["rows"][number]
export const soldNeedingQuote = (rows: LiveQuoteRow[]) => rows.filter((r) => r.status === "needs_quote" && r.priority === "high").sort((a, b) => a.rank - b.rank)
