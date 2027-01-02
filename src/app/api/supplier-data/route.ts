import { NextResponse } from "next/server"
import {
  fetchOrderCostItems,
  fetchProducts,
  fetchSummary,
  mapStoreName,
  type OrderCostItem,
  type SGProduct,
} from "@/lib/shipgoods"
import { fetchQuotes, findQuote, isOverQuote, isUnderQuote, type Quote } from "@/lib/quote-sheet"
import { selectAll } from "@/lib/opportunity-db"
import { STORE_SHEET_TAB, storeLabel } from "@/lib/constants"
import { getServiceClient } from "@/lib/supabase"
import { STORE_CURRENCY, fetchLatestEurRates, type Currency } from "@/lib/currency"
import { clearUsadropPrices, usadropPriceOf } from "@/lib/usadrop-prices"
import { loadRulePrices } from "@/lib/rule-prices"
import { liveCompareAt, normTitle } from "@/lib/compare-at"
import { GOOGLE_STORES } from "@/lib/google-product-metrics"
import { cogsToFix, FIXING_KEY, savedFixing } from "@/lib/cogs-open"
import { usadropOnlyOrders, type UsadropOrderCost } from "@/lib/usadrop-cogs"
import { orderKey } from "@/lib/usadrop-switch"
import { NOT_A_PRODUCT } from "@/lib/qc-trigger"
import { addShipgoodsLine, addUsadropOrders, type ProductMap } from "@/lib/supplier-units"
import { chargedUsd, copyLifeMs, isOrderCharge, keepUnreadStores, type LastCopy } from "@/lib/supplier-guards"

// 300 s: a cold read (no copy on this server yet) took over 60 s when ShipGoods rate-limited (HTTP 429), and the
// Supplier Costs page showed Vercel's error page (dashboard check, 16 Dec 2026)
export const maxDuration = 300 // was 60; ShipGoods: ~10 pages of ~6 s for 30 days, 5 at a time ≈ 20–30 s
// Without this, Next.js builds this route once at deploy time and Vercel served that copy until the
// next deploy (seen 2026-11-30: x-vercel-cache HIT). Always fresh now, with a 2-minute shared copy
// per server so the live pages (reloading every minute) don't call ShipGoods every time.
export const dynamic = "force-dynamic"
const TTL = 2 * 60_000
let cached: { at: number; res: Promise<{ status: number; body: unknown }> } | null = null
// Last good answer: a ShipGoods error (e.g. 429 rate limit) shows this instead of an error page
let lastGood: { body: Record<string, unknown>; at: number } | null = null
let refreshing = false

export async function GET(req: Request) {
  // ?fresh (the Refresh buttons): skip the 2-minute shared copy and read ShipGoods now
  const fresh = new URL(req.url).searchParams.has("fresh")
  if (fresh) clearUsadropPrices() // also a price saved seconds ago: this server keeps them a minute (audit, 22 Dec 2026)
  const rebuild = () => {
    // The saved copy is written before the answer goes out, so the hourly refresh (its own run) always stores it
    const p = build().then(async (r) => {
      const body = await r.json()
      if (r.status === 200) await saveLastGood(body)
      return { status: r.status, body }
    })
    const entry = { at: Date.now(), res: p }
    p.then((r) => { if (r.status === 200) { lastGood = { body: r.body as Record<string, unknown>, at: Date.now() }; cached = entry } }, () => {})
    return entry
  }
  // A new server has no copy in memory: take the last good answer saved in the database, so a ShipGoods error or a
  // slow read still shows numbers (marked as from the last good read) instead of an error
  // A copy from the last 70 minutes (this server's, or the one saved in the database) is shown at once: the hourly
  // refresh reads ShipGoods (20–30 s) and saves it, so a page never waits for that read (16 Dec 2026: "everything is
  // super slow"; Price Deductions still waited 21 s on a server that had a copy). The Refresh button (?fresh) reads now.
  // The database copy is taken whenever it is newer: after a Refresh another server showed the old numbers again
  // (audit, 22 Dec 2026). A copy with a store or the prices missing lives 10 minutes (copyLifeMs).
  if (!fresh) {
    const at = await lastGoodAt()
    if (at && (!lastGood || at > lastGood.at)) {
      const saved = await loadLastGood()
      if (saved) lastGood = { body: saved, at: Date.parse(String(saved.saved_at)) }
    }
  }
  if (!fresh && lastGood && Date.now() - lastGood.at < copyLifeMs(lastGood.body.usadrop_errors)) {
    return fromCopy(lastGood.body, { from_saved_copy: true })
  }
  // Show the last good copy at once (up to 30 minutes old) and refresh it in the background: a cold ShipGoods read
  // takes 20–30 s and the Supplier pages sat on "Loading" (owner, 11 Dec 2026: "make all pages work bulletproof")
  if (!fresh && lastGood && cached && Date.now() - cached.at > TTL && Date.now() - cached.at < 30 * 60_000) {
    if (!refreshing) { refreshing = true; rebuild().res.finally(() => { refreshing = false }) }
    return fromCopy(lastGood.body, { refreshing: true })
  }
  if (fresh || !cached || Date.now() - cached.at > TTL) {
    const entry = rebuild()
    cached = entry
    entry.res.then((r) => { if (r.status !== 200 && cached === entry) cached = null }, () => { if (cached === entry) cached = null })
  }
  const r = await cached.res
  if (r.status === 200) lastGood = { body: r.body as Record<string, unknown>, at: Date.now() }
  else if (lastGood) {
    const err = (r.body as { error?: string } | null)?.error || `HTTP ${r.status}`
    return fromCopy(lastGood.body, { stale: true, stale_error: err })
  }
  return NextResponse.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } })
}

