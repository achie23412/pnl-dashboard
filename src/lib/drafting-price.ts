// The Drafting list's "change the price" lines against what already happens with the price (owner, 2 Jan 2027: "go fix all").
// It said "raise the price" for products on a Price Ladder, in their 7 days after a price change, or at 28-32% COGS already,
// while Product Actions waits for the first two and sees nothing wrong with the third. Server only, except priceAdvice.
// Tests: tests/drafting-price.test.mjs
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { STORE_CURRENCY, fetchLatestEurRatesStrict } from "@/lib/currency"
import { allIds, lastMove, sameProduct, type PriceMove, type Who } from "@/lib/product-match"
import { idsByName, priceMoves, weekAgo } from "@/lib/product-match-server"
import { loadRulePrices } from "@/lib/rule-prices"
import { cogsPctOf, inCogsBand } from "@/lib/sale-cap"
import type { DraftingCandidate } from "@/lib/drafting-rules"

export type PriceFacts = {
  ladders: Who[] // active Price Ladders
  moves: PriceMove[] // price changes of the last 7 days
  prices: Map<string, number[]> // "store|product id" → every variant's price in Shopify
  cogs: Map<string, number> // "store|product id" → USAdrop's price in the store's currency; not there = no quote
}

/** The line as it may be shown now; null = its price is busy already, so nothing to do here. */
export function priceAdvice(c: DraftingCandidate, f: PriceFacts): DraftingCandidate | null {
  if (c.action !== "raise_price") return c
  const who: Who = { store: c.store, name: c.product_title, ids: [c.product_id] }, key = `${c.store}|${c.product_id}`
  if (f.ladders.some((l) => sameProduct(l, who)) || lastMove(f.moves, who)) return null
  const cogs = f.cogs.get(key), prices = f.prices.get(key) || []
  if (!cogs || !prices.length || !prices.every((p) => inCogsBand(cogs, p))) return c // no USAdrop price or not in the band: the rule as it is
  const pct = Array.from(new Set(prices.map((p) => cogsPctOf(cogs, p)))).sort((a, b) => a - b)
  const numbers = c.reason.replace(/: change the price or duplicate.*$|\. Raise price.*$/, "")
  return { ...c, action: "duplicate", reason: `${numbers}. COGS is ${pct.length > 1 ? `${pct[0]}-${pct[pct.length - 1]}` : pct[0]}% of the price: the price is right, duplicate only` }
}

/** Throws when one of them can't be read: then it isn't known which prices may change. */
export async function readPriceFacts(list: DraftingCandidate[]): Promise<PriceFacts> {
  const db = getServiceClient(), ids = Array.from(new Set(list.map((c) => c.product_id)))
  const [rows, moves, snap, usd, fx] = await Promise.all([
    selectAll<{ id: number; store: string; product_name: string }>(db, "price_ladders", "id,store,product_name", (q) => q.eq("status", "active"), "id"),
    priceMoves(weekAgo()),
    selectAll<{ store: string; product_id: string; price_sig: string | null }>(db, "feed_snapshot", "store,product_id,price_sig", (q) => q.in("product_id", ids), "product_id"),
    loadRulePrices(),
    fetchLatestEurRatesStrict(),
  ])
  if (usd.error) throw new Error(usd.error)
  const named = await idsByName(rows.map((r) => ({ store: r.store, name: r.product_name })))
  const perUsd = (store: string) => { const cur = STORE_CURRENCY[store] || "EUR"; return (cur === "EUR" ? 1 : fx[cur as "USD" | "GBP" | "AUD"]) / fx.USD }
  return {
    ladders: rows.map((r) => ({ store: r.store, name: r.product_name, ids: allIds(named(r.store, r.product_name)) })),
    moves,
    prices: new Map(snap.map((r): [string, number[]] => [`${r.store}|${r.product_id}`, (r.price_sig || "").split(",").map(Number).filter((n) => n > 0)])),
    cogs: new Map(usd.rows.filter((r) => r.price_usd > 0).map((r): [string, number] => [`${r.store}|${r.product_id}`, r.price_usd * perUsd(r.store)])),
  }
}
