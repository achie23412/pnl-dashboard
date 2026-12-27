// Ready for quotation (coach Kevin + owner, 12 Dec 2026): "volgende batches beste wel quoten" — every product we
// want to list in a Google store is quoted by USAdrop BEFORE it's listed. The list lives in sync_status
// ("product-quotations"); USAdrop fills in the price per item (incl. shipping, USD) and whether it's in stock, on
// the /quotations page with their supplier login. From that quote the listing gets:
//   sale price  = 30% COGS, ending in 4.95 / 9.95 (COGS kept at 28-32%) in the store's currency, at today's ECB rate (no rate = no price, never a guess)
//   compare-at  = the source's % off rounded to 40/50/60/70% (owner, 15 Dec 2026); the source has none = no compare-at
// A listing can go into Shopify as a draft before it's quoted, at the competitor-based price (owner, 17 Dec 2026); the
// quote then becomes its COGS (quoteCogsForListings) and Resync USAdrop quotes sets the quote price on the draft. It goes
// live only once quoted and in stock (listing-workflow "publish"); not in stock = no draft.
import { QUOTE_COUNTRIES, STORE_MARKET, type QuoteCountry, type CountryPrices } from "@/lib/quote-countries"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { selectUsadropPrices } from "@/lib/usadrop-prices"
import { STORE_CURRENCY } from "@/lib/currency"
import { launchCompareAt, cogsPrice, near495 } from "@/lib/sale-cap"
import { quoteBase, mergeQuoteChanges } from "@/lib/quote-merge"
export { quoteBase }

const KV = "product-quotations"
export const QUOTE_COGS_TARGET = 0.30 // owner: sale price at 28-32% COGS, aim for 30%

export type ProductQuote = {
  id: string // store|origin/products/handle
  store: string
  source_url: string
  title: string
  image: string | null
  variants: string[]
  src_price: number | null // lowest variant price at the source
  src_compare_at: number | null // that variant's compare-at at the source
  src_currency?: string | null // the source shop's currency (meta.json)
  listing_job_id?: number | null
  added_at: string
  status: "waiting" | "quoted" | "no_stock"
  unit_usd?: number | null // USAdrop: price per item incl. shipping to this store's country, USD (the quote)
  prices?: CountryPrices // USAdrop's price per item incl. shipping per country (owner, 17 Dec 2026: "make it so they can quote the price for US/UK/IRLAND/AUS")
  in_stock?: boolean | null
  supplier_note?: string
  // Owner, 14 Dec 2026: the ShipGoods quotation sheet's extra columns (Size chart, Image of product)
  size_chart?: string // link to the supplier's size chart (or the sizes as text)
  photos?: string[] // supplier's photos of the real product (storage paths, api/quotations/image)
  chart_images?: string[] // supplier's size chart images
  quoted_at?: string
  quoted_by?: string
  alerted_at?: string // when the Slack alert listed it
  deleted_at?: string // answered, but its listing was deleted: not on the page, the price is kept (lib/deleted-quotes.ts)
}

const r2 = (n: number) => Math.round(n * 100) / 100

// The four markets USAdrop ships to for us. A quote has a price per country; the store's own country is the quote that
// sets COGS and the sale price, the others are kept for listing the same product in another store (one fixed price per
// product and country).
export { QUOTE_COUNTRIES, STORE_MARKET, type QuoteCountry, type CountryPrices }
export function cleanPrices(v: unknown): CountryPrices {
  const out: CountryPrices = {}
  if (!v || typeof v !== "object") return out
  for (const c of QUOTE_COUNTRIES) {
    const raw = (v as Record<string, unknown>)[c]
    const n = raw === "" || raw == null ? NaN : Number(raw)
    if (n > 0 && n < 1000) out[c] = r2(n)
  }
  return out
}
// Same product = same source link, whatever the store
export const linkKey = (url: string) => quoteKey("", url).slice(1).replace(/^https?:\/\/(www\.)?/, "")

