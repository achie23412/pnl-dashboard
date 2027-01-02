// Reads the numbers of Product Performance (performance.ts): Google per variant per day (Windsor), Shopify's own product
// list, the saved order copy (sales and refunds; the same one every ROAS on the dashboard counts from) and USAdrop's prices.
import { unstable_cache, revalidateTag } from "next/cache"
import { SHOPIFY_STORES, TRANSACTION_FEE_RATE, breakEvenRoas } from "./constants"
import { STORE_CURRENCY, fetchLatestEurRatesStrict } from "./currency"
import { getShopifyToken } from "./shopify-sessions"
import { gql } from "./shopify-direct"
import { storeOrders } from "./store-sales-server"
import type { OrderCopy } from "./store-sales"
import { fetchGoogleVariantDaily, forgetVariantDays } from "./windsor"
import { LIFE_FROM } from "./product-alerts"
import { INSIGHT_STORES } from "./insights-server"
import { loadUsadropPrices, usadropPriceOf } from "./usadrop-prices"
import { fetchUsadropQuotes, usadropQuoteForHandle } from "./usadrop-cogs"
import { loadFeeSettings } from "./fee-settings-server"
import { mediaBuyerRateNow } from "./fee-settings"
import { getServiceClient } from "./supabase"
import { buildRows, buildVariants, cleanPreset, cogsShare, ranges, type BuildInput, type CogsShare, type PerfRow, type PerfVariant, type Preset, type Ranges, type ShopItem } from "./performance"

export type StorePerformance = {
  store: string; currency: string; ranges: Ranges; rows: PerfRow[]
  cogs: CogsShare | null // COGS on what was paid and on the shop price, whole store; null = not known
  fees: { txn: number; mb: number } | null // for the BER of the filtered products together; null = the media buyer fee wasn't read
  threshold: number // the Drafting SOP's €30, in the store's currency
  errors: string[]; read_at: string
}

export const amsterdamToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())

async function storeAccess(store: string) {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg || !INSIGHT_STORES.includes(store)) throw new Error(`${store} is not a Google store`)
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) throw new Error(`${store}: no Shopify token`)
  const cur = STORE_CURRENCY[store] || "EUR"
  const fx = await fetchLatestEurRatesStrict() // today's ECB rate or an error, never a guessed one
  const perEur = cur === "EUR" ? 1 : fx[cur as "USD" | "GBP" | "AUD"]
  return { domain: cfg.domain, token, cur, perEur, usdToStore: perEur / fx.USD }
}

// Sales and refunds of every order. A copy saved before refunds were in it (31 Dec 2026) is read in full right away, so the
// page is right from the first load
async function ordersOf(store: string, a: { domain: string; token: string }): Promise<OrderCopy> {
  const copy = await storeOrders(store, a.domain, a.token, Date.now() + 40_000)
  return copy.paid ? copy : storeOrders(store, a.domain, a.token, Date.now() + 40_000, { full: true })
}

const Q_PRODUCTS = `query($after: String) { products(first: 250, after: $after) {
  nodes { legacyResourceId title handle status tags productType publishedAt variantsCount { count }
    featuredMedia { preview { image { url(transform: { maxWidth: 600 }) } } } priceRangeV2 { minVariantPrice { amount } } }
  pageInfo { hasNextPage endCursor } } }`
type ProductNode = { legacyResourceId: string; title: string; handle: string; status: string; tags: string[]; productType: string; publishedAt: string | null; variantsCount: { count: number } | null
  featuredMedia: { preview: { image: { url: string } | null } | null } | null; priceRangeV2: { minVariantPrice: { amount: string } } }

