// Ready for quotation (lib/product-quotes.ts). GET: the list with the sale price / compare-at each quote gives
// (owner) or without our prices (USAdrop's supplier login). POST actions:
//   owner:    add { store, urls }, sync (unlisted Listing Workflow products of the Google stores), remove { id }, alert
//   USAdrop + owner: quote { id, unit_usd, in_stock, note }
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { WORKFLOW_STORES } from "@/lib/listing-workflow"
import { revalidateTag } from "next/cache"
import { kickPnl } from "@/lib/pnl-refresh"
import { kickDraftPrices } from "@/lib/draft-kick"
import { cleanPrices, STORE_MARKET, loadQuotes, saveQuoteChanges, quoteBase, quoteKey, linkKey, fetchQuoteSource, usdRates, priceFromQuote, LIVE_STORES, fetchLiveProducts, loadLiveAnswers, saveLiveAnswer, quoteCogsForListings, type ProductQuote } from "@/lib/product-quotes"
import { loadUsadropPrices, clearUsadropPrices } from "@/lib/usadrop-prices"
import { ourPricesNow } from "@/lib/our-prices"
import { casesNow } from "@/lib/case-run"
import { quotationAlert, latestUrgent } from "@/lib/case-costs"
import { importSheetQuotes, applyQuoteAnswers, checkSheetAccess, cleanQuoteSheet, QUOTE_SHEET_URL, STORE_COUNTRY } from "@/lib/usadrop-quote-sheet"
import { dropDeletedQuotes } from "@/lib/deleted-quotes"
import { syncUsadropOrders, lastUsadropOrderSync, usadropLoginSet } from "@/lib/usadrop-api"
import { liveQuoteRows, loadSavedLive } from "@/lib/live-quote-rows"
import { toQuoteCount } from "@/lib/to-quote"
import { withoutDrafted } from "@/lib/drafted-quotes"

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

// A failed read of the quotes is told on the page, never shown as "no quotes" (audit, 22 Dec 2026)
const readError = (e: unknown) => NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })

export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "supplier" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  if (req.nextUrl.searchParams.get("live") === "1") return liveQuoteRows(role).then((r) => NextResponse.json({ role, ...r }), readError)
  if (req.nextUrl.searchParams.get("sheet_check") === "1" && role === "owner") return NextResponse.json(await checkSheetAccess())
  let items: ProductQuote[]
  try { items = (await loadQuotes()).filter((q) => !q.deleted_at) } catch (e) { return readError(e) } // not the deleted ones (lib/deleted-quotes.ts)
  // Our price now of every product on the list, from Shopify (owner, 22 Dec 2026). On its own, so the list itself never
  // waits for Shopify. Never for USAdrop's login: it doesn't see our prices.
  if (req.nextUrl.searchParams.get("our_prices") === "1") {
    if (role === "supplier") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
    return ourPricesNow(items).then((r) => NextResponse.json(r), readError)
  }
  // Nor what was live and is a draft again (owner, 2 Jan 2027): the page, its Excel and the menu's number get the same list
  try { items = await withoutDrafted(items) } catch (e) { return readError(e) }
  // Only the number for the menu: the same count as the page's To quote tab, without reading the stores, the rates or
  // sending the whole list (31 Dec 2026)
  if (req.nextUrl.searchParams.get("count") === "1") return loadSavedLive().then((live) => NextResponse.json({ to_quote: toQuoteCount(live, items) }), readError)
  let rates: Awaited<ReturnType<typeof usdRates>> | null = null
  let rateError: string | null = null
  if (role !== "supplier") rates = await usdRates().catch((e) => { rateError = e instanceof Error ? e.message : String(e); return null })
  const rows = items
    .sort((a, b) => (a.status === "waiting" ? 0 : 1) - (b.status === "waiting" ? 0 : 1) || b.added_at.localeCompare(a.added_at))
    .map((q) => (role === "supplier"
      ? { id: q.id, store: q.store, source_url: q.source_url, title: q.title, image: q.image, variants: q.variants, added_at: q.added_at, status: q.status, unit_usd: q.unit_usd ?? null, prices: q.prices || {}, in_stock: q.in_stock ?? null, supplier_note: q.supplier_note || "", quoted_at: q.quoted_at || null, size_chart: q.size_chart || "", photos: q.photos || [], chart_images: q.chart_images || [] }
      : { ...q, pricing: rates ? priceFromQuote(q, rates) : null }))
  const usadropSync = role === "owner" ? { login: usadropLoginSet(), last: await lastUsadropOrderSync().catch(() => null) } : null
  return NextResponse.json({ role, items: rows, rate_error: rateError, waiting: items.filter((q) => q.status === "waiting").length, sheet_url: QUOTE_SHEET_URL, usadrop_sync: usadropSync })
}

