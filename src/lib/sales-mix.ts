// What sells in a store, by gender + product type (Kevin, 15 Dec 2026: "check in the dashboard what
// sells hard for which gender + product type, and list more of that first").
// Input: the product-catalog rows (Shopify orders of the period, Google spend per product).
// Gender and type come from the product title, with the same rules as Product Opportunities, so a
// row here matches the gender + category of the candidates in the upload planner.
import { tokenize, detectCategory, detectGender } from "@/lib/opportunity-engine"
import { mainNoun } from "@/lib/launch-fit"

export type MixGender = "men" | "women" | "unknown"

export type MixProduct = {
  product_name: string
  store: string
  units_sold: number
  sales_revenue: number
  list_revenue?: number // the same sales before discount, only when a discount was given (rules about the shop's price)
  ad_spend: number | null
  eur?: { revenue: number; ad_spend: number | null; profit: number | null } | null
}

export type MixRow = {
  gender: MixGender
  category: string
  products: number // products with a sale
  units: number
  revenue: number // EUR
  spend: number // EUR, Google spend per product (0 when the store has none)
  roas: number | null
  share: number // share of the store's units, 0–1
}

export type SalesMix = {
  store: string
  units: number
  revenue: number
  rows: MixRow[] // most units first
  genders: { gender: MixGender; units: number; revenue: number; share: number }[]
}

export const GENDER_LABEL: Record<MixGender, string> = { men: "Men", women: "Women", unknown: "Unisex / not in title" }

export function productGender(title: string): MixGender {
  return (detectGender(title) as MixGender | null) || "unknown"
}
// Footwear and other nouns the opportunity categories do not know yet (W&F sells men's clogs and
// trainers: they landed in "Other"). Only used here, so existing opportunity groups keep their keys.
const EXTRA_NOUNS: [RegExp, string][] = [
  [/\b(clogs?|trainers?|slip-ons?|mules?|flats|pumps|moccasins?|sneaker|espadrilles?|brogues?|derby|oxfords?)\b/, "Shoes"],
  [/\b(sweatpants|cargos?|slacks)\b/, "Trousers"],
  [/\b(quarter-zip|half-zip|zip-up)\b/, "Knitwear"],
]
export function productCategory(title: string): string {
  const c = detectCategory(tokenize(title), null)
  if (c) return c
  const t = title.toLowerCase().replace(/[’']/g, "")
  for (const [re, cat] of EXTRA_NOUNS) if (re.test(t)) return cat
  return "Other"
}

// The type of the product itself, for picking products: "Floral Midi Dress and Cropped Jacket Set" = dress (productCategory
// says Coats & Jackets, the first noun of its list)
export const exactType = (title: string): string => mainNoun(title)?.type || productCategory(title)

export function salesMix(products: MixProduct[], store: string, typeOf: (title: string) => string = productCategory): SalesMix {
  const by = new Map<string, MixRow>()
  let units = 0
  let revenue = 0
  for (const p of products) {
    if (p.store !== store) continue
    const rev = p.eur?.revenue ?? p.sales_revenue
    const spend = p.eur?.ad_spend ?? p.ad_spend ?? 0
    if (p.units_sold <= 0 && spend <= 0) continue
    const gender = productGender(p.product_name)
    const category = typeOf(p.product_name)
    const k = `${gender}|${category}`
    const r = by.get(k) || { gender, category, products: 0, units: 0, revenue: 0, spend: 0, roas: null, share: 0 }
    if (p.units_sold > 0) r.products++
    r.units += Math.max(0, p.units_sold)
    r.revenue += Math.max(0, rev)
    r.spend += spend
    by.set(k, r)
    units += Math.max(0, p.units_sold)
    revenue += Math.max(0, rev)
  }
  const rows = Array.from(by.values())
  for (const r of rows) {
    r.roas = r.spend > 0 ? r.revenue / r.spend : null
    r.share = units > 0 ? r.units / units : 0
  }
  rows.sort((a, b) => b.units - a.units || b.revenue - a.revenue)
  const g = new Map<MixGender, { units: number; revenue: number }>()
  for (const r of rows) {
    const x = g.get(r.gender) || { units: 0, revenue: 0 }
    x.units += r.units
    x.revenue += r.revenue
    g.set(r.gender, x)
  }
  const genders = Array.from(g.entries())
    .map(([gender, x]) => ({ gender, ...x, share: units > 0 ? x.units / units : 0 }))
    .sort((a, b) => b.units - a.units)
  return { store, units, revenue, rows, genders }
}

// How much more of a gender + type to list, from its share of the store's units sold.
// 0% → ×1 (no change), 10% → ×1.3, 20% → ×1.6, 30%+ → ×1.9. Needs at least 3 units sold, so one
// lucky sale does not steer the batch.
export function sellsBoost(row: MixRow | undefined): number {
  if (!row || row.units < 3) return 1
  return 1 + Math.min(0.9, row.share * 3)
}
