// The product half of the menu search, kept apart so it can be tested without Shopify.
export type ProductHit = { store: string; title: string; live: boolean; url: string }

const words = (q: string) => q.toLowerCase().replace(/[^a-z0-9\u00c0-\u024f\s-]/g, " ").split(/\s+/).filter((w) => w.length > 1)

// Shopify's product search: every word must start a word in the title ("puff jack" finds "Puffer Jacket")
export const productQuery = (q: string) => words(q).map((w) => `title:${w}*`).join(" AND ")

// Live products first, then titles that start with the first word, then A to Z
export function rankProducts(list: ProductHit[], q: string): ProductHit[] {
  const first = words(q)[0] || ""
  const score = (p: ProductHit) => (p.live ? 0 : 2) + (p.title.toLowerCase().startsWith(first) ? 0 : 1)
  return [...list].sort((a, b) => score(a) - score(b) || a.title.localeCompare(b.title))
}
