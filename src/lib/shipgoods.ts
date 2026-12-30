import { SHIPGOODS_SHOP_MAP, SHIPGOODS_OTHER_SHOPS, SHOPIFY_ACCOUNT_MAP } from "./constants"
import { getServiceClient } from "./supabase"

const BASE = "https://dashboard.shipgoods.eu/api/v1/shop"

// ShipGoods rate-limits (HTTP 429). Several routes (supplier data, order COGS, to-dos, cron) read it
// at the same time and the cost-items list is many pages, so every request goes through sgFetch:
// at most SG_MAX_PARALLEL requests at once per server, and a 429/503 is retried after Retry-After
// (or a short backoff) instead of failing the whole page.
const SG_MAX_PARALLEL = 3 // 5 at once got HTTP 429 during the hourly refresh (11 Dec 2026); 3 plus shared weeks stays under it
const SG_MAX_RETRIES = 4
const SG_MAX_WAIT_MS = 20_000 // total time spent waiting on retries for one request
let sgActive = 0
const sgQueue: (() => void)[] = []
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function sgSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (sgActive >= SG_MAX_PARALLEL) await new Promise<void>((r) => sgQueue.push(r))
  sgActive++
  try {
    return await fn()
  } finally {
    sgActive--
    sgQueue.shift()?.()
  }
}

function retryAfterMs(res: Response, attempt: number): number {
  const h = res.headers.get("retry-after")
  if (h) {
    const secs = Number(h)
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000)
    const at = Date.parse(h)
    if (!Number.isNaN(at)) return Math.max(0, at - Date.now())
  }
  return 1000 * 2 ** attempt + Math.floor(Math.random() * 300)
}

async function sgFetch(url: string, headers: Record<string, string>): Promise<Response> {
  let waited = 0
  for (let attempt = 0; ; attempt++) {
    const res = await sgSlot(() => fetch(url, { headers, cache: "no-store" }))
    if ((res.status !== 429 && res.status !== 503) || attempt >= SG_MAX_RETRIES) return res
    const wait = retryAfterMs(res, attempt)
    if (waited + wait > SG_MAX_WAIT_MS) return res
    waited += wait
    await sleep(wait)
  }
}

// Shared result per key for a few minutes, so parallel callers (and page reloads) make one set of
// ShipGoods calls. Failures are not kept.
const sgShared = new Map<string, { at: number; p: Promise<unknown> }>()
function shared<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = sgShared.get(key)
  if (hit && Date.now() - hit.at < ttlMs) return hit.p as Promise<T>
  const p = fn()
  const entry = { at: Date.now(), p }
  sgShared.set(key, entry)
  p.catch(() => { if (sgShared.get(key) === entry) sgShared.delete(key) })
  for (const [k, v] of Array.from(sgShared.entries())) if (Date.now() - v.at > 30 * 60_000) sgShared.delete(k)
  return p
}

const SG_STORE_MAP: Record<string, string> = Object.fromEntries(
  Object.entries(SHOPIFY_ACCOUNT_MAP).map(([domain, store]) => [
    domain.replace(".myshopify.com", ""),
    store,
  ])
)

interface ShipgoodsCostItem {
  id: number
  date: string
  shop_admin_id: number
  order_id: string
  amount: number
  currency: string
}

export interface OrderCostItemLine {
  product_id: string
  variant_id: string
  title: string
  variant_title: string
  quantity: number
  unit_cost: number
  product_cost: number
  sold_price: number
}

export interface OrderCostItem {
  id: number
  shop_admin_id: number
  row_type: string
  bill_date: string
  ledger_date: string
  store_name: string
  shop_name: string
  order_id: string
  order_id_in_shop: string
  order_number: string
  order_create_time: string
  amount: number
  currency: string
  product_total: number
  discount: number
  discount_label: string
  items: OrderCostItemLine[]
  note?: string // a refund's reason, or the order numbers of an extra charge (row_type admin_deduction)
  extra_fees?: { eu_fee?: number }
}

