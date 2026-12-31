// Every live (published) product of the USAdrop stores with its USAdrop price, USAdrop's answer and its priority (server
// only). Ready for Quotation (To quote and Live products) and the quotation alert. The ones without a USAdrop price are
// quoted first, before the new listings (owner, 24 Dec 2026; lib/to-quote.ts).
import { usdRates, LIVE_STORES, fetchLiveProducts, loadLiveAnswers, loadQuotes, quoteKey, type ProductQuote } from "@/lib/product-quotes"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { loadUsadropPrices } from "@/lib/usadrop-prices"
import { googleProductMetrics } from "@/lib/google-product-metrics"
import { savedLive, type SavedLive } from "@/lib/to-quote"

// The live products that still need a quote, saved after each good read for the menu's number (/api/quotations?count=1).
// null = never saved yet
const SAVED_KEY = "quote-live-list"
export async function loadSavedLive(): Promise<SavedLive[] | null> {
  const { data, error } = await getServiceClient().from("sync_status").select("result,ran_at").eq("key", SAVED_KEY).maybeSingle()
  if (error) throw new Error(`The saved list of live products: ${error.message}`)
  const rows = (data?.result as { rows?: SavedLive[] } | null)?.rows
  if (!rows) return null
  // What USAdrop answered after that read is done already
  const done = new Set((await loadLiveAnswers()).filter((a) => a.quoted_at > String(data!.ran_at)).map((a) => `${a.store}|${a.id}`))
  return rows.filter((r) => !done.has(`${r.store}|${r.id}`))
}

// The quote of the listing each live product was made from ("store|product id"), the newest listing first, as in
// quoteCogsForListings: USAdrop was already asked under the competitor's link, so it isn't asked again under ours
async function quotesOfListings(): Promise<Map<string, ProductQuote>> {
  const [quotes, jobs] = await Promise.all([
    loadQuotes(),
    selectAll<{ store: string; source_url: string; shopify_product_id: string }>(getServiceClient(), "listing_jobs", "id,store,source_url,shopify_product_id",
      (q) => q.in("status", ["in_shopify", "published"]).not("shopify_product_id", "is", null), "id"),
  ])
  const byId = new Map(quotes.map((q) => [q.id, q]))
  const out = new Map<string, ProductQuote>()
  for (const j of jobs) {
    const q = byId.get(quoteKey(j.store, j.source_url))
    if (q) out.set(`${j.store}|${String(j.shopify_product_id).split("/").pop()}`, q)
  }
  return out
}

export async function liveQuoteRows(role: string | null) {
  let listingError = ""
  const [feeds, prices, answers, facts, listings] = await Promise.all([
    Promise.all(Object.keys(LIVE_STORES).map((s) => fetchLiveProducts(s))),
    loadUsadropPrices(),
    loadLiveAnswers(),
    googleProductMetrics().catch((e) => ({ rows: [], errors: [`Sales and ad spend: ${e instanceof Error ? e.message : String(e)}`] })),
    quotesOfListings().catch((e) => { listingError = `Which live products already wait for a quote as a new listing isn't known now: ${e instanceof Error ? e.message : String(e)}`; return new Map<string, ProductQuote>() }),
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
    const lq = listings.get(`${p.store}|${p.id}`)
    const listingNo = !a && !up && lq?.status === "no_stock" // USAdrop already said no when it was a new listing
    const status = (a && !a.in_stock) || listingNo ? "no_stock" : up ? "has_price" : "needs_quote"
    const source = !up ? null : up.updated_by === "invoice" ? "billed" : up.updated_by === "agreed" ? "agreed" : "quote"
    const m = fact.get(`${p.store}|${p.id}`)
    const sales = m ? m.sales_30d : 0
    const spend = m ? Math.round(m.spend_30d * 100) / 100 : 0
    const priority = sales > 0 ? "high" : spend > 0 ? "medium" : "low"
    return {
      store: p.store, id: p.id, title: p.title, url: p.url, image: p.image, variants: p.variants, status,
      priority, sales_30d: sales, ...(role === "supplier" ? {} : { spend_30d: spend, revenue_30d: m ? Math.round(m.revenue_30d * 100) / 100 : 0 }),
      usadrop_usd: up ? up.price_usd : null, usadrop_source: source, usadrop_at: up?.updated_at || null,
      // The listing's own quote, still open (waiting) or answered "not in stock": an answer goes there, never in two places
      listing_quote: lq && (lq.status === "waiting" || listingNo) ? lq.id : null,
      in_stock: a ? a.in_stock : listingNo ? false : null, note: a?.note || (listingNo && lq?.supplier_note) || "",
      quoted_at: a?.quoted_at || (listingNo && lq?.quoted_at) || null, quoted_by: a?.quoted_by || (listingNo && lq?.quoted_by) || null,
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
  // Only when every store, the prices and the listings were read: else products are missing or look unquoted
  if (!prices.error && !listingError && feeds.every((f) => !f.error))
    await getServiceClient().from("sync_status").upsert({ key: SAVED_KEY, ran_at: new Date().toISOString(), ok: true, result: { rows: savedLive(out) } }, { onConflict: "key" }).then(() => null, () => null)
  return { rows: out, errors: [...feeds.map((f) => f.error).filter(Boolean) as string[], ...facts.errors, ...(listingError ? [listingError] : [])], price_error: prices.error }
}

export type LiveQuoteRow = Awaited<ReturnType<typeof liveQuoteRows>>["rows"][number]