// The sidebar number: the products above 32% COGS that nothing is fixing and that aren't ticked, the same as on the page
// and the to-do list (owner, 2 Jan 2027). null = the ticks, or what is being fixed, couldn't be read.
async function openCogsCount(products: unknown): Promise<number | null> {
  const db = getServiceClient()
  const saved = await db.from("sync_status").select("ran_at,result").eq("key", FIXING_KEY).maybeSingle()
  const fixing = saved.error ? null : savedFixing(saved.data)
  if (!fixing) return null
  const keys = cogsToFix((products || []) as Parameters<typeof cogsToFix>[0], fixing).map((t) => t.key)
  if (!keys.length) return 0
  const { data, error } = await db.from("todos").select("auto_key").eq("source", "auto").eq("done", true).in("auto_key", keys)
  if (error) return null
  const done = new Set((data || []).map((r) => String(r.auto_key)))
  return keys.filter((k) => !done.has(k)).length
}

// A saved copy, with the ticks counted now: the menu number jumped back to the count from before the tick
// (audit, 22 Dec 2026). Not readable = the count in the copy.
async function fromCopy(body: Record<string, unknown>, extra: Record<string, unknown>) {
  const summary = (body.summary || {}) as Record<string, unknown>
  const open = await openCogsCount(body.products).catch(() => null)
  return NextResponse.json({ ...body, summary: open == null ? summary : { ...summary, cogs_list_open: open }, ...extra }, { headers: { "Cache-Control": "no-store" } })
}

const LAST_GOOD_KEY = "supplier-data-last-good"
// When the database copy was saved (a small read; the copy itself is big). 0 = none, or not readable: use our own copy.
async function lastGoodAt(): Promise<number> {
  const { data } = await getServiceClient().from("sync_status").select("ran_at").eq("key", LAST_GOOD_KEY).maybeSingle().then((r) => r, () => ({ data: null }))
  return Date.parse(String(data?.ran_at || "")) || 0
}
async function loadLastGood(): Promise<Record<string, unknown> | null> {
  try {
    const { data } = await getServiceClient().from("sync_status").select("result,ran_at").eq("key", LAST_GOOD_KEY).maybeSingle()
    // Only a copy from the last 24 h; older numbers would mislead
    if (!data?.result || Date.now() - Date.parse(data.ran_at) > 24 * 3600_000) return null
    return { ...(data.result as Record<string, unknown>), saved_at: data.ran_at }
  } catch {
    return null
  }
}
async function saveLastGood(body: unknown) {
  await getServiceClient().from("sync_status").upsert({ key: LAST_GOOD_KEY, ran_at: new Date().toISOString(), ok: true, result: body }, { onConflict: "key" }).then(() => {}, () => {})
}

function fmt(d: Date) {
  return d.toISOString().slice(0, 10)
}

