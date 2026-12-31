// Facts per Google product (server only): spend, clicks, sales, revenue and ROAS over 7 / 14 / 30 days.
// Google spend from Windsor (EUR) + Shopify orders (converted to EUR). Shared by the Drafting System and
// the change priority ranking, so both use the same numbers. Cached 10 minutes.
import { fetchGoogleProductDaily } from "@/lib/windsor"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { STORE_CURRENCY, fetchLatestEurRatesStrict } from "@/lib/currency"
import { lineDiscount, type ApiOrder } from "@/lib/store-sales"
import { paidOrders } from "@/lib/shopify-orders"

export const GOOGLE_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
const round2 = (n: number) => Math.round(n * 100) / 100

export interface ProductMetrics {
  spend_7d: number; spend_14d: number; spend_30d: number
  clicks_7d: number; clicks_14d: number; clicks_30d: number
  cpc_30d: number
  sales_7d: number; sales_14d: number; sales_30d: number
  revenue_7d: number; revenue_14d: number; revenue_30d: number
  roas_7d: number; roas_14d: number; roas_30d: number
}
export interface ProductFactsRow { store: string; id: string; title: string; metrics: ProductMetrics }

interface SalesAccum {
  sales_7d: number; sales_14d: number; sales_30d: number
  revenue_7d: number; revenue_14d: number; revenue_30d: number
  title: string
}

// Pages of 250 orders read per store (10 = 2,500 orders in 30 days); more = not complete, said so
const MAX_PAGES = 10

// incomplete = why not every order of the 30 days was read (audit, 20 Dec 2026: a Shopify 429/5xx or the old 10-page
// cap used to stop the reading without a word, so selling products looked like "0 sales in 14 days" → "Draft now")
async function fetchStoreSales(
  store: string,
  from30: string,
  from14: string,
  from7: string,
  to: string,
): Promise<{ sales: Map<string, SalesAccum>; incomplete: string | null }> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) return { sales: new Map(), incomplete: "not set up in the dashboard" }
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) return { sales: new Map(), incomplete: "no Shopify token" }

  const byProduct = new Map<string, SalesAccum>()
  let url: string | null =
    `https://${cfg.domain}/admin/api/2024-10/orders.json?status=any&created_at_min=${from30}T00:00:00Z&created_at_max=${to}T23:59:59Z&limit=250&fields=id,created_at,line_items,cancelled_at,refunds,total_price,currency`
  let pages = 0

  while (url) {
    if (pages >= MAX_PAGES) return { sales: byProduct, incomplete: `more than ${MAX_PAGES * 250} orders in 30 days` }
    pages++
    let res: Response = await fetch(url, {
      headers: { "X-Shopify-Access-Token": token },
      signal: AbortSignal.timeout(15000),
    })
    // Shopify busy: wait as long as it asks (max 4 s) and try once more
    if (res.status === 429 || res.status >= 500) {
      const wait = Math.min(4000, (Number(res.headers.get("retry-after")) || 2) * 1000)
      await new Promise((r) => setTimeout(r, wait))
      res = await fetch(url, { headers: { "X-Shopify-Access-Token": token }, signal: AbortSignal.timeout(15000) })
    }
    if (!res.ok) return { sales: byProduct, incomplete: `Shopify orders HTTP ${res.status}` }
    const data = await res.json()
    // Without the items a customer never paid (31 Dec 2026); not answered = this store's sales are not complete
    for (const order of await paidOrders((data.orders || []) as ApiOrder[], cfg.domain, token, Date.now() + 15_000)) {
      if (order.cancelled_at) continue
      const d = order.created_at.slice(0, 10)
      for (const item of order.line_items) {
        if (!item.product_id) continue
        const key = String(item.product_id)
        const s = byProduct.get(key) || { sales_7d: 0, sales_14d: 0, sales_30d: 0, revenue_7d: 0, revenue_14d: 0, revenue_30d: 0, title: "" }
        const qty = item.quantity
        const rev = parseFloat(item.price) * qty - lineDiscount(item) // after discount, like product-catalog (audit, 22 Dec 2026)
        s.sales_30d += qty
        s.revenue_30d += rev
        if (d >= from14) { s.sales_14d += qty; s.revenue_14d += rev }
        if (d >= from7) { s.sales_7d += qty; s.revenue_7d += rev }
        if (!s.title) s.title = item.title
        byProduct.set(key, s)
      }
    }
    const link = res.headers.get("link")
    const next = link?.match(/<([^>]+)>;\s*rel="next"/)
    url = next ? next[1] : null
  }
  return { sales: byProduct, incomplete: null }
}


let cache: { at: number; ttl: number; rows: ProductFactsRow[]; errors: string[]; incomplete: string[] } | null = null

