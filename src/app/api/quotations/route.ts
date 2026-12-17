// Ready for quotation (lib/product-quotes.ts). GET: the list with the sale price / compare-at each quote gives
// (owner) or without our prices (USAdrop's supplier login). POST actions:
//   owner:    add { store, urls }, sync (unlisted Listing Workflow products of the Google stores), remove { id }, alert
//   USAdrop + owner: quote { id, unit_usd, in_stock, note }
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { WORKFLOW_STORES } from "@/lib/listing-workflow"
import { revalidateTag } from "next/cache"
import { loadQuotes, saveQuotes, quoteKey, fetchQuoteSource, usdRates, priceFromQuote, LIVE_STORES, fetchLiveProducts, loadLiveAnswers, saveLiveAnswer, quoteCogsForListings, type ProductQuote } from "@/lib/product-quotes"
import { loadUsadropPrices, clearUsadropPrices } from "@/lib/usadrop-prices"
import { casesNow } from "@/lib/case-run"
import { quotationAlert, latestUrgent } from "@/lib/case-costs"
import { importSheetQuotes, applyQuoteAnswers, checkSheetAccess, QUOTE_SHEET_URL } from "@/lib/usadrop-quote-sheet"
import { syncUsadropOrders, lastUsadropOrderSync, usadropLoginSet } from "@/lib/usadrop-api"
import { googleProductMetrics } from "@/lib/google-product-metrics"

export const dynamic = "force-dynamic"
export const maxDuration = 60


