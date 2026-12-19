// The product half of the menu search, kept apart so it can be tested without Shopify.
export type ProductHit = { store: string; title: string; live: boolean; url: string }

const words = (q: string) => q.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f\s-]/g, " ").split(/\s+/).filter((w) => w.length > 1)

// Shopify's product search: every word must start a word in the title ("puff jack" finds "Puffer Jacket")
export const productQuery = (q: string) => words(q).map((w) => `title:${w}*`).join(" AND ")

// "puffer jacket" also finds orders that contain one. Orders come first only when the search is an order number, a
// customer or an email; otherwise the products do.
export function productsFirst(q: string, orders: { order: string; customer: string | null }[], products: number): boolean {
  if (!products) return false
  const w = words(q)
  return !orders.some((o) => w.some((x) => (o.customer || "").toLowerCase().split(/\s+/).some((n) => n.startsWith(x)) || o.order.replace(/\D/g, "").startsWith(x)))
}

// Live products first, then titles that start with the first word, then A to Z
export function rankProducts(list: ProductHit[], q: string): ProductHit[] {
  const first = words(q)[0] || ""
  const score = (p: ProductHit) => (p.live ? 0 : 2) + (p.title.toLowerCase().startsWith(first) ? 0 : 1)
  return [...list].sort((a, b) => score(a) - score(b) || a.title.localeCompare(b.title))
}
