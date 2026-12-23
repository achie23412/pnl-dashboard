// The USAdrop price the PRICE rules work with (Product Actions, Google Price Ladders). Owner, 23 Dec 2026, on Ready for
// Quotation: "all these ones that are not good yet make them automatic get pushed to product actions".
// That page judges our price by USAdrop's quote. The rules used the saved USAdrop price, and that is the price billed on
// the first invoice when the order came before the quote: W&F Men's Fleece Zip Jacket billed $31.55, quoted $39.20, so
// the page said "too low" and Product Actions saw nothing wrong. The quote is the price of the next order, and the
// owner's order is quote > billed > agreed (12 Dec 2026), so the rules now use the quote.
// Only the price rules: the saved price, COGS per order and the overpay check stay as they are.
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { loadQuotes, quoteKey, type ProductQuote } from "@/lib/product-quotes"
import { loadUsadropPrices, type UsadropPrice } from "@/lib/usadrop-prices"

// before = the saved price the quote replaces (null = none saved), by = where that one came from ("invoice", "agreed")
export type QuoteCost = { store: string; product_id: string; title: string; usd: number; quoted_at: string | null; before: number | null; by: string | null }
type JobLink = { store: string; source_url: string; status: string; shopify_product_id: string | null }

// Pure: the products whose quote differs from their saved price. A quote only wins over a billed or agreed price; a price
// that came from a quote itself (also a newer one, on an order or typed by hand) stays. Jobs come oldest first, so a
// product listed twice has its newest listing's quote.
export function quoteCosts(quotes: ProductQuote[], jobs: JobLink[], saved: UsadropPrice[]): Map<string, QuoteCost> {
  const byKey = new Map(quotes.map((q) => [q.id, q]))
  const have = new Map(saved.map((r) => [`${r.store}|${r.product_id}`, r]))
  const out = new Map<string, QuoteCost>()
  for (const j of jobs) {
    if (!j.shopify_product_id || !["in_shopify", "published"].includes(j.status)) continue
    const q = byKey.get(quoteKey(j.store, j.source_url))
    if (!q || q.deleted_at || q.status !== "quoted" || q.in_stock === false || !q.unit_usd || !(q.unit_usd > 0)) continue
    const product_id = String(j.shopify_product_id).split("/").pop()!
    const k = `${j.store}|${product_id}`
    const row = have.get(k)
    if (row && !["invoice", "agreed"].includes(String(row.updated_by))) continue
    if (row && Math.abs(row.price_usd - q.unit_usd) < 0.005) { out.delete(k); continue }
    out.set(k, { store: j.store, product_id, title: row?.title || q.title, usd: q.unit_usd, quoted_at: q.quoted_at || null, before: row ? row.price_usd : null, by: row?.updated_by || null })
  }
  return out
}

// The saved USAdrop prices with the quote in place where it differs. quotes = which ones, to say so in the reason.
// Quotes or listings not read = an error, like prices not read: never a price step on the billed price by accident.
export async function loadRulePrices(fresh = false): Promise<{ rows: UsadropPrice[]; error: string | null; quotes: Map<string, QuoteCost> }> {
  const { rows, error } = await loadUsadropPrices(fresh)
  if (error) return { rows, error, quotes: new Map() }
  try {
    const [list, jobs] = await Promise.all([
      loadQuotes(),
      selectAll<JobLink>(getServiceClient(), "listing_jobs", "id,store,source_url,status,shopify_product_id", (q) => q, "id"),
    ])
    const quotes = quoteCosts(list, jobs, rows)
    if (!quotes.size) return { rows, error: null, quotes }
    const seen = new Set(rows.map((r) => `${r.store}|${r.product_id}`))
    const own = (c: QuoteCost): Partial<UsadropPrice> => ({ price_usd: c.usd, updated_by: "listing-quote", ...(c.quoted_at ? { updated_at: c.quoted_at } : {}) })
    return {
      rows: [
        ...rows.map((r) => { const c = quotes.get(`${r.store}|${r.product_id}`); return c ? { ...r, ...own(c) } : r }),
        ...Array.from(quotes.entries()).filter(([k]) => !seen.has(k)).map(([, c]) => ({ store: c.store, product_id: c.product_id, title: c.title, updated_at: "", ...own(c) }) as UsadropPrice),
      ],
      error: null, quotes,
    }
  } catch (e) {
    return { rows, error: `USAdrop's quotes couldn't be read (${e instanceof Error ? e.message : String(e)})`, quotes: new Map() }
  }
}