// Before every save: a quoted product's own country price is in its prices, and a product waiting for a quote takes the
// price another store's quote of the same link has for its country (USAdrop quoted it once, e.g. "UK $18" on a W&F row).
export function shareCountryPrices(items: ProductQuote[]): string[] {
  const out: string[] = []
  for (const q of items) {
    const own = STORE_MARKET[q.store]
    if (own && q.status === "quoted" && q.unit_usd && q.unit_usd > 0 && q.prices?.[own] !== q.unit_usd) q.prices = { ...(q.prices || {}), [own]: q.unit_usd }
  }
  const byLink = new Map<string, ProductQuote[]>()
  for (const q of items) byLink.set(linkKey(q.source_url), [...(byLink.get(linkKey(q.source_url)) || []), q])
  const now = new Date().toISOString()
  for (const q of items) {
    const own = STORE_MARKET[q.store]
    if (q.status !== "waiting" || !own) continue
    const donor = (byLink.get(linkKey(q.source_url)) || []).find((d) => d !== q && d.in_stock !== false && (d.prices?.[own] || 0) > 0)
    if (!donor) continue
    const price = donor.prices![own]!
    q.status = "quoted"; q.in_stock = true; q.unit_usd = price
    q.prices = { ...(donor.prices || {}), ...(q.prices || {}), [own]: price }
    q.quoted_at = now; q.quoted_by = `${donor.quoted_by || "USAdrop"} (${own} price given on ${donor.store})`
    out.push(`${q.store} · ${q.title} $${price} (from ${donor.store}'s quote)`)
  }
  return out
}

export function quoteKey(store: string, url: string): string {
  try {
    const u = new URL(url.trim())
    const parts = u.pathname.split("/")
    const i = parts.indexOf("products")
    const handle = i >= 0 ? (parts[i + 1] || "").replace(/\.(json|js)$/, "") : ""
    return `${store}|${u.origin.toLowerCase()}/products/${handle.toLowerCase()}`
  } catch {
    return `${store}|${url.trim().toLowerCase()}`
  }
}

export async function loadQuotes(): Promise<ProductQuote[]> {
  // A failed read is an error, never "nothing quoted": Put live then skipped the stock and 28-32% COGS checks, and a save
  // could overwrite the whole list (audit, 22 Dec 2026)
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KV).maybeSingle()
  if (error) throw new Error(`USAdrop quotes couldn't be read: ${error.message}`)
  return ((data?.result as { items?: ProductQuote[] } | null)?.items || []) as ProductQuote[]
}

