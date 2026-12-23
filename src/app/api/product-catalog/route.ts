import { fetchProducts, type SGProduct } from "@/lib/shipgoods"
import { loadUsadropSwitch, hasSwitched, type UsadropSwitch } from "@/lib/usadrop-switch"
import { fetchQuotes, findQuote, type Quote } from "@/lib/quote-sheet"
import { NextResponse } from "next/server"
import { unstable_cache } from "next/cache"
import { readStoredShipgoods } from "@/lib/shipgoods-store"
import { COGS_SHEET_ID, STORE_SHEET_TAB, SHOPIFY_STORES, WINDSOR_ACCOUNT_MAP, TRANSACTION_FEE_RATE, STOPPED_STORES, breakEvenRoas } from "@/lib/constants"
import { mediaBuyerRateNow, type FeeSettings } from "@/lib/fee-settings"
import { loadFeeSettings } from "@/lib/fee-settings-server"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { fetchShopifyOrderTotals, fetchGoogleProductSpend } from "@/lib/windsor"
import type { GoogleProductSpend } from "@/lib/windsor"
import { STORE_CURRENCY, fetchLatestEurRates, fetchEurRates, toEur } from "@/lib/currency"
import type { Currency } from "@/lib/currency"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { fetchUsadropQuotes, usadropQuoteForHandle } from "@/lib/usadrop-cogs"
import { loadUsadropPrices, usadropPriceOf } from "@/lib/usadrop-prices"
import { LIFE_FROM } from "@/lib/product-alerts"
import { mergeOrders, salesOf, type SalesMap } from "@/lib/store-sales"
import { readShopifyOrders, storeOrders } from "@/lib/store-sales-server"
import { selectAll } from "@/lib/opportunity-db"
import { CATALOG_PARTS, catalogNotComplete } from "@/lib/catalog-save"

export const maxDuration = 60

function parseCsvRow(row: string): string[] {
  const fields: string[] = []
  let current = ""
  let inQuotes = false
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]
    if (ch === '"') {
      if (inQuotes && row[i + 1] === '"') {
        current += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === "," && !inQuotes) {
      fields.push(current)
      current = ""
    } else {
      current += ch
    }
  }
  fields.push(current)
  return fields
}

function parseNumber(val: string): number {
  const stripped = val.replace(/[£$€\s]/g, "")
  const hasDot = stripped.includes(".")
  const hasComma = stripped.includes(",")
  if (hasDot && hasComma) {
    return stripped.lastIndexOf(",") > stripped.lastIndexOf(".")
      ? parseFloat(stripped.replace(/\./g, "").replace(",", ".")) || 0
      : parseFloat(stripped.replace(/,/g, "")) || 0
  }
  if (hasComma) return parseFloat(stripped.replace(",", ".")) || 0
  return parseFloat(stripped) || 0
}

interface CogsRow {
  product_name: string
  cogs_usd: number
  retail_price: string
  cog_pct: string
  category: string
}

async function fetchCogsProducts(store: string): Promise<CogsRow[]> {
  const tab = STORE_SHEET_TAB[store]
  if (!tab) return []

  try {
    const url = `https://docs.google.com/spreadsheets/d/${COGS_SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}&range=A3:O600`
    const resp = await fetch(url, { next: { revalidate: 300 }, signal: AbortSignal.timeout(5000) })
    if (!resp.ok) return []

    const csv = await resp.text()
    const rows = csv.split("\n").filter((r) => r.trim())
    if (rows.length < 2) return []

    const products: CogsRow[] = []
    for (let i = 1; i < rows.length; i++) {
      const cols = parseCsvRow(rows[i])
      const name = (cols[1] || "").trim()
      const cogsStr = (cols[9] || "").trim()
      if (!name || !cogsStr) continue

      const cogsUsd = parseNumber(cogsStr)
      if (cogsUsd <= 0) continue

      products.push({
        product_name: name,
        cogs_usd: cogsUsd,
        retail_price: (cols[8] || "").trim(),
        cog_pct: (cols[13] || "").trim(),
        category: (cols[3] || "").trim(),
      })
    }
    return products
  } catch {
    return []
  }
}

interface ShipgoodsItem {
  product_id?: string
  title: string
  unit_cost: number
  quantity: number
  product_cost: number
  sold_price: number
}

interface ShipgoodsOrder {
  row_type?: string
  bill_date?: string
  store_name?: string
  order_id?: string
  items: ShipgoodsItem[] | null
}

interface ShipgoodsResponse {
  code: number
  data: {
    list: ShipgoodsOrder[]
    pagination: { total_pages: number; page: number }
  }
}

type SgCogsMap = Map<string, { avgCogs: number; totalQty: number }>

interface ShipgoodsData {
  // keyed by ShipGoods store_name (= the *.myshopify.com prefix, e.g. "xq9pn7-dw")
  cogsByStore: Map<string, SgCogsMap>
  // Shopify product id -> average COGS (USD), per ShipGoods store key. Matches when titles differ.
  cogsByIdByStore: Map<string, Map<string, number>>
  salesByStore: Map<string, SalesMap>
  error: string | null
}

// Store name in ShipGoods = the myshopify domain prefix of the store.
function shipgoodsStoreKey(store: string): string | null {
  const cfg = SHOPIFY_STORES[store]
  return cfg ? cfg.domain.replace(".myshopify.com", "") : null
}

const SG_TIMEOUT_MS = 25000
const SG_MAX_PAGES = 30

