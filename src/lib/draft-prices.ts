// Drafts whose price is not right for USAdrop's quote (owner, 23 Dec 2026, on Ready for Quotation: "all these ones that are
// not good yet make them automatic get pushed to product actions"). The same check and the same price as on that page:
// our price in Shopify now next to the quote price (judgePrice). Server only; the apply is in apply-items.ts.
// Since 24 Dec 2026 a new draft gets the quote price by itself (draft-finish.ts), so an item here is one that isn't done yet or
// didn't work. A product that was live and is a draft now has none (owner: "drafted items dont need repricing again").
import { loadQuotes, priceFromQuote, usdRates } from "@/lib/product-quotes"
import { ourPricesNow } from "@/lib/our-prices"
import { judgePrice } from "@/lib/price-now"
import type { DraftPriceInput } from "@/lib/product-alerts"

export async function draftPriceFixes(): Promise<{ items: DraftPriceInput[]; errors: string[] }> {
  const quotes = (await loadQuotes()).filter((q) => !q.deleted_at && q.status === "quoted" && q.in_stock !== false && !!q.unit_usd && q.unit_usd > 0)
  if (!quotes.length) return { items: [], errors: [] }
  const [rates, { prices, products, errors }] = await Promise.all([usdRates(), ourPricesNow(quotes)])
  const items: DraftPriceInput[] = []
  for (const q of quotes) {
    const now = prices[q.id], p = products[q.id]
    if (!p?.draft || p.was_live || !now || !("price" in now)) continue
    const should = priceFromQuote(q, rates)
    const v = should && judgePrice(now.price, should.sale, should.cogs)
    if (!should || !v || v.tone === "green") continue
    items.push({
      job_id: p.job_id, store: q.store, product_id: p.product_id, title: p.title || q.title, now: now.price.min, now_max: now.price.max,
      price: should.sale, compare_at: should.compare_at, usd: q.unit_usd!, pct: v.pct, new_pct: should.cogs_pct, label: v.label, was_live: p.was_live,
    })
  }
  return { items, errors }
}
