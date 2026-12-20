// USAdrop's order list (owner, 12 Dec 2026: "these are more quotes we haven't paid yet"): pasted from USAdrop's
// Orders page. Each order shows its quoted items in USD (per variant) and the order amount. Real numbers, in dollars:
//  - an unpaid order with a quote uses that exact amount as its COGS (until its invoice is uploaded; the invoice wins)
//  - each product gets a USAdrop price (usadrop_prices, updated_by "quote-list"): the highest variant price quoted in
//    the list. A newer quote replaces an older one (prices can change before paying); priority quote > billed > agreed.
// The store comes from the order number (S&A numbers start with 5) and, for C&C vs W&F (both 4 digits), from the
// product: the store whose own products have that title. "2PCS : $57.66" with an order amount of $57.66 = line total.
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { loadUsadropSwitch, isUsadropOrderNo } from "@/lib/usadrop-switch"
import { clearUsadropPrices, selectUsadropPrices } from "@/lib/usadrop-prices"
import { unitLines } from "@/lib/usadrop-invoices"

export type QuoteLine = { title: string; variant: string; qty: number; unit_usd: number; product_id: string | null }
// paid_at: the owner marked it paid at the quoted amount (no invoice yet). An uploaded invoice still replaces it.
// paid_in_usadrop: USAdrop's own order data says we paid this order (owner, 17 Dec 2026: "yes this is the price ... make
// this sync"), so saving it marks it paid at the quoted amount, the same as the owner's mark.
export type OrderQuote = { store: string; order: string; order_key: string; date: string | null; amount_usd: number; lines: QuoteLine[]; quoted_at?: string; paid_at?: string; paid_in_usadrop?: boolean }
export type QuoteProblem = { order: string; reason: string }

const KV = "usadrop-order-quotes"
const r2 = (n: number) => Math.round(n * 100) / 100
const key = (t: string) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "")
const money = (s: string) => Number(String(s).replace(/[^\d.]/g, "")) || 0

type Raw = { order: string; date: string | null; lines: { text: string; qty: number; price: number }[]; dollars: number[] }

function splitOrders(text: string): Raw[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^\s*\*\s*/, "").trim()).filter(Boolean)
  const out: Raw[] = []
  let cur: Raw | null = null
  let lastText = ""
  for (const l of lines) {
    const om = l.match(/^#(\d{3,})$/)
    if (om) { cur = { order: `#${om[1]}`, date: null, lines: [], dollars: [] }; out.push(cur); lastText = ""; continue }
    if (!cur) continue
    if (!cur.date && /^\d{4}-\d{2}-\d{2}$/.test(l)) { cur.date = l; continue }
    const pm = l.match(/^(\d+)\s*PCS\s*:\s*\$\s*([\d.,]+)/i)
    if (pm) { if (lastText) cur.lines.push({ text: lastText, qty: Number(pm[1]) || 1, price: money(pm[2]) }); lastText = ""; continue }
    if (/^\$\s*[\d.,]+$/.test(l)) { cur.dollars.push(money(l)); continue }
    if (/^\*{2,}/.test(l) || /^(paid|pay|unpaid|一)$/i.test(l) || /^product information|^order( date| status)?$|^customer|^tax$|^amount$|^tracking/i.test(l)) { lastText = ""; continue }
    lastText = l
  }
  return out
}

