// Keyword coverage rules, shared by Find Competitors, Keyword Research, Seasons, Competitors and the to-do list.
// Pure functions (client and server).
//
// "Tracked sellers" = tracked competitors in a market whose product titles contain the keyword.
// How many we want before we stop looking for more stores is our own rule (not from a course):
// the more searches, the more competitors should be selling it.
export const wanted = (volume: number | null | undefined) => ((volume || 0) >= 50_000 ? 5 : (volume || 0) >= 5_000 ? 3 : 2)
export const needsMore = (k: { sellers: number; volume: number | null | undefined; brand?: boolean }) => !k.brand && k.sellers < wanted(k.volume)

// Find Competitors deep link for one keyword in one market
export const finderHref = (keyword: string, market: string) => `/keyword-maker?market=${encodeURIComponent(market)}&q=${encodeURIComponent(keyword)}&show=all`

// Product Ideas deep link: products competitors sell that match this keyword
export const ideasHref = (keyword: string) => `/opportunities?q=${encodeURIComponent(keyword)}`

// Compact coverage per keyword from GET /api/competitor-finder?view=coverage&market=XX
// [tracked sellers, our live products (null = no store of ours in this market), brand search 1/0]
export type CoverageMap = Record<string, [number, number | null, number]>

// Same normalising as the finder, so keywords from other pages find their row
export const normKeyword = (s: string) => s.toLowerCase().replace(/[‘’]s\b/g, "").replace(/[^a-zA-ZÀ-ɏ ]+/g, " ").replace(/\s+/g, " ").trim()

// Keyword Research uses country codes (GB), the finder uses market codes (UK)
export const marketOf = (geo: string) => (geo === "GB" ? "UK" : geo)
export const FINDER_MARKETS = ["US", "UK", "IE", "DE", "NL", "IT", "AU"]

// Research priority (own rule): which keywords most need a competitor search today.
// Proven in our niche first: tracked competitors already sell it (or something like it), but fewer
// stores than we want. A keyword nobody we track sells anything like (near = 0) is probably not our
// niche: it scores 0, so it's left out of Research first and the daily to-do (still under "All"). More searches, rising now and not sold by us yet = higher.
// Brand searches and keywords with enough tracked stores score 0.
export const nicheFit = (k: { sellers: number; near?: number }) =>
  k.sellers > 0 ? 1.3 : (k.near ?? 0) >= 3 ? 1 : (k.near ?? 0) >= 1 ? 0.6 : 0
export function researchScore(k: { volume: number | null; sellers: number; near?: number; brand: boolean; rising?: string | null; ours?: number | null }): number {
  if (k.brand || !needsMore(k) || !nicheFit(k)) return 0
  return Math.round(Math.log10((k.volume || 0) + 10) * nicheFit(k) * (k.rising ? 1.5 : 1) * (k.ours === 0 ? 1.2 : 1) * 100) / 100
}
