// Product sales a page may use. A store whose Shopify sales came back incomplete is left out: no number is better than
// one that is too low (owner, 19 Dec 2026, after a good seller was advised as a draft). Product Actions has its own
// version of this rule in product-alerts.ts (incompleteStores).
export interface UsableSales<P> { products: P[]; missing: string[]; loaded: boolean }

export function completeSales<P extends { store: string }>(d: { products?: P[]; incomplete_sales?: string[] } | null | undefined): UsableSales<P> {
  if (!Array.isArray(d?.products)) return { products: [], missing: [], loaded: false }
  const missing = d!.incomplete_sales || []
  return { products: d!.products!.filter((p) => !missing.includes(p.store)), missing, loaded: true }
}

/** One line for the page. `then` = what the page leaves out because of it. */
export const missingSalesText = (names: string[], then: string) =>
  names.length ? `Shopify didn't give all sales of ${names.join(", ")} just now, so ${then}. It tries again by itself.` : `The sales didn't load, so ${then}. It tries again by itself.`
