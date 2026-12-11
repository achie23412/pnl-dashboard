// Owner rules (11 Dec 2026): every variant of a product has one price; a sale may never show more than 70% off
// (compare-at at most price ÷ 0.3, x.95 ending); and when the price changes, the compare-at moves WITH it so the
// "% off" stays the same ("make the compare at price go with it so it stays the same").
// Risk flag (MARKETING_PSYCHOLOGY.md DP-05, High): raising a "was" price you never charged can break EU (lowest
// price of the last 30 days) and US former-price rules. The owner chose this; it is not legal advice.
export const MAX_OFF = 0.7

// Highest allowed compare-at for a price, ending in .95 (49.95 → 165.95 = 69.9% off)
export const compareAtCap = (price: number) => Math.floor(price / (1 - MAX_OFF)) - 0.05

// x.95 ending, the nearest one
const end95 = (n: number) => Math.max(0.95, Math.round(n) - 0.05)

// The compare-at after a price change from oldPrice to newPrice: same % off as now (compare-at moves with the
// price), at most 70% off, null when there is no sale now (compare-at empty or not higher than the old price).
export function followCompareAt(oldPrice: number, compareAt: number | null | undefined, newPrice: number): number | null {
  const c = Number(compareAt) || 0
  if (!(oldPrice > 0) || c <= oldPrice + 0.005) return null
  let next = end95(newPrice * (c / oldPrice))
  next = Math.min(next, compareAtCap(newPrice))
  return next > newPrice + 0.005 ? next : null
}

// Only the 70% cap, no move (imports): kept while higher and within 70%, lowered to the cap when over,
// cleared (null) when it isn't higher than the price.
export function cappedCompareAt(price: number, compareAt: number | null | undefined): number | null {
  const c = Number(compareAt) || 0
  if (c <= price + 0.005) return null
  return Math.min(c, compareAtCap(price))
}

export const offPct = (price: number, compareAt: number | null | undefined) => {
  const c = Number(compareAt) || 0
  return c > price ? (1 - price / c) * 100 : 0
}