export async function saveQuotes(items: ProductQuote[]): Promise<void> {
  shareCountryPrices(items)
  const { error } = await getServiceClient().from("sync_status")
    .upsert({ key: KV, ran_at: new Date().toISOString(), ok: true, result: { items } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
}

// Every writer saves this way (audit, 20 Dec 2026): keep `base = quoteBase(items)` right after loadQuotes(), change
// `items`, then saveQuoteChanges(base, items). The list is read again at the save and only this run's own changes go
// onto it (quote-merge.ts), so a sheet import, a quote or new listings saved meanwhile by another writer stay. The save
// only lands when nobody saved between that read and the write (ran_at unchanged, as scan-watchdog's claim), else it
// reads and merges again.
export async function saveQuoteChanges(base: Map<string, ProductQuote>, items: ProductQuote[]): Promise<void> {
  const db = getServiceClient()
  for (let i = 0; i < 3; i++) {
    const { data, error: e1 } = await db.from("sync_status").select("result,ran_at").eq("key", KV).maybeSingle()
    if (e1) throw new Error(e1.message)
    const now = ((data?.result as { items?: ProductQuote[] } | null)?.items || []) as ProductQuote[]
    const merged = mergeQuoteChanges(now, base, items)
    if (!data) return saveQuotes(merged) // the very first save
    shareCountryPrices(merged)
    const { data: won, error } = await db.from("sync_status")
      .update({ ran_at: new Date().toISOString(), ok: true, result: { items: merged } })
      .eq("key", KV).eq("ran_at", data.ran_at).select("key")
    if (error) throw new Error(error.message)
    if (won?.length) return
  }
  // Still another save in between after 3 tries: this run's changes onto the newest list, saved as it is
  await saveQuotes(mergeQuoteChanges(await loadQuotes(), base, items))
}

export async function quoteFor(store: string, url: string): Promise<ProductQuote | null> {
  const k = quoteKey(store, url)
  return (await loadQuotes()).find((q) => q.id === k) || null
}

// The source product (any Shopify store's /products/<handle>): title, photo, variants, price and compare-at
export async function fetchQuoteSource(url: string): Promise<Pick<ProductQuote, "title" | "image" | "variants" | "src_price" | "src_compare_at" | "src_currency">> {
  const u = new URL(url.trim())
  const parts = u.pathname.split("/")
  const i = parts.indexOf("products")
  const handle = i >= 0 ? (parts[i + 1] || "").replace(/\.(json|js)$/, "") : ""
  if (!handle) throw new Error("not a Shopify product link (needs /products/<name>)")
  // 10 s at most: a competitor that never answers used to hold the listing past the route's limit (audit, 20 Dec 2026)
  const res = await fetch(`${u.origin}/products/${handle}.json`, { headers: { "User-Agent": "Mozilla/5.0 (compatible)" }, signal: AbortSignal.timeout(10000) })
  if (!res.ok) throw new Error(`the store answered ${res.status}`)
  const p = (await res.json()).product
  if (!p) throw new Error("no product data at that link")
  const vs = (p.variants || []) as { title: string; price: string; compare_at_price: string | null }[]
  const cheapest = vs.filter((v) => Number(v.price) > 0).sort((a, b) => Number(a.price) - Number(b.price))[0]
  const cmp = cheapest && Number(cheapest.compare_at_price) > Number(cheapest.price) ? Number(cheapest.compare_at_price) : null
  return {
    title: p.title || handle,
    image: p.image?.src || p.images?.[0]?.src || null,
    variants: vs.map((v) => v.title).filter((t) => t && t !== "Default Title"),
    src_price: cheapest ? Number(cheapest.price) : null,
    src_compare_at: cmp,
    src_currency: await sourceCurrency(url),
  }
}

// Today's ECB rates (USD → any currency). Throws when they can't be read: no fallback rate (owner: never guess).
// all: every ECB currency per 1 USD (DKK, SEK, CHF, PLN…), for converting competitor prices.
export async function usdRates(): Promise<{ date: string; EUR: number; GBP: number; AUD: number; USD: 1; all: Record<string, number> }> {
  const res = await fetch("https://api.frankfurter.dev/v1/latest?base=USD", { cache: "no-store" })
  if (!res.ok) throw new Error(`ECB rates not available (${res.status})`)
  const j = await res.json()
  if (!j?.rates?.EUR || !j?.rates?.GBP || !j?.rates?.AUD) throw new Error("ECB rates not available")
  return { date: j.date, EUR: j.rates.EUR, GBP: j.rates.GBP, AUD: j.rates.AUD, USD: 1, all: { ...j.rates, USD: 1 } }
}

// The competitor's shop currency, from the store's own /meta.json (Shopify). null = unknown (then no price, never a guess)
const currencyCache = new Map<string, string | null>()
export async function sourceCurrency(url: string): Promise<string | null> {
  let origin: string
  try { origin = new URL(url.trim()).origin.toLowerCase() } catch { return null }
  if (currencyCache.has(origin)) return currencyCache.get(origin) ?? null
  let cur: string | null = null
  try {
    const r = await fetch(`${origin}/meta.json`, { headers: { "User-Agent": "Mozilla/5.0 (compatible)" }, signal: AbortSignal.timeout(8000) })
    if (r.ok) { const m = await r.json(); cur = typeof m?.currency === "string" && /^[A-Z]{3}$/.test(m.currency) ? m.currency : null }
  } catch { cur = null }
  if (cur) currencyCache.set(origin, cur)
  return cur
}

// Launch price before USAdrop quotes (owner, 16 Dec 2026: "convert the top competitor's price of this exact product to
// our currency and then round to 4.95 or 9.95"): the competitor's price in the store's currency at today's ECB rate,
// rounded to the nearest …4.95 / …9.95 (owner, 17 Dec 2026: "whichever one is closer"). Compare-at: the competitor's % off rounded to 40/50/60/70% (none = none).
export function competitorLaunch(
  store: string, srcPrice: number | null | undefined, srcCompareAt: number | null | undefined, srcCurrency: string | null,
  rates: Awaited<ReturnType<typeof usdRates>>, seed?: string,
): { sale: number; compare_at: number | null; currency: string; converted: number } | null {
  if (!srcPrice || !(srcPrice > 0) || !srcCurrency) return null
  const currency = STORE_CURRENCY[store] || "USD"
  const from = rates.all[srcCurrency], to = rates.all[currency]
  if (!from || !to) return null
  const converted = r2((srcPrice / from) * to)
  const sale = near495(converted)
  return { sale, compare_at: launchCompareAt(sale, srcPrice, srcCompareAt ?? null, seed), currency, converted }
}

export type QuotePricing = { currency: string; cogs: number; sale: number; compare_at: number | null; off_pct: number | null; cogs_pct: number; rate_date: string }

// Sale price at 30% COGS and the compare-at with the source's % off (max 70%) from a USAdrop quote
export function priceFromQuote(q: ProductQuote, rates: Awaited<ReturnType<typeof usdRates>>): QuotePricing | null {
  if (!q.unit_usd || q.unit_usd <= 0) return null
  const currency = STORE_CURRENCY[q.store] || "USD"
  const rate = (rates as unknown as Record<string, number>)[currency]
  if (!rate) return null
  const cogs = r2(q.unit_usd * rate)
  const sale = cogsPrice(cogs, QUOTE_COGS_TARGET) // ends in 4.95 / 9.95, COGS 28-32%
  let compare_at: number | null = null
  let off_pct: number | null = null
  if (q.src_price) {
    compare_at = launchCompareAt(sale, q.src_price, q.src_compare_at, q.id) // none/40/50/60/70% off, random near the competitor's (owner, 16 Dec 2026)
    off_pct = compare_at ? Math.round((1 - sale / compare_at) * 100) : null
  }
  return { currency, cogs, sale, compare_at, off_pct, cogs_pct: Math.round((cogs / sale) * 1000) / 10, rate_date: rates.date }
}

// ── Live products (owner, 12 Dec 2026: "all my active products i need quotations for… only products that are live…
// that all our products get quotes eventually"). Live = published on the store's own public feed (as the Listings
// page). A live product counts as quoted once it has a USAdrop price (usadrop_prices: quote, invoice or agreed).
// USAdrop's quote here is saved as that product's USAdrop price (updated_by "usadrop-quote", wins over billed /
// agreed), so COGS and the price rules use it straight away. Stock answers are kept in sync_status "live-quotations".
export const LIVE_STORES: Record<string, string> = {
  "Walsh & Farley": "walshandfarley.com",
  "Carter & Collins": "carterandcollins.com",
  "Susan & Allen": "susanandallen.com",
  "Helen Downey": "maeveandshelby.com",
}
const LIVE_KV = "live-quotations"

export type LiveProduct = { store: string; id: string; title: string; url: string; image: string | null; image2?: string | null; variants: string[]; price: number; compare_at: number | null }
export type LiveAnswer = { store: string; id: string; title: string; unit_usd: number | null; in_stock: boolean; note: string; quoted_at: string; quoted_by: string; size_chart?: string; photos?: string[]; chart_images?: string[]; prices?: CountryPrices }

export async function fetchLiveProducts(store: string): Promise<{ products: LiveProduct[]; error?: string }> {
  const domain = LIVE_STORES[store]
  const products: LiveProduct[] = []
  try {
    for (let page = 1; page <= 40; page++) {
      const res = await fetch(`https://${domain}/products.json?limit=250&page=${page}`, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; pnl-dashboard)" },
        cache: "no-store", // a page over 2 MB froze in the saved copy: see store-products.ts
      })
      if (!res.ok) return { products, error: `${store}: feed returned ${res.status}` }
      const batch = ((await res.json()).products || []) as { id: number; title: string; handle: string; images: { src: string }[]; variants: { title: string; price: string; compare_at_price: string | null }[] }[]
      for (const p of batch) {
        const prices = p.variants.map((v) => Number(v.price)).filter((n) => n > 0)
        const cmps = p.variants.map((v) => Number(v.compare_at_price) || 0)
        products.push({
          store, id: String(p.id), title: p.title, url: `https://${domain}/products/${p.handle}`, image: p.images?.[0]?.src || null, image2: p.images?.[1]?.src || null,
          variants: p.variants.map((v) => v.title).filter((t) => t && t !== "Default Title"),
          price: prices.length ? Math.min(...prices) : 0,
          compare_at: Math.max(0, ...cmps) || null,
        })
      }
      if (batch.length < 250) break
    }
    return { products }
  } catch (e) {
    return { products, error: `${store}: ${e instanceof Error ? e.message : String(e)}` }
  }
}

