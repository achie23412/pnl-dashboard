// Owner rule (11 Dec 2026): a sale may never show more than 70% off. compare-at may be at most price ÷ 0.3;
// a higher one is LOWERED to the cap (x.95 ending), never raised. Also: every variant of a product has one price.
export const MAX_OFF = 0.7

// Highest allowed compare-at for a price, ending in .95 (49.95 → 165.95 = 69.9% off)
export const compareAtCap = (price: number) => Math.floor(price / (1 - MAX_OFF)) - 0.05

// The compare-at a variant should have at this price: kept while higher and within 70%, lowered to the cap when
// over, cleared (null) when it isn't higher than the price. Never raised.
export function cappedCompareAt(price: number, compareAt: number | null | undefined): number | null {
  const c = Number(compareAt) || 0
  if (c <= price + 0.005) return null
  return Math.min(c, compareAtCap(price))
}

export const offPct = (price: number, compareAt: number | null | undefined) => {
  const c = Number(compareAt) || 0
  return c > price ? (1 - price / c) * 100 : 0
}
