// USAdrop supplier costs (COGS) for the Google stores, from each store's switch order (Store Settings,
// src/lib/usadrop-switch.ts): that order and every later one.
// USAdrop has no API, so costs follow the quote-first rule: quote (product + shipping, USD) × quantity
// for every item that has a quote in the USAdrop quote sheet. An item without a quote uses the store's
// average cost per order (AVG_COGS_PER_ORDER) and is listed as "missing quote" so someone adds it.
// Orders come straight from each store's Shopify (line items), counted on the store's local day.
import { loadUsadropPrices } from "@/lib/usadrop-prices"
import { SHOPIFY_STORES, STORE_TIMEZONE, AVG_COGS_PER_ORDER, AVG_COGS_IS_ESTIMATE, USADROP_QUOTE_SHEET_ID, USADROP_QUOTE_SHEET_GID } from "@/lib/constants"
import { loadUsadropSwitch, isUsadropOrder, orderKey } from "@/lib/usadrop-switch"
import { gql } from "@/lib/shopify-direct"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { parseCsvRow, parseNumber } from "@/lib/launch-sheet-cogs"
import { fetchOrders } from "@/lib/shipgoods"
import { quotedLineCosts } from "@/lib/quoted-cogs"
import { SHIPGOODS_SHOP_MAP } from "@/lib/constants"

// Orders ShipGoods billed (store|order number), also after a store's switch: those were shipped by
// ShipGoods after all, so their real bill counts and they get no USAdrop estimate (never both).
export async function shipgoodsBilledOrders(from: string, to: string): Promise<Set<string>> {
  const since = new Date(Date.parse(from + "T00:00:00Z") - 31 * 86400000).toISOString()
  const end = new Date(Date.parse(to + "T00:00:00Z") + 7 * 86400000).toISOString().slice(0, 10)
  const [orders, lines] = await Promise.all([fetchOrders(since), quotedLineCosts(since.slice(0, 10), end)])
  const billed = new Set(lines.filter((l) => l.billed > 0).map((l) => l.order_id))
  const out = new Set<string>()
  for (const o of orders) {
    const store = SHIPGOODS_SHOP_MAP[o.shop_admin_id]
    if (store && billed.has(o.order_id)) out.add(`${store}|${orderKey(o.external_order_no)}`)
  }
  return out
}

export type UsadropMissing = { store: string; handle: string; title: string; variant: string; qty: number }
export type UsadropLine = {
  product_id: string | null // Shopify product id
  handle: string
  title: string
  variant: string
  qty: number
  cost_usd: number // quote × qty, or store average × qty
  quoted: boolean // false: costed at the store average (an estimate)
}
export type UsadropOrderCost = {
  store: string
  date: string // store's local day the order was placed
  order: string // Shopify order name, e.g. #1234
  shopify_id: string | null // Shopify order id (refund log: shopify_order_id)
  cogs_usd: number
  quoted: number // items with a quote
  unquoted: number // items costed at the store average
  items: UsadropLine[]
}