export async function loadLiveAnswers(): Promise<LiveAnswer[]> {
  // A failed read is an error, never an empty list: the next save then wiped every earlier answer (audit, 22 Dec 2026)
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", LIVE_KV).maybeSingle()
  if (error) throw new Error(`USAdrop's answers for live products couldn't be read: ${error.message}`)
  return ((data?.result as { items?: LiveAnswer[] } | null)?.items || []) as LiveAnswer[]
}

export async function saveLiveAnswer(a: LiveAnswer): Promise<void> {
  return saveLiveAnswers([a])
}

// Several answers in one read and one write (an imported Excel file can hold hundreds)
export async function saveLiveAnswers(list: LiveAnswer[]): Promise<void> {
  if (!list.length) return
  const db = getServiceClient()
  const key = (x: { store: string; id: string }) => `${x.store}|${x.id}`
  const mine = new Set(list.map(key))
  const onto = (now: LiveAnswer[]) => [...now.filter((x) => !mine.has(key(x))), ...list]
  // Saved like saveQuoteChanges: only when nobody saved since the read, else read again and merge, so a sheet import and
  // a typed quote at the same moment both stay (audit, 22 Dec 2026)
  let saved = false
  for (let i = 0; i < 3 && !saved; i++) {
    const { data, error: e0 } = await db.from("sync_status").select("result,ran_at").eq("key", LIVE_KV).maybeSingle()
    if (e0) throw new Error(`USAdrop's answers for live products couldn't be read: ${e0.message}`)
    if (!data) break // the very first save
    const { data: won, error } = await db.from("sync_status")
      .update({ ran_at: new Date().toISOString(), ok: true, result: { items: onto((data.result as { items?: LiveAnswer[] } | null)?.items || []) } })
      .eq("key", LIVE_KV).eq("ran_at", data.ran_at).select("key")
    if (error) throw new Error(error.message)
    saved = !!won?.length
  }
  if (!saved) {
    const { error } = await db.from("sync_status").upsert({ key: LIVE_KV, ran_at: new Date().toISOString(), ok: true, result: { items: onto(await loadLiveAnswers()) } }, { onConflict: "key" })
    if (error) throw new Error(error.message)
  }
  // First price = the quote, locked (owner, 13 Dec 2026): a product that already has a USAdrop price keeps it
  const priced = list.filter((a) => a.in_stock && a.unit_usd && a.unit_usd > 0)
  if (!priced.length) return
  // Every saved price, read in pages: hundreds of ids in one address failed on a big import (audit, 22 Dec 2026)
  const has = new Set((await selectUsadropPrices<{ store: string; product_id: string }>("store,product_id")).map((h) => `${h.store}|${h.product_id}`))
  const add = priced.filter((a) => !has.has(key(a)))
    .map((a) => ({ store: a.store, product_id: a.id, title: a.title, price_usd: a.unit_usd, updated_at: a.quoted_at, updated_by: "usadrop-quote" }))
  if (!add.length) return
  // ignoreDuplicates: a price saved meanwhile stays
  const up = await db.from("usadrop_prices").upsert(add, { onConflict: "store,product_id", ignoreDuplicates: true })
  if (up.error) throw new Error(up.error.message)
}