export interface SGProduct {
  product_id: string
  variant_id: string
  name: string
  variant_name: string
  countries: string[]
  unit_price: number
  currency: string
  stock: number
  updated_at: string
}

export async function fetchCogs(dateFrom: string, dateTo: string) {
  const token = process.env.SHIPGOODS_TOKEN
  if (!token) throw new Error("SHIPGOODS_TOKEN not set")

  const allItems: ShipgoodsCostItem[] = []
  let page = 1

  while (true) {
    const params = new URLSearchParams({
      date_from: dateFrom,
      date_to: dateTo,
      per_page: "100",
      page: String(page),
    })
    const res = await sgFetch(`${BASE}/analytics/order-costs?${params}`, { Authorization: `Bearer ${token}` })
    if (!res.ok) throw new Error(`Shipgoods: ${res.status} ${await res.text()}`)
    const json = await res.json()
    const items: ShipgoodsCostItem[] = json.data?.list ?? []
    if (items.length === 0) break
    for (const item of items) allItems.push(item)
    const totalPages = json.data?.pagination?.total_pages ?? 1
    if (page >= totalPages) break
    page++
  }

  const byDateStore = new Map<string, number>()
  for (const item of allItems) {
    const store = SHIPGOODS_SHOP_MAP[item.shop_admin_id]
    if (!store) continue
    const date = item.date.slice(0, 10)
    const key = `${date}|${store}`
    byDateStore.set(key, (byDateStore.get(key) || 0) + Math.abs(item.amount || 0))
  }

  return Array.from(byDateStore.entries()).map(([key, cogs]) => {
    const [date, store] = key.split("|")
    return { date, store, cogs: Math.round(cogs * 100) / 100 }
  })
}

function sgHeaders() {
  const token = process.env.SHIPGOODS_TOKEN
  if (!token) throw new Error("SHIPGOODS_TOKEN not set")
  return { Authorization: `Bearer ${token}` }
}

export function mapStoreName(sgStoreName: string): string {
  return SG_STORE_MAP[sgStoreName] || sgStoreName
}

// Bills are read in fixed weeks (Monday–Sunday) that every caller shares. The hourly refresh asked for the same bills
// twice over different ranges (P&L ~10 days, "billed by ShipGoods?" check ~48 days), nothing was shared, and the burst
// got HTTP 429 (owner, 11 Dec 2026). Finished weeks are kept 25 minutes, the current week 5 minutes.
const DAY = 86400000
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10)
export async function fetchOrderCostItems(dateFrom: string, dateTo: string): Promise<OrderCostItem[]> {
  const from = Date.parse(dateFrom.slice(0, 10) + "T00:00:00Z"), to = Date.parse(dateTo.slice(0, 10) + "T00:00:00Z")
  if (!isFinite(from) || !isFinite(to) || to < from) return shared(`cost-items|${dateFrom}|${dateTo}`, 5 * 60_000, () => loadOrderCostItems(dateFrom, dateTo))
  const monday = from - (((new Date(from).getUTCDay() + 6) % 7) * DAY)
  const weeks: [string, string][] = []
  for (let w = monday; w <= to; w += 7 * DAY) weeks.push([isoDay(w), isoDay(w + 6 * DAY)])
  const today = Date.now()
  const got = await Promise.all(weeks.map(([a, b]) => {
    const done = Date.parse(b + "T00:00:00Z") + 2 * DAY < today // late bills can still land a day or two after
    return shared(`cost-week|${a}`, done ? 25 * 60_000 : 5 * 60_000, () => (done ? savedWeek(a, b) : loadOrderCostItems(a, b)))
  }))
  const seen = new Set<string>()
  const lo = dateFrom.slice(0, 10), hi = dateTo.slice(0, 10)
  const out: OrderCostItem[] = []
  for (const list of got) for (const it of list) {
    // Same rows as asking ShipGoods for the exact range: kept when its bill date or ledger date falls in it
    const inRange = (v?: string) => { const d = String(v || "").slice(0, 10); return !d || (d >= lo && d <= hi) }
    if (!inRange(it.bill_date) && !inRange(it.ledger_date)) continue
    const r = it as unknown as { id?: number | string }
    const k = r.id != null ? String(r.id) : JSON.stringify(it)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(it)
  }
  return out
}

