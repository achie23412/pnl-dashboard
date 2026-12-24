// A draft is finished before it goes live (owner, 24 Dec 2026, on 26 "Product type" and "Draft price" rows in Product
// Actions: "most of these should've been already done when importing the products with product launch", "if we have usadrop
// quote we always need to reprice the product before putting it live"). Everything here happens while it is still a DRAFT,
// so nothing of it is a feed change:
//  - USAdrop's price: a new draft gets the quote price as soon as the quote is in (hourly job, and right after USAdrop
//    answers), and Put live / Back live check it once more against what Shopify really has;
//  - the product type its own title says (lib/product-type.ts), when the competitor's was copied.
// A product that was live and is a draft now is left alone ("drafted items dont need repricing again"): its price is only
// put right at the moment it goes live again. Server only.
import { shopify, shopifyGql, isGoogleStore } from "@/lib/gmc-health"
import { setPrice } from "@/lib/product-apply"
import { shopifyPrices } from "@/lib/listing-workflow"
import { loadQuotes, priceFromQuote, quoteKey, usdRates, type ProductQuote } from "@/lib/product-quotes"
import { loadRulePrices } from "@/lib/rule-prices"
import { judgePrice } from "@/lib/price-now"
import { cogsPctOf, cogsPrice } from "@/lib/sale-cap"
import { STORE_CURRENCY } from "@/lib/currency"
import { typeFix } from "@/lib/product-type"
import { needsPrice, wasLive } from "@/lib/launch-step"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"

type Rates = Awaited<ReturnType<typeof usdRates>>
type CostRow = { store: string; product_id: string; price_usd: number }
// compare_at undefined = it moves with the price, same % off
export type RightPrice = { sale: number; compare_at?: number | null; cogs: number; usd: number }

// The price USAdrop's price gives: the listing's own quote, else the USAdrop price of the product itself (a product that
// was live before can have one from an order). null = USAdrop never priced it, so there is nothing to set.
export function rightPrice(store: string, pid: string, quote: ProductQuote | null | undefined, rows: CostRow[], rates: Rates): RightPrice | null {
  if (quote && !quote.deleted_at && quote.status === "quoted" && quote.in_stock !== false) {
    const p = priceFromQuote(quote, rates)
    if (p) return { sale: p.sale, compare_at: p.compare_at, cogs: p.cogs, usd: quote.unit_usd! }
  }
  const usd = rows.find((r) => r.store === store && String(r.product_id) === pid && r.price_usd > 0)?.price_usd
  const rate = (rates as unknown as Record<string, number>)[STORE_CURRENCY[store] || "USD"]
  if (!usd || !rate) return null
  const cogs = Math.round(usd * rate * 100) / 100
  return { sale: cogsPrice(cogs, 0.3), cogs, usd }
}

// Set it on the draft when the price it has isn't right (COGS outside 28-32%, another ending, sizes with different
// prices). Read back by setPrice. Shopify's price not readable = an error, so it stays a draft.
export type Priced = { from: number; to: number; pct: number; usd: number }
export async function setRightPrice(store: string, pid: string, right: RightPrice, now: { min: number; max: number } | null | undefined): Promise<Priced | null> {
  if (!now || !(now.min > 0)) throw new Error("its price couldn't be read from Shopify, so it stays a draft. Try again")
  if (judgePrice(now, right.sale, right.cogs)?.tone === "green") return null
  await setPrice(store, pid, now.min, right.sale, right.compare_at)
  return { from: now.min, to: right.sale, pct: Math.round(cogsPctOf(right.cogs, right.sale) * 10) / 10, usd: right.usd }
}
export const pricedText = (p: Priced) => `price ${p.from.toFixed(2)} → ${p.to.toFixed(2)} (${p.pct}% COGS, USAdrop $${p.usd.toFixed(2)})`

// Back live from Product Actions: everything read here, straight before it goes live
export async function priceBeforeLive(store: string, pid: string): Promise<Priced | null> {
  const [rules, now] = await Promise.all([loadRulePrices(true), shopifyPrices(store, [pid])])
  if (rules.error) throw new Error(`USAdrop's price couldn't be read (${rules.error}), so it stays a draft. Try again`)
  if (!rules.rows.some((r) => r.store === store && String(r.product_id) === pid && r.price_usd > 0)) return null
  const right = rightPrice(store, pid, null, rules.rows, await usdRates())
  return right ? setRightPrice(store, pid, right, now[`gid://shopify/Product/${pid}`]) : null
}

// The product type from the title, only on a draft and only when no collection looks at the type. The text for the
// result, or null when there is nothing to change. Read back from Shopify.
export async function fixDraftType(store: string, pid: string): Promise<string | null> {
  if (!isGoogleStore(store)) return null
  type P = { title: string; status: string; productType: string; collections: { nodes: { ruleSet: { rules: { column: string }[] } | null }[] } }
  const { product: p } = (await shopifyGql(store, `query($id: ID!) { product(id: $id) { title status productType collections(first: 100) { nodes { ruleSet { rules { column } } } } } }`, { id: `gid://shopify/Product/${pid}` })) as { product: P | null }
  const fix = p && p.status === "DRAFT" ? typeFix(p, store) : null
  if (!p || !fix || p.collections.nodes.some((c) => c.ruleSet?.rules.some((r) => /TYPE|CATEGORY/.test(r.column)))) return null
  const { product: read } = await shopify<{ product: { product_type: string } }>(store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), product_type: fix.to } } })
  return read.product_type === fix.to ? `product type ${fix.to}` : null
}

// New drafts whose quote came in after the draft was made: their listing ids. Compared with the price Shopify has now.
type DraftJob = { id: number; store: string; source_url: string; status: string; shopify_product_id: string | null; published_at: string | null; notes: string | null; price: number | null }
export async function draftsToPrice(): Promise<number[]> {
  const jobs = (await selectAll<DraftJob>(getServiceClient(), "listing_jobs", "id,store,source_url,status,shopify_product_id,published_at,notes,price", (q) => q.eq("status", "in_shopify"), "id"))
    .filter((j) => j.shopify_product_id && !wasLive(j))
  if (!jobs.length) return []
  const quotes = new Map((await loadQuotes()).filter((q) => !q.deleted_at && q.status === "quoted" && q.in_stock !== false).map((q) => [q.id, q]))
  const mine = jobs.map((j) => ({ j, q: quotes.get(quoteKey(j.store, j.source_url)), pid: String(j.shopify_product_id).split("/").pop()! })).filter((x) => !!x.q)
  if (!mine.length) return []
  const rates = await usdRates()
  const out: number[] = []
  for (const store of Array.from(new Set(mine.map((x) => x.j.store)))) {
    const here = mine.filter((x) => x.j.store === store)
    const now = await shopifyPrices(store, here.map((x) => x.pid))
    for (const { j, q, pid } of here) {
      const shop_price = now[`gid://shopify/Product/${pid}`]
      const sale = priceFromQuote(q!, rates)?.sale ?? null
      // Not in Shopify any more (deleted, archived): nothing to price; the page's own Shopify sync clears it
      if (shop_price && sale != null && needsPrice({ status: j.status, price: j.price, quote: { status: "quoted", sale }, shop_price })) out.push(j.id)
    }
  }
  return out
}