const r2 = (n: number) => Math.round(n * 100) / 100
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ")
const handleOf = (link: string) => {
  const m = link.match(/\/products\/([^/?#\s]+)/i)
  return norm(m ? decodeURIComponent(m[1]) : link)
}

export const usadropSheetUrl = () =>
  USADROP_QUOTE_SHEET_ID ? `https://docs.google.com/spreadsheets/d/${USADROP_QUOTE_SHEET_ID}/edit#gid=${USADROP_QUOTE_SHEET_GID}` : null

// ---- Quote sheet (cached 10 minutes) ----
let quoteCache: { at: number; map: Map<string, number> } | null = null
export async function fetchUsadropQuotes(): Promise<Map<string, number>> {
  if (quoteCache && Date.now() - quoteCache.at < 10 * 60 * 1000) return quoteCache.map
  const map = new Map<string, number>()
  if (USADROP_QUOTE_SHEET_ID) {
    const url = `https://docs.google.com/spreadsheets/d/${USADROP_QUOTE_SHEET_ID}/gviz/tq?tqx=out:csv&gid=${USADROP_QUOTE_SHEET_GID}`
    const res = await fetch(url, { cache: "no-store" })
    if (!res.ok) throw new Error(`USAdrop quote sheet: HTTP ${res.status} (is it shared as "anyone with the link"?)`)
    const rows = (await res.text()).split("\n").filter((r) => r.trim())
    for (const row of rows.slice(1)) {
      const [store, link, variant, quote] = parseCsvRow(row).map((c) => c.trim())
      const price = parseNumber(quote || "")
      if (!store || !link || !(price > 0)) continue
      map.set(`${norm(store)}|${handleOf(link)}|${norm(variant || "")}`, price)
    }
  }
  quoteCache = { at: Date.now(), map }
  return map
}

const quoteFor = (quotes: Map<string, number>, store: string, handle: string, variant: string) =>
  quotes.get(`${norm(store)}|${handle}|${norm(variant)}`) ?? quotes.get(`${norm(store)}|${handle}|`) ?? null

// USAdrop price of one product (all its variants averaged), or null when USAdrop hasn't quoted it.
// Owner (10 Dec 2026): the Google stores move to USAdrop, so these are our COGS from now on.
export function usadropQuoteForHandle(quotes: Map<string, number>, store: string, handle: string): number | null {
  const pre = `${norm(store)}|${handle.toLowerCase()}|`
  let sum = 0, n = 0
  quotes.forEach((v, k) => { if (k.startsWith(pre)) { sum += v; n++ } })
  return n ? r2(sum / n) : null
}

// Cost per item without its own quote. Normally the store's average (AVG_COGS_PER_ORDER). A store whose
// average is only a placeholder (Helen Downey: the other Google stores' average) uses the average of
// its own USAdrop quotes once it has any; the placeholder stays the last fallback.
export function usadropStoreAverage(quotes: Map<string, number>, store: string): { avg: number; source: "store" | "own_quotes" | "placeholder" } {
  if (!AVG_COGS_IS_ESTIMATE[store]) return { avg: AVG_COGS_PER_ORDER[store] || 0, source: "store" }
  const pre = `${norm(store)}|`
  let sum = 0, n = 0
  quotes.forEach((v, k) => { if (k.startsWith(pre)) { sum += v; n++ } })
  return n ? { avg: r2(sum / n), source: "own_quotes" } : { avg: AVG_COGS_PER_ORDER[store] || 0, source: "placeholder" }
}

// ---- Shopify orders with line items ----
const ORDERS_Q = `query($q: String!, $after: String) {
  orders(first: 50, query: $q, after: $after, sortKey: CREATED_AT) {
    nodes {
      name legacyResourceId createdAt test cancelledAt
      lineItems(first: 50) { nodes { title variantTitle quantity product { handle legacyResourceId } } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`
type OrderNode = {
  name: string; legacyResourceId?: string | null; createdAt: string; test: boolean; cancelledAt: string | null
  lineItems: { nodes: { title: string; variantTitle: string | null; quantity: number; product: { handle: string; legacyResourceId?: string | null } | null }[] }
}
type Page = { orders: { nodes: OrderNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }

const shiftDay = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10)

let orderCache = new Map<string, { at: number; data: { orders: UsadropOrderCost[]; missing: UsadropMissing[]; errors: string[] } }>()

// Every USAdrop order placed from `from` to `to` (store's local days, from each store's switch order on).
export async function usadropOrderCosts(from: string, to: string): Promise<{ orders: UsadropOrderCost[]; missing: UsadropMissing[]; errors: string[] }> {
  const sw = await loadUsadropSwitch()
  const stores = Object.keys(sw).filter((s) => sw[s].date <= to)
  if (!stores.length) return { orders: [], missing: [], errors: [] }
  const first = stores.map((s) => sw[s].date).sort()[0]
  const start = from > first ? from : first
  if (start > to) return { orders: [], missing: [], errors: [] }
  // The saved USAdrop prices are part of the key: a price saved a minute ago must never be hidden by an order list
  // cached before it (11 Dec 2026: C&C went back to store averages after 29 quotes were saved)
  const ownPrices = await loadUsadropPrices().catch(() => ({ rows: [] as { updated_at: string }[], map: new Map<string, number>() }))
  const priceSig = `${ownPrices.rows.length}:${ownPrices.rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), "")}`
  const ck = `${start}|${to}|${stores.map((s) => `${s}${sw[s].order}`).join(",")}|${priceSig}`
  const hit = orderCache.get(ck)
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data
  if (orderCache.size > 50) orderCache = new Map()

  const errors: string[] = []
  const quotes = await fetchUsadropQuotes().catch((e) => {
    errors.push(e instanceof Error ? e.message : String(e))
    return new Map<string, number>()
  })
  const own = ownPrices.map
  const orders: UsadropOrderCost[] = []
  const missing = new Map<string, UsadropMissing>()

  await Promise.all(stores.map(async (store) => {
    const cfg = SHOPIFY_STORES[store]
    if (!cfg) return
    try {
      const token = await getShopifyToken(cfg.domain, cfg.envKey)
      if (!token) throw new Error("no Shopify credentials")
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: STORE_TIMEZONE[store] || "UTC", year: "numeric", month: "2-digit", day: "2-digit" })
      const avg = usadropStoreAverage(quotes, store).avg
      // A day of margin each side covers the timezone; the local day is checked exactly below
      const q = `created_at:>=${shiftDay(start, -1)} created_at:<=${shiftDay(to, 2)}`
      let after: string | null = null
      for (let page = 0; page < 60; page++) {
        const data: Page = await gql<Page>(cfg.domain, token, ORDERS_Q, { q, after })
        for (const o of data.orders.nodes) {
          if (o.test || o.cancelledAt) continue // a cancelled order isn't shipped
          const d = day.format(new Date(o.createdAt))
          if (d < start || d > to || !isUsadropOrder(sw, store, d, o.name)) continue
          let cost = 0, quoted = 0, unquoted = 0
          const items: UsadropLine[] = []
          for (const li of o.lineItems.nodes) {
            const qty = Number(li.quantity) || 0
            if (qty <= 0) continue
            const handle = norm(li.product?.handle || "")
            const variant = li.variantTitle || ""
            // Dashboard price first (owner, 10 Dec 2026), then the quote sheet
            const pid = li.product?.legacyResourceId ? String(li.product.legacyResourceId) : null
            const quote = (pid ? own.get(`${store}|${pid}`) : undefined) ?? (handle ? quoteFor(quotes, store, handle, variant) : null)
            const line = { product_id: li.product?.legacyResourceId ? String(li.product.legacyResourceId) : null, handle, title: li.title, variant, qty }
            if (quote != null) { cost += quote * qty; quoted += qty; items.push({ ...line, cost_usd: r2(quote * qty), quoted: true }); continue }
            cost += avg * qty
            unquoted += qty
            items.push({ ...line, cost_usd: r2(avg * qty), quoted: false })
            const mk = `${store}|${handle}|${norm(variant)}`
            const m = missing.get(mk) || { store, handle, title: li.title, variant, qty: 0 }
            m.qty += qty
            missing.set(mk, m)
          }
          orders.push({ store, date: d, order: o.name, shopify_id: o.legacyResourceId ? String(o.legacyResourceId) : null, cogs_usd: r2(cost), quoted, unquoted, items })
        }
        if (!data.orders.pageInfo.hasNextPage) break
        after = data.orders.pageInfo.endCursor
      }
    } catch (e) {
      errors.push(`${store}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }))

  const data = { orders, missing: Array.from(missing.values()).sort((a, b) => b.qty - a.qty), errors }
  orderCache.set(ck, { at: Date.now(), data })
  return data
}

// Daily COGS (USD) per store per order day, for daily_cogs.
export async function usadropDailyCogs(from: string, to: string): Promise<{ rows: { date: string; store: string; cogs: number }[]; errors: string[] }> {
  const { orders, errors } = await usadropOrderCosts(from, to)
  // Skip orders ShipGoods billed anyway (their bill is already in the ShipGoods COGS). If ShipGoods
  // can't be read, nothing is skipped and the error is shown.
  const sg = orders.length ? await shipgoodsBilledOrders(from, to).catch((e) => { errors.push(`ShipGoods check: ${e instanceof Error ? e.message : String(e)}`); return new Set<string>() }) : new Set<string>()
  const by = new Map<string, number>()
  for (const o of orders) if (!sg.has(`${o.store}|${orderKey(o.order)}`)) by.set(`${o.date}|${o.store}`, (by.get(`${o.date}|${o.store}`) || 0) + o.cogs_usd)
  return {
    rows: Array.from(by.entries()).map(([k, cogs]) => ({ date: k.split("|")[0], store: k.split("|")[1], cogs: r2(cogs) })),
    errors,
  }
}


// USAdrop orders ShipGoods didn't bill (those are in the ShipGoods data already: never count both).
export async function usadropOnlyOrders(from: string, to: string): Promise<{ orders: UsadropOrderCost[]; errors: string[] }> {
  const { orders, errors } = await usadropOrderCosts(from, to)
  const errs = [...errors]
  const sg = orders.length ? await shipgoodsBilledOrders(from, to).catch((e) => { errs.push(`ShipGoods check: ${e instanceof Error ? e.message : String(e)}`); return new Set<string>() }) : new Set<string>()
  return { orders: orders.filter((o) => !sg.has(`${o.store}|${orderKey(o.order)}`)), errors: errs }
}

// Units and cost (USD) per product (store + Shopify title) on USAdrop orders. quoted_qty = units with a
// USAdrop quote; the rest are costed at the store average (an estimate).
export type UsadropProductUnits = { store: string; title: string; product_id: string | null; qty: number; cogs_usd: number; quoted_qty: number }
export async function usadropProductUnits(from: string, to: string): Promise<{ products: UsadropProductUnits[]; errors: string[] }> {
  const { orders, errors } = await usadropOnlyOrders(from, to)
  const m = new Map<string, UsadropProductUnits>()
  for (const o of orders) {
    for (const li of o.items || []) {
      const k = `${o.store}|${li.title}`
      const u = m.get(k) || { store: o.store, title: li.title, product_id: li.product_id, qty: 0, cogs_usd: 0, quoted_qty: 0 }
      u.qty += li.qty
      u.cogs_usd = r2(u.cogs_usd + li.cost_usd)
      if (li.quoted) u.quoted_qty += li.qty
      if (!u.product_id && li.product_id) u.product_id = li.product_id
      m.set(k, u)
    }
  }
  return { products: Array.from(m.values()).sort((a, b) => b.qty - a.qty), errors }
}
