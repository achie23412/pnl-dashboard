// Google ad spend and Shopify sales per product over 30 days, put together. A store whose sales could not all be read is
// named and left out: it used to count as 0 sales, so Google Ads Scaling said "Exclude" for good products (audit, 22 Dec
// 2026). The reading itself is in gmc-health-stats.ts. Tests: tests/product-stats.test.mjs.
export interface ProductStats { spend: number; units: number; revenue_eur: number }
export type StoreSales = Record<string, { units: number; revenue_eur: number }> // per Shopify product id
export interface StatsRead {
  stats: Record<string, ProductStats> // "<store>|<shopify product id>"
  unread: string[] // stores whose Shopify sales could not all be read: nothing of them is in `stats`
  spendError: string | null // Google's spend per product was not read: every `spend` is 0 and means nothing
}

/** sales: one entry per store, null = not all of its orders could be read. spend: null = not read. */
export function joinStats(sales: Record<string, StoreSales | null>, spend: { store: string; productId: string; spend: number }[] | null, spendError: string | null = null): StatsRead {
  const stats: Record<string, ProductStats> = {}
  const get = (k: string) => stats[k] || (stats[k] = { spend: 0, units: 0, revenue_eur: 0 })
  for (const r of spend || []) if (sales[r.store]) get(`${r.store}|${r.productId}`).spend += r.spend
  for (const [store, m] of Object.entries(sales)) for (const pid of Object.keys(m || {})) {
    const s = get(`${store}|${pid}`)
    s.units += m![pid].units
    s.revenue_eur += m![pid].revenue_eur
  }
  return { stats, unread: Object.keys(sales).filter((s) => !sales[s]), spendError: spend ? null : spendError || "not read" }
}

/** Units sold of one product in the 30 days. null = the store's sales were not read: unknown, never 0. */
export function unitsIn30Days(read: StatsRead, store: string, productId: string): number | null {
  if (read.unread.includes(store)) return null
  return read.stats[`${store}|${productId}`]?.units ?? 0
}

/** What was not read, in one line for the page; null = everything was. */
export function unreadText(read: StatsRead): string | null {
  return [read.unread.length ? `Shopify didn't give all sales of ${read.unread.join(", ")}` : "", read.spendError ? `Google ad spend per product: ${read.spendError}` : ""].filter(Boolean).join(" · ") || null
}