export async function parseOrderQuotes(text: string): Promise<{ orders: OrderQuote[]; problems: QuoteProblem[] }> {
  const db = getServiceClient()
  const [sw, own] = await Promise.all([
    loadUsadropSwitch(),
    selectAll<{ store: string; shopify_product_id: string; title: string }>(db, "own_products", "store,shopify_product_id,title", undefined, "id"),
  ])
  const byStore = new Map<string, { id: string; k: string; title: string }[]>()
  for (const p of own) {
    const l = byStore.get(p.store) || []
    l.push({ id: String(p.shopify_product_id), k: key(p.title), title: p.title })
    byStore.set(p.store, l)
  }
  // The line is "<product title> <variant>": the store product whose title is the longest start of the line
  const productIn = (store: string, line: string) => {
    const k = key(line)
    let best: { id: string; k: string; title: string } | null = null
    for (const p of byStore.get(store) || []) if (p.k.length >= 20 && k.startsWith(p.k) && (!best || p.k.length > best.k.length)) best = p
    return best
  }
  const orders: OrderQuote[] = []
  const problems: QuoteProblem[] = []
  for (const o of splitOrders(text)) {
    if (!o.lines.length) { problems.push({ order: o.order, reason: "no items found" }); continue }
    const amount = o.dollars.length ? o.dollars[o.dollars.length - 1] : 0 // tax ($0.00) comes first, then the amount
    if (!(amount > 0)) { problems.push({ order: o.order, reason: "no order amount found" }); continue }
    const fits = Object.keys(sw).filter((s) => isUsadropOrderNo(sw, s, o.order))
    // Which store: the one whose own products have every item (C&C and W&F both have 4-digit numbers)
    const withAll = fits.filter((s) => o.lines.every((l) => productIn(s, l.text)))
    const store = withAll.length === 1 ? withAll[0] : fits.length === 1 ? fits[0] : null
    if (!store) { problems.push({ order: o.order, reason: fits.length ? `can't tell the store (${fits.join(" or ")})` : "not a USAdrop order of any store" }); continue }
    const lines0 = o.lines.map((l) => {
      const p = productIn(store, l.text)
      const title = p ? p.title : l.text
      const variant = p ? l.text.slice(Math.min(l.text.length, title.length)).trim() : ""
      return { title, variant, qty: l.qty, unit_usd: l.price, product_id: p ? p.id : null }
    })
    const fixed = unitLines(lines0, amount) as QuoteLine[]
    if (!fixed.length) { problems.push({ order: o.order, reason: `item prices don't add up to the order amount $${amount.toFixed(2)}` }); continue }
    orders.push({ store, order: o.order, order_key: o.order.replace(/\D/g, ""), date: o.date, amount_usd: r2(amount), lines: fixed.map((l) => ({ ...l, unit_usd: r2(l.unit_usd) })) })
  }
  return { orders, problems }
}

// The same orders read straight from USAdrop's order data (owner, 17 Dec 2026: "go sync usadrop quotes prices to
// dashboard"). Each line carries the Shopify product id of the shop that sent the order, and each order its ship-to
// country, so the store and product are exact. Matching by title alone left 4 of 206 orders out: 2 titles exist in
// two stores and 2 products are no longer in the product list.
export type UsadropApiOrder = {
  order: string; date: string | null; amount_usd: number; country?: string | null; paid?: boolean
  lines: { product_id: string | null; title: string; variant: string; qty: number; unit_usd: number }[]
}
const COUNTRY_STORE: Record<string, string> = { IE: "Walsh & Farley", GB: "Carter & Collins", UK: "Carter & Collins", US: "Susan & Allen", AU: "Helen Downey" }

export async function ordersFromUsadrop(input: UsadropApiOrder[]): Promise<{ orders: OrderQuote[]; problems: QuoteProblem[] }> {
  const db = getServiceClient()
  const [sw, own] = await Promise.all([
    loadUsadropSwitch(),
    selectAll<{ store: string; shopify_product_id: string; title: string }>(db, "own_products", "store,shopify_product_id,title", undefined, "id"),
  ])
  const ownById = new Map(own.map((p) => [String(p.shopify_product_id), p]))
  const orders: OrderQuote[] = []
  const problems: QuoteProblem[] = []
  for (const o of input) {
    const order = `#${String(o.order || "").replace(/[^0-9]/g, "")}`
    // Lines with 0 pieces are items taken off the order
    const lines = (o.lines || []).filter((l) => Number(l.qty) > 0)
    if (order === "#" || !lines.length) { problems.push({ order, reason: "no items found" }); continue }
    if (lines.some((l) => !(Number(l.unit_usd) > 0))) { problems.push({ order, reason: "an item has no quoted price" }); continue }
    const amount = Number(o.amount_usd)
    const sum = lines.reduce((t, l) => t + Number(l.unit_usd) * Number(l.qty), 0)
    if (!(amount > 0) || Math.abs(sum - amount) > Math.max(0.03, amount * 0.002)) { problems.push({ order, reason: `item prices ($${sum.toFixed(2)}) don't add up to the order amount $${amount.toFixed(2)}` }); continue }
    const fits = Object.keys(sw).filter((s) => isUsadropOrderNo(sw, s, order))
    // Store: the one that owns the products (by Shopify id); for products no longer in the list, the ship-to country
    const byId = Array.from(new Set(lines.map((l) => ownById.get(String(l.product_id))?.store).filter((x): x is string => !!x)))
    const byCountry = COUNTRY_STORE[String(o.country || "").toUpperCase()]
    const store = byId.length === 1 ? (fits.includes(byId[0]) ? byId[0] : null)
      : byId.length === 0 && byCountry && fits.includes(byCountry) ? byCountry : null
    if (!store) {
      problems.push({ order, reason: byId.length > 1 ? `items from more than one store (${byId.join(", ")})` : byId.length ? `${byId[0]} doesn't use USAdrop for this order number` : `can't tell the store (country ${o.country || "unknown"})` })
      continue
    }
    orders.push({
      store, order, order_key: order.slice(1), date: o.date, amount_usd: r2(amount), ...(o.paid ? { paid_in_usadrop: true } : {}),
      lines: lines.map((l) => {
        const p = ownById.get(String(l.product_id))
        return { title: p && p.store === store ? p.title : String(l.title || "").trim(), variant: String(l.variant || "").trim(), qty: Number(l.qty), unit_usd: r2(Number(l.unit_usd)), product_id: l.product_id ? String(l.product_id) : null }
      }),
    })
  }
  return { orders, problems }
}

