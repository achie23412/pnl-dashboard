// Status, price and compare-at of many products in Shopify, 100 per call (Check all quotes on Product Launch, our price
// now on Ready for Quotation). Key = store|product id; null = not in Shopify any more; an Error = that group couldn't be
// read (its rows say so, the others go on). variants = the first one; priceRangeV2 = lowest and highest of all sizes.
import { shopifyGql } from "@/lib/gmc-health"

type Amount = { amount: string }
export type FirstPrice = {
  status: string
  variants: { nodes: { price: string; compareAtPrice: string | null }[] }
  priceRangeV2?: { minVariantPrice: Amount; maxVariantPrice: Amount }
}
export const pidOf = (id: string | null) => String(id).split("/").pop()!

export async function readFirstPrices(list: { store: string; shopify_product_id: string | null }[]): Promise<Map<string, FirstPrice | null | Error>> {
  const out = new Map<string, FirstPrice | null | Error>()
  await Promise.all(Array.from(new Set(list.map((j) => j.store))).map(async (store) => {
    const pids = Array.from(new Set(list.filter((j) => j.store === store).map((j) => pidOf(j.shopify_product_id))))
    for (let i = 0; i < pids.length; i += 100) {
      const part = pids.slice(i, i + 100)
      try {
        const d = await shopifyGql<{ nodes: (FirstPrice | null)[] }>(store, `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { status variants(first: 1) { nodes { price compareAtPrice } } priceRangeV2 { minVariantPrice { amount } maxVariantPrice { amount } } } } }`, { ids: part.map((p) => `gid://shopify/Product/${p}`) })
        part.forEach((p, k) => out.set(`${store}|${p}`, d.nodes[k] ?? null))
      } catch (e) { for (const p of part) out.set(`${store}|${p}`, e instanceof Error ? e : new Error(String(e))) }
    }
  }))
  return out
}