async function addUrls(items: ProductQuote[], store: string, urls: string[], jobIds: Map<string, number> = new Map()) {
  const added: string[] = [], problems: string[] = []
  const now = new Date().toISOString()
  for (const url of urls) {
    const id = quoteKey(store, url)
    if (items.some((q) => q.id === id)) continue
    try {
      const src = await fetchQuoteSource(url)
      items.push({ id, store, source_url: url.trim(), ...src, listing_job_id: jobIds.get(url) ?? null, added_at: now, status: "waiting" })
      added.push(src.title)
    } catch (e) {
      problems.push(`${url}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { added, problems }
}

// Every live product of the USAdrop stores with its USAdrop price (or none = needs a quote) and USAdrop's stock answer
async function liveRows(role: string | null) {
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
      size_chart: a?.size_chart || "", photos: a?.photos || [], chart_images: a?.chart_images || [],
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


// The sheet's extra columns (owner, 14 Dec 2026): size chart link and images, product photos. All optional.
// Only image paths our upload made (api/quotations/image), max 6 each
const paths = (v: unknown, kind: string) => (Array.isArray(v) ? v : []).map(String).filter((x) => new RegExp(`^quotes/${kind}/[\\w.-]+$`).test(x)).slice(0, 6)
function extras(body: Record<string, unknown>) {
  return {
    size_chart: String(body.size_chart || "").trim().slice(0, 500),
    photos: paths(body.photos, "product"),
    chart_images: paths(body.chart_images, "size_chart"),
  }
}

export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "supplier" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  if (req.nextUrl.searchParams.get("live") === "1") return NextResponse.json({ role, ...(await liveRows(role)) })
  if (req.nextUrl.searchParams.get("sheet_check") === "1" && role === "owner") return NextResponse.json(await checkSheetAccess())
  const items = await loadQuotes()
  let rates: Awaited<ReturnType<typeof usdRates>> | null = null
  let rateError: string | null = null
  if (role !== "supplier") rates = await usdRates().catch((e) => { rateError = e instanceof Error ? e.message : String(e); return null })
  const rows = items
    .sort((a, b) => (a.status === "waiting" ? 0 : 1) - (b.status === "waiting" ? 0 : 1) || b.added_at.localeCompare(a.added_at))
    .map((q) => (role === "supplier"
      ? { id: q.id, store: q.store, source_url: q.source_url, title: q.title, image: q.image, variants: q.variants, added_at: q.added_at, status: q.status, unit_usd: q.unit_usd ?? null, in_stock: q.in_stock ?? null, supplier_note: q.supplier_note || "", quoted_at: q.quoted_at || null, size_chart: q.size_chart || "", photos: q.photos || [], chart_images: q.chart_images || [] }
      : { ...q, pricing: rates ? priceFromQuote(q, rates) : null }))
  const usadropSync = role === "owner" ? { login: usadropLoginSet(), last: await lastUsadropOrderSync().catch(() => null) } : null
  return NextResponse.json({ role, items: rows, rate_error: rateError, waiting: items.filter((q) => q.status === "waiting").length, sheet_url: QUOTE_SHEET_URL, usadrop_sync: usadropSync })
}

export async function POST(req: NextRequest) {
  const role = await getRole()
  const body = await req.json().catch(() => ({}))
  const action = String(body.action || "")
  const items = await loadQuotes()

  if (action === "quote_live") {
    // A live product: the quote becomes its USAdrop price at once (COGS, price rules, overpay check)
    if (role !== "owner" && role !== "supplier") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
    const store = String(body.store || "")
    if (!LIVE_STORES[store] || !body.id) return NextResponse.json({ error: "Unknown product" }, { status: 400 })
    const inStock = body.in_stock !== false
    const unit = body.unit_usd === "" || body.unit_usd == null ? null : Number(body.unit_usd)
    if (inStock && !(unit && unit > 0 && unit < 1000)) return NextResponse.json({ error: "Fill in the price per item in USD (incl. shipping)" }, { status: 400 })
    try {
      await saveLiveAnswer({
        store, id: String(body.id), title: String(body.title || "").slice(0, 300),
        unit_usd: unit && unit > 0 ? Math.round(unit * 100) / 100 : null, in_stock: inStock, note: String(body.note || "").slice(0, 500),
        quoted_at: new Date().toISOString(), quoted_by: role === "supplier" ? "USAdrop" : "owner", ...extras(body),
      })
    } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
    clearUsadropPrices()
    revalidateTag("product-catalog"); revalidateTag("price-suggestions")
    await casesNow("credits", req.nextUrl.origin, { cookie: req.headers.get("cookie") || "" }).catch(() => null) // a quote above the agreed price goes on the weekly credits message
    return NextResponse.json({ ok: true })
  }

  if (action === "quote") {
    if (role !== "owner" && role !== "supplier") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
    const q = items.find((x) => x.id === body.id)
    if (!q) return NextResponse.json({ error: "Product not found" }, { status: 404 })
    const inStock = body.in_stock !== false
    const unit = body.unit_usd === "" || body.unit_usd == null ? null : Number(body.unit_usd)
    if (inStock && !(unit && unit > 0 && unit < 1000)) return NextResponse.json({ error: "Fill in the price per item in USD (incl. shipping)" }, { status: 400 })
    q.unit_usd = inStock ? Math.round(unit! * 100) / 100 : unit && unit > 0 ? Math.round(unit * 100) / 100 : null
    q.in_stock = inStock
    q.status = inStock ? "quoted" : "no_stock"
    q.supplier_note = String(body.note || "").slice(0, 500)
    Object.assign(q, extras(body))
    q.quoted_at = new Date().toISOString()
    q.quoted_by = role === "supplier" ? "USAdrop" : "owner"
    await saveQuotes(items)
    // Already a Shopify draft or live (made before the quote): the quote is its COGS from now on
    const cogs = await quoteCogsForListings(items).catch(() => 0)
    if (cogs) { clearUsadropPrices(); revalidateTag("product-catalog"); revalidateTag("price-suggestions") }
    return NextResponse.json({ ok: true, cogs })
  }

  if (action === "file_import") {
    // The downloaded Excel, filled in and imported (Becky-USAdrop, 17 Dec 2026: "fill in the prices in the exported file
    // and then import it directly back into the dashboard, eliminating the need for manual, line-by-line entry").
    // The page reads the file and sends its rows; the same rules as USAdrop's sheet. dry (default) = a preview only.
    if (role !== "owner" && role !== "supplier") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
    const str = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n)
    const rows = (Array.isArray(body.rows) ? body.rows : []).slice(0, 3000).map((r: Record<string, unknown>) => ({
      row: Number(r.row) || 0, link: str(r.link, 1000), country: str(r.country, 10).toUpperCase(), price: str(r.price, 100),
      note: str(r.note, 500), in_stock: str(r.in_stock, 40), size_chart: str(r.size_chart, 500),
    })).filter((r: { link: string }) => r.link)
    if (!rows.length) return NextResponse.json({ error: "No product links found in the file" }, { status: 400 })
    const dry = body.dry !== false
    try {
      const r = await applyQuoteAnswers(rows, role === "supplier" ? "USAdrop (Excel import)" : "owner (Excel import)", dry)
      if (!dry && (r.quoted.length || r.no_stock.length || r.live.length)) {
        clearUsadropPrices(); revalidateTag("product-catalog"); revalidateTag("price-suggestions")
        await casesNow("credits", req.nextUrl.origin, { cookie: req.headers.get("cookie") || "" }).catch(() => null) // a quote above the agreed price goes on the weekly credits message
      }
      return NextResponse.json({ ok: true, dry, ...r })
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
    }
  }

  if (role !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })

  if (action === "add") {
    const store = String(body.store || "")
    if (!WORKFLOW_STORES.includes(store)) return NextResponse.json({ error: "Pick a Google store" }, { status: 400 })
    const urls = (Array.isArray(body.urls) ? body.urls : String(body.urls || "").split(/\s+/)).map(String).filter((u: string) => /^https?:\/\/.+\/products\//.test(u)).slice(0, 60)
    if (!urls.length) return NextResponse.json({ error: "Paste one or more product links (…/products/…)" }, { status: 400 })
    const r = await addUrls(items, store, urls)
    await saveQuotes(items)
    return NextResponse.json({ ok: true, ...r })
  }

  if (action === "sync") {
    // Listing Workflow products of the Google stores that aren't a Shopify draft yet
    const { data, error } = await getServiceClient().from("listing_jobs").select("id,store,source_url,status")
      .in("store", WORKFLOW_STORES).in("status", ["working", "review", "approved", "failed"]).limit(300)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    const added: string[] = [], problems: string[] = []
    for (const store of WORKFLOW_STORES) {
      const jobs = ((data || []) as { id: number; store: string; source_url: string }[]).filter((j) => j.store === store && j.source_url)
      const r = await addUrls(items, store, jobs.map((j) => j.source_url), new Map(jobs.map((j) => [j.source_url, j.id])))
      added.push(...r.added); problems.push(...r.problems)
    }
    await saveQuotes(items)
    return NextResponse.json({ ok: true, added, problems })
  }

  if (action === "remove") {
    const left = items.filter((q) => q.id !== body.id)
    if (left.length === items.length) return NextResponse.json({ error: "Product not found" }, { status: 404 })
    await saveQuotes(left)
    return NextResponse.json({ ok: true })
  }

  if (action === "alert") {
    // Owner's click: the same alert as the automatic one, now (17 Dec 2026: USAdrop quotes in their Google Sheet). New
    // listings waiting for a quote and the latest best sellers without a price go into the sheet; Slack links to the sheet.
    try {
      const r = await quotationAlert(req.nextUrl.origin, await latestUrgent(), true)
      if (!r.posted) return NextResponse.json({ error: r.why === "no SLACK_BOT_TOKEN" ? "SLACK_BOT_TOKEN not set in Vercel" : `Not posted: ${r.why}` }, { status: 400 })
      return NextResponse.json({ ok: true, posted: r.total || 0, sheet: r.sheet })
    } catch (e) {
      return NextResponse.json({ error: `Slack: ${e instanceof Error ? e.message : String(e)}` }, { status: 500 })
    }
  }

  if (action === "usadrop_orders") {
    // USAdrop's own order data now (quotes, paid status), read with the owner's USAdrop login; the 2-hourly run does it too
    if (role !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
    const r = await syncUsadropOrders()
    if (!r.ok) return NextResponse.json({ error: r.skipped || r.error || "USAdrop sync failed" }, { status: r.skipped ? 400 : 500 })
    if (r.saved) {
      clearUsadropPrices(); revalidateTag("product-catalog"); revalidateTag("price-suggestions")
      // Paying more than the product's price goes to Slack once per finding, as with a manual import
      await casesNow("credits", req.nextUrl.origin, { cookie: req.headers.get("cookie") || "" }).catch(() => null)
    }
    return NextResponse.json(r)
  }

  if (action === "sheet_import") {
    // USAdrop's answers in their sheet → quotes now (the 2-hourly run does it too)
    try {
      const r = await importSheetQuotes()
      if (r.cogs || r.live.length) { clearUsadropPrices(); revalidateTag("product-catalog"); revalidateTag("price-suggestions") }
      return NextResponse.json({ ok: true, ...r })
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
    }
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 })
}