export async function loadOrderQuotes(): Promise<Map<string, OrderQuote>> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KV).maybeSingle()
  // A failed read is an error, never an empty list: saving after one wrote only the new quotes and dropped every earlier
  // quote and "paid" mark (audit, 20 Dec 2026)
  if (error) throw new Error(`USAdrop order quotes: ${error.message}`)
  const list = ((data?.result as { orders?: OrderQuote[] } | null)?.orders || [])
  return new Map(list.map((o) => [`${o.store}|${o.order_key}`, o]))
}

// Owner, 12 Dec 2026: "mark those also as done paid". Marks quoted orders paid at their quoted amount (all quoted
// orders, or the given store|order_key keys). Returns how many were newly marked.
export async function markQuotesPaid(keys: string[] | "all"): Promise<number> {
  const db = getServiceClient()
  const now = new Date().toISOString()
  const m = await loadOrderQuotes()
  let n = 0
  for (const [k, q] of Array.from(m.entries())) {
    if (q.paid_at || (keys !== "all" && !keys.includes(k))) continue
    m.set(k, { ...q, paid_at: now }); n++
  }
  if (!n) return 0
  const up = await db.from("sync_status").upsert({ key: KV, ran_at: now, ok: true, result: { orders: Array.from(m.values()) } }, { onConflict: "key" })
  if (up.error) throw new Error(up.error.message)
  return n
}

// Save the order quotes (newest quote per order wins) and the product prices (highest variant per product)
export async function saveOrderQuotes(orders: OrderQuote[]): Promise<{ orders: number; prices: number; kept: number; paid: number }> {
  if (!orders.length) return { orders: 0, prices: 0, kept: 0, paid: 0 }
  const db = getServiceClient()
  const now = new Date().toISOString()
  const m = await loadOrderQuotes()
  let paid = 0
  for (const o of orders) {
    const prev = m.get(`${o.store}|${o.order_key}`)
    // Paid stays paid; an order USAdrop shows as paid gets marked paid now
    const paidAt = prev?.paid_at || (o.paid_in_usadrop ? now : undefined)
    if (paidAt && !prev?.paid_at) paid++
    m.set(`${o.store}|${o.order_key}`, { ...o, quoted_at: now, ...(paidAt ? { paid_at: paidAt } : {}) })
  }
  const up = await db.from("sync_status").upsert({ key: KV, ran_at: now, ok: true, result: { orders: Array.from(m.values()) } }, { onConflict: "key" })
  if (up.error) throw new Error(up.error.message)

  const best = new Map<string, { store: string; id: string; title: string; usd: number }>()
  for (const o of orders) for (const l of o.lines) {
    if (!l.product_id || !(l.unit_usd > 0)) continue
    const k = `${o.store}|${l.product_id}`
    const c = best.get(k)
    if (!c || l.unit_usd > c.usd) best.set(k, { store: o.store, id: l.product_id, title: l.title, usd: l.unit_usd })
  }
  // Every saved price (paged; throws when unreadable): a cut or failed read overwrote locked quotes (audit, 20 Dec 2026)
  const ex = await selectUsadropPrices<{ store: string; product_id: string; price_usd: number }>("store,product_id,price_usd")
  const have = new Map(ex.map((e) => [`${e.store}|${e.product_id}`, Number(e.price_usd)]))
  // Owner, 13 Dec 2026: the first price a product gets is its quote and stays the same on later orders, so a quote list
  // only fills products that have no USAdrop price yet (changing it is a manual edit on Product Actions -> Numbers)
  const rows = Array.from(best.values())
    .filter((b) => !have.has(`${b.store}|${b.id}`))
    .map((b) => ({ store: b.store, product_id: b.id, title: b.title, price_usd: r2(b.usd), updated_at: now, updated_by: "quote-list" }))
  if (rows.length) {
    const { error } = await db.from("usadrop_prices").upsert(rows, { onConflict: "store,product_id" })
    if (error) throw new Error(error.message)
    clearUsadropPrices()
  }
  return { orders: orders.length, prices: rows.length, kept: best.size - rows.length, paid }
}