// One pass over ShipGoods order-cost-items for the last 30 days, split per store.
// Page 1 tells us total_pages; the remaining pages are fetched in parallel
// (one page takes ~7s, so sequential reads would hit the 60s function limit).
async function fetchShipgoodsData(dateFrom: string, dateTo: string): Promise<ShipgoodsData> {
  const token = process.env.SHIPGOODS_TOKEN
  const base = process.env.SHIPGOODS_BASE || "https://dashboard.shipgoods.eu"
  const empty: ShipgoodsData = { cogsByStore: new Map(), cogsByIdByStore: new Map(), salesByStore: new Map(), error: null }
  if (!token) return { ...empty, error: "ShipGoods: SHIPGOODS_TOKEN not set" }

  // ShipGoods sometimes answers 502/504 on a busy moment: try once more before giving up
  const fetchPage = async (win: [string, string], page: number, retry = true): Promise<ShipgoodsResponse> => {
    try {
      return await fetchPageOnce(win, page)
    } catch (e) {
      if (retry && /HTTP 5\d\d/.test(e instanceof Error ? e.message : String(e))) return fetchPage(win, page, false)
      throw e
    }
  }
  const today = new Date().toISOString().slice(0, 10)
  const fetchPageOnce = async (win: [string, string], page: number): Promise<ShipgoodsResponse> => {
    const url = `${base}/api/v1/shop/analytics/order-cost-items?date_from=${win[0]}&date_to=${win[1]}&per_page=100&page=${page}`
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(SG_TIMEOUT_MS),
      // ShipGoods is slow (~6s/page): pages of a range that ended before today are kept a day
      next: { revalidate: win[1] < today ? 86400 : 3600 },
    })
    if (!res.ok) throw new Error(`page ${page}: HTTP ${res.status}`)
    const json: ShipgoodsResponse = await res.json()
    if (!json.data?.list) throw new Error(`page ${page}: unexpected response`)
    return json
  }

  // sold_price on ShipGoods items is the LIST price per unit, before order-level
  // discounts (bundles etc.). Scale each order's items to the real Shopify order
  // total (Windsor, matched on order id) so product revenue matches what was paid.
  // Started now, awaited after the ShipGoods pages, so both run in parallel.
  const errors: string[] = []
  const orderTotalsPromise = fetchShopifyOrderTotals(dateFrom, dateTo).catch((e: unknown) => {
    errors.push(`Windsor order totals (product revenue shown at list price): ${e instanceof Error ? e.message : String(e)}`)
    return new Map<string, number>()
  })
  let orderTotals = new Map<string, number>()

  const costAcc = new Map<string, Map<string, { totalCost: number; totalQty: number }>>()
  const costById = new Map<string, Map<string, { totalCost: number; totalQty: number }>>()
  const salesByStore = new Map<string, SalesMap>()
  const seenOrders = new Set<string>()
  const addPage = (json: ShipgoodsResponse) => {
    for (const order of json.data.list) {
      if (order.row_type && order.row_type !== "order_charge") continue
      // Only the asked range (a block can reach past it)
      if (order.bill_date && (order.bill_date < dateFrom || order.bill_date > dateTo)) continue
      if (!order.items) continue
      if (order.order_id) {
        if (seenOrders.has(order.order_id)) continue
        seenOrders.add(order.order_id)
      }
      const listTotal = order.items.reduce((a, i) => a + (Number(i.sold_price) || 0) * (Number(i.quantity) || 0), 0)
      const paid = order.order_id ? orderTotals.get(order.order_id) : undefined
      const scale = paid != null && listTotal > 0 ? paid / listTotal : 1
      const storeKey = order.store_name || "unknown"
      if (!costAcc.has(storeKey)) costAcc.set(storeKey, new Map())
      if (!salesByStore.has(storeKey)) salesByStore.set(storeKey, new Map())
      const costs = costAcc.get(storeKey)!
      const sales = salesByStore.get(storeKey)!
      for (const item of order.items) {
        if (!item.title) continue
        const qty = Number(item.quantity) || 0
        const c = costs.get(item.title) || { totalCost: 0, totalQty: 0 }
        c.totalCost += (Number(item.unit_cost) || 0) * qty
        c.totalQty += qty
        costs.set(item.title, c)
        if (item.product_id) {
          if (!costById.has(storeKey)) costById.set(storeKey, new Map())
          const byId = costById.get(storeKey)!
          const k = String(item.product_id)
          const ci = byId.get(k) || { totalCost: 0, totalQty: 0 }
          ci.totalCost += (Number(item.unit_cost) || 0) * qty
          ci.totalQty += qty
          byId.set(k, ci)
        }
        const s = sales.get(item.title) || { qty: 0, revenue: 0, productIds: [] }
        s.qty += qty
        s.revenue += (Number(item.sold_price) || 0) * qty * scale
        if (item.product_id && s.productIds.indexOf(String(item.product_id)) < 0) s.productIds.push(String(item.product_id))
        sales.set(item.title, s)
      }
    }
  }

  // Saved copy first (table shipgoods_orders, filled every hour): well under a second. Only when
  // it doesn't hold the whole range yet does the catalog read the ShipGoods API itself.
  const pages: ShipgoodsResponse[] = []
  const stored = await readStoredShipgoods(dateFrom, dateTo).catch(() => null)
  if (stored) {
    pages.push({ code: 0, data: { list: stored as unknown as ShipgoodsOrder[], pagination: { total_pages: 1, page: 1 } } })
  } else {
    // ShipGoods allows at most 90 days per request and slows down (504s) when hit with many pages
    // at once. Up to 85 days is one request (the usual 30-day view: ~8 pages); longer ranges
    // (Quality Checks: 91 days) are read in 30-day blocks. At most 8 pages load at the same time.
    const windows: [string, string][] = []
    const spanDays = (Date.parse(dateTo) - Date.parse(dateFrom)) / 86400000
    if (spanDays <= 85) windows.push([dateFrom, dateTo])
    else for (let start = dateFrom; start <= dateTo; ) {
      const end = new Date(Date.parse(`${start}T12:00:00Z`) + 29 * 86400000).toISOString().slice(0, 10)
      windows.push([start, end < dateTo ? end : dateTo])
      start = new Date(Date.parse(`${end}T12:00:00Z`) + 86400000).toISOString().slice(0, 10)
    }
    const POOL = 8
    let running = 0
    const queue: (() => void)[] = []
    const limited = async <T,>(fn: () => Promise<T>): Promise<T> => {
      if (running >= POOL) await new Promise<void>((r) => queue.push(r))
      running++
      try { return await fn() } finally { running--; queue.shift()?.() }
    }
    let expected = 0
    const work = Promise.all(windows.map(async (win) => {
      try {
        const first = await limited(() => fetchPage(win, 1))
        pages.push(first)
        const totalPages = Math.min(first.data.pagination?.total_pages || 1, SG_MAX_PAGES)
        expected += totalPages
        const rest = await Promise.allSettled(
          Array.from({ length: Math.max(totalPages - 1, 0) }, (_, i) => limited(() => fetchPage(win, i + 2))),
        )
        for (const r of rest) {
          if (r.status === "fulfilled") pages.push(r.value)
          else errors.push(`ShipGoods ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`)
        }
      } catch (e: unknown) {
        errors.push(`ShipGoods ${e instanceof Error ? e.message : String(e)}`)
      }
    }))
    // A cold read of several months can take longer than the 60 s function limit. Use what
    // arrived within 25 s; pages still loading keep going and land in the page cache for next time.
    const done = await Promise.race([work.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 25000))])
    if (!done) errors.push(`ShipGoods: ${pages.length} of ${expected || "?"} pages loaded in time; the rest loads in the background (sales/COGS from ShipGoods may be incomplete for a few minutes)`)
  }
  orderTotals = await orderTotalsPromise
  for (const p of pages) addPage(p)

  const cogsByStore = new Map<string, SgCogsMap>()
  costAcc.forEach((products, storeKey) => {
    const m: SgCogsMap = new Map()
    products.forEach((data, title) => {
      m.set(title, {
        avgCogs: data.totalQty > 0 ? Math.round((data.totalCost / data.totalQty) * 100) / 100 : 0,
        totalQty: data.totalQty,
      })
    })
    cogsByStore.set(storeKey, m)
  })

  const cogsByIdByStore = new Map<string, Map<string, number>>()
  costById.forEach((ids, storeKey) => {
    const m = new Map<string, number>()
    ids.forEach((d, id) => { if (d.totalQty > 0) m.set(id, Math.round((d.totalCost / d.totalQty) * 100) / 100) })
    cogsByIdByStore.set(storeKey, m)
  })

  return { cogsByStore, cogsByIdByStore, salesByStore, error: errors.length > 0 ? errors.join("; ") : null }
}

