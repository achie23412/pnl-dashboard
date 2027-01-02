// Reads what scaling-marks.ts puts on the products of Google Ads Scaling: photo and status from Shopify, what is excluded
// already from Google Ads. Only for the products on the page, so it takes about a second.
import { unstable_cache } from "next/cache"
import { SHOPIFY_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { gql } from "./shopify-direct"
import { withTimeLimit } from "./time-limit"
import { excludedOf } from "./google-exclude"
import { variantOf, withMarks, type ShopMark } from "./scaling-marks"
import type { ScalingData, StoreScaling } from "./google-scaling"

const PHOTO = "image { url(transform: { maxWidth: 600 }) }"
const QUERY = `query($ids: [ID!]!) { nodes(ids: $ids) {
  ... on Product { legacyResourceId status variantsCount { count } featuredMedia { preview { ${PHOTO} } } }
  ... on ProductVariant { legacyResourceId title ${PHOTO} } } }`
type Node = { legacyResourceId: string; title?: string; status?: string; variantsCount?: { count: number } | null; featuredMedia?: { preview: { image: { url: string } | null } | null } | null; image?: { url: string } | null } | null
type Shop = { products: Record<string, ShopMark>; photos: Record<string, string>; names: Record<string, string> }

// Kept 10 minutes; "listings" = emptied after every change the dashboard makes in Shopify, so a draft shows at once
const shopMarks = unstable_cache(async (store: string, products: string, variants: string): Promise<Shop> => {
  const cfg = SHOPIFY_STORES[store]
  const token = cfg && (await getShopifyToken(cfg.domain, cfg.envKey))
  if (!token) throw new Error(`${store}: no Shopify token`)
  const ids = [...products.split(",").map((x) => `gid://shopify/Product/${x}`), ...variants.split(",").map((x) => `gid://shopify/ProductVariant/${x}`)]
  const parts: string[][] = []
  for (let i = 0; i < ids.length; i += 100) parts.push(ids.slice(i, i + 100))
  const out: Shop = { products: {}, photos: {}, names: {} }
  for (const nodes of await Promise.all(parts.map((p) => gql<{ nodes: Node[] }>(cfg.domain, token, QUERY, { ids: p })))) {
    for (const n of nodes.nodes) {
      if (n?.status) out.products[n.legacyResourceId] = { image: n.featuredMedia?.preview?.image?.url || null, status: n.status.toLowerCase(), variants: n.variantsCount?.count ?? 0 }
      else if (n) {
        if (n.image) out.photos[n.legacyResourceId] = n.image.url
        if (n.title && n.title !== "Default Title") out.names[n.legacyResourceId] = n.title
      }
    }
  }
  return out
}, ["scaling-marks-v2"], { revalidate: 600, tags: ["listings"] })

async function markStore(s: StoreScaling): Promise<StoreScaling> {
  const colours = (s.exclude || []).flatMap((p) => p.items || []) // the Item IDs of the colours on the Exclude list
  const recheck = (s.recheck || []).map((p) => p.itemId)
  const say = (what: string) => (e: unknown) => { console.error(`Google Ads Scaling, ${s.store}, ${what}:`, e instanceof Error ? e.message : String(e)); return null }
  const ask = Array.from(new Set([...colours, ...recheck]))
  const seen = ask.length ? await withTimeLimit(excludedOf(s.store, ask), 8000).catch(say("exclusions not read")) : { excluded: [], unsure: [], campaigns: [] }
  // First what is excluded: Re-check only keeps those (2 Jan 2027), so the others need no photo
  const off = new Set(seen?.excluded || [])
  const rows = [...(s.exclude || []), ...(s.optimise || []), ...(s.recheck || []).filter((p) => off.has(p.itemId)), ...(s.winners || [])]
  if (!rows.length && !recheck.length) return s
  const list = (f: (p: (typeof rows)[number]) => string) => Array.from(new Set(rows.map(f))).filter((x) => /^\d+$/.test(x)).sort().join(",")
  const shop = rows.length ? await withTimeLimit(shopMarks(s.store, list((p) => p.productId), list((p) => variantOf(p.itemId))), 8000).catch(say("photos not read")) : { products: {}, photos: {}, names: {} }
  return withMarks(s, { products: shop?.products || null, photos: shop?.photos || {}, names: shop?.names, excluded: seen?.excluded || null, unsure: seen?.unsure, campaigns: seen?.campaigns })
}
/** The saved or new numbers of the page with today's photos, statuses and exclusions on them. */
export async function markScaling<T extends Pick<ScalingData, "stores">>(data: T): Promise<T> {
  return { ...data, stores: await Promise.all((data.stores || []).map(markStore)) }
}