// A finished week's bills, saved in the database once they can't change anymore (read 3+ days after the week ended).
// Each new server read 6-8 weeks from ShipGoods (~6 s a page, rate-limited): the Daily Report waited 36 s for it
// (dashboard check, 16 Dec 2026). A week is only saved after every page came back (one failed page throws).
async function savedWeek(a: string, b: string): Promise<OrderCostItem[]> {
  const key = `sg-cost-week:${a}`
  const settledAt = Date.parse(b + "T00:00:00Z") + 3 * DAY
  const db = getServiceClient()
  const { data } = await db.from("sync_status").select("result,ran_at").eq("key", key).maybeSingle()
  const saved = (data?.result as { items?: OrderCostItem[] } | null)?.items
  if (Array.isArray(saved) && data?.ran_at && Date.parse(data.ran_at) >= settledAt) return saved
  const items = await loadOrderCostItems(a, b)
  if (Date.now() >= settledAt) await db.from("sync_status").upsert({ key, ran_at: new Date().toISOString(), ok: true, result: { items } }, { onConflict: "key" }).then(() => {}, () => {})
  return items
}

// ShipGoods read again now, never from a saved copy. Only the ShipGoods check calls this, for days whose balance moved
// (shipgoods-check.ts). A finished week is saved again, so every page and the P&L get a bill that came in late: on 30 Dec
// 2026 six bills of 13 to 82 dollars were missing, because a finished week was never read a second time
export async function rereadBills(dateFrom: string, dateTo: string): Promise<OrderCostItem[]> {
  const items = await loadOrderCostItems(dateFrom, dateTo)
  const from = Date.parse(dateFrom + "T00:00:00Z")
  if (new Date(from).getUTCDay() === 1 && isoDay(from + 6 * DAY) === dateTo && Date.now() >= from + 9 * DAY) {
    const { error } = await getServiceClient().from("sync_status").upsert({ key: `sg-cost-week:${dateFrom}`, ran_at: new Date().toISOString(), ok: true, result: { items } }, { onConflict: "key" })
    if (error) throw new Error(`The bills of the week of ${dateFrom} couldn't be saved: ${error.message}`)
    sgShared.set(`cost-week|${dateFrom}`, { at: Date.now(), p: Promise.resolve(items) })
  }
  return items
}
// What the balance moved per day: payments in minus bills. The sum of all days is the balance
export async function fetchLedger(): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  for (let page = 1, last = 1; page <= last && page <= 40; page++) {
    const res = await sgFetch(`${BASE}/analytics/payments?per_page=100&page=${page}`, sgHeaders())
    if (!res.ok) throw new Error(`Shipgoods payments: ${res.status}`)
    const j = await res.json()
    for (const r of (j.data?.list ?? []) as { date: string; amount: number }[]) out[String(r.date).slice(0, 10)] = Math.round(((out[String(r.date).slice(0, 10)] || 0) + Number(r.amount)) * 100) / 100
    last = j.data?.pagination?.total_pages ?? 1
  }
  if (!Object.keys(out).length) throw new Error("Shipgoods payments: no days in the answer")
  return out
}
export interface SGListPrice { shop_admin_id: number; product_id: string; variant_id: string; country: string; price_usd: number; updated_at: string }
// Their price list: per product, variant and country (one variant number can stand under several products, each with its own price)
export async function fetchPriceList(): Promise<SGListPrice[]> {
  const page = async (n: number): Promise<{ items: SGListPrice[]; total: number }> => {
    const res = await sgFetch(`${BASE}/quotations?per_page=100&page=${n}`, sgHeaders())
    if (!res.ok) throw new Error(`Shipgoods quotations: ${res.status}`)
    const j = await res.json()
    return { items: j.data?.list ?? [], total: j.data?.pagination?.total_pages ?? 1 }
  }
  const first = await page(1)
  const rest = await Promise.all(Array.from({ length: Math.max(0, Math.min(first.total, 100) - 1) }, (_, i) => page(i + 2)))
  return [first, ...rest].flatMap((p) => p.items)
}

