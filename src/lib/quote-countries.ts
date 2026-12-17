// The four markets USAdrop quotes for us (owner, 17 Dec 2026: "make it so they can quote the price for
// US/UK/IRLAND/AUS"). Client-safe (no server imports): Ready for Quotation's quote box and Excel import use it, and
// the server (product-quotes, USAdrop's sheet) too.
export const QUOTE_COUNTRIES = ["US", "UK", "IE", "AU"] as const
export type QuoteCountry = (typeof QUOTE_COUNTRIES)[number]
export type CountryPrices = Partial<Record<QuoteCountry, number>>
export const STORE_MARKET: Record<string, QuoteCountry> = { "Walsh & Farley": "IE", "Carter & Collins": "UK", "Susan & Allen": "US", "Helen Downey": "AU" }
export const COUNTRY_NAME: Record<QuoteCountry, string> = { US: "United States", UK: "United Kingdom", IE: "Ireland", AU: "Australia" }

// Price columns per country in a sheet or an Excel file, found by their header ("US price", "Price to UK (USD)",
// "Ireland", "AUS" …). Columns that are clearly something else (ship-to country, country code, link, store, product,
// note) are skipped, and so are the positions in skip.
const COUNTRY_HEADER: [QuoteCountry, RegExp][] = [
  ["US", /\b(us|usa|united states)\b/i], ["UK", /\b(uk|gb|united kingdom|great britain)\b/i],
  ["IE", /\b(ie|irl|ireland)\b/i], ["AU", /\b(au|aus|australia)\b/i],
]
export function countryColumns(header: string[], skip: number[] = []): Partial<Record<QuoteCountry, number>> {
  const out: Partial<Record<QuoteCountry, number>> = {}
  header.forEach((h, i) => {
    if (skip.includes(i) || !h.trim() || /country code|ship to|^country$|link|store|product|note/i.test(h.trim())) return
    for (const [c, re] of COUNTRY_HEADER) if (re.test(h) && out[c] == null) { out[c] = i; break }
  })
  return out
}