async function build() {
  try {
    const now = new Date()
    const thirtyAgo = new Date(now.getTime() - 30 * 86400000)
    const sevenAgo = new Date(now.getTime() - 7 * 86400000)

    const sheetStores = Object.keys(STORE_SHEET_TAB)
    const [costItems, products, summary, quoteLists, ownRows, eur, udPrices, live, usadrop] = await Promise.all([
      fetchOrderCostItems(fmt(thirtyAgo), fmt(now)),
      fetchProducts(),
      fetchSummary(),
      Promise.all(sheetStores.map((st) => fetchQuotes(st).catch(() => [] as Quote[]))),
      // Shopify product id -> handle (from the daily catalog scan), to match quotes by STORE LINK
      // (paged: own_products is over 1,000 rows, a plain select stopped at 1,000)
      selectAll<{ store: string; shopify_product_id: string; handle: string | null }>(getServiceClient(), "own_products", "store,shopify_product_id,handle", undefined, "id").catch(() => []),
      fetchLatestEurRates(),
      // Google stores (owner rule): COGS is ONLY the USAdrop price, never an estimate or the old ShipGoods bill;
      // COGS% is worked out against today's live price, the same basis Product Actions uses. Also the same cost: USAdrop's
      // quote goes over a billed price (owner, 2 Jan 2027: the two pages showed another COGS% for one product)
      loadRulePrices().catch((e) => ({ rows: [], error: e instanceof Error ? e.message : String(e) })),
      liveCompareAt(GOOGLE_STORES).catch(() => new Map()),
      // The Google stores' orders since each one switched to USAdrop (the same source as Price Deductions)
      usadropOnlyOrders(fmt(thirtyAgo), fmt(now)).catch((e) => ({ orders: [] as UsadropOrderCost[], errors: [e instanceof Error ? e.message : String(e)], failed: GOOGLE_STORES })),
    ])
    // ShipGoods' sold_price is the Shopify price in the shop's own currency (C&C £59.95 = £, checked
    // 2026-11-30); costs are USD. Convert the sale price to USD before working out COGS%.
    const toUsd = (amount: number, cur: Currency) => (cur === "USD" ? amount : cur === "EUR" ? amount * eur.USD : (amount / eur[cur]) * eur.USD)
    const quotesByStore = new Map<string, Quote[]>(sheetStores.map((st, i) => [st, quoteLists[i]]))
    const handleOf = new Map<string, string>((ownRows as { store: string; shopify_product_id: string; handle: string | null }[]).filter((r) => r.handle).map((r) => [`${r.store}:${r.shopify_product_id}`, String(r.handle).toLowerCase()]))
    const quoteFor = (store: string, productId: string, title: string): Quote | null => {
      const list = quotesByStore.get(store) || []
      const h = handleOf.get(`${store}:${productId}`)
      if (h) {
        const byHandle = list.find((q) => q.handle === h)
        if (byHandle) return byHandle
      }
      return findQuote(list, title)
    }

    // Build product quote map (current catalog prices from ShipGoods)
    const quoteMap = new Map<string, { unit_price: number; countries: string[] }>()
    for (const p of products) {
      const key = `${p.product_id}::${p.variant_id}`
      quoteMap.set(key, { unit_price: p.unit_price, countries: p.countries })
    }

    // Per product and size: the ShipGoods bills below, then the USAdrop orders
    const productMap: ProductMap = new Map()
    const invoices: Array<{
      id: number
      date: string
      store: string
      order_number: string
      order_id_in_shop: string
      amount: number // USD we paid; below 0 = a credit (ShipGoods gave money back)
      product_total: number
      discount: number
      items: (OrderCostItem["items"][number] & { quoted_unit: number | null; quote_src?: string | null; quote_date?: string | null })[]
      has_price_discrepancy: boolean
      quoted_total: number | null // sum of quoted COG x qty for lines with a quote
      quoted_lines: number
      charged_quoted_lines: number // what ShipGoods charged for those same lines
      quote_status: "over" | "under" | "ok" | "partial" | "no_quote" | "no_sheet" | "credit"
    }> = []

    // An order on USAdrop counts once, from USAdrop, also when ShipGoods billed it (owner, 12 Dec 2026). Its bill stays in
    // the invoices. Same order = same last 4 digits (ShipGoods writes S&A #51037 as 1037).
    const onUsadrop = new Set(usadrop.orders.map((o) => `${o.store}|${orderKey(o.order)}`))
    const twice: ProductMap = new Map() // left out of the product list

    for (const order of costItems) {
      const store = mapStoreName(order.store_name)
      const into = onUsadrop.has(`${store}|${orderKey(order.order_id_in_shop)}`) ? twice : productMap
      let hasDiscrepancy = false
      let hasUnder = false
      let quotedTotal = 0
      let chargedQuoted = 0
      let quotedLines = 0
      const lines: (OrderCostItem["items"][number] & { quoted_unit: number | null; quote_src?: string | null; quote_date?: string | null })[] = []

      // A refund row is no order: no units, no quote check (audit, 22 Dec 2026)
      const charge = isOrderCharge(order.row_type)
      const amount = chargedUsd(order.amount, order.row_type)
      for (const li of charge ? order.items || [] : []) {
        const existing = addShipgoodsLine(into, {
          store, title: li.title, variant: li.variant_title, product_id: String(li.product_id || ""), variant_id: String(li.variant_id || ""),
          qty: li.quantity, date: order.bill_date, unit_cost: li.unit_cost, product_cost: li.product_cost, sold_price: li.sold_price,
        })

        // Our quote (ShipGoods quotation sheet, then launch sheet COG $) first; ShipGoods' own catalog price as fallback.
        const sheetQuote = quoteFor(store, String(li.product_id), li.title)
        const qKey = `${li.product_id}::${li.variant_id}`
        const catalog = quoteMap.get(qKey)
        const quotedUnit = sheetQuote ? sheetQuote.cog_usd : null
        if (quotedUnit != null) {
          existing.quote_price = quotedUnit
          quotedTotal += quotedUnit * li.quantity
          chargedQuoted += li.unit_cost * li.quantity
          quotedLines++
          // The quote should always be right: above it = ask for a credit, below it = quote or bill is wrong.
          if (isOverQuote(li.unit_cost, quotedUnit)) hasDiscrepancy = true
          else if (isUnderQuote(li.unit_cost, quotedUnit)) hasUnder = true
        } else if (catalog) {
          existing.quote_price = existing.quote_price ?? catalog.unit_price
          if (isOverQuote(li.unit_cost, catalog.unit_price)) hasDiscrepancy = true
        }
        lines.push({ ...li, quoted_unit: quotedUnit, quote_src: sheetQuote?.source ?? null, quote_date: sheetQuote?.date ?? null })
      }

      invoices.push({
        id: order.id,
        date: order.bill_date,
        store,
        order_number: order.order_number,
        order_id_in_shop: order.order_id_in_shop,
        amount,
        product_total: Number(order.product_total) || 0,
        discount: Number(order.discount) || 0,
        items: lines,
        has_price_discrepancy: hasDiscrepancy,
        quoted_total: quotedLines ? Math.round(quotedTotal * 100) / 100 : null,
        quoted_lines: quotedLines,
        charged_quoted_lines: Math.round(chargedQuoted * 100) / 100,
        quote_status: amount < 0
          ? "credit"
          : !STORE_SHEET_TAB[store]
          ? "no_sheet"
          : quotedLines === 0
            ? "no_quote"
            : hasDiscrepancy
              ? "over"
              : hasUnder
                ? "under"
                : quotedLines < lines.length
                  ? "partial"
                  : "ok",
      })
    }

    addUsadropOrders(productMap, usadrop.orders, (t) => NOT_A_PRODUCT.test(t))
    // Live price by name, else by Shopify id (a product renamed since it was shipped)
    type Live = { price: number; id?: string }
    const liveById = new Map<string, Live>()
    ;(live as Map<string, Map<string, Live>>).forEach((m, store) => m.forEach((l) => { if (l.id) liveById.set(`${store}|${l.id}`, l) }))
    const udMap = new Map(udPrices.error ? [] : udPrices.rows.map((r) => [`${r.store}|${r.product_id}`, r.price_usd] as [string, number]))

    // Build supplier cost analysis with alerts
    const readProducts = Array.from(productMap.values()).map((p) => {
      const mean = (xs: number[]) => (xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
      const avgCost = mean(p.unit_costs)
      const minCost = p.unit_costs.length > 0 ? Math.min(...p.unit_costs) : 0
      const maxCost = p.unit_costs.length > 0 ? Math.max(...p.unit_costs) : 0
      const costVariance = maxCost - minCost

      // Check price vs quote: ShipGoods' bills against its own quote (USAdrop's costs are another supplier's)
      const billedAvg = mean(p.shipgoods_costs)
      let priceAlert: string | null = null
      if (p.quote_price !== null && billedAvg > p.quote_price + 0.50) {
        priceAlert = `Charged $${billedAvg.toFixed(2)} avg vs $${p.quote_price.toFixed(2)} quote — ask supplier why (+$${(billedAvg - p.quote_price).toFixed(2)})`
      }

      // Check if volume qualifies for negotiation
      let negotiationAlert: string | null = null
      if (p.total_qty >= 20) {
        negotiationAlert = `${p.total_qty} units in 30d — request volume discount`
      } else if (p.total_qty >= 10) {
        negotiationAlert = `${p.total_qty} units in 30d — approaching volume for price reduction`
      }

      const saleCurrency: Currency = STORE_CURRENCY[p.store] || "USD"
      const salePrice = p.sold_qty > 0 ? p.total_sold / p.sold_qty : 0 // shop currency; 0 = not known (sold through USAdrop only)
      const google = GOOGLE_STORES.includes(p.store)
      // Google: USAdrop price (null = not quoted: no COGS%, flagged) against the live price; other stores: ShipGoods
      const cogsUnit = google ? usadropPriceOf(udMap, p.store, [String(p.product_id)]) : avgCost
      const hit: Live | undefined = google ? live.get(p.store)?.get(normTitle(p.title)) ?? liveById.get(`${p.store}|${p.product_id}`) : undefined
      const livePrice = hit?.price ?? null
      const priceNow = livePrice ?? salePrice
      const salePriceUsd = toUsd(salePrice, saleCurrency)
      const priceNowUsd = toUsd(priceNow, saleCurrency)
      // A Google product without a live price has no COGS%: on the average of its old sales 13 products that were offline
      // counted as too expensive (owner, 2 Jan 2027)
      const cogsPct = cogsUnit != null && cogsUnit > 0 && priceNowUsd > 0 && (!google || livePrice != null) ? (cogsUnit / priceNowUsd) * 100 : null
      const roundedCogsPct = cogsPct !== null ? Math.round(cogsPct * 10) / 10 : null

      let cogsAlert: string | null = null
      let cogsAction: string | null = null
      // The 28-32% COGS rule is for the Google stores only (Kevin); Lumé and the stopped Blinky aren't flagged
      // (owner, 17 Dec 2026: the sidebar badge said 182, of which 102 variant lines were Lumé / Blinky)
      if (google && roundedCogsPct !== null && p.total_qty >= 1) {
        if (roundedCogsPct > 32) {
          cogsAlert = `COGS% ${roundedCogsPct.toFixed(1)}% — above 32% target`
          cogsAction = "Product Actions raises it to 28-32% COGS in steps of max 10% (Kevin: small steps, not too fast); USAdrop is also asked for a lower price (daily PRICES list)"
        } else if (roundedCogsPct < 28) {
          cogsAlert = `COGS% ${roundedCogsPct.toFixed(1)}% — below 28% floor`
          cogsAction = "Product Actions lowers it to 28-32% COGS in steps of max 10% (owner, 18 Dec 2026: cut too, whatever the quote date)"
        }
      }

      return {
        title: p.title,
        variant_title: p.variant_title,
        store: p.store,
        product_ids: Array.from(new Set([hit?.id, p.product_id].filter(Boolean))) as string[], // Shopify's: to find its ladder and price change
        total_qty: p.total_qty,
        total_cogs: Math.round(p.total_cogs * 100) / 100,
        cost_qty: p.cost_qty, // units with a known cost (the rest: no USAdrop price yet)
        total_sold: Math.round(p.total_sold * 100) / 100,
        sold_qty: p.sold_qty, // units in total_sold (ShipGoods lines)
        shipgoods_qty: p.shipgoods_qty, // Price Deductions adds the USAdrop orders to this part itself
        shipgoods_cogs: Math.round(p.shipgoods_cogs * 100) / 100,
        shipgoods_avg: p.shipgoods_costs.length ? Math.round(billedAvg * 100) / 100 : null, // next to quote_price (ShipGoods' quote)
        avg_cost: Math.round(avgCost * 100) / 100,
        min_cost: Math.round(minCost * 100) / 100,
        max_cost: Math.round(maxCost * 100) / 100,
        cost_variance: Math.round(costVariance * 100) / 100,
        sale_price: Math.round(salePrice * 100) / 100, // in sale_currency (the shop's own)
        sale_currency: saleCurrency,
        sale_price_usd: Math.round(salePriceUsd * 100) / 100,
        price_now: Math.round(priceNow * 100) / 100, // shop currency: live price (Google stores) or average sold
        price_now_live: livePrice != null,
        not_live: google && livePrice == null && !!live.get(p.store)?.size, // not on sale in the store now (only said when its live prices were read)
        price_now_usd: Math.round(priceNowUsd * 100) / 100,
        cogs_unit: cogsUnit != null ? Math.round(cogsUnit * 100) / 100 : null, // what COGS% is worked out from (USD)
        cogs_source: google ? (cogsUnit != null ? "usadrop" : udPrices.error ? "unread" : "none") : "shipgoods", // unread = the prices couldn't be read
        quote_price: p.quote_price,
        orders: p.orders,
        last_order_date: p.last_order_date,
        cogs_pct: roundedCogsPct,
        price_alert: priceAlert,
        negotiation_alert: negotiationAlert,
        cogs_alert: cogsAlert,
        cogs_action: cogsAction,
      }
    })

    // Prices not read: no Google store has a right COGS%. Those stores keep their lines from the last good copy, with a
    // warning on the page (audit, 22 Dec 2026: a half-read list was saved and shown for over an hour)
    // The same for a store Shopify gave no live prices of: every line of it would be "not live" (owner, 2 Jan 2027)
    const noLive = GOOGLE_STORES.filter((s) => !live.get(s)?.size && readProducts.some((p) => p.store === s))
    const failed = udPrices.error ? GOOGLE_STORES : Array.from(new Set([...usadrop.failed, ...noLive]))
    const last = failed.length ? ((await loadLastGood()) || lastGood?.body || null) : null
    const { products: supplierProducts, unread } = keepUnreadStores(readProducts, failed, last as LastCopy<(typeof readProducts)[number]> | null, now.getTime())
    supplierProducts.sort((a, b) => b.total_qty - a.total_qty)

    // Summary stats
    const recentInvoices = invoices.filter((inv) => inv.date >= fmt(sevenAgo))
    const totalInvoiced30d = invoices.reduce((a, inv) => a + inv.amount, 0)
    const totalInvoiced7d = recentInvoices.reduce((a, inv) => a + inv.amount, 0)
    const pendingDiscrepancies = invoices.filter((inv) => inv.has_price_discrepancy)
    const productsWithAlerts = supplierProducts.filter(
      (p) => p.price_alert || p.negotiation_alert || p.cogs_alert
    )
    // Counted per product (not per size/colour line), Google stores only: the badge is the number of products to fix
    const perProduct = (f: (p: (typeof supplierProducts)[number]) => boolean) =>
      new Set(supplierProducts.filter((p) => GOOGLE_STORES.includes(p.store) && f(p)).map((p) => `${p.store}|${p.title.trim().toLowerCase()}`)).size
    const cogsOutOfRange = perProduct((p) => !!p.cogs_alert)
    const cogsAbove = perProduct((p) => !!p.cogs_alert && p.cogs_pct !== null && p.cogs_pct > 32)
    const cogsBelow = perProduct((p) => !!p.cogs_alert && p.cogs_pct !== null && p.cogs_pct < 28)
    // The sidebar number (owner, 18 Dec 2026: "it says 32 products with COGS above 32% but side bar says 37"): exactly the
    // number in the title on Supplier Costs (a ticked line is left out, like on the page)
    const cogsListOpen = await openCogsCount(supplierProducts)

    return NextResponse.json({
      invoices: invoices.sort((a, b) => b.date.localeCompare(a.date)),
      products: supplierProducts,
      usadrop_errors: [...usadrop.errors.map((e) => `USAdrop orders: ${e}`), ...(udPrices.error ? [`USAdrop prices: ${udPrices.error}`] : []), ...noLive.map((s) => `live prices of ${storeLabel(s)} from Shopify`)],
      usadrop_unread: unread, // store → when its shown lines were read (last good copy); null = its products may be missing
      summary: {
        total_invoices_30d: invoices.filter((inv) => inv.amount >= 0).length, // credits are not invoices; they do come off the totals
        total_invoiced_30d: Math.round(totalInvoiced30d * 100) / 100,
        total_invoiced_7d: Math.round(totalInvoiced7d * 100) / 100,
        discrepancies: pendingDiscrepancies.length,
        products_tracked: supplierProducts.length,
        products_with_alerts: productsWithAlerts.length,
        active_stores: Array.from(new Set(invoices.map((inv) => inv.store))).length,
        avg_cogs_unit:
          supplierProducts.length > 0
            ? Math.round(
                (supplierProducts.reduce((a, p) => a + p.avg_cost * p.cost_qty, 0) /
                  Math.max(1, supplierProducts.reduce((a, p) => a + p.cost_qty, 0))) *
                  100
              ) / 100
            : 0,
        balance: summary?.balance ?? null,
        cogs_out_of_range: cogsOutOfRange,
        cogs_list_open: cogsListOpen,
        cogs_above_32: cogsAbove,
        cogs_below_28: cogsBelow,
      },
      generated_at: new Date().toISOString(),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
