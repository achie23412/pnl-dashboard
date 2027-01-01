// What this store's own Google results say about a new product: its type (men and women apart) and its price. One rule
// for the first pick (upload-plan.ts: Full process, Refill, plan a batch) and for the order on Product Launch
// (launch-rank.ts). Before, each had its own numbers: the pick took types that lose money here ×0.8, and the launch list
// then put the same products at the bottom in red (owner, 29 Dec 2026: "the top 10 should be automatically the best …
// overall and not per batch. also that it filters out products that are not as optimal. but that should already be done
// first time when choosing").
//
// Tested on 804 products with ads (W&F, C&C, S&A): scored on their store's results of 30 to 15 days ago without the
// product itself, against what they really did in the 14 days after:
//  - type under ROAS 1.8 (the SOP's exclude line) from €60 spend: ROAS 1.24, 8% sold. All others 2.03, 23% sold. The
//    same at every limit from €40 to €100; €60 is our own choice. So: not picked, not ticked by itself (weak)
//  - price: products around a price that does well here did well again. Sorted on type and what sells alone, the top
//    third had ROAS 1.64 against 2.09 for the rest, so upside down; with the price in it 2.19 against 1.71
// Missing data is left out, never guessed. ROAS is sales ÷ ad spend, never minus refunds.
import { soldListPrice } from "@/lib/list-price"
import { GENDER_LABEL, exactType, productGender, type MixGender, type MixProduct } from "@/lib/sales-mix"

export const TARGET_ROAS = 2.5 // OAK Google Ads SOP: target
export const LOW_ROAS = 1.8 // OAK Google Ads SOP: under this = exclude
export const TYPE_MIN = 20 // € spend before a type's ROAS counts in the score
export const WEAK_MIN = 60 // € spend before a low ROAS keeps the type out
export const BAND = 0.15 // around a price = up to 15% cheaper or dearer
export const BAND_MIN = 60 // € spend around a price before it counts

export type OwnProduct = MixProduct & { product_ids?: string[] }
type Sum = { spend: number; revenue: number }
export type OwnResults = { types: Map<string, Sum>; points: (Sum & { price: number })[]; all: Sum }

// rows: this store's products of the last 30 days. prices: product id → its price in the store now; null = not read, and
// then the price says nothing (only the products that sold would have one, which makes every price look good)
export function ownResults(rows: OwnProduct[], prices?: Map<string, number> | null, typeOf: (title: string) => string = exactType): OwnResults {
  const types = new Map<string, Sum>()
  const points: OwnResults["points"] = []
  const all = { spend: 0, revenue: 0 }
  for (const p of rows) {
    const spend = p.eur?.ad_spend ?? p.ad_spend ?? 0
    const revenue = p.eur?.revenue ?? p.sales_revenue ?? 0
    const c = typeOf(p.product_name)
    for (const k of [c, `${productGender(p.product_name)}|${c}`]) {
      const o = types.get(k) || { spend: 0, revenue: 0 }
      o.spend += spend
      o.revenue += revenue
      types.set(k, o)
    }
    const price = prices ? p.product_ids?.map((id) => prices.get(String(id))).find((x) => Number(x) > 0) ?? soldListPrice(p) : null
    if (!price || !(spend > 0)) continue
    points.push({ price, spend, revenue })
    all.spend += spend
    all.revenue += revenue
  }
  return { types, points, all }
}

export type TypeFit = Sum & { mult: number; weak: boolean; roas: number; name: string }
// The type's own results: men's or women's when that has enough spend, else the whole type. null = not enough spend yet
export function typeFit(own: OwnResults, gender: MixGender, category: string): TypeFit | null {
  const og = gender === "unknown" ? undefined : own.types.get(`${gender}|${category}`)
  const exact = !!og && og.spend >= TYPE_MIN
  const o = exact ? og! : own.types.get(category)
  if (!o || o.spend < TYPE_MIN) return null
  const roas = o.revenue / o.spend
  return {
    spend: o.spend, revenue: o.revenue, roas,
    mult: roas >= TARGET_ROAS ? 1.4 : o.revenue <= 0 ? 0.4 : roas < LOW_ROAS ? 0.5 : 1,
    weak: roas < LOW_ROAS && o.spend >= WEAK_MIN,
    name: exact ? `${GENDER_LABEL[gender]}'s ${category.toLowerCase()}` : category,
  }
}
// "Women's trousers: €152 spent, no sales" / "Women's dresses: ROAS 1.4 on €311"
export const typeLine = (t: TypeFit): string => (t.revenue <= 0 ? `${t.name}: €${Math.round(t.spend)} spent, no sales` : `${t.name}: ROAS ${t.roas.toFixed(1)} on €${Math.round(t.spend)}`)

export type PriceBand = { mult: number; roas: number; avg: number; from: number; to: number; products: number }
// How products around this price do here, against all this store's products. null = price or results not known
export function priceBand(own: OwnResults, price: number | null | undefined): PriceBand | null {
  const p = Number(price)
  if (!(p > 0) || !(own.all.revenue > 0)) return null
  const from = p * (1 - BAND), to = p * (1 + BAND)
  const near = own.points.filter((x) => x.price >= from && x.price <= to)
  const spend = near.reduce((n, x) => n + x.spend, 0)
  if (spend < BAND_MIN) return null
  const roas = near.reduce((n, x) => n + x.revenue, 0) / spend
  const avg = own.all.revenue / own.all.spend
  return { roas, avg, from, to, products: near.length, mult: roas >= avg * 1.2 ? 1.4 : roas <= avg * 0.8 ? 0.7 : 1 }
}

// /api/listings → product id → price now, for one store. null = the list or this store couldn't be read
export function pricesOf(listings: unknown, store: string): Map<string, number> | null {
  const l = (listings as { listings?: { id: number | string; store: string; price?: number }[] } | null)?.listings
  if (!Array.isArray(l)) return null
  const out = new Map(l.filter((x) => x.store === store && Number(x.price) > 0).map((x) => [String(x.id), Number(x.price)] as [string, number]))
  return out.size ? out : null
}
