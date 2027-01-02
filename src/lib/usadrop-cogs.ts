// USAdrop supplier costs (COGS) for the Google stores, from each store's switch order (Store Settings,
// src/lib/usadrop-switch.ts): that order and every later one.
// USAdrop has no API, so costs follow the quote-first rule: quote (product + shipping, USD) × quantity
// for every item that has a quote in the USAdrop quote sheet. An item without a quote uses the store's
// average cost per order (AVG_COGS_PER_ORDER) and is listed as "missing quote" so someone adds it.
// Orders come straight from each store's Shopify (line items), counted on the store's local day.
import { loadUsadropPrices } from "@/lib/usadrop-prices"
import { loadInvoiceBilled, invoiceKey } from "@/lib/usadrop-invoices"
import { loadOrderQuotes } from "@/lib/usadrop-order-quotes"
import { SHOPIFY_STORES, STORE_TIMEZONE, AVG_COGS_PER_ORDER, AVG_COGS_IS_ESTIMATE, USADROP_QUOTE_SHEET_ID, USADROP_QUOTE_SHEET_GID } from "@/lib/constants"
import { loadUsadropSwitch, isUsadropOrder, orderKey } from "@/lib/usadrop-switch"
import { gql } from "@/lib/shopify-direct"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { parseCsvRow, parseNumber } from "@/lib/launch-sheet-cogs"
import { fetchOrders } from "@/lib/shipgoods"
import { quotedLineCosts } from "@/lib/quoted-cogs"
import { SHIPGOODS_SHOP_MAP } from "@/lib/constants"
import { loadNotOurs, notOursKey } from "@/lib/usadrop-not-ours"
import { loadSupplierCancels, cancelKey } from "@/lib/supplier-cancels"
import { unitsInFulfilment, unitsToBuy, type ShopFulfilment } from "@/lib/supplier-guards"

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