// incomplete = stores whose sales (or ROAS) could not all be worked out: no draft or price advice for them (the same
// rule as product-catalog's incomplete_sales). Their reason is in errors too.
export async function googleProductMetrics(): Promise<{ rows: ProductFactsRow[]; errors: string[]; incomplete: string[] }> {
  if (cache && Date.now() - cache.at < cache.ttl) return { rows: cache.rows, errors: cache.errors, incomplete: cache.incomplete }
  const from30 = day(29)
  const from14 = day(13)
  const from7 = day(6)
  const to = day(0)
  const errors: string[] = []
  const incomplete = new Set<string>()

  const [dailyData, fx, ...storeSales] = await Promise.all([
    fetchGoogleProductDaily(from30, to),
    // Today's ECB rate or null (audit, 20 Dec 2026): never a guessed rate in ROAS
    fetchLatestEurRatesStrict().catch((e) => {
      errors.push(e instanceof Error ? e.message : String(e))
      return null
    }),
    ...GOOGLE_STORES.map((s) =>
      fetchStoreSales(s, from30, from14, from7, to).catch((e) => ({ sales: new Map<string, SalesAccum>(), incomplete: e instanceof Error ? e.message : String(e) })),
    ),
  ])

  const salesByStore: Record<string, Map<string, SalesAccum>> = {}
  GOOGLE_STORES.forEach((s, i) => {
    const r = storeSales[i] as { sales: Map<string, SalesAccum>; incomplete: string | null }
    salesByStore[s] = r.sales
    if (r.incomplete) { incomplete.add(s); errors.push(`${s}: sales not complete (${r.incomplete})`) }
    // Revenue in GBP/USD/AUD needs the ECB rate for ROAS: without it this store's facts are left out, not guessed
    if (!fx && (STORE_CURRENCY[s] || "EUR") !== "EUR") { incomplete.add(s); errors.push(`${s}: no ROAS, the ECB rate wasn't read`) }
  })
  // Shopify revenue is in store currency, Google spend in EUR: convert revenue to EUR for ROAS
  const toEur = (store: string, n: number) => {
    const cur = STORE_CURRENCY[store] || "EUR"
    return cur === "EUR" ? n : n / (fx as Record<string, number>)[cur]
  }

  const products = new Map<string, { store: string; id: string; title: string; days: { date: string; spend: number; clicks: number }[] }>()
  for (const d of dailyData) {
    const key = `${d.store}|${d.productId}`
    const p = products.get(key) || { store: d.store, id: d.productId, title: d.title, days: [] }
    p.days.push({ date: d.date, spend: d.spend, clicks: d.clicks })
    if (d.title && !p.title) p.title = d.title
    products.set(key, p)
  }

  const rows: ProductFactsRow[] = []
  for (const p of Array.from(products.values())) {
    if (!fx && (STORE_CURRENCY[p.store] || "EUR") !== "EUR") continue // no ECB rate: no ROAS for this store (see above)
    const sales = salesByStore[p.store]?.get(p.id) || { sales_7d: 0, sales_14d: 0, sales_30d: 0, revenue_7d: 0, revenue_14d: 0, revenue_30d: 0, title: "" }
    const title = p.title || sales.title || `Product ${p.id}`

    const spend_7d = p.days.filter((d) => d.date >= from7).reduce((a, d) => a + d.spend, 0)
    const spend_14d = p.days.filter((d) => d.date >= from14).reduce((a, d) => a + d.spend, 0)
    const spend_30d = p.days.reduce((a, d) => a + d.spend, 0)
    const clicks_7d = p.days.filter((d) => d.date >= from7).reduce((a, d) => a + d.clicks, 0)
    const clicks_14d = p.days.filter((d) => d.date >= from14).reduce((a, d) => a + d.clicks, 0)
    const clicks_30d = p.days.reduce((a, d) => a + d.clicks, 0)

    if (spend_30d < 1) continue

    const rev7 = toEur(p.store, sales.revenue_7d)
    const rev14 = toEur(p.store, sales.revenue_14d)
    const rev30 = toEur(p.store, sales.revenue_30d)
    const metrics: ProductMetrics = {
      spend_7d: round2(spend_7d),
      spend_14d: round2(spend_14d),
      spend_30d: round2(spend_30d),
      clicks_7d, clicks_14d, clicks_30d,
      cpc_30d: clicks_30d > 0 ? round2(spend_30d / clicks_30d) : 0,
      sales_7d: sales.sales_7d,
      sales_14d: sales.sales_14d,
      sales_30d: sales.sales_30d,
      revenue_7d: round2(rev7),
      revenue_14d: round2(rev14),
      revenue_30d: round2(rev30),
      roas_7d: spend_7d > 0 ? round2(rev7 / spend_7d) : 0,
      roas_14d: spend_14d > 0 ? round2(rev14 / spend_14d) : 0,
      roas_30d: spend_30d > 0 ? round2(rev30 / spend_30d) : 0,
    }

    rows.push({ store: p.store, id: p.id, title, metrics })
  }
  // An incomplete answer is kept 2 minutes only, so the next look soon tries Shopify again
  cache = { at: Date.now(), ttl: incomplete.size ? 2 * 60 * 1000 : 10 * 60 * 1000, rows, errors, incomplete: Array.from(incomplete) }
  return { rows, errors, incomplete: Array.from(incomplete) }
}
