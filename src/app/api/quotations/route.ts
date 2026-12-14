// Ready for quotation (lib/product-quotes.ts). GET: the list with the sale price / compare-at each quote gives
// (owner) or without our prices (USAdrop's supplier login). POST actions:
//   owner:    add { store, urls }, sync (unlisted Listing Workflow products of the Google stores), remove { id }, alert
//   USAdrop + owner: quote { id, unit_usd, in_stock, note }
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { WORKFLOW_STORES } from "@/lib/listing-workflow"
import { revalidateTag } from "next/cache"
import { loadQuotes, saveQuotes, quoteKey, fetchQuoteSource, usdRates, priceFromQuote, LIVE_STORES, fetchLiveProducts, loadLiveAnswers, saveLiveAnswer, type ProductQuote } from "@/lib/product-quotes"
import { loadUsadropPrices, clearUsadropPrices } from "@/lib/usadrop-prices"
import { casesNow } from "@/lib/case-run"
import { googleProductMetrics } from "@/lib/google-product-metrics"
import { channelId } from "@/lib/slack-channels"
import { postText } from "@/lib/coach-report"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// The Slack channel for quotation alerts (#usadrop-quotations, or SLACK_CH_USADROP_QUOTATIONS) and who to tag
// (SLACK_QUOTATION_MENTION, e.g. "<@U0123ABC>"; empty = no tag)
const CHANNEL = "usadrop-price-deductions" // owner 13 Dec 2026: no new channels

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
      size_chart: a?.size_chart || "", eu_fee_eur: a?.eu_fee_eur ?? null, ship_from: a?.ship_from || "", photos: a?.photos || [], chart_images: a?.chart_images || [],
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


// The sheet's extra columns (owner, 14 Dec 2026): size chart, EU fee (€), ship-from country. All optional.
// Only image paths our upload made (api/quotations/image), max 6 each
const paths = (v: unknown, kind: string) => (Array.isArray(v) ? v : []).map(String).filter((x) => new RegExp(`^quotes/${kind}/[\\w.-]+$`).test(x)).slice(0, 6)
function extras(body: Record<string, unknown>) {
  const fee = body.eu_fee_eur === "" || body.eu_fee_eur == null ? null : Number(String(body.eu_fee_eur).replace(",", "."))
  return {
    size_chart: String(body.size_chart || "").trim().slice(0, 500),
    eu_fee_eur: fee != null && Number.isFinite(fee) && fee >= 0 && fee < 1000 ? Math.round(fee * 100) / 100 : null,
    ship_from: String(body.ship_from || "").trim().slice(0, 60),
    photos: paths(body.photos, "product"),
    chart_images: paths(body.chart_images, "size_chart"),
  }
}

export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "supplier" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  if (req.nextUrl.searchParams.get("live") === "1") return NextResponse.json({ role, ...(await liveRows(role)) })
  const items = await loadQuotes()
  let rates: Awaited<ReturnType<typeof usdRates>> | null = null
  let rateError: string | null = null
  if (role !== "supplier") rates = await usdRates().catch((e) => { rateError = e instanceof Error ? e.message : String(e); return null })
  const rows = items
    .sort((a, b) => (a.status === "waiting" ? 0 : 1) - (b.status === "waiting" ? 0 : 1) || b.added_at.localeCompare(a.added_at))
    .map((q) => (role === "supplier"
      ? { id: q.id, store: q.store, source_url: q.source_url, title: q.title, image: q.image, variants: q.variants, added_at: q.added_at, status: q.status, unit_usd: q.unit_usd ?? null, in_stock: q.in_stock ?? null, supplier_note: q.supplier_note || "", quoted_at: q.quoted_at || null, size_chart: q.size_chart || "", eu_fee_eur: q.eu_fee_eur ?? null, ship_from: q.ship_from || "", photos: q.photos || [], chart_images: q.chart_images || [] }
      : { ...q, pricing: rates ? priceFromQuote(q, rates) : null }))
  return NextResponse.json({ role, items: rows, rate_error: rateError, waiting: items.filter((q) => q.status === "waiting").length })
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
    return NextResponse.json({ ok: true })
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
    // Owner's click: "N products ready for quotation in the dashboard, check the list" in #usadrop-quotations
    const waiting = items.filter((q) => q.status === "waiting")
    const liveNeed = (await liveRows("owner").catch(() => ({ rows: [] as { status: string }[] }))).rows.filter((r) => r.status === "needs_quote").length
    if (!waiting.length && !liveNeed) return NextResponse.json({ error: "No products waiting for a quote" }, { status: 400 })
    if (!process.env.SLACK_BOT_TOKEN) return NextResponse.json({ error: "SLACK_BOT_TOKEN not set in Vercel" }, { status: 500 })
    let channel: string
    try { channel = await channelId(CHANNEL) } catch (e) {
      return NextResponse.json({ error: `${e instanceof Error ? e.message : String(e)}. Make the channel #${CHANNEL} in Slack (with USAdrop in it) and add the PnL Coach Report app, or set SLACK_CH_USADROP_QUOTATIONS in Vercel.` }, { status: 400 })
    }
    const fresh = waiting.filter((q) => !q.alerted_at).length
    const byStore = Array.from(new Set(waiting.map((q) => q.store))).map((s) => `${s}: ${waiting.filter((q) => q.store === s).length}`).join(" · ")
    const mention = process.env.SLACK_QUOTATION_MENTION ? `${process.env.SLACK_QUOTATION_MENTION} ` : ""
    const link = `${req.nextUrl.origin}/quotations`
    const total = waiting.length + liveNeed
    const head = `${total} product${total === 1 ? "" : "s"} ready for quotation`
    const text = `${mention}*${head} in the dashboard, check the list:* <${link}|Ready for quotation>\n${waiting.length ? `New listings: ${byStore}${fresh && fresh < waiting.length ? ` (${fresh} new)` : ""}\n` : ""}${liveNeed ? `Live products without a price yet: ${liveNeed} (tab Live products: product link, ship-to market, fill in the price).\n` : ""}Per product please fill in: price per item incl. shipping (USD; different prices per variant = the highest) and whether it's in stock.`
    try { await postText(channel, text) } catch (e) {
      return NextResponse.json({ error: `Slack: ${e instanceof Error ? e.message : String(e)}` }, { status: 500 })
    }
    const now = new Date().toISOString()
    for (const q of waiting) q.alerted_at = q.alerted_at || now
    await saveQuotes(items)
    return NextResponse.json({ ok: true, posted: waiting.length, live: liveNeed })
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 })
}