// Sales of the period from the store's saved order copy (store-sales.ts): every period shares one read. Days before that
// copy starts are read from Shopify directly. Throws when Shopify doesn't give every order.
async function fetchShopifySales(store: string, domain: string, token: string, dateFrom: string, dateTo: string, deadline: number, fresh: boolean): Promise<SalesMap> {
  if (dateFrom >= LIFE_FROM) return salesOf(await storeOrders(store, domain, token, deadline, fresh ? { freshMs: 0 } : {}), dateFrom, dateTo)
  const read = await readShopifyOrders(domain, token, deadline, { from: dateFrom, to: dateTo })
  return salesOf(mergeOrders(null, read, { from: dateFrom, synced: new Date().toISOString() }), dateFrom, dateTo)
}

interface CatalogProduct {
  product_name: string
  store: string
  cogs_usd: number | null
  retail_price: string
  cog_pct: string
  category: string
  units_sold: number
  sales_revenue: number // after discount: what customers paid for it (audit, 22 Dec 2026)
  list_revenue?: number // the same sales at the listed price, only when a discount was given: for rules about the shop's price
  cogs_source: "usadrop" | "shipgoods" | "sheet" | "quote" | "catalog" | "estimate" | "none"
  // Ad spend attributed to this product (Google Shopping, matched on Shopify
  // product id). null = no per-product spend for this store (Meta/TikTok).
  ad_spend: number | null
  ad_clicks?: number | null // Google clicks on this product (SOP rule 5: CPC = ad_spend / ad_clicks)
  roas: number | null
  // Breakeven ROAS = 1 / (1 - COGS% - transaction fee %), from this product's
  // COGS per unit (converted to store currency) and its average selling price.
  be_roas: number | null
  // Shopify product ids in the store (empty when unknown)
  product_ids: string[]
  // Net profit in store currency, profit-sheet style: revenue − COGS − ad spend
  // − media buyer fee − transaction fee. Without per-product spend (Meta stores)
  // it is the profit before ads. null when COGS is unknown or there are no sales.
  profit: number | null
  margin: number | null // profit ÷ revenue × 100
  margin_basis: "net" | "before_ads" | null
  // Refunded on this product in the period (refund log, store currency), already taken off profit.
  refunds?: number
  refunded_orders?: number
  // The same money in EUR (the fields above stay in store currency for the drafting rules). Revenue
  // and refunds use the store's ECB rate of each day in the period (weighted by that day's revenue),
  // ad spend is the EUR Windsor spend itself, COGS/unit is USD at the period's ECB rate.
  // profit: same formula as `profit` (revenue − COGS − ad spend − media buyer fee − transaction fee − refunds), in EUR.
  eur?: { revenue: number; ad_spend: number | null; refunds: number; cogs_unit: number | null; profit: number | null }
}

interface StoreContext {
  // Shopify product id -> spend, for stores with per-product (Google) spend
  productSpend: Map<string, number> | null
  // multiply a USD COGS amount by this to get store currency
  usdToStore: number
  txnRate: number
  // media buyer fee as a share of ad spend (profit sheet: 10% on Google stores)
  mbRate: number
  // launch-sheet quotes (COG $) + Shopify product id -> handle, for COGS when ShipGoods has none
  quotes: Quote[]
  handleById: Map<string, string>
  // ShipGoods catalog: Shopify product id -> supplier unit price (USD), before any order is charged
  catalogById: Map<string, number>
  // USAdrop quote sheet: store|handle|variant -> USD. Owner (10 Dec 2026): moving to USAdrop, these are the prices
  // from now on, so a USAdrop quote wins over ShipGoods and every other source
  usadropQuotes: Map<string, number>
  // USAdrop prices entered in the dashboard: store|product_id -> USD (these win over the quote sheet)
  usadropPrices: Map<string, number>
  // Store switched to USAdrop (Store Settings). Owner, 12 Dec 2026: "only use USAdrop quotes": no ShipGoods,
  // sheet or launch-quote COGS for its products; a product without a USAdrop price has no COGS (never an estimate)
  usadropOnly: boolean
}

function beRoas(cogsUsdPerUnit: number | null, units: number, revenue: number, ctx: StoreContext): number | null {
  if (cogsUsdPerUnit == null || units <= 0 || revenue <= 0) return null
  const cogsPct = (cogsUsdPerUnit * ctx.usdToStore * units) / revenue
  const be = breakEvenRoas(cogsPct, ctx.txnRate, ctx.mbRate)
  return Number.isFinite(be) ? be : null
}

function netMargin(cogsUsdPerUnit: number | null, units: number, revenue: number, adSpend: number | null, ctx: StoreContext) {
  if (cogsUsdPerUnit == null || units <= 0 || revenue <= 0) return { profit: null, margin: null, margin_basis: null }
  const cogs = cogsUsdPerUnit * ctx.usdToStore * units
  const ads = adSpend ?? 0
  const profit = revenue - cogs - ads - ads * ctx.mbRate - revenue * ctx.txnRate
  return {
    profit: Math.round(profit * 100) / 100,
    margin: Math.round((profit / revenue) * 1000) / 10,
    margin_basis: (adSpend == null ? "before_ads" : "net") as "net" | "before_ads",
  }
}

