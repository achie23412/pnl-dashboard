// COGS per ShipGoods bill line, the standard way (since 2026-12-06):
//   quoted price from the ShipGoods quotation sheet x quantity, for every item that has a quote;
//   what ShipGoods billed, for items without a quote (and for discounts, fees and refunds).
// Lines billed above or below their quote are counted, so the supplier can be told.
import { fetchOrderCostItems } from "@/lib/shipgoods"
import { fetchShipgoodsSheet, isOverQuote, isUnderQuote, type Quote } from "@/lib/quote-sheet"
import { SHIPGOODS_SHOP_MAP } from "@/lib/constants"
import { noteStore } from "@/lib/shipgoods-check-rules"
import { getServiceClient } from "@/lib/supabase"
import { loadUsadropSwitch, isUsadropOrderNo } from "@/lib/usadrop-switch"
import { selectAll } from "@/lib/opportunity-db"

export interface QuotedLineCost {
  order_id: string
  order_no?: string // Shopify order number in the shop (ShipGoods order_id_in_shop), e.g. "1132"
  store: string
  bill_date: string
  billed: number // what ShipGoods charged, USD (refunds negative)
  cogs: number // quote for quoted items, billed for the rest, USD
  quoted_items: number
  unquoted_items: number
  over: number // items billed above quote
  under: number // items billed below quote
  over_usd: number // billed minus quote on those items
  under_usd: number // quote minus billed on those items
}

const r2 = (n: number) => Math.round(n * 100) / 100

export async function quotedLineCosts(dateFrom: string, dateTo: string): Promise<QuotedLineCost[]> {
  const [lines, quotes, own] = await Promise.all([
    fetchOrderCostItems(dateFrom, dateTo),
    fetchShipgoodsSheet(),
    // Shopify product id -> handle (daily catalog scan); paged, the table is over 1,000 rows
    selectAll<{ store: string; shopify_product_id: string; handle: string | null }>(getServiceClient(), "own_products", "store,shopify_product_id,handle", undefined, "id"),
  ])
  const handleOf = new Map(own.filter((o) => o.handle).map((o) => [`${o.store}:${o.shopify_product_id}`, String(o.handle).toLowerCase()]))
  const quoteOf = new Map<string, Quote>(quotes.map((q) => [`${q.store}:${q.handle}`, q]))

  const out: QuotedLineCost[] = []
  for (const l of lines) {
    // A charge for a resend has no shop, only order numbers in its note (2 so far, $13.61): it counts for that store (owner,
    // 30 Dec 2026: "synced fully")
    const store = SHIPGOODS_SHOP_MAP[l.shop_admin_id] || (l.row_type === "admin_deduction" ? noteStore(l.note || "") : null)
    if (!store) continue
    const billed = -(Number(l.amount) || 0)
    const row: QuotedLineCost = { order_id: l.order_id, order_no: l.order_id_in_shop ? String(l.order_id_in_shop) : undefined, store, bill_date: l.bill_date, billed: r2(billed), cogs: r2(billed), quoted_items: 0, unquoted_items: 0, over: 0, under: 0, over_usd: 0, under_usd: 0 }
    if (l.row_type === "order_charge") {
      let adj = 0
      for (const it of l.items || []) {
        const h = handleOf.get(`${store}:${it.product_id}`)
        const q = h ? quoteOf.get(`${store}:${h}`) : undefined
        const qty = Number(it.quantity) || 1
        if (!q) {
          row.unquoted_items += qty
          continue
        }
        row.quoted_items += qty
        const unit = Number(it.unit_cost) || 0
        adj += (q.cog_usd - unit) * qty
        if (isOverQuote(unit, q.cog_usd)) { row.over += qty; row.over_usd += (unit - q.cog_usd) * qty }
        else if (isUnderQuote(unit, q.cog_usd)) { row.under += qty; row.under_usd += (q.cog_usd - unit) * qty }
      }
      row.cogs = r2(billed + adj)
      row.over_usd = r2(row.over_usd)
      row.under_usd = r2(row.under_usd)
    }
    out.push(row)
  }
  return out
}

// Daily COGS per store by ShipGoods bill date (daily_cogs), the quoted way. Same days and stores
// as the old fetchCogs (billed only); only the amounts of quoted items change.
export async function fetchQuotedDailyCogs(dateFrom: string, dateTo: string): Promise<{ date: string; store: string; cogs: number }[]> {
  const by = new Map<string, number>()
  // A store switched to USAdrop: ShipGoods bills count only for orders below its switch order (by order number,
  // not by bill date: C&C #1059-#1062 were billed on its switch day 8 Dec and are real ShipGoods costs)
  // Switch unreadable: this throws, so the refresh saves nothing. Guessing "nothing switched" counted old ShipGoods bills
  // of USAdrop orders and wiped the USAdrop days (audit, 22 Dec 2026)
  const sw = await loadUsadropSwitch()
  for (const l of await quotedLineCosts(dateFrom, dateTo)) {
    if (isUsadropOrderNo(sw, l.store, l.order_no)) continue
    const day = l.bill_date.slice(0, 10)
    // A row also comes in when only its ledger date is in the window. Its bill day is then before the window, and saving
    // that day with only this row made it too low for good (audit, 22 Dec 2026)
    if (day < dateFrom) continue
    const key = `${day}|${l.store}`
    by.set(key, (by.get(key) || 0) + l.cogs)
  }
  return Array.from(by.entries()).map(([k, cogs]) => {
    const [date, store] = k.split("|")
    return { date, store, cogs: r2(cogs) }
  })
}
