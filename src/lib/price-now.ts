// Our price now next to the price USAdrop's quote gives (owner, 22 Dec 2026: "usadrop quotes us now show our price and
// the price it should be also"). Pure rules, used by Ready for Quotation and its test.
import { cogsPctOf, inCogsBand, onGrid } from "@/lib/sale-cap"

// min and max differ only when the sizes have different prices in Shopify
export type OurPrice = { min: number; max: number; compare_at: number | null; status: "live" | "draft" }
// note = why there is no price ("Archived in Shopify"); unread = Shopify or the database didn't answer
export type OurPriceNow = { price: OurPrice } | { note: string; unread?: boolean }

export type PriceVerdict = { tone: "green" | "amber" | "red"; pct: number; label: string; tip: string }

// Same limits as Product Actions: COGS 28-32%, …4.95/…9.95, one price for every size. Exactly the quote price is always
// right (a very cheap item can't reach 28-32% on …4.95/…9.95).
export function judgePrice(now: { min: number; max: number }, should: number, cogs: number): PriceVerdict | null {
  if (!(now.min > 0) || !(cogs > 0) || !(should > 0)) return null
  const pct = cogsPctOf(cogs, now.min)
  const v = (tone: PriceVerdict["tone"], label: string, tip: string): PriceVerdict => ({ tone, pct, label, tip })
  if (now.max - now.min > 0.005) return v("amber", "sizes differ", "The sizes have different prices in Shopify; the rule is one price for every size")
  if (Math.abs(now.min - should) < 0.005) return v("green", "right", "Exactly the price the quote gives")
  if (!inCogsBand(cogs, now.min)) {
    return pct > 32 ? v("red", "too low", "COGS over 32%: our price is too low for this quote") : v("amber", "too high", "COGS under 28%: our price is too high for this quote")
  }
  return onGrid(now.min) ? v("green", "fine", "COGS is inside 28-32%, so this price is fine too") : v("amber", "wrong ending", "COGS is inside 28-32%, but the price doesn't end in 4.95 or 9.95")
}
