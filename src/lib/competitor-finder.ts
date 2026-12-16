// Competitor Finder (server). Builds search keywords per market from:
//  1. Keyword Planner uploads (Season Board, season_keywords), real volumes per country
//  2. what tracked competitors sell (competitor_products titles, best-sellers weigh more)
//  3. the base keyword list (public/keywords.json, UK/US volumes)
// For each keyword it counts how many tracked competitors in that market already sell it.
// High volume + few tracked competitors = a gap: search it to find stores we don't track yet.
import { readFile } from "fs/promises"
import path from "path"
import { getServiceClient } from "@/lib/supabase"
import { selectAll, selectAllFast } from "@/lib/opportunity-db"
import { liveTitles } from "@/lib/live-titles"
import { isFashionKeyword, titleWordSet } from "@/lib/fashion-words"
import { COUNTRY_STORES, coveredBy, indexTitles, timing, MONTHS } from "@/lib/season-keywords"
import type { CoverageMap } from "@/lib/keyword-coverage"

export const MARKETS = [
  { code: "US", label: "United States", gl: "us", google: "www.google.com", ads: "US", competitorCodes: ["US"] },
  { code: "UK", label: "United Kingdom", gl: "uk", google: "www.google.co.uk", ads: "GB", competitorCodes: ["GB", "UK"] },
  { code: "IE", label: "Ireland", gl: "ie", google: "www.google.ie", ads: "IE", competitorCodes: ["IE"] },
  { code: "DE", label: "Germany", gl: "de", google: "www.google.de", ads: "DE", competitorCodes: ["DE"] },
  { code: "NL", label: "Netherlands", gl: "nl", google: "www.google.nl", ads: "NL", competitorCodes: ["NL"] },
  { code: "IT", label: "Italy", gl: "it", google: "www.google.it", ads: "IT", competitorCodes: ["IT"] },
  { code: "AU", label: "Australia", gl: "au", google: "www.google.com.au", ads: "AU", competitorCodes: ["AU"] },
] as const
export type MarketCode = (typeof MARKETS)[number]["code"]
const LOCAL_KW_FILE: Partial<Record<MarketCode, string>> = { DE: "keywords-de.json", NL: "keywords-nl.json", IT: "keywords-it.json" }

export interface FinderKeyword {
  keyword: string
  volume: number | null // monthly searches in this market, if known (yearly average)
  now: number | null // searches in this calendar month (Keyword Planner month data), null = no month data
  sources: ("planner" | "competitors" | "base")[]
  sellers: number // tracked competitors in this market selling it
  sellerDomains: string[]
  // No exact seller? Tracked stores that sell the same product type (the keyword's last word, e.g. "boots")
  typeNoun: string
  typeSellers: number
  typeSellerDomains: string[]
  // Tracked stores that use the keyword's other words (e.g. "poncho" for "poncho shirts") in any title:
  // 0 = nobody we track sells anything like it, so it's probably not our niche
  near: number
  // A word in it that no tracked store uses anywhere (Hoka, Barbour, Karen Millen…): a brand search
  // dropshippers can't sell. Kept, but moved down and left out of the gap counts.
  brand: boolean
  bestsellerHits: number // times it shows up in a competitor's top-20 best-sellers
  ours: number | null // our live products in this market matching it (null = no store of ours there)
  rising: string | null // why it's rising now (season starting / trend up), null = not rising
  score: number
}

const COLOURS = new Set("black white red blue green yellow pink purple orange brown grey gray beige navy khaki cream ivory burgundy maroon olive camel tan gold silver teal mint apricot coffee wine lilac rose multicolor multicolour".split(" "))
const STOP = new Set("the a an and or with for in of to by on new sale free shipping set pack piece pcs size plus".split(" "))
const SIZES = /^(xxs|xs|s|m|l|xl|xxl|xxxl|\dxl|\d+(cm|mm|in)?)$/