async function shopItems(domain: string, token: string): Promise<ShopItem[]> {
  const out: ShopItem[] = []
  let after: string | null = null
  for (let page = 0; page < 40; page++) {
    const j: { products: { nodes: ProductNode[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } = await gql(domain, token, Q_PRODUCTS, { after })
    for (const p of j.products.nodes) out.push({
      id: p.legacyResourceId, title: p.title, handle: p.handle, status: p.status.toLowerCase(), tags: p.tags, type: p.productType || "", image: p.featuredMedia?.preview?.image?.url || null,
      variants: p.variantsCount?.count ?? 0, price: Number(p.priceRangeV2.minVariantPrice.amount) || null, published: p.publishedAt?.slice(0, 10) || null,
    })
    if (!j.products.pageInfo.hasNextPage) return out
    after = j.products.pageInfo.endCursor
  }
  throw new Error("more than 10,000 products in Shopify") // half the list would look like deleted products
}

const span = (r: Ranges): [string, string] => [Object.values(r).map((x) => x[0]).sort()[0], Object.values(r).map((x) => x[1]).sort().pop()!]

/** One store's products for a period. Throws when Google's, Shopify's or the rates' numbers can't be read: half is never an answer. */
async function readPerformance(store: string, from: string, to: string, today: string): Promise<StorePerformance> {
  const a = await storeAccess(store)
  const r = ranges(from, to, today)
  const [min, max] = span(r)
  const errors: string[] = []
  const say = (what: string) => (e: unknown) => { errors.push(`${what}: ${e instanceof Error ? e.message : String(e)}`); return null }
  const [google, copy, shop, prices, sheet, feeSet] = await Promise.all([
    fetchGoogleVariantDaily(min, max),
    ordersOf(store, a),
    shopItems(a.domain, a.token),
    loadUsadropPrices(),
    fetchUsadropQuotes().catch(say("USAdrop's quote sheet not read, so some products have no BER")),
    loadFeeSettings().catch(say("Media buyer fee not read, so no BER")),
  ])
  if (prices.error) errors.push(`USAdrop's prices not read, so products have no BER: ${prices.error}`)
  const fees = feeSet ? { txn: TRANSACTION_FEE_RATE[store] ?? 0.035, mb: mediaBuyerRateNow(feeSet, store) } : null
  const input: BuildInput = {
    google: google.filter((g) => g.store === store), copy, shop, ranges: r, perEur: a.perEur,
    cogsOf: (id, handle) => {
      const usd = usadropPriceOf(prices.map, store, [id]) ?? (sheet && handle ? usadropQuoteForHandle(sheet, store, handle) : null)
      return usd == null ? null : usd * a.usdToStore
    },
    be: (ratio) => { if (!fees) return null; const b = breakEvenRoas(ratio, fees.txn, fees.mb); return Number.isFinite(b) ? b : null },
  }
  return { store, currency: a.cur, ranges: r, rows: buildRows(input), cogs: cogsShare(input), fees, threshold: Math.round(30 * a.perEur * 100) / 100, errors, read_at: new Date().toISOString() }
}

// Kept 10 minutes. "listings" = emptied after every change the dashboard makes in Shopify (Approve and apply, drafts).
// An answer with something missing isn't kept: it's shown with its reason and read again next time.
class Half extends Error { got: StorePerformance; constructor(got: StorePerformance) { super("not everything was read"); this.got = got } }
const whole = unstable_cache(async (store: string, from: string, to: string, today: string) => {
  const x = await readPerformance(store, from, to, today)
  if (x.errors.length) throw new Half(x)
  return x
}, ["product-performance-v3"], { revalidate: 600, tags: ["performance", "listings"] })

export async function storePerformance(store: string, from: string, to: string, fresh: boolean): Promise<StorePerformance> {
  if (from < LIFE_FROM) throw new Error(`The dashboard's numbers start on ${LIFE_FROM}: pick a later start`)
  // Refresh reads everything now: the saved copy is only emptied after this request, so it isn't asked at all here
  if (fresh) { forgetVariantDays(); revalidateTag("performance"); return readPerformance(store, from, to, amsterdamToday()) }
  try { return await whole(store, from, to, amsterdamToday()) }
  catch (e) { if (e instanceof Half) return e.got; throw e }
}

const Q_VARIANTS = `query($id: ID!) { product(id: $id) { variants(first: 250) { nodes { legacyResourceId title availableForSale } } } }`

/** Every size and colour of one product, for the same windows. */
export async function productVariants(store: string, productId: string, from: string, to: string): Promise<PerfVariant[]> {
  const a = await storeAccess(store)
  const r = ranges(from, to, amsterdamToday())
  const [min, max] = span(r)
  const [google, copy, j] = await Promise.all([
    fetchGoogleVariantDaily(min, max),
    ordersOf(store, a),
    gql<{ product: { variants: { nodes: { legacyResourceId: string; title: string; availableForSale: boolean }[] } } | null }>(a.domain, a.token, Q_VARIANTS, { id: `gid://shopify/Product/${productId}` }),
  ])
  if (!copy.detail) throw new Error("Sizes and colours from Shopify come with the next hourly Shopify read")
  const names = (j.product?.variants.nodes || []).map((v) => ({ id: v.legacyResourceId, title: v.title, available: v.availableForSale }))
  return buildVariants(productId, google.filter((g) => g.store === store), copy, names, r, a.perEur)
}

// ---- Saved presets: one list for every device ----
const PRESETS = "performance-presets"
export async function loadPresets(): Promise<Preset[]> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", PRESETS).maybeSingle()
  if (error) throw new Error(`Presets not read: ${error.message}`) // never an empty list: the next save would wipe them
  return ((data?.result as { items?: Preset[] } | null)?.items || []).map(cleanPreset).filter((p): p is Preset => !!p)
}
export async function savePresets(change: (list: Preset[]) => Preset[]): Promise<Preset[]> {
  const items = change(await loadPresets()).slice(0, 50)
  const { error } = await getServiceClient().from("sync_status").upsert({ key: PRESETS, ran_at: new Date().toISOString(), ok: true, result: { items } }, { onConflict: "key" })
  if (error) throw new Error(`Preset not saved: ${error.message}`)
  return items
}
