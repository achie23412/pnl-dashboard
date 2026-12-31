// Every variant of one product with its name and colour, straight from Shopify. All pages: a blazer in 29 colours has more
// than the 250 variants one answer gives (C&C, 31 Dec 2026).
import { SHOPIFY_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { gql } from "./shopify-direct"
import { colourOf } from "./supplier-stock-words"

const QUERY = `query($id: ID!, $after: String) { product(id: $id) { title variants(first: 250, after: $after) { nodes { legacyResourceId title selectedOptions { name value } } pageInfo { hasNextPage endCursor } } } }`
type Page = { product: { title: string; variants: { nodes: { legacyResourceId: string; title: string; selectedOptions: { name: string; value: string }[] }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null }
export type ProductVariants = { title: string; variants: { id: string; title: string; colour: string | null }[] } // colour null = no colour option

/** null = the product no longer exists in Shopify. */
export async function productVariants(store: string, productId: string): Promise<ProductVariants | null> {
  const cfg = SHOPIFY_STORES[store]
  const token = cfg && (await getShopifyToken(cfg.domain, cfg.envKey))
  if (!token) throw new Error(`${store}: no Shopify token`)
  const out: ProductVariants = { title: "", variants: [] }
  for (let after: string | null = null; ;) {
    const d: Page = await gql<Page>(cfg.domain, token, QUERY, { id: `gid://shopify/Product/${productId}`, after })
    if (!d.product) return null
    out.title = d.product.title
    out.variants.push(...d.product.variants.nodes.map((v) => ({ id: v.legacyResourceId, title: v.title, colour: colourOf(v.selectedOptions)?.value || null })))
    const page: Page["product"] = d.product
    if (!page.variants.pageInfo.hasNextPage) return out
    after = page.variants.pageInfo.endCursor
  }
}
