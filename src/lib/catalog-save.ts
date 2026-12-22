// May this product catalog answer be saved for 15 minutes? Not when a part it can't do without was not read: then the last
// complete copy stays (audit, 22 Dec 2026: Google's spend failed once, and every product had €0 ad spend for 15 minutes).
// Other failed parts (e.g. ShipGoods slow) are saved: the answer names them in `errors`. Tests: tests/catalog-save.test.mjs.
export const CATALOG_PARTS = { spend: "Google product spend", refunds: "Refunds per product", own: "Our own products" } as const

export function catalogNotComplete(body: { errors?: string[]; incomplete_sales?: string[] }): boolean {
  const errors = body.errors || []
  if (errors.some((e) => Object.values(CATALOG_PARTS).some((part) => e.startsWith(`${part}: `)))) return true
  // Shopify was too busy for a store's orders (owner, 19 Dec 2026); no access (HTTP 40x) stays that way, so that is saved
  return !!body.incomplete_sales?.length && errors.some((e) => /: Shopify orders /.test(e) && !/HTTP 40[0-4]/.test(e))
}