// Listings put in Shopify before USAdrop quoted them (owner, 17 Dec 2026: "make me able to put them in draft and still
// resync cog later"): once the quote is in (quoted, in stock, price per item), it becomes that Shopify product's USAdrop
// price, so COGS counts from the first order on. A product that already has a USAdrop price keeps it (first price
// locked, owner 13 Dec 2026). Runs when a quote is saved and on Resync USAdrop quotes. Returns how many got a price.
export async function quoteCogsForListings(quotes?: ProductQuote[]): Promise<number> {
  const db = getServiceClient()
  const byKey = new Map((quotes || (await loadQuotes())).map((q) => [q.id, q]))
  // Every listing, 1,000 per page (oldest first): a plain select stops at 1,000, so newer listings got no cost
  // (audit, 22 Dec 2026)
  const jobs = await selectAll<{ store: string; source_url: string; shopify_product_id: string; after: { title?: string } | null; before: { title?: string } | null }>(
    db, "listing_jobs", "id,store,source_url,shopify_product_id,after,before", (q) => q.in("status", ["in_shopify", "published"]).not("shopify_product_id", "is", null), "id")
  // One line per product: the newest listing's quote
  const want = new Map<string, { store: string; product_id: string; title: string; price_usd: number }>()
  for (const j of jobs) {
    const q = byKey.get(quoteKey(j.store, j.source_url))
    if (!q || q.status !== "quoted" || q.in_stock === false || !q.unit_usd || q.unit_usd <= 0) continue
    const product_id = String(j.shopify_product_id).split("/").pop()!
    want.set(`${j.store}|${product_id}`, { store: j.store, product_id, title: j.after?.title || j.before?.title || q.title, price_usd: q.unit_usd })
  }
  if (!want.size) return 0
  const have = new Set((await selectUsadropPrices<{ store: string; product_id: string }>("store,product_id")).map((h) => `${h.store}|${h.product_id}`))
  const now = new Date().toISOString()
  const add = Array.from(want.entries()).filter(([k]) => !have.has(k)).map(([, w]) => ({ ...w, updated_at: now, updated_by: "listing-quote" }))
  if (!add.length) return 0
  // ignoreDuplicates: a price that is already there is never overwritten
  const { error: e3 } = await db.from("usadrop_prices").upsert(add, { onConflict: "store,product_id", ignoreDuplicates: true })
  if (e3) throw new Error(e3.message)
  return add.length
}