async function loadOrderCostItems(dateFrom: string, dateTo: string): Promise<OrderCostItem[]> {
  // ShipGoods caps per_page at 100 and takes ~6 s a page, so after page 1 (which gives total_pages)
  // the other pages are fetched at the same time (sgFetch keeps it to SG_MAX_PARALLEL at once).
  // One by one, 30 days (10 pages) took ~65 s and Vercel stopped the request at 30 s.
  const page = async (n: number): Promise<{ items: OrderCostItem[]; total: number }> => {
    const params = new URLSearchParams({ date_from: dateFrom, date_to: dateTo, per_page: "100", page: String(n) })
    const res = await sgFetch(`${BASE}/analytics/order-cost-items?${params}`, sgHeaders())
    if (!res.ok) throw new Error(`Shipgoods cost-items: ${res.status}`)
    const json = await res.json()
    return { items: json.data?.list ?? [], total: json.data?.pagination?.total_pages ?? 1 }
  }
  const first = await page(1)
  const total = Math.min(first.total, 60)
  const rest = await Promise.all(Array.from({ length: Math.max(0, total - 1) }, (_, i) => page(i + 2)))
  return [first, ...rest].flatMap((p) => p.items)
}

export function fetchProducts(): Promise<SGProduct[]> {
  return shared("products", 5 * 60_000, loadProducts)
}

async function loadProducts(): Promise<SGProduct[]> {
  // Same as cost items: 100 per page whatever is asked, so follow total_pages (stopping at "fewer
  // than 200" read only the first 100 of ~600 products)
  const page = async (n: number): Promise<{ items: SGProduct[]; total: number }> => {
    const res = await sgFetch(`${BASE}/products?${new URLSearchParams({ per_page: "100", page: String(n) })}`, sgHeaders())
    if (!res.ok) throw new Error(`Shipgoods products: ${res.status}`)
    const json = await res.json()
    return { items: json.data?.list ?? json.data ?? [], total: json.data?.pagination?.total_pages ?? 1 }
  }
  const first = await page(1)
  const total = Math.min(first.total, 40)
  const rest = await Promise.all(Array.from({ length: Math.max(0, total - 1) }, (_, i) => page(i + 2)))
  return [first, ...rest].flatMap((p) => p.items)
}

export async function fetchSummary() {
  const res = await sgFetch(`${BASE}/analytics/summary`, sgHeaders())
  if (!res.ok) throw new Error(`Shipgoods summary: ${res.status}`)
  const json = await res.json()
  return json.data
}

export interface SGTracking {
  tracking_number: string
  carrier: string
  tracking_url: string
  items: { variant_id: string; quantity: number }[]
}

export interface SGOrder {
  order_id: string
  external_order_no: string
  shop_admin_id: number
  status: string
  quote_pending: boolean
  shipping_method: string
  currency: string
  amounts: {
    product_total: number
    shipping: number | null
    total: number | null
    charged: number | null
  }
  trackings: SGTracking[]
  created_at: string
  updated_at: string
}

export function fetchOrders(updatedSince: string): Promise<SGOrder[]> {
  return shared(`orders|${updatedSince}`, 2 * 60_000, () => loadOrders(updatedSince))
}