function findShipgoodsCogs(
  productName: string,
  sgCogs: Map<string, { avgCogs: number; totalQty: number }>
): { avgCogs: number; totalQty: number } | undefined {
  const direct = sgCogs.get(productName)
  if (direct) return direct

  const normalizedName = productName.toLowerCase().trim()
  const entries = Array.from(sgCogs.entries())
  for (let i = 0; i < entries.length; i++) {
    const [title, data] = entries[i]
    if (title.toLowerCase().trim() === normalizedName) return data
    if (
      title.toLowerCase().includes(normalizedName.slice(0, 25)) ||
      normalizedName.includes(title.toLowerCase().slice(0, 25))
    ) {
      return data
    }
  }
  return undefined
}

interface StoreBuildResult {
  products: CatalogProduct[]
  salesSource: "shopify" | "shipgoods" | "none"
  salesComplete: boolean // false = Shopify didn't give every order of the period: no draft or price advice on these numbers
  errors: string[]
}

async function buildStoreProducts(store: string, sg: ShipgoodsData, ctx: StoreContext, dateFrom: string, dateTo: string, deadline: number, fresh: boolean): Promise<StoreBuildResult> {
  const errors: string[] = []
  const cogsProducts = await fetchCogsProducts(store)
  const sgKey = shipgoodsStoreKey(store)
  const sgCogs: SgCogsMap = (sgKey && sg.cogsByStore.get(sgKey)) || new Map()

  // Sales: Shopify orders API first (direct token or client credentials, same
  // as sessions). If that is unavailable or fails, fall back to ShipGoods
  // order items (units + sold price per product, fulfilled orders only).
  let sales: SalesMap = new Map()
  let salesSource: StoreBuildResult["salesSource"] = "none"
  const shopifyConfig = SHOPIFY_STORES[store]
  let salesComplete = !shopifyConfig
  if (shopifyConfig) {
    try {
      const token = await getShopifyToken(shopifyConfig.domain, shopifyConfig.envKey)
      if (token) {
        sales = await fetchShopifySales(store, shopifyConfig.domain, token, dateFrom, dateTo, deadline, fresh)
        salesComplete = true
        salesSource = "shopify"
      } else {
        errors.push(`${store}: no Shopify token (${shopifyConfig.envKey} or client credentials)`)
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      // 403 = the store's app token has no read_orders scope (it was made for
      // sessions / read_reports). Not an outage: ShipGoods sales below cover it,
      // scaled to the real paid order totals, so don't show it as an error.
      if (!/HTTP 403/.test(msg)) errors.push(`${store}: ${msg}`)
    }
  }
  if (sales.size === 0) {
    const sgSales = sgKey ? sg.salesByStore.get(sgKey) : undefined
    if (sgSales && sgSales.size > 0) {
      sales = sgSales
      salesSource = "shipgoods"
    }
  }

  const catalog: CatalogProduct[] = []
  const matchedTitles = new Set<string>()
  const usedSheetNames = new Set<string>()

  // First pass: products from Shopify sales — try ShipGoods COGS first, then sheet
  const salesEntries = Array.from(sales.entries())
  for (let i = 0; i < salesEntries.length; i++) {
    const [title, s] = salesEntries[i]
    matchedTitles.add(title)

    const sgMatch = findShipgoodsCogs(title, sgCogs)
    let cogsUsd: number | null = null
    let cogsSource: CatalogProduct["cogs_source"] = "none"
    let retailPrice = ""
    let cogPct = ""
    let category = ""

    if (sgMatch) {
      cogsUsd = sgMatch.avgCogs
      cogsSource = "shipgoods"
    }

    // Try sheet fallback
    const normalizedTitle = title.toLowerCase().trim()
    for (const cp of cogsProducts) {
      const normalizedCp = cp.product_name.toLowerCase().trim()
      if (
        normalizedCp === normalizedTitle ||
        normalizedCp.includes(normalizedTitle.slice(0, 30)) ||
        normalizedTitle.includes(normalizedCp.slice(0, 30))
      ) {
        usedSheetNames.add(cp.product_name)
        if (!sgMatch) {
          cogsUsd = cp.cogs_usd
          cogsSource = "sheet"
        }
        retailPrice = cp.retail_price
        cogPct = cp.cog_pct
        category = cp.category
        break
      }
    }

    // Still no COGS: ShipGoods by Shopify product id (title renamed), then our launch-sheet quote.
    if (cogsUsd == null) {
      const byId = (sgKey && sg.cogsByIdByStore.get(sgKey)) || null
      const hit = byId ? s.productIds.map((id) => byId.get(id)).find((v) => v != null) : undefined
      if (hit != null) {
        cogsUsd = hit
        cogsSource = "shipgoods"
      }
    }
    if (cogsUsd == null) {
      const c = s.productIds.map((id) => ctx.catalogById.get(id)).find((v) => v != null)
      if (c != null) {
        cogsUsd = c
        cogsSource = "catalog"
      }
    }
    if (cogsUsd == null && ctx.quotes.length) {
      const handles = s.productIds.map((id) => ctx.handleById.get(id)).filter(Boolean) as string[]
      const q = ctx.quotes.find((x) => x.handle && handles.includes(x.handle)) || findQuote(ctx.quotes, title)
      if (q) {
        cogsUsd = q.cog_usd
        cogsSource = "quote"
      }
    }

    const own = usadropPriceOf(ctx.usadropPrices, store, s.productIds)
    if (own != null) {
      cogsUsd = own
      cogsSource = "usadrop"
    } else if (ctx.usadropQuotes.size) {
      const usd = s.productIds.map((id) => ctx.handleById.get(id)).filter(Boolean).map((h) => usadropQuoteForHandle(ctx.usadropQuotes, store, h as string)).find((v) => v != null)
      if (usd != null) {
        cogsUsd = usd
        cogsSource = "usadrop"
      }
    }

    if (ctx.usadropOnly && cogsSource !== "usadrop") { cogsUsd = null; cogsSource = "none" }

    let adSpend: number | null = null
    if (ctx.productSpend) {
      adSpend = 0
      for (const id of s.productIds) adSpend += ctx.productSpend.get(id) || 0
      for (const id of s.productIds) ctx.productSpend.delete(id) // count each product's spend once
    }
    catalog.push({
      product_name: title,
      store,
      cogs_usd: cogsUsd,
      retail_price: retailPrice,
      cog_pct: cogPct,
      category,
      units_sold: s.qty,
      sales_revenue: s.revenue,
      ...(s.discount ? { list_revenue: s.revenue + s.discount } : {}),
      cogs_source: cogsSource,
      ad_spend: adSpend,
      roas: adSpend != null && adSpend > 0 ? s.revenue / adSpend : null,
      be_roas: beRoas(cogsUsd, s.qty, s.revenue, ctx),
      product_ids: s.productIds,
      ...netMargin(cogsUsd, s.qty, s.revenue, adSpend, ctx),
    })
  }

  // Still no COGS anywhere (not charged, not quoted): estimate it from this store's own
  // COGS % on the products we do know, so BE ROAS and margin show. Marked "estimate";
  // replaced automatically once ShipGoods charges it or the supplier quotes it.
  // No known products in the store → 30% (middle of the 28–32% target).
  {
    let knownRev = 0
    let knownCogs = 0
    for (const p of catalog) {
      if (p.cogs_usd != null && p.cogs_source !== "estimate" && p.units_sold > 0 && p.sales_revenue > 0) {
        knownRev += p.sales_revenue
        knownCogs += p.cogs_usd * ctx.usdToStore * p.units_sold
      }
    }
    const ratio = knownRev > 0 ? Math.min(0.6, Math.max(0.1, knownCogs / knownRev)) : 0.3
    for (const p of catalog) {
      break // owner, 12 Dec 2026: never estimate a product's COGS (no real cost = no COGS, no BE ROAS)
      if (p.cogs_usd != null || p.units_sold <= 0 || p.sales_revenue <= 0) continue
      const est = Math.round(((p.sales_revenue / p.units_sold) * ratio / ctx.usdToStore) * 100) / 100
      p.cogs_usd = est
      p.cogs_source = "estimate"
      p.be_roas = beRoas(est, p.units_sold, p.sales_revenue, ctx)
      Object.assign(p, netMargin(est, p.units_sold, p.sales_revenue, p.ad_spend, ctx))
    }
  }

  // Second pass: sheet products that weren't matched to any Shopify sale
  for (const cp of cogsProducts) {
    if (usedSheetNames.has(cp.product_name)) continue

    const normalizedName = cp.product_name.toLowerCase().trim()
    let alreadyMatched = false
    for (let i = 0; i < salesEntries.length; i++) {
      const [title] = salesEntries[i]
      if (
        title.toLowerCase().trim() === normalizedName ||
        title.toLowerCase().includes(normalizedName.slice(0, 30)) ||
        normalizedName.includes(title.toLowerCase().slice(0, 30))
      ) {
        alreadyMatched = true
        break
      }
    }
    if (alreadyMatched) continue

    const sgMatch = findShipgoodsCogs(cp.product_name, sgCogs)

    catalog.push({
      product_name: cp.product_name,
      store,
      // USAdrop-only store (owner, 12 Dec 2026): no ShipGoods/sheet cost for it
      cogs_usd: ctx.usadropOnly ? null : sgMatch ? sgMatch.avgCogs : cp.cogs_usd,
      retail_price: cp.retail_price,
      cog_pct: cp.cog_pct,
      category: cp.category,
      units_sold: 0,
      sales_revenue: 0,
      cogs_source: ctx.usadropOnly ? "none" : sgMatch ? "shipgoods" : "sheet",
      ad_spend: null,
      roas: null,
      be_roas: null,
      product_ids: [],
      profit: null,
      margin: null,
      margin_basis: null,
    })
  }

  // Third pass: ShipGoods products not in sales or sheet (for stores like LUMEGLASSES with no sheet)
  if (!STORE_SHEET_TAB[store] && !ctx.usadropOnly) {
    const sgEntries = Array.from(sgCogs.entries())
    for (let i = 0; i < sgEntries.length; i++) {
      const [title, cogs] = sgEntries[i]
      if (matchedTitles.has(title)) continue
      // Check fuzzy match
      const normalizedTitle = title.toLowerCase().trim()
      let found = false
      for (let j = 0; j < salesEntries.length; j++) {
        const [sTitle] = salesEntries[j]
        if (
          sTitle.toLowerCase().trim() === normalizedTitle ||
          sTitle.toLowerCase().includes(normalizedTitle.slice(0, 25))
        ) {
          found = true
          break
        }
      }
      if (found) continue

      catalog.push({
        product_name: title,
        store,
        cogs_usd: cogs.avgCogs,
        retail_price: "",
        cog_pct: "",
        category: store === "LUMEGLASSES" ? "Eyewear" : "",
        units_sold: 0,
        sales_revenue: 0,
        cogs_source: "shipgoods",
        ad_spend: null,
        roas: null,
        be_roas: null,
        product_ids: [],
        profit: null,
        margin: null,
        margin_basis: null,
      })
    }
  }

  return { products: catalog, salesSource, salesComplete, errors }
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

type DbRow = { date?: string; store: string; revenue?: number | string; spend?: number | string }

// Supabase returns at most 1000 rows per request, so page through long ranges.
async function selectAllInRange(
  db: ReturnType<typeof getServiceClient>,
  table: string,
  columns: string,
  dateFrom: string,
  dateTo: string,
): Promise<{ data: DbRow[]; error: { message: string } | null }> {
  const out: DbRow[] = []
  const PAGE = 1000
  for (let offset = 0; offset < 50000; offset += PAGE) {
    const { data, error } = await db.from(table).select(columns).gte("date", dateFrom).lte("date", dateTo).order("date").range(offset, offset + PAGE - 1)
    if (error) return { data: out, error: { message: error.message } }
    const rows = (data || []) as unknown as DbRow[]
    out.push(...rows)
    if (rows.length < PAGE) break
  }
  return { data: out, error: null }
}

interface StoreSummary {
  store: string
  revenue: number // Shopify revenue (daily_revenue, same source as Main Hub), store currency
  ad_spend: number // all channels (daily_spend), same as Main Hub
  roas: number | null
  be_roas: number | null // from product COGS% in this period + transaction fees
  product_level_spend: boolean // true when per-product spend exists (Google)
  spend_threshold: number // drafting SOP threshold: €30 in store currency
  currency: string
  revenue_eur: number // revenue in EUR at each day's ECB rate
  ad_spend_eur: number // daily_spend is EUR already
}

async function buildResponse(req: Request) {
  const deadline = Date.now() + 42_000 // last moment to ask Shopify again (the whole answer must fit in 60 s)
  const { searchParams } = new URL(req.url)
  const store = searchParams.get("store")

  if (!store) {
    return NextResponse.json({ error: "store param required" }, { status: 400 })
  }

  const today = new Date().toISOString().slice(0, 10)
  const defFrom = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10)
  const qFrom = searchParams.get("from") || ""
  const qTo = searchParams.get("to") || ""
  const dateFrom = ISO_DATE.test(qFrom) ? qFrom : defFrom
  const dateTo = ISO_DATE.test(qTo) ? qTo : today

  const errors: string[] = []
  // Stopped stores (Blinky) are left out of the "all" catalog
  const storeNames = store === "all" ? Object.keys(SHOPIFY_STORES).filter((s) => !STOPPED_STORES[s]) : [store]

  // ShipGoods (COGS + sales fallback), Google per-product spend, FX and the
  // store totals from Supabase all load in parallel.
  const db = getServiceClient()
  const [sg, googleSpend, fx, revRes, spendRes] = await Promise.all([
    fetchShipgoodsData(dateFrom, dateTo),
    fetchGoogleProductSpend(dateFrom, dateTo).catch((e: unknown) => {
      errors.push(`${CATALOG_PARTS.spend}: ${e instanceof Error ? e.message : String(e)}`)
      return null as GoogleProductSpend[] | null // unknown, never €0 per product (audit, 22 Dec 2026)
    }),
    fetchLatestEurRates(),
    selectAllInRange(db, "daily_revenue", "date,store,revenue", dateFrom, dateTo),
    selectAllInRange(db, "daily_spend", "date,store,channel,spend", dateFrom, dateTo),
  ])
  if (sg.error) errors.push(sg.error)
  if (revRes.error) errors.push(`Store revenue: ${revRes.error.message}`)
  if (spendRes.error) errors.push(`Store ad spend: ${spendRes.error.message}`)

  // Launch-sheet quotes + own product handles (COGS fallback when ShipGoods has none yet).
  const [quoteLists, ownRows, sgCatalog, usadropQuotes, usadropOwn] = await Promise.all([
    Promise.all(storeNames.map((st) => (STORE_SHEET_TAB[st] ? fetchQuotes(st).catch(() => [] as Quote[]) : Promise.resolve([] as Quote[])))),
    // Every page: a plain select stopped at 1,000 rows, so newer products missed their USAdrop price (audit, 22 Dec 2026)
    selectAll<{ store: string; shopify_product_id: string; handle: string }>(db, "own_products", "store,shopify_product_id,handle", undefined, "id").catch((e) => {
      errors.push(`${CATALOG_PARTS.own}: ${e instanceof Error ? e.message : String(e)}`)
      return []
    }),
    fetchProducts().catch(() => [] as SGProduct[]),
    fetchUsadropQuotes().catch((e) => { errors.push(`${CATALOG_PARTS.usadrop}: ${e instanceof Error ? e.message : String(e)}`); return new Map<string, number>() }),
    loadUsadropPrices(true), // never throws: a failed read is in its `error`
  ])
  // Not read = named in `errors` and not saved: without it no store was on USAdrop, or no fee (audit, 22 Dec 2026)
  if (usadropOwn.error) errors.push(`${CATALOG_PARTS.usadrop}: ${usadropOwn.error}`)
  const usadropSwitch = await loadUsadropSwitch().catch((e) => { errors.push(`${CATALOG_PARTS.usadrop}: ${e instanceof Error ? e.message : String(e)}`); return {} as UsadropSwitch })
  const catalogAcc = new Map<string, { sum: number; n: number }>()
  for (const p of sgCatalog) {
    const price = Number(p.unit_price)
    if (!p.product_id || !(price > 0)) continue
    const a = catalogAcc.get(String(p.product_id)) || { sum: 0, n: 0 }
    a.sum += price
    a.n += 1
    catalogAcc.set(String(p.product_id), a)
  }
  const catalogById = new Map(Array.from(catalogAcc.entries()).map(([id, a]) => [id, Math.round((a.sum / a.n) * 100) / 100]))
  const quotesByStore = new Map(storeNames.map((st, i) => [st, quoteLists[i]]))
  const handlesByStore = new Map<string, Map<string, string>>()
  for (const r of ownRows) {
    if (!handlesByStore.has(r.store)) handlesByStore.set(r.store, new Map())
    handlesByStore.get(r.store)!.set(String(r.shopify_product_id), String(r.handle).toLowerCase())
  }

  const perEur = (cur: Currency) => (cur === "EUR" ? 1 : fx[cur])
  // EUR conversion per store, at the ECB rate of each day (like the rest of the dashboard). Product
  // sales are summed over the period, so they use the store's revenue-weighted rate of these days.
  const dayRates = await fetchEurRates(dateFrom, dateTo)
  const eurFx = new Map<string, { revenueEur: number; toEur: number; usdToEur: number }>()
  for (const st of storeNames) {
    const cur = STORE_CURRENCY[st] || "EUR"
    let revCur = 0, revEur = 0, usdW = 0
    for (const x of revRes.data || []) {
      if (x.store !== st) continue
      const v = Number(x.revenue) || 0
      const d = String(x.date)
      const e = toEur(v, cur, d, dayRates)
      revCur += v
      revEur += e
      usdW += e * toEur(1, "USD", d, dayRates)
    }
    eurFx.set(st, {
      revenueEur: revEur,
      toEur: revCur > 0 ? revEur / revCur : toEur(1, cur, dateTo, dayRates),
      usdToEur: revEur > 0 ? usdW / revEur : toEur(1, "USD", dateTo, dayRates),
    })
  }
  const feeSettings = await loadFeeSettings().catch((e) => { errors.push(`${CATALOG_PARTS.fees}: ${e instanceof Error ? e.message : String(e)}`); return {} as FeeSettings })
  const ctxFor = (s: string): StoreContext => {
    const cur = STORE_CURRENCY[s] || "EUR"
    const isGoogle = Object.values(WINDSOR_ACCOUNT_MAP).some((m) => m.store === s && m.channel === "Google")
    let productSpend: Map<string, number> | null = null
    if (isGoogle && googleSpend) {
      productSpend = new Map()
      for (const g of googleSpend) if (g.store === s) productSpend.set(g.productId, g.spend * perEur(cur)) // Windsor spend is EUR → store currency
    }
    return {
      productSpend,
      usdToStore: perEur(cur) / perEur("USD"),
      txnRate: TRANSACTION_FEE_RATE[s] ?? 0.035,
      mbRate: mediaBuyerRateNow(feeSettings, s),
      quotes: quotesByStore.get(s) || [],
      handleById: handlesByStore.get(s) || new Map(),
      catalogById,
      usadropQuotes,
      usadropPrices: usadropOwn.map,
      usadropOnly: hasSwitched(usadropSwitch, s),
    }
  }

  let allProducts: CatalogProduct[] = []
  const salesSources: Record<string, StoreBuildResult["salesSource"]> = {}
  const stores: StoreSummary[] = []

  const incompleteSales: string[] = [] // stores whose Shopify sales of this period aren't complete

  const contexts = storeNames.map(ctxFor)
  const results = await Promise.allSettled(storeNames.map((s, i) => buildStoreProducts(s, sg, contexts[i], dateFrom, dateTo, deadline, !!searchParams.get("fresh"))))
  results.forEach((r, i) => {
    const s = storeNames[i]
    const ctx = contexts[i]
    if (r.status !== "fulfilled") {
      errors.push(`${s}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`)
      incompleteSales.push(s)
      return
    }
    if (!r.value.salesComplete) incompleteSales.push(s)
    const products = r.value.products
    errors.push(...r.value.errors)
    salesSources[s] = r.value.salesSource

    // Google spend on products that had no sales in this period (ROAS 0)
    if (ctx.productSpend) {
      ctx.productSpend.forEach((spend, productId) => {
        if (spend <= 0) return
        const g = googleSpend?.find((x) => x.store === s && x.productId === productId)
        products.push({
          product_name: g?.title || `Product ${productId}`,
          store: s,
          cogs_usd: null,
          retail_price: "",
          cog_pct: "",
          category: "",
          units_sold: 0,
          sales_revenue: 0,
          cogs_source: "none",
          ad_spend: spend,
          roas: 0,
          be_roas: null,
          product_ids: [productId],
          profit: -Math.round(spend * (1 + ctx.mbRate) * 100) / 100,
          margin: null,
          margin_basis: null,
        })
      })
    }
    allProducts = allProducts.concat(products)

    // Store totals: revenue + spend exactly as the Main Hub (Supabase), BE ROAS
    // from the COGS% of this store's products with known COGS.
    const revenue = (revRes.data || []).filter((x) => x.store === s).reduce((a, x) => a + (Number(x.revenue) || 0), 0)
    // daily_spend is EUR (AD_SPEND_CURRENCY); convert to store currency so ROAS compares like with like
    const adSpend = (spendRes.data || []).filter((x) => x.store === s).reduce((a, x) => a + (Number(x.spend) || 0), 0) * perEur(STORE_CURRENCY[s] || "EUR")
    let cogsRev = 0
    let cogsAmt = 0
    for (const p of products) {
      if (p.cogs_usd != null && p.units_sold > 0) {
        cogsRev += p.sales_revenue
        cogsAmt += p.cogs_usd * ctx.usdToStore * p.units_sold
      }
    }
    const storeBe = cogsRev > 0 ? breakEvenRoas(cogsAmt / cogsRev, ctx.txnRate, ctx.mbRate) : null
    stores.push({
      store: s,
      revenue: Math.round(revenue * 100) / 100,
      ad_spend: Math.round(adSpend * 100) / 100,
      roas: adSpend > 0 ? revenue / adSpend : null,
      be_roas: storeBe != null && Number.isFinite(storeBe) ? storeBe : null,
      product_level_spend: ctx.productSpend != null,
      spend_threshold: Math.round(30 * perEur(STORE_CURRENCY[s] || "EUR") * 100) / 100,
      currency: STORE_CURRENCY[s] || "EUR",
      revenue_eur: Math.round((eurFx.get(s)?.revenueEur || 0) * 100) / 100,
      ad_spend_eur: Math.round((adSpend / perEur(STORE_CURRENCY[s] || "EUR")) * 100) / 100,
    })
  })

  // Refunds per product (refund log, refund date in the period) come off product profit. A refund
  // is split over its refunded items by price; rejected refunds don't count.
  try {
    type RItem = { title: string; qty: number; price: number; product_id: string | null }
    // Every page, and an error instead of "no refunds" when it can't be read (audit, 22 Dec 2026)
    const refundRows = await selectAll<{ store: string; shopify_order_id: string | null; amount: number; items: RItem[] | null }>(
      db, "cs_refunds", "store,shopify_order_id,amount,approval_status,items",
      (q) => q.gte("refund_date", dateFrom).lte("refund_date", dateTo).neq("approval_status", "rejected"), "id")
    for (const r of refundRows) {
      const items = (r.items || []).filter((i) => i && i.title)
      if (!items.length) continue
      const w = items.map((i) => (Number(i.price) || 0) * (Number(i.qty) || 1))
      const wSum = w.reduce((a, b) => a + b, 0)
      const counted = new Set<CatalogProduct>()
      items.forEach((i, k) => {
        const t = i.title.trim().toLowerCase()
        const p = allProducts.find((x) => x.store === r.store && ((i.product_id && x.product_ids.includes(String(i.product_id))) || x.product_name.trim().toLowerCase() === t))
        if (!p) return
        const share = (wSum > 0 ? w[k] / wSum : 1 / items.length) * (Number(r.amount) || 0)
        p.refunds = Math.round(((p.refunds || 0) + share) * 100) / 100
        if (!counted.has(p)) {
          p.refunded_orders = (p.refunded_orders || 0) + 1
          counted.add(p)
        }
      })
    }
    for (const p of allProducts) {
      if (!p.refunds) continue
      if (p.profit != null) {
        p.profit = Math.round((p.profit - p.refunds) * 100) / 100
        p.margin = p.sales_revenue > 0 ? Math.round((p.profit / p.sales_revenue) * 1000) / 10 : p.margin
      }
    }
  } catch (e: unknown) {
    errors.push(`${CATALOG_PARTS.refunds}: ${e instanceof Error ? e.message : String(e)}`)
  }

  // Google clicks per product (Drafting SOP rule 5 needs the CPC)
  const clicksBy = new Map((googleSpend || []).map((g) => [`${g.store}|${g.productId}`, g.clicks || 0]))
  for (const p of allProducts) {
    if (p.ad_spend == null) continue
    p.ad_clicks = p.product_ids.reduce((n, id) => n + (clicksBy.get(`${p.store}|${id}`) || 0), 0)
  }

  // EUR copy of each product's money (see CatalogProduct.eur)
  const r2 = (n: number) => Math.round(n * 100) / 100
  for (const p of allProducts) {
    const f = eurFx.get(p.store) || { revenueEur: 0, toEur: 1, usdToEur: 1 / perEur("USD") }
    p.eur = {
      revenue: r2(p.sales_revenue * f.toEur),
      ad_spend: p.ad_spend != null ? r2(p.ad_spend / perEur(STORE_CURRENCY[p.store] || "EUR")) : null, // back to the EUR Windsor spend
      refunds: r2((p.refunds || 0) * f.toEur),
      cogs_unit: p.cogs_usd != null ? r2(p.cogs_usd * f.usdToEur) : null,
      profit: null,
    }
    if (p.profit != null) {
      const ctx = contexts[storeNames.indexOf(p.store)]
      const e = p.eur
      const ads = e.ad_spend ?? 0
      e.profit = r2(e.revenue - (e.cogs_unit ?? 0) * p.units_sold - ads * (1 + (ctx?.mbRate ?? 0)) - e.revenue * (ctx?.txnRate ?? 0) - e.refunds)
    }
  }

  allProducts.sort((a, b) => b.units_sold - a.units_sold)

  const totalSold = allProducts.reduce((s, p) => s + p.units_sold, 0)
  const totalRevenue = allProducts.reduce((s, p) => s + p.sales_revenue, 0)
  const withSales = allProducts.filter((p) => p.units_sold > 0)
  const withCogs = allProducts.filter((p) => p.cogs_usd !== null)
  const sgCount = allProducts.filter((p) => p.cogs_source === "shipgoods").length
  const sheetCount = allProducts.filter((p) => p.cogs_source === "sheet").length
  const mostSold = withSales.length > 0 ? withSales[0] : null

  // Cache at Vercel's edge per URL (store + date range): served instantly for 6h,
  // then served stale while it refreshes in the background. Not cached when a
  // data source failed (missing Shopify tokens are a known state, not a failure).
  const hardErrors = errors.filter((e) => !e.includes("no Shopify token"))
  // "private": a shared (CDN) copy would hand the Owner's full numbers to the customer service login
  const cacheHeader = hardErrors.length === 0
    ? "private, max-age=21600, stale-while-revalidate=86400"
    : "no-store"

  return NextResponse.json({
    products: allProducts,
    stores,
    total_products: allProducts.length,
    products_with_sales: withSales.length,
    products_with_cogs: withCogs.length,
    cogs_from_shipgoods: sgCount,
    cogs_from_sheet: sheetCount,
    total_units_sold: totalSold,
    total_revenue: totalRevenue, // mixed store currencies
    total_revenue_eur: r2(allProducts.reduce((a, p) => a + (p.eur?.revenue || 0), 0)),
    most_sold: mostSold
      ? { name: mostSold.product_name, store: mostSold.store, units: mostSold.units_sold }
      : null,
    period: { from: dateFrom, to: dateTo },
    sales_sources: salesSources,
    incomplete_sales: incompleteSales,
    errors,
    generated_at: new Date().toISOString(),
  }, { headers: { "Cache-Control": cacheHeader } })
}

// Building the catalog takes ~5 s (ShipGoods, Windsor, sheets, Shopify) and six pages use it
// (Quality Checks, Product Alerts/Rules/Performance, Season Board, Price Suggestions), so each
// store + date range is saved for 15 minutes and shared. Failed requests are never saved. ?fresh=1 skips it.
class NotCached { status: number; body: unknown; constructor(status: number, body: unknown) { this.status = status; this.body = body } } // written out: the tests run this file as it is
const cachedCatalog = unstable_cache(
  async (store: string, from: string, to: string) => {
    const qs = new URLSearchParams({ store, ...(from ? { from } : {}), ...(to ? { to } : {}) })
    const res = await buildResponse(new Request(`http://catalog.local/api/product-catalog?${qs}`))
    const body = await res.json()
    // Failed requests are not saved. A partial result (e.g. ShipGoods slow) is: it lists its
    // errors, and the cache refreshes it in the background after 15 minutes.
    if (res.status !== 200) throw new NotCached(res.status, body)
    // Sales, Google's spend per product, refunds or our own products not read: never saved, the last complete copy stays
    if (catalogNotComplete(body)) throw new NotCached(200, body)
    return body
  },
  ["product-catalog-v6"], // v6: sales after discount, one row per renamed product (audit, 22 Dec 2026)
  { revalidate: 900, tags: ["product-catalog"] },
)

// The customer service login (Quality Checks) only needs names, stores and units sold: no revenue,
// COGS, ad spend, ROAS or profit
const CS_PRODUCT_FIELDS = ["product_name", "store", "category", "retail_price", "units_sold", "product_ids", "refunded_orders"] as const
function forCs(body: unknown): unknown {
  if (!body || typeof body !== "object") return body
  const b = body as Record<string, unknown>
  const products = Array.isArray(b.products)
    ? b.products.map((p: Record<string, unknown>) => Object.fromEntries(CS_PRODUCT_FIELDS.filter((k) => k in p).map((k) => [k, p[k]])))
    : []
  const stores = Array.isArray(b.stores)
    ? b.stores.map((s: Record<string, unknown>) => ({ store: s.store, currency: s.currency }))
    : []
  return {
    products,
    stores,
    total_products: b.total_products,
    total_units_sold: b.total_units_sold,
    most_sold: b.most_sold,
    period: b.period,
    errors: b.errors,
    generated_at: b.generated_at,
  }
}

async function catalogResponse(req: Request): Promise<NextResponse> {
  const sp = new URL(req.url).searchParams
  const store = sp.get("store")
  if (!store || sp.get("fresh")) return buildResponse(req)
  // One saved copy per real window: no dates = the last 30 days, the same copy as those 30 days written out
  // (owner, 17 Dec 2026: pages asking the same window in two ways each waited ~30 s for their own build)
  const qFrom = sp.get("from") || "", qTo = sp.get("to") || ""
  const from = ISO_DATE.test(qFrom) ? qFrom : new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10)
  const to = ISO_DATE.test(qTo) ? qTo : new Date().toISOString().slice(0, 10)
  try {
    return NextResponse.json(await cachedCatalog(store, from, to))
  } catch (e) {
    if (e instanceof NotCached) return NextResponse.json(e.body, { status: e.status })
    throw e
  }
}

export async function GET(req: Request) {
  const res = await catalogResponse(req)
  if ((await getRole()) !== "cs") return res
  const body = await res.json().catch(() => null)
  return NextResponse.json(forCs(body), { status: res.status, headers: { "Cache-Control": "no-store" } })
}
