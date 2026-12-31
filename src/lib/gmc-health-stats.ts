// Last-30-day Google spend (Windsor, EUR) and Shopify sales (units, revenue converted to EUR)
// per product for the Google stores, for the GMC Health disapproved list and Google Ads Scaling.
import { fetchGoogleProductSpend } from "./windsor"
import { fetchLatestEurRates, STORE_CURRENCY } from "./currency"
import { SHOPIFY_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { paidOrders, shopifyOrdersPage } from "./shopify-orders"
import { lineDiscount, type ApiOrder } from "./store-sales"
import { joinStats, type StatsRead, type StoreSales } from "./product-stats"
import { GMC_STORES, amsterdamDay, addDays } from "./gmc-health"

// All orders of the period or an error: half the sales is never an answer (audit, 22 Dec 2026: a Shopify error used to stop
// the reading without a word, and the products looked like 0 sales). Shopify busy = wait as long as it asks, till `deadline`.
async function storeSales(store: string, from: string, to: string, eurPer: number, deadline: number): Promise<StoreSales> {
  const out: StoreSales = {}
  const cfg = SHOPIFY_STORES[store]
  const token = cfg ? await getShopifyToken(cfg.domain, cfg.envKey) : null
  if (!cfg || !token) throw new Error(`${store}: no Shopify access to read sales`)
  let url: string | null = `https://${cfg.domain}/admin/api/2024-10/orders.json?status=any&created_at_min=${from}T00:00:00Z&created_at_max=${to}T23:59:59Z&limit=250&fields=id,created_at,line_items,cancelled_at,refunds,total_price,currency`
  const named = (e: unknown): never => { throw new Error(`${store}: ${e instanceof Error ? e.message : String(e)}`) }
  for (let pages = 0; url && pages < 40; pages++) {
    const res: Response = await shopifyOrdersPage(url, token, deadline).catch(named)
    const data = await res.json()
    // Without the items a customer never paid (31 Dec 2026)
    for (const o of await paidOrders((data.orders || []) as ApiOrder[], cfg.domain, token, deadline).catch(named)) {
      if (o.cancelled_at) continue
      for (const li of o.line_items || []) {
        if (!li.product_id) continue
        const k = String(li.product_id)
        const s = out[k] || (out[k] = { units: 0, revenue_eur: 0 })
        const qty = Number(li.quantity) || 0
        s.units += qty
        s.revenue_eur += ((parseFloat(li.price) || 0) * qty - lineDiscount({ ...li, quantity: qty })) / eurPer // after discount
      }
    }
    const next = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)
    url = next ? next[1] : null
  }
  if (url) throw new Error(`${store}: too many orders to check in one go`)
  return out
}

// Units sold per Shopify product id in the last 30 days, all orders read or an error (no guesses)
export async function storeUnits30d(store: string): Promise<Record<string, number>> {
  const to = amsterdamDay()
  const m = await storeSales(store, addDays(to, -29), to, 1, Date.now() + 30_000)
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.units]))
}

// Everything that could be read, with what could not (product-stats.ts)
export async function productStats30d(): Promise<StatsRead> {
  const to = amsterdamDay()
  const from = addDays(to, -29)
  const deadline = Date.now() + 25_000
  const rates = await fetchLatestEurRates()
  const eurPer = (store: string) => (STORE_CURRENCY[store] === "USD" ? rates.USD : STORE_CURRENCY[store] === "GBP" ? rates.GBP : STORE_CURRENCY[store] === "AUD" ? rates.AUD : 1)
  let spendError: string | null = null
  const [spend, sales] = await Promise.all([
    fetchGoogleProductSpend(from, to).catch((e) => { spendError = e instanceof Error ? e.message : String(e); return null }),
    Promise.all(GMC_STORES.map((s) => storeSales(s, from, to, eurPer(s), deadline).catch((e): null => { console.error("product stats, sales not read:", e instanceof Error ? e.message : String(e)); return null }))),
  ])
  return joinStats(Object.fromEntries(GMC_STORES.map((s, i) => [s, sales[i]])), spend, spendError)
}