async function loadOrders(updatedSince: string): Promise<SGOrder[]> {
  // Page 1 gives total_pages, then the other pages are read side by side (sgFetch keeps it to SG_MAX_PARALLEL at once
  // and retries a 429). One page after another (~6 s each) made the Daily Report wait ~26 s (dashboard check,
  // 16 Dec 2026). Same rows, in page order.
  const page = async (n: number): Promise<{ items: SGOrder[]; total: number }> => {
    const params = new URLSearchParams({ updated_since: updatedSince, per_page: "100", page: String(n) })
    const res = await sgFetch(`${BASE}/orders?${params}`, sgHeaders())
    if (!res.ok) throw new Error(`Shipgoods orders: ${res.status}`)
    const json = await res.json()
    return { items: json.data?.list ?? [], total: json.data?.pagination?.total_pages ?? 1 }
  }
  const first = await page(1)
  if (!first.items.length) return []
  const total = Math.min(first.total, 100)
  const rest = await Promise.all(Array.from({ length: Math.max(0, total - 1) }, (_, i) => page(i + 2)))
  return [first, ...rest].flatMap((p) => p.items)
}

export async function fetchBilledCosts(
  dateFrom: string,
  dateTo: string
): Promise<Map<string, number>> {
  const token = process.env.SHIPGOODS_TOKEN
  if (!token) return new Map()

  const map = new Map<string, number>()
  let page = 1
  while (true) {
    const params = new URLSearchParams({
      date_from: dateFrom,
      date_to: dateTo,
      per_page: "100",
      page: String(page),
    })
    const res = await sgFetch(`${BASE}/analytics/order-costs?${params}`, { Authorization: `Bearer ${token}` })
    if (!res.ok) break
    const json = await res.json()
    const items: ShipgoodsCostItem[] = json.data?.list ?? []
    if (items.length === 0) break
    for (const item of items) {
      const existing = map.get(item.order_id) || 0
      map.set(item.order_id, existing + Math.abs(item.amount || 0))
    }
    const totalPages = json.data?.pagination?.total_pages ?? 1
    if (page >= totalPages) break
    page++
  }
  return map
}

export function resolveStore(shopAdminId: number): string {
  return SHIPGOODS_SHOP_MAP[shopAdminId] || SHIPGOODS_OTHER_SHOPS[shopAdminId] || `Shop #${shopAdminId}`
}

export async function syncProductCatalog(): Promise<{ synced: number; error: string | null }> {
  const { getServiceClient } = await import("@/lib/supabase")
  const db = getServiceClient()
  const products = await fetchProducts()
  if (!products.length) return { synced: 0, error: "No products returned" }

  const now = new Date().toISOString()
  const rows = products.map((p) => ({
    sg_product_id: String(p.product_id),
    sg_variant_id: String(p.variant_id),
    name: p.name,
    variant_name: p.variant_name || null,
    unit_price_usd: Number(p.unit_price) || 0,
    countries: p.countries || [],
    stock: p.stock ?? 0,
    sg_updated_at: p.updated_at || null,
    synced_at: now,
  }))

  const BATCH = 200
  let synced = 0
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH)
    const { error } = await db
      .from("sg_product_catalog")
      .upsert(batch, { onConflict: "sg_product_id,sg_variant_id" })
    if (error) return { synced, error: error.message }
    synced += batch.length
  }
  return { synced, error: null }
}

export async function getProductCatalogPrices(): Promise<Map<string, number>> {
  const { getServiceClient } = await import("@/lib/supabase")
  const db = getServiceClient()
  const { data } = await db
    .from("sg_product_catalog")
    .select("name,unit_price_usd")
    .gt("unit_price_usd", 0)
  const map = new Map<string, number>()
  for (const row of (data || []) as { name: string; unit_price_usd: number }[]) {
    map.set(row.name.toLowerCase().trim(), Number(row.unit_price_usd))
  }
  return map
}