// Only from orders that count them at $0: an order with a bill or its own quote has its real cost (owner, 2 Jan 2027)
export type UsadropMissing = { store: string; product_id: string | null; handle: string; title: string; variant: string; qty: number }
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
  // Shopify fulfilment status (FULFILLED, PARTIALLY_FULFILLED, UNFULFILLED, ...). "shipped" = a tracking number was added.
  // USAdrop (12 Dec 2026) adds tracking before payment and buys/ships nothing until paid: tracking is not proof it shipped.
  fulfillment?: string | null
  shipped?: boolean
  invoiced?: boolean // cogs_usd is what USAdrop billed (uploaded invoice); the estimate is in estimate_usd
  quote_order?: boolean // USAdrop quoted this exact order (pasted order list): cogs_usd = that amount
  paid_quote?: boolean // marked paid at the quoted amount (counts as paid: invoiced = true) until the invoice is uploaded
  estimate_usd?: number
  // Owner, 14 Dec 2026 ("make the quoting thing fully bulletproof"): the ONE rule for "not quoted by USAdrop yet":
  // not paid (no invoice), USAdrop didn't quote this order, and at least one item has no USAdrop price (counts $0).
  // An order whose every item has a USAdrop price (the locked first price) has a final COGS: not on the list.
  needs_quote?: boolean
  // Owner, 17 Dec 2026: USAdrop said in Slack it cancelled this order (supplier-cancels.ts) and it wasn't billed, paid or
  // shipped: no COGS and nothing to quote. financial = Shopify's payment status, for the "still paid in Shopify" to-do.
  supplier_cancelled?: boolean
  financial?: string | null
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
// Owner, 12 Dec 2026 ("only use USAdrop quotes"): first the median of the store's USAdrop prices saved in the
// dashboard (5 or more), so even an item without its own quote is costed from USAdrop, not from ShipGoods history.
export function usadropStoreAverage(quotes: Map<string, number>, store: string, own?: Map<string, number>): { avg: number; source: "store" | "own_quotes" | "placeholder" | "usadrop_prices" } {
  if (own) {
    // Median, so one odd quote (e.g. a $64 coat) doesn't push every unquoted item up
    const v: number[] = []
    own.forEach((x, k) => { if (k.startsWith(`${store}|`) && x > 0) v.push(x) })
    if (v.length >= 5) {
      v.sort((a, b) => a - b)
      const m = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2
      return { avg: r2(m), source: "usadrop_prices" }
    }
  }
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
      id name legacyResourceId createdAt test cancelledAt displayFulfillmentStatus displayFinancialStatus
      lineItems(first: 50) { nodes { id title variantTitle quantity currentQuantity product { handle legacyResourceId } } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`
type OrderNode = {
  id: string; name: string; legacyResourceId?: string | null; createdAt: string; test: boolean; cancelledAt: string | null; displayFulfillmentStatus?: string | null; displayFinancialStatus?: string | null
  lineItems: { nodes: { id: string; title: string; variantTitle: string | null; quantity: number; currentQuantity?: number | null; product: { handle: string; legacyResourceId?: string | null } | null }[] }
}
type Page = { orders: { nodes: OrderNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }

// Shipped orders with units taken off: which units are in a fulfilment (audit, 22 Dec 2026). A query per order, because
// these lists inside ORDERS_Q make it too heavy for Shopify; only the few edited or refunded orders need it. Kept 1 hour.
const FULFILMENT_Q = `query($id: ID!) { order(id: $id) { fulfillments(first: 10) { status fulfillmentLineItems(first: 40) { nodes { quantity lineItem { id } } } } } }`
const isShipped = (o: OrderNode) => o.displayFulfillmentStatus === "FULFILLED" || o.displayFulfillmentStatus === "PARTIALLY_FULFILLED"
let shipCache = new Map<string, { at: number; units: Map<string, number> }>()
async function shippedUnits(domain: string, token: string, orders: OrderNode[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const need = orders.filter((o) => isShipped(o) && o.lineItems.nodes.some((l) => l.currentQuantity != null && l.currentQuantity < l.quantity))
  if (shipCache.size > 2000) shipCache = new Map()
  for (let i = 0; i < need.length; i += 5) await Promise.all(need.slice(i, i + 5).map(async (o) => {
    const key = `${o.id}|${o.displayFulfillmentStatus}|${o.lineItems.nodes.map((l) => l.currentQuantity).join(",")}`
    let hit = shipCache.get(key)
    if (!hit || Date.now() - hit.at > 3600_000) {
      // A failed read throws: the store counts as not read, never as "nothing shipped"
      const r = await gql<{ order: { fulfillments: ShopFulfilment[] } | null }>(domain, token, FULFILMENT_Q, { id: o.id })
      if (!r.order) throw new Error(`${o.name}: shipped items not read`)
      hit = { at: Date.now(), units: unitsInFulfilment(r.order.fulfillments || []) }
      shipCache.set(key, hit)
    }
    hit.units.forEach((n, id) => out.set(id, n))
  }))
  return out
}

const shiftDay = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10)

// failed = stores whose Shopify orders couldn't be (fully) read: their orders here are missing or partial
type OrderCosts = { orders: UsadropOrderCost[]; missing: UsadropMissing[]; errors: string[]; failed: string[] }
let orderCache = new Map<string, { at: number; data: OrderCosts }>()

// Every USAdrop order placed from `from` to `to` (store's local days, from each store's switch order on).
export async function usadropOrderCosts(from: string, to: string): Promise<OrderCosts> {
  const sw = await loadUsadropSwitch()
  const stores = Object.keys(sw).filter((s) => sw[s].date <= to)
  if (!stores.length) return { orders: [], missing: [], errors: [], failed: [] }
  const first = stores.map((s) => sw[s].date).sort()[0]
  const start = from > first ? from : first
  if (start > to) return { orders: [], missing: [], errors: [], failed: [] }
  // The saved USAdrop prices, the uploaded invoices and USAdrop's order quotes are what every order is costed at. When
  // one can't be read there is no cost answer: an error, never every order at $0 or at its quote instead of its bill
  // (audit, 20 Dec 2026: these reads failed silently and the wrong costs were cached and saved to the P&L)
  // The saved USAdrop prices are part of the key: a price saved a minute ago must never be hidden by an order list
  // cached before it (11 Dec 2026: C&C went back to store averages after 29 quotes were saved)
  const ownPrices = await loadUsadropPrices()
  if (ownPrices.error) throw new Error(`USAdrop prices: ${ownPrices.error}`)
  const priceSig = `${ownPrices.rows.length}:${ownPrices.rows.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), "")}`
  // Uploaded USAdrop invoices (owner, 12 Dec 2026): a billed order's real amount replaces the estimate
  const billed = await loadInvoiceBilled().catch((e) => { throw new Error(`USAdrop invoices: ${e instanceof Error ? e.message : String(e)}`) })
  // USAdrop's quotes per order (pasted order list, owner 12 Dec 2026): an unpaid order's exact quoted amount
  const orderQuotes = await loadOrderQuotes().catch((e) => { throw new Error(`USAdrop order quotes: ${e instanceof Error ? e.message : String(e)}`) })
  const quoteSig = `${orderQuotes.size}:${Array.from(orderQuotes.values()).reduce((m, q) => { const t = q.paid_at && q.paid_at > (q.quoted_at || "") ? q.paid_at : q.quoted_at || ""; return t > m ? t : m }, "")}`
  // Orders marked "not a USAdrop order" (paid/shipped via ShipGoods): never USAdrop COGS, never "not quoted"
  // (these two stop with an error as well: an empty list counted those orders as USAdrop COGS again; audit, 22 Dec 2026)
  const notOurs = await loadNotOurs().catch((e) => { throw new Error(`Orders marked "not USAdrop": ${e instanceof Error ? e.message : String(e)}`) })
  // Orders USAdrop said it cancelled (read from Slack)
  const cancels = await loadSupplierCancels().catch((e) => { throw new Error(`Orders USAdrop cancelled: ${e instanceof Error ? e.message : String(e)}`) })
  const ck = `${start}|${to}|${stores.map((s) => `${s}${sw[s].order}`).join(",")}|${priceSig}|${billed.sig}|${quoteSig}|${Array.from(notOurs.set).sort().join(",")}|${Array.from(cancels.set).sort().join(",")}`
  const hit = orderCache.get(ck)
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data
  if (orderCache.size > 50) orderCache = new Map()

  const errors: string[] = []
  const failed = new Set<string>()
  const quotes = await fetchUsadropQuotes().catch((e) => {
    errors.push(e instanceof Error ? e.message : String(e))
    stores.forEach((s) => failed.add(s)) // every store's sheet quotes are missing
    return new Map<string, number>()
  })
  const own = ownPrices.map
  const orders: UsadropOrderCost[] = []
  const missing = new Map<string, UsadropMissing>()

  await Promise.all(stores.map(async (store) => {
    const cfg = SHOPIFY_STORES[store]
    if (!cfg) { errors.push(`${store}: not a Shopify store in the dashboard`); failed.add(store); return }
    try {
      const token = await getShopifyToken(cfg.domain, cfg.envKey)
      if (!token) throw new Error("no Shopify credentials")
      // Same day as the revenue (lib/shopify-direct.ts): the Shopify shop's own time zone. Susan & Allen's shop is US Mountain
      // (-7), not New York: an order at 23:40 on the 11th belongs to the 11th, also for COGS (owner, 12 Dec 2026).
      const tz = await gql<{ shop: { ianaTimezone: string } }>(cfg.domain, token, "query { shop { ianaTimezone } }", {}).then((r) => r.shop.ianaTimezone, () => "")
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz || STORE_TIMEZONE[store] || "UTC", year: "numeric", month: "2-digit", day: "2-digit" })
      // Owner, 12 Dec 2026: never estimate. An item without a USAdrop price counts $0 (listed as missing) until
      // USAdrop quotes it or an invoice bills the order.
      // A day of margin each side covers the timezone; the local day is checked exactly below
      const q = `created_at:>=${shiftDay(start, -1)} created_at:<=${shiftDay(to, 2)}`
      let after: string | null = null
      for (let page = 0; page < 60; page++) {
        const data: Page = await gql<Page>(cfg.domain, token, ORDERS_Q, { q, after })
        const sent = await shippedUnits(cfg.domain, token, data.orders.nodes.filter((o) => !o.test && isUsadropOrder(sw, store, day.format(new Date(o.createdAt)), o.name)))
        for (const o of data.orders.nodes) {
          if (o.test) continue
          const d = day.format(new Date(o.createdAt))
          if (d < start || d > to || !isUsadropOrder(sw, store, d, o.name)) continue
          if (notOurs.set.has(notOursKey(store, o.name))) continue
          // Already paid to USAdrop (on an uploaded invoice, or marked paid at its quote): that money is spent, also when
          // the customer cancelled or was refunded before it shipped, so it stays in COGS (audit, 20 Dec 2026)
          const paidThere = billed.map.has(invoiceKey(store, o.name)) || !!orderQuotes.get(invoiceKey(store, o.name))?.paid_at
          if (o.cancelledAt && !paidThere) continue // a cancelled order isn't shipped
          // Refunded before it shipped: USAdrop never buys or ships it, so there is no cost and nothing to quote
          const ful0 = o.displayFulfillmentStatus || ""
          if ((o.displayFinancialStatus === "REFUNDED" || o.displayFinancialStatus === "VOIDED") && ful0 !== "FULFILLED" && ful0 !== "PARTIALLY_FULFILLED" && !paidThere) continue
          // Cancelled at USAdrop, and not billed, paid or shipped: USAdrop never buys it, so no cost and no quote
          const cancelledThere = cancels.set.has(cancelKey(store, o.name)) && !billed.map.has(invoiceKey(store, o.name)) &&
            !orderQuotes.get(invoiceKey(store, o.name))?.paid_at && ful0 !== "FULFILLED" && ful0 !== "PARTIALLY_FULFILLED"
          let cost = 0, quoted = 0, unquoted = 0
          const items: UsadropLine[] = []
          for (const li of o.lineItems.nodes) {
            const qty = unitsToBuy(Number(li.quantity) || 0, li.currentQuantity, sent.get(li.id))
            if (qty <= 0) continue
            const handle = norm(li.product?.handle || "")
            const variant = li.variantTitle || ""
            // Dashboard price first (owner, 10 Dec 2026), then the quote sheet
            const pid = li.product?.legacyResourceId ? String(li.product.legacyResourceId) : null
            const quote = (pid ? own.get(`${store}|${pid}`) : undefined) ?? (handle ? quoteFor(quotes, store, handle, variant) : null)
            const line = { product_id: li.product?.legacyResourceId ? String(li.product.legacyResourceId) : null, handle, title: li.title, variant, qty }
            if (quote != null) { cost += quote * qty; quoted += qty; items.push({ ...line, cost_usd: r2(quote * qty), quoted: true }); continue }
            unquoted += qty
            items.push({ ...line, cost_usd: 0, quoted: false })
          }
          const ful = o.displayFulfillmentStatus || null
          const shipped = ful === "FULFILLED" || ful === "PARTIALLY_FULFILLED"
          if (cancelledThere) {
            orders.push({ store, date: d, order: o.name, shopify_id: o.legacyResourceId ? String(o.legacyResourceId) : null, cogs_usd: 0, quoted, unquoted: 0, items: items.map((li) => ({ ...li, cost_usd: 0 })), fulfillment: ful, shipped, needs_quote: false, supplier_cancelled: true, financial: o.displayFinancialStatus || null })
            continue
          }
          const bill = billed.map.get(invoiceKey(store, o.name))
          if (bill != null) {
            // Spread the bill over the items by their estimated share, so per-product costs add up to the bill
            const f = cost > 0 ? bill / cost : 0
            const lines = items.map((li) => ({ ...li, cost_usd: r2(cost > 0 ? li.cost_usd * f : bill / Math.max(1, items.length)), quoted: true }))
            orders.push({ store, date: d, order: o.name, shopify_id: o.legacyResourceId ? String(o.legacyResourceId) : null, cogs_usd: r2(bill), quoted: quoted + unquoted, unquoted: 0, invoiced: true, estimate_usd: r2(cost), items: lines, fulfillment: ful, shipped })
          } else {
            const oq = orderQuotes.get(invoiceKey(store, o.name))
            if (oq && oq.amount_usd > 0) {
              // Not paid yet, but USAdrop quoted this exact order: that amount (items spread by their share)
              const f = cost > 0 ? oq.amount_usd / cost : 0
              const lines = items.map((li) => ({ ...li, cost_usd: r2(cost > 0 ? li.cost_usd * f : oq.amount_usd / Math.max(1, items.length)), quoted: true }))
              orders.push({ store, date: d, order: o.name, shopify_id: o.legacyResourceId ? String(o.legacyResourceId) : null, cogs_usd: r2(oq.amount_usd), quoted: quoted + unquoted, unquoted: 0, quote_order: true, ...(oq.paid_at ? { invoiced: true, paid_quote: true } : {}), estimate_usd: r2(cost), items: lines, fulfillment: ful, shipped })
            } else {
              for (const li of items.filter((x) => !x.quoted)) {
                const mk = `${store}|${li.handle || li.title}|${norm(li.variant)}`
                const m = missing.get(mk) || { store, product_id: li.product_id, handle: li.handle, title: li.title, variant: li.variant, qty: 0 }
                m.qty += li.qty
                missing.set(mk, m)
              }
              orders.push({ store, date: d, order: o.name, shopify_id: o.legacyResourceId ? String(o.legacyResourceId) : null, cogs_usd: r2(cost), quoted, unquoted, items, fulfillment: ful, shipped, needs_quote: unquoted > 0 })
            }
          }
        }
        if (!data.orders.pageInfo.hasNextPage) break
        after = data.orders.pageInfo.endCursor
      }
    } catch (e) {
      errors.push(`${store}: ${e instanceof Error ? e.message : String(e)}`)
      failed.add(store)
    }
  }))

  const data = { orders, missing: Array.from(missing.values()).sort((a, b) => b.qty - a.qty), errors, failed: Array.from(failed) }
  // Never keep an answer with a read error (audit, 20 Dec 2026): a store's 429 kept its COGS too low for 10 minutes on
  // every page and in the saved P&L. The next call reads again.
  if (!errors.length) orderCache.set(ck, { at: Date.now(), data })
  return data
}

// Daily COGS (USD) per store per order day, for daily_cogs. failed = stores whose orders couldn't be read (their rows
// here are missing or too low: the caller keeps their saved days)
export async function usadropDailyCogs(from: string, to: string): Promise<{ rows: { date: string; store: string; cogs: number }[]; errors: string[]; failed: string[] }> {
  // Owner, 12 Dec 2026: only USAdrop counts for USAdrop orders (no ShipGoods bill, even if ShipGoods billed one)
  const { orders, errors, failed } = await usadropOrderCosts(from, to)
  const by = new Map<string, number>()
  for (const o of orders) by.set(`${o.date}|${o.store}`, (by.get(`${o.date}|${o.store}`) || 0) + o.cogs_usd)
  return {
    rows: Array.from(by.entries()).map(([k, cogs]) => ({ date: k.split("|")[0], store: k.split("|")[1], cogs: r2(cogs) })),
    errors,
    failed,
  }
}


// USAdrop orders (owner, 12 Dec 2026: only USAdrop counts for them, also when ShipGoods billed one)
// failed = stores whose orders couldn't be (fully) read
export async function usadropOnlyOrders(from: string, to: string): Promise<{ orders: UsadropOrderCost[]; errors: string[]; failed: string[] }> {
  const { orders, errors, failed } = await usadropOrderCosts(from, to)
  return { orders, errors: [...errors], failed: [...failed] }
}

// Units and cost (USD) per product (store + Shopify title) on USAdrop orders. quoted_qty = units with a
// USAdrop quote; the rest are costed at the store average (an estimate).
export type UsadropProductUnits = { store: string; title: string; product_id: string | null; qty: number; cogs_usd: number; quoted_qty: number }
export async function usadropProductUnits(from: string, to: string): Promise<{ products: UsadropProductUnits[]; errors: string[]; failed: string[] }> {
  const { orders, errors, failed } = await usadropOnlyOrders(from, to)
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
  return { products: Array.from(m.values()).sort((a, b) => b.qty - a.qty), errors, failed }
}