// "Women's Wool Wrap Coat – Belted, Shawl Collar" → ["women's wool wrap coat", "wool wrap coat", "wrap coat"]
export function phrasesFromTitle(title: string, vendor?: string | null): string[] {
  let t = title.split(/\s[–—|-]\s|,|\(|\//)[0].toLowerCase()
  if (vendor) t = t.replace(vendor.toLowerCase(), " ")
  const words = t
    .replace(/[’`]/g, "'")
    .replace(/[^a-zA-Z\u00C0-\u024F' ]+/g, " ") // letters incl. accented Latin (no /u flag: tsconfig targets ES5)
    .split(/\s+/)
    .filter((w) => w && !COLOURS.has(w) && !STOP.has(w) && !SIZES.test(w))
  if (words.length < 2) return []
  const core = words.slice(-5)
  const out = new Set<string>()
  out.add(core.join(" "))
  if (core.length > 2) out.add(core.slice(-3).join(" "))
  out.add(core.slice(-2).join(" "))
  return Array.from(out).filter((p) => p.split(" ").length >= 2 && p.length >= 6)
}

// Segments the Google fashion stores don't sell: keep these out of the generic keyword list.
const OFF_NICHE = /\b(mother of the bride|mother of the groom|wedding|bridal|bride|bridesmaid|prom|quinceanera|homecoming|graduation|communion|christening|running|basketball|football|soccer|golf|tennis|hiking|climbing|ski|snowboard|cycling|bike|gym|yoga|workout|nursing|maternity|kids|kid|baby|toddler|girls|boys|child|children|school|uniform|scrubs|costume|cosplay|halloween|lingerie|underwear|bra|bras|panties|swimsuit|bikini|wig|wigs|jewelry|jewellery|ring|rings|necklace|earrings|watch|watches|nike|adidas|puma|reebok|vans|converse|crocs|ugg|uggs|skechers|asics|hoka|birkenstock|timberland|dr|martens|zara|shein|primark|levis|gucci|prada|on|hochzeit|braut|brautjungfer|kinder|bruiloft|bruid|bruidsmeisje|kinderen|matrimonio|sposa|damigella|bambini|neonato)\b/

// Well-known brands: always a brand search, even when a tracked store happens to use the word
// (a reseller listing "Carhartt", or "north" / "face" / "wing" in normal titles).
const BRAND_RE = /\b(north face|carhartt|red wing|hokas?|salomon|nb|new balance|ugg|uggs|nike|adidas|patagonia|levis?|barbour|karen millen|dr martens?|docs martens|birkenstocks?|timberlands?|converse|vans|columbia|lululemon|skims|zara|shein|uniqlo|ralph lauren|polo ralph|tommy hilfiger|calvin klein|michael kors|guess|steve madden|crocs|ariat|amiri|bape|azazie|dickies|stussy|supreme|gucci|prada|chanel|dior|burberry|moncler|canada goose|arcteryx|arc teryx|sorel|merrell|brooks|asics|hoka|on cloud|golden goose|veja|allbirds|everlane|aritzia|free people|abercrombie|hollister|american eagle|old navy|reebok|puma|skechers|fila|champion|jordan|yeezy|balenciaga|versace|fendi|lacoste|hugo boss|boss|diesel|wrangler|lee|carharrt|chevy|birks|aldo|mango|primark|asos|boohoo|prettylittlething|fashion nova|reformation|sezane|ganni|cos|arket|whistles|hobbs|boden|seasalt|joules|fatface|white stuff|jack wills|superdry|ted baker|reiss|allsaints|all saints|sweaty betty|gymshark|alo|vuori|spanx|hokas|coast|designer|monsoon|phase eight|river island|marks and spencer|john lewis|oasis|wallis|dorothy perkins|new look|topshop|hush|joseph|sisley|kmart|myer|country road|witchery|seed heritage|forever new|princess polly|showpo|peppermayo|meshki|dunnes|penneys|mint velvet|roman|jigsaw|whistles|hobbs|kaliko|joanna hope|jd williams|nobodys child|other stories|seasalt|fat face|white stuff|lk bennett|french connection|nasty gal|in the style|lipsy|quiz|jacques vert|damsel in a dress|sosandar|finery|nobody s child)\b/
const host = (d: string) => String(d || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")
// Word forms for matching only: "men's"/"mens" → men, "ladies"/"womens" → women, plurals → singular.
// Same product, other word: these count as one when matching keywords to titles
const SYNONYM: Record<string, string> = {
  sneaker: "shoe", trainer: "shoe", shoe: "shoe",
  jumper: "sweater", pullover: "sweater", sweater: "sweater",
  trouser: "pant", pant: "pant", slack: "pant",
  tee: "tshirt", tshirt: "tshirt",
  sundress: "dress",
}
function stem(w: string): string {
  const b = baseStem(w)
  return SYNONYM[b] || b
}
function baseStem(w: string): string {
  if (w === "mens" || w === "man" || w === "male") return "men"
  if (w === "womens" || w === "woman" || w === "ladies" || w === "lady" || w === "female") return "women"
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y"
  if (w.length > 4 && /(ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2)
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1)
  return w
}
const stemAll = (s: string) => s.split(" ").filter(Boolean).map(stem)
// Words a keyword may have that a product title doesn't need ("womens coats" = a coat sold to women)
const OPTIONAL = new Set(["women", "men", "unisex", "for", "the", "and", "with", "cheap", "best", "buy", "online", "uk", "us", "usa", "au", "australia", "ireland", "sale", "new"])

const norm = (s: string) => s.toLowerCase().replace(/[‘’]s\b/g, "").replace(/[^a-zA-Z\u00C0-\u024F ]+/g, " ").replace(/\s+/g, " ").trim()

type MarketData = Awaited<ReturnType<typeof loadMarket>>

// Everything both builds need for one market: competitor titles per store, our live titles, planner
// months and the base list, plus matchers. Loaded once per build.
async function loadMarket(market: MarketCode) {
  const db = getServiceClient()
  const m = MARKETS.find((x) => x.code === market) || MARKETS[0]
  const since = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10)

  const [plannerRaw, products, competitors, base, own] = await Promise.all([
    selectAll<{ keyword: string; avg_monthly: number; months: number[] | null }>(db, "season_keywords", "keyword,avg_monthly,months", (q) => q.eq("country", market), "keyword").catch(() => []),
    // 8 lanes side by side (409k products after the full scan of 16 Dec 2026: one page after another took minutes).
    // A failed read throws, so an empty list is never cached for a day as if competitors sold nothing.
    selectAllFast<{ competitor_domain: string; title: string; vendor: string | null; markets: string[]; bestseller_rank: number | null }>(
      db,
      "competitor_products",
      "competitor_domain,title,vendor,markets,bestseller_rank",
      (q) => q.gte("last_seen", since),
    ),
    selectAll<{ domain: string; markets: string[] | null; status: string }>(db, "competitors", "domain,markets,status", undefined, "id").catch(() => []),
    readFile(path.join(process.cwd(), "public", LOCAL_KW_FILE[market] || "keywords.json"), "utf8")
      .then((t) => JSON.parse(t) as { k: string; uk?: number; us?: number; vol?: number; tu?: number; ta?: number }[])
      .catch(() => []),
    // Our own Google store(s) in this market: live product titles (public feed)
    COUNTRY_STORES[market] ? liveTitles(COUNTRY_STORES[market]).catch(() => []) : Promise.resolve(null),
  ])

  // Same keywords as Seasons: only clothing searches (drops brand and off-topic keywords), checked
  // against the fashion word list and our own store's live titles (src/lib/fashion-words.ts)
  const ownWords = titleWordSet((own || []).map((t) => t.title))
  const planner = plannerRaw.filter((r) => isFashionKeyword(r.keyword, ownWords))

  // A competitor is in this market when the tracker row OR its scanned products say so.
  const codes = m.competitorCodes as readonly string[]
  const inCodes = (list: string[] | null | undefined) => (list || []).some((x) => codes.includes(String(x).toUpperCase()))
  const dead = new Set(competitors.filter((c) => c.status === "dead").map((c) => host(c.domain)))
  const inMarket = new Set(competitors.filter((c) => c.status !== "dead" && inCodes(c.markets)).map((c) => host(c.domain)))
  for (const p of products) if (inCodes(p.markets) && !dead.has(host(p.competitor_domain))) inMarket.add(host(p.competitor_domain))

  const titlesByDomain = new Map<string, string[]>()
  for (const p of products) {
    const d = host(p.competitor_domain)
    if (!inMarket.has(d)) continue
    const list = titlesByDomain.get(d) || []
    list.push(norm(p.title))
    titlesByDomain.set(d, list)
  }

  // Every word any tracked store uses in a title (all markets): a keyword word that's not in here is
  // most likely a brand name (hokas, barbour, karen millen).
  const knownWords = new Set<string>()
  for (const p of products) for (const w of stemAll(norm(p.title))) knownWords.add(w)

  // Per competitor: word → set of title indexes, so "sells every word of the keyword" is a set intersection.
  const index = Array.from(titlesByDomain.entries()).map(([d, titles]) => {
    const byWord = new Map<string, Set<number>>()
    titles.forEach((t, i) => {
      for (const w of Array.from(new Set(stemAll(t)))) {
        if (!w) continue
        if (!byWord.has(w)) byWord.set(w, new Set())
        byWord.get(w)!.add(i)
      }
    })
    return { d, byWord }
  })
  const match = (keyword: string) => {
    const all = Array.from(new Set(stemAll(keyword)))
    const words = all.filter((w) => !OPTIONAL.has(w))
    if (!words.length) words.push(...all)
    const typeNoun = keyword.split(" ").pop() || ""
    const noun = stem(typeNoun)
    const brand = BRAND_RE.test(keyword) || (knownWords.size > 0 && words.some((w) => w.length > 1 && !knownWords.has(w)))
    const sellerDomains: string[] = []
    const typeSellerDomains: string[] = []
    const qualifiers = words.filter((w) => w !== noun)
    let near = 0
    for (const { d, byWord } of index) {
      if (byWord.has(noun)) typeSellerDomains.push(d)
      if (qualifiers.length ? qualifiers.every((w) => byWord.has(w)) : byWord.has(noun)) near++
      const sets = words.map((w) => byWord.get(w))
      if (sets.some((st) => !st)) continue
      const [first, ...rest] = (sets as Set<number>[]).sort((a, b) => a.size - b.size)
      for (const i of Array.from(first)) if (rest.every((st) => st.has(i))) { sellerDomains.push(d); break }
    }
    return { sellerDomains, typeNoun, typeSellerDomains, brand, near }
  }

  // "Our stores sell it?": live products of our store(s) in this market whose title has every word
  // (same rule as the Season Board's coverage). null = we have no store in this market.
  const ownIdx = own ? indexTitles(own.map((t) => t.title)) : null
  const ours = (keyword: string) => (ownIdx ? coveredBy(keyword, ownIdx) : null)

  // Rising now: the Season Board says its season is starting (list-by month or the climb), or the
  // Keyword Planner trend in keywords.json is above +10% (US trend for the US, UK trend elsewhere).
  const month = new Date().getUTCMonth()
  const inRange = (x: number, from: number, to: number) => (from <= to ? x >= from && x <= to : x >= from || x <= to)
  const seasonRising = new Map<string, string>()
  for (const r of planner) {
    if (!Array.isArray(r.months) || r.months.length !== 12) continue
    const t = timing(r.months)
    if (t.evergreen || t.peakVol <= 0) continue
    const starting = month === t.listBy || (t.onset !== t.peak && inRange(month, t.onset, (t.peak + 11) % 12))
    if (starting) seasonRising.set(norm(r.keyword), `Season starts: list by ${MONTHS[t.listBy]}, peak in ${MONTHS[t.peak]}`)
  }
  const trendRising = new Map<string, string>()
  for (const b of base) {
    const tr = market === "US" ? b.ta : b.tu
    if (tr != null && tr > 10) trendRising.set(norm(b.k), `Searches trending up +${Math.round(tr)}% (${market === "US" ? "US" : "UK"} Keyword Planner)`)
  }
  const risingOf = (k: string) => seasonRising.get(k) || trendRising.get(k) || null

  return { m, planner, products, base, inMarket, titlesByDomain, match, ours, risingOf }
}

export async function buildKeywords(market: MarketCode): Promise<{ keywords: FinderKeyword[]; competitorsInMarket: number; plannerCount: number; productsScanned: number; productsInMarket: number; ourStores: string[]; byDomain: Record<string, { n: number; top: string[] }> }> {
  const md: MarketData = await loadMarket(market)
  const { planner, products, base, inMarket, titlesByDomain } = md

  const map = new Map<string, FinderKeyword>()
  const get = (kw: string) => {
    const k = norm(kw)
    if (!k || k.split(" ").length < 2) return null
    let x = map.get(k)
    if (!x) {
      x = { keyword: k, volume: null, now: null, sources: [], sellers: 0, sellerDomains: [], typeNoun: "", typeSellers: 0, typeSellerDomains: [], near: 0, brand: false, bestsellerHits: 0, ours: null, rising: null, score: 0 }
      map.set(k, x)
    }
    return x
  }

  for (const p of products) {
    if (!inMarket.has(host(p.competitor_domain))) continue
    for (const ph of phrasesFromTitle(p.title, p.vendor)) {
      const x = get(ph)
      if (!x) continue
      if (!x.sources.includes("competitors")) x.sources.push("competitors")
      if (p.bestseller_rank != null && p.bestseller_rank <= 20) x.bestsellerHits++
    }
  }
  for (const r of planner) {
    if (OFF_NICHE.test(norm(r.keyword))) continue
    const x = get(r.keyword)
    if (!x) continue
    x.volume = Math.max(x.volume || 0, Number(r.avg_monthly) || 0)
    const mv = Array.isArray(r.months) && r.months.length === 12 ? Number(r.months[new Date().getUTCMonth()]) : NaN
    if (Number.isFinite(mv)) x.now = Math.max(x.now || 0, mv)
    if (!x.sources.includes("planner")) x.sources.push("planner")
  }
  // Product nouns competitors actually use ("coat", "dress", "boots"…): generic keywords must end in one.
  const nouns = new Map<string, number>()
  map.forEach((x) => {
    const last = stem(x.keyword.split(" ").pop() || "")
    nouns.set(last, (nouns.get(last) || 0) + 1)
  })
  const relevant = (kw: string) => {
    const k = norm(kw)
    if (OFF_NICHE.test(k)) return false
    return nouns.size === 0 || (nouns.get(stem(k.split(" ").pop() || "")) || 0) >= 3
  }
  for (const b of base) {
    const v = baseVol(b, market)
    if (!v) continue
    const x = map.get(norm(b.k)) || (v >= 1000 && relevant(b.k) ? get(b.k) : null)
    if (!x) continue
    if (x.volume == null) x.volume = v
    if (!x.sources.includes("base")) x.sources.push("base")
  }

  // Candidates first (cheap demand score), then count sellers only for those.
  const demandOf = (x: FinderKeyword) => Math.log10((x.volume || 0) + 10) + x.bestsellerHits * 0.6 + (x.sources.length - 1) * 0.5
  // The 2,500 strongest keywords by demand: Seasons keywords (Keyword Planner upload for this country),
  // the base list and competitor product phrases. All ~12K US keywords don't fit: the list must stay under
  // Next's 2 MB cache item and Vercel's 4.5 MB response, or every load takes ~30 s. Pages that show every
  // Seasons keyword (Seasons, All keywords) get their tracked sellers from buildCoverage instead.
  const keywords = Array.from(map.values())
    .filter((x) => x.volume != null || x.bestsellerHits > 0 || x.sources.length > 1)
    .sort((a, b) => demandOf(b) - demandOf(a))
    .slice(0, 2500)

  // Per tracked store: which (non-brand) keywords it sells, for the Competitors page
  const perDomain = new Map<string, FinderKeyword[]>()
  for (const x of keywords) {
    const r = md.match(x.keyword)
    x.typeNoun = r.typeNoun
    x.brand = r.brand
    x.sellers = r.sellerDomains.length
    x.sellerDomains = r.sellerDomains.slice(0, 8)
    x.typeSellers = r.typeSellerDomains.length
    x.typeSellerDomains = r.typeSellerDomains.slice(0, 8)
    x.near = Math.max(r.near, r.sellerDomains.length)
    x.ours = md.ours(x.keyword)
    x.rising = x.brand ? null : md.risingOf(x.keyword)
    if (!x.brand) for (const d of r.sellerDomains) perDomain.set(d, [...(perDomain.get(d) || []), x])
    // Gap score: demand divided by how covered it already is among tracked competitors.
    // Brand searches go down: we can't sell those brands. Rising keywords go up: find their sellers first.
    x.score = Math.round((demandOf(x) / (1 + x.sellers * 0.35)) * (x.brand ? 0.25 : 1) * (x.rising ? 1.5 : 1) * 100) / 100
  }
  const byDomain: Record<string, { n: number; top: string[] }> = {}
  perDomain.forEach((list, d) => {
    byDomain[d] = { n: list.length, top: list.slice().sort((a, b) => (b.volume || 0) - (a.volume || 0)).slice(0, 6).map((x) => x.keyword) }
  })

  keywords.sort((a, b) => b.score - a.score)
  let productsInMarket = 0
  titlesByDomain.forEach((t) => (productsInMarket += t.length))
  return { keywords, competitorsInMarket: inMarket.size, plannerCount: planner.length, productsScanned: products.length, productsInMarket, ourStores: COUNTRY_STORES[market] || [], byDomain }
}

const baseVol = (b: { uk?: number; us?: number; vol?: number }, market: MarketCode): number => {
  if (b.vol != null) return b.vol
  if (market === "US") return b.us || 0
  if (market === "UK") return b.uk || 0
  // Australia: English keywords, no own list yet. Estimate ~40% of UK volume (population ratio)
  // until Keyword Planner data for AU is uploaded on the Season Board.
  if (market === "AU") return Math.round((b.uk || 0) * 0.4)
  return Math.round((b.uk || 0) / 12)
}

// Coverage for every keyword other pages show (Keyword Research list + Season Board uploads) in one
// market: [tracked sellers, our live products, brand 1/0]. Keyed by the normalised keyword.
export async function buildCoverage(market: MarketCode): Promise<{ market: MarketCode; coverage: CoverageMap; ourStores: string[] }> {
  const md = await loadMarket(market)
  const coverage: CoverageMap = {}
  const add = (raw: string) => {
    const k = norm(raw)
    if (!k || coverage[k]) return
    const r = md.match(k)
    coverage[k] = [r.sellerDomains.length, md.ours(k), r.brand ? 1 : 0]
  }
  for (const r of md.planner) add(r.keyword)
  // The base list is shared by the US and UK on Keyword Research: compute it for every market that has it
  for (const b of md.base) add(b.k)
  return { market, coverage, ourStores: COUNTRY_STORES[market] || [] }
}

// ── Store check: is a found domain a Shopify store, and do we track it already?
export interface StoreCheck {
  domain: string
  tracked: boolean
  trackedStatus: string | null
  shopify: boolean
  name: string | null
  country: string | null
  currency: string | null
  products: number | null
  shipsTo: string[]
  sampleTitles: string[]
  error: string | null
}

export function cleanDomain(raw: string): string | null {
  const s = raw.trim().toLowerCase()
  if (!s) return null
  try {
    const u = new URL(s.startsWith("http") ? s : `https://${s}`)
    const host = u.hostname.replace(/^www\./, "")
    return /\.[a-z]{2,}$/.test(host) ? host : null
  } catch {
    return null
  }
}

export async function checkStores(raw: string[]): Promise<StoreCheck[]> {
  const domains = Array.from(new Set(raw.map(cleanDomain).filter((d): d is string => !!d))).slice(0, 30)
  const db = getServiceClient()
  const { data: tracked } = await db.from("competitors").select("domain,status").in("domain", domains)
  const trackedMap = new Map((tracked || []).map((t: { domain: string; status: string }) => [t.domain, t.status]))

  return Promise.all(
    domains.map(async (domain): Promise<StoreCheck> => {
      const out: StoreCheck = {
        domain,
        tracked: trackedMap.has(domain),
        trackedStatus: trackedMap.get(domain) || null,
        shopify: false,
        name: null,
        country: null,
        currency: null,
        products: null,
        shipsTo: [],
        sampleTitles: [],
        error: null,
      }
      try {
        const meta = await fetch(`https://${domain}/meta.json`, { signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0" } })
        if (meta.ok) {
          const j = await meta.json()
          out.shopify = !!j.myshopify_domain
          out.name = j.name || null
          out.country = j.country || null
          out.currency = j.currency || null
          out.products = typeof j.published_products_count === "number" ? j.published_products_count : null
          out.shipsTo = Array.isArray(j.ships_to_countries) ? j.ships_to_countries.slice(0, 30) : []
        }
        const prod = await fetch(`https://${domain}/products.json?limit=8`, { signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0" } })
        if (prod.ok) {
          const j = await prod.json()
          out.shopify = true
          out.sampleTitles = (j.products || []).slice(0, 5).map((p: { title: string }) => p.title)
        }
        if (!out.shopify) out.error = "Not a Shopify store (or it blocks checks)."
      } catch (e: unknown) {
        out.error = e instanceof Error && e.name === "TimeoutError" ? "Store didn't answer in time." : "Couldn't reach the store."
      }
      return out
    }),
  )
}
