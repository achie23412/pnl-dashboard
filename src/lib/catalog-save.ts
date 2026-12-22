// May this product catalog answer be saved for 15 minutes? Not when a part it can't do without was not read: then the last
// complete copy stays (audit, 22 Dec 2026: Google's spend failed once, and every product had €0 ad spend for 15 minutes).
// Other failed parts (e.g. ShipGoods slow) are saved: the answer names them in `errors`. Tests: tests/catalog-save.test.mjs.
export const CATALOG_PARTS = { spend: "Google product spend", refunds: "Refunds per product", own: "Our own products", fees: "Break-even ROAS", usadrop: "COGS" } as const

const notRead = (errors: string[] | undefined, parts: string[]) => (errors || []).some((e) => parts.some((part) => e.startsWith(`${part}: `)))

// No price advice for the Google stores without Google's spend per product, the media buyer fee, the USAdrop prices or which
// stores are on USAdrop: a product to draft got a price change, or advice on a wrong break-even or cost (audit, 22 Dec 2026)
export const noGoogleAdvice = (body: { errors?: string[] }) => notRead(body.errors, [CATALOG_PARTS.spend, CATALOG_PARTS.fees, CATALOG_PARTS.usadrop])

export function catalogNotComplete(body: { errors?: string[]; incomplete_sales?: string[] }): boolean {
  const errors = body.errors || []
  if (notRead(errors, Object.values(CATALOG_PARTS))) return true
  // Shopify was too busy for a store's orders (owner, 19 Dec 2026); no access (HTTP 40x) stays that way, so that is saved
  return !!body.incomplete_sales?.length && errors.some((e) => /: Shopify orders /.test(e) && !/HTTP 40[0-4]/.test(e))
}

// Google's spend per product was not read: the one line a page shows instead of "no products" or €0 ad spend. null = read
export function spendNotRead(body: { errors?: string[] }): string | null {
  const start = `${CATALOG_PARTS.spend}: `
  const e = (body.errors || []).find((x) => x.startsWith(start))
  return e ? `Google's ad spend per product could not be read just now (${e.slice(start.length)}). Click Refresh in a minute.` : null
}
