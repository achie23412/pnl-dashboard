// Our price now next to the price USAdrop's quote gives (owner, 22 Dec 2026: "usadrop quotes us now show our price and
// the price it should be also"). Pure rules, used by Ready for Quotation and its test.
import { cogsPctOf, inCogsBand, onGrid } from "@/lib/sale-cap"
import { sameProduct, type Who } from "@/lib/product-match"
import { losesMoney, type PriceSuggestionInput } from "@/lib/product-alerts"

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

// Where a price that isn't right gets fixed (owner, 23 Dec 2026: "all these ones that are not good yet make them
// automatic get pushed to product actions"). A draft from Product Launch: Product Actions. A live product: its item in
// Product Actions, now or after its 7-day wait, or its running Price Ladder, which goes to the same quote price by itself.
// advice = the answer of /api/price-suggestions; null = not read (yet), then nothing is said.
export type PriceAdvice = { suggestions: PriceSuggestionInput[]; on_ladder: Who[]; not_ready?: string[] }
export function fixPlace(p: { store: string; product_id: string; title: string; status: "live" | "draft"; draft: boolean; was_live?: boolean }, advice: PriceAdvice | null, now = Date.now()): { label: string; href: string; tip: string } | null {
  const actions = `/product-actions?store=${encodeURIComponent(p.store)}`
  if (p.status === "draft" && p.was_live) return { label: "Set when it goes live", href: "/product-launch", tip: "It was live before and is a draft now, so its price stays. It gets the quote price first if it goes live again" }
  if (p.status === "draft") return p.draft ? { label: "Set by itself", href: actions, tip: "A new draft gets the quote price by itself within the hour. Until then it's in Product Actions too" } : null
  if (!advice) return null
  const me: Who = { store: p.store, name: p.title, ids: [p.product_id] }
  if (advice.on_ladder.some((l) => sameProduct(l, me))) return { label: "On its Price Ladder", href: "/price-ladder", tip: "It goes to the quote price by itself, one step per 7 days if orders hold" }
  const s = advice.suggestions.find((x) => sameProduct({ store: x.store, name: x.product_name, ids: (x.product_ids || []).map(String) }, me))
  if (!s && advice.not_ready?.includes(p.store)) return null // its sales or costs couldn't be read now: nothing is known
  if (!s) return { label: "Not in Product Actions", href: actions, tip: "No price change is advised now. With ad spend and no sales it can be a draft instead" }
  if (s.cooldown_until && Date.parse(s.cooldown_until) > now && !losesMoney(s)) {
    const from = new Date(s.cooldown_until).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
    return { label: `Product Actions from ${from}`, href: actions, tip: "Its price changed less than 7 days ago; it's under Waiting in Product Actions until then" }
  }
  return { label: "In Product Actions", href: actions, tip: "Tick it there, then Approve and apply" }
}