export async function POST(req: NextRequest) {
  const role = await getRole()
  const body = await req.json().catch(() => ({}))
  const action = String(body.action || "")
  let items: ProductQuote[]
  try { items = await loadQuotes() } catch (e) { return readError(e) }
  // What was read, so each save below writes only this request's own changes (a sheet import or the Product Importer
  // saving meanwhile stays; audit, 20 Dec 2026)
  const base = quoteBase(items)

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
        prices: { ...cleanPrices(body.prices), ...(unit && unit > 0 && STORE_MARKET[store] ? { [STORE_MARKET[store]]: Math.round(unit * 100) / 100 } : {}) },
        quoted_at: new Date().toISOString(), quoted_by: role === "supplier" ? "USAdrop" : "owner", ...extras(body),
      })
    } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
    clearUsadropPrices()
    revalidateTag("product-catalog"); revalidateTag("price-suggestions"); await kickPnl(req)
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
    // Prices to the other countries (US, UK, IE, AU); the store's own country is the quote above
    q.prices = { ...cleanPrices(body.prices), ...(q.unit_usd && STORE_MARKET[q.store] ? { [STORE_MARKET[q.store]]: q.unit_usd } : {}) }
    Object.assign(q, extras(body))
    q.quoted_at = new Date().toISOString()
    q.quoted_by = role === "supplier" ? "USAdrop" : "owner"
    await saveQuoteChanges(base, items)
    // Already a Shopify draft or live (made before the quote): the quote is its COGS from now on
    let cogsError: string | undefined
    const cogs = await quoteCogsForListings(items).catch((e) => { cogsError = e instanceof Error ? e.message : String(e); return 0 })
    revalidateTag("price-suggestions") // also when the product has a billed price already: the price rules use the quote
    // Its new draft gets the quote price now, not at the next hourly run (owner, 24 Dec 2026)
    if (cogs) { clearUsadropPrices(); revalidateTag("product-catalog"); await Promise.all([kickPnl(req), kickDraftPrices(req.nextUrl.origin)]) }
    return NextResponse.json({ ok: true, cogs, ...(cogsError ? { cogs_error: cogsError } : {}) })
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
      prices: Object.fromEntries(["US", "UK", "IE", "AU"].map((c) => [c, str((r.prices as Record<string, unknown> | undefined)?.[c], 100)]).filter(([, v]) => v)),
    })).filter((r: { link: string }) => r.link)
    if (!rows.length) return NextResponse.json({ error: "No product links found in the file" }, { status: 400 })
    const dry = body.dry !== false
    try {
      const r = await applyQuoteAnswers(rows, role === "supplier" ? "USAdrop (Excel import)" : "owner (Excel import)", dry)
      if (!dry && (r.quoted.length || r.no_stock.length || r.live.length || r.countries.length)) {
        clearUsadropPrices(); revalidateTag("product-catalog"); revalidateTag("price-suggestions"); await Promise.all([kickPnl(req), r.quoted.length ? kickDraftPrices(req.nextUrl.origin) : null])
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
    await saveQuoteChanges(base, items)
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
    await saveQuoteChanges(base, items)
    return NextResponse.json({ ok: true, added, problems })
  }

  if (action === "remove") {
    const left = items.filter((q) => q.id !== body.id)
    if (left.length === items.length) return NextResponse.json({ error: "Product not found" }, { status: 404 })
    await saveQuoteChanges(base, left)
    // …and out of USAdrop's sheet (22 Dec 2026), unless another store still waits for it
    const sheet_error = await cleanQuoteSheet((s, l) => quoteKey(s, l) === body.id,
      (l) => left.filter((q) => q.status === "waiting" && linkKey(q.source_url) === linkKey(l)).map((q) => STORE_COUNTRY[q.store]).filter(Boolean),
    ).then(() => undefined, (e) => (e instanceof Error ? e.message : String(e)))
    return NextResponse.json({ ok: true, ...(sheet_error ? { sheet_error } : {}) })
  }

  if (action === "alert") {
    // Owner's click: the same alert as the automatic one, now. Slack links to the To quote list (live products without a
    // price first, then the new listings: owner, 24 Dec 2026); their Google Sheet is kept up to date too.
    try {
      await dropDeletedQuotes() // deleted products aren't sent to USAdrop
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
      clearUsadropPrices(); revalidateTag("product-catalog"); revalidateTag("price-suggestions"); await kickPnl(req)
      // Paying more than the product's price goes to Slack once per finding, as with a manual import
      await casesNow("credits", req.nextUrl.origin, { cookie: req.headers.get("cookie") || "" }).catch(() => null)
    }
    return NextResponse.json(r)
  }

  if (action === "sheet_import") {
    // USAdrop's answers in their sheet → quotes now (the 2-hourly run does it too)
    try {
      const r = await importSheetQuotes()
      if (r.quoted.length || r.no_stock.length) revalidateTag("price-suggestions")
      if (r.cogs || r.live.length) { clearUsadropPrices(); revalidateTag("product-catalog"); revalidateTag("price-suggestions"); await kickPnl(req) }
      if (r.quoted.length) await kickDraftPrices(req.nextUrl.origin)
      return NextResponse.json({ ok: true, ...r })
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
    }
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 })
}
