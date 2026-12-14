// ShipGoods' old quotes for the Google stores (owner, 14 Dec 2026: "could we still use these old ShipGoods quotes if
// USAdrop overquotes us… say in Slack our old supplier quoted us less"). Copied once from ShipGoods' quotation sheet
// (1YO5CzUa1rdDcYQOrdKmLazhkQ_6Ve7jrYi_JD8dmckQ, tab Quotation, the "Price ($)" and "EU Fee (€)" columns): 318 products
// with a price. ShipGoods no longer supplies these stores, so the list doesn't change. Key = "Store|handle".
import data from "@/data/shipgoods-old-quotes.json"

export type OldQuote = { usd: number; eu_fee_eur: number | null; date: string; note: string }
const QUOTES = data as Record<string, OldQuote>

export function oldQuoteFor(store: string, productUrl: string): OldQuote | null {
  const handle = (productUrl.split("/products/")[1] || "").split(/[?#/]/)[0].toLowerCase()
  return handle ? QUOTES[`${store}|${handle}`] || null : null
}

// ShipGoods' full price per item in USD: price + EU fee at today's ECB rate (eurPerUsd = euros for 1 dollar).
// A fee without a rate = null (never a guessed rate).
export function oldTotalUsd(q: OldQuote, eurPerUsd: number | null): number | null {
  if (!q.eu_fee_eur) return q.usd
  if (!eurPerUsd) return null
  return Math.round((q.usd + q.eu_fee_eur / eurPerUsd) * 100) / 100
}

export const oldQuoteText = (q: OldQuote, total: number) =>
  q.eu_fee_eur ? `$${q.usd.toFixed(2)} + €${q.eu_fee_eur.toFixed(2)} EU fee = $${total.toFixed(2)}` : `$${q.usd.toFixed(2)}`
