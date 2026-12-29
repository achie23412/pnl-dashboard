// Does this exact product fit this store NOW? One rule for every place that picks products: the batch picks (upload
// planner, Full process, Refill) and Put live on Product Launch (owner, 22 Dec 2026: "based on what do you pick these
// exact products. make that bulletproof"). Before, the season was looked up per broad type: linen summer trousers were
// "Trousers, sells all year" and stood 2nd in December, and every shoe was "in season". Pure, so npm test can run it.
//
// hold = never picked or ticked by itself; the owner can still tick it. A product is held when:
//  1. a summer or winter word in its title says its season isn't open (coach: "no summer items in winter"). Open = from
//     5 weeks before the season's "list by" date (Seasons calendar) until the next season's "list by" date
//     A holiday in its title counts the same way: open from 12 to 2 weeks before the day (our own choice: Google needs
//     weeks to learn, a parcel 1-2 weeks). Found 30 Dec 2026: a Halloween blazer stood 1st at W&F and 3rd at C&C
//  2. its season is over: 30%+ fewer searches for this kind of product next month (Kevin's rule, SEASON_FALL in
//     product-alerts.ts) AND next month below a normal month. Without the second part every jumper was held in December:
//     searches halve after Christmas, but January is still a normal month and jumpers sold at ROAS 3.79 (W&F)
//  3. its price is over 2x the highest price that sold in this store in the last 30 days (no proof it sells here)
// Tested on 821 products with ads, 22 Nov - 22 Dec 2026 (all together ROAS 2.64): products rule 2 holds 1.79, products
// that fall 30%+ to a still normal month 2.68. "Off-season" by searches said nothing (2.67; S&A maxi dresses 3.62), so
// it holds nothing. Rule 1 had only 4 sales to test on, so it stands on the coach's rule. Rule 3 is our own.
// Missing data never holds a product and never lifts it.

// Product nouns → type. The type is the LAST noun of the first part of the title ("Floral Midi Dress and Cropped Jacket
// Set" = dress, "Shirt Dress" = dress, "Tracksuit Set – Pullover Hoodie" = tracksuit). same = one word for search terms.
const NOUNS: Record<string, [type: string, same?: string]> = {
  puffer: ["Coats & Jackets", "jacket"], parka: ["Coats & Jackets"], trench: ["Coats & Jackets", "coat"], coat: ["Coats & Jackets"],
  overcoat: ["Coats & Jackets", "coat"], jacket: ["Coats & Jackets"], blazer: ["Coats & Jackets"], gilet: ["Coats & Jackets"], vest: ["Coats & Jackets"],
  cardigan: ["Knitwear"], sweater: ["Knitwear", "jumper"], jumper: ["Knitwear"], pullover: ["Knitwear", "jumper"], turtleneck: ["Knitwear", "jumper"],
  hoodie: ["Hoodies & Sweatshirts"], sweatshirt: ["Hoodies & Sweatshirts"],
  dress: ["Dresses"], gown: ["Dresses", "dress"], sundress: ["Dresses", "dress"], jumpsuit: ["Jumpsuits"], romper: ["Jumpsuits"],
  jean: ["Jeans"], trouser: ["Trousers"], pant: ["Trousers", "trouser"], chino: ["Trousers"], jogger: ["Trousers"], sweatpant: ["Trousers", "trouser"],
  slack: ["Trousers", "trouser"], legging: ["Activewear"], tracksuit: ["Activewear"], short: ["Shorts"], skirt: ["Skirts"],
  blouse: ["Tops"], shirt: ["Tops"], polo: ["Tops"], tee: ["Tops", "t-shirt"], "t-shirt": ["Tops"], top: ["Tops"], tank: ["Tops"],
  boot: ["Shoes"], bootie: ["Shoes", "boot"], wedge: ["Shoes"], sneaker: ["Shoes", "trainer"], trainer: ["Shoes"], loafer: ["Shoes"], sandal: ["Shoes"], heel: ["Shoes"], shoe: ["Shoes"],
  slipper: ["Shoes"], clog: ["Shoes"], mule: ["Shoes"], flat: ["Shoes"], pump: ["Shoes"], moccasin: ["Shoes"], espadrille: ["Shoes"], brogue: ["Shoes"],
  bag: ["Bags"], handbag: ["Bags", "bag"], scarf: ["Accessories"], hat: ["Accessories"], beanie: ["Accessories"], glove: ["Accessories"], belt: ["Accessories"],
  pajama: ["Loungewear"], pyjama: ["Loungewear", "pajama"], robe: ["Loungewear"],
}
// One ending comes off, never two: "dresses" became "dres" and then never matched a dress (audit, 22 Dec 2026)
const singular = (w: string) => {
  if (/(ss|us)$/.test(w)) return w
  const r = w.replace(/(sh|ch|x|ss)es$/, "$1")
  return r !== w ? r : w.replace(/s$/, "")
}
// "Short sleeve", "flat front", "wedge sole" and "heel tab" are no shorts, flats, wedges or heels: these are only a product as a plural
const PLURAL_ONLY = new Set(["short", "flat", "pump", "heel", "slack", "mule", "wedge"])
const canon = (w: string) => { const s = singular(w); return NOUNS[s]?.[1] || s }
const wordsOf = (t: string) => t.toLowerCase().replace(/[’']/g, "").replace(/\bt shirts?\b/g, "t-shirt").replace(/[^a-z0-9-]+/g, " ").split(" ").map((w) => w.replace(/^-+|-+$/g, "")).filter(Boolean)

export function mainNoun(title: string): { noun: string; type: string } | null {
  const last = (part: string) => {
    let hit: { noun: string; type: string } | null = null
    for (const w of wordsOf(part)) { const s = singular(w); if (Object.hasOwn(NOUNS, s) && !(w === s && PLURAL_ONLY.has(s))) hit = { noun: canon(w), type: NOUNS[s][0] } }
    return hit
  }
  const head = title.split(/\s[–—-]\s|,|\(|\bwith\b|\band\b|&|\bfor\b/i)[0]
  return last(head) || last(title)
}

// ---- Searches per kind of product ("ankle boots", "wedding guest dress"), from the market's Seasons data
// terms = its shortest search terms; size = how many search terms share its monthly pattern; growth = next month against
// this month; next = next month against an average month of the year
export type SearchKind = { terms: string[]; size: number; status: string; growth: number; next: number }
const FILLER = new Set(["for", "the", "and", "with", "a", "of", "in", "to", "men", "man", "women", "woman", "womens", "mens", "lady", "ladie", "ladies", "s", "up", "on"])
const termCache = new Map<string, string[]>()
export function termWords(keyword: string): string[] {
  let w = termCache.get(keyword)
  if (!w) termCache.set(keyword, (w = Array.from(new Set(wordsOf(keyword).map(canon).filter((x) => !FILLER.has(x))))))
  return w
}

// The most exact kind this title belongs to: every word of the term is in the title, the product's own noun included.
// Most words first ("wedding guest dress" over "midi dress"), then the pattern shared by the fewest terms.
export function kindFor(title: string, kinds: SearchKind[] | null | undefined): { kind: SearchKind; term: string } | null {
  const noun = mainNoun(title)?.noun
  if (!noun || !kinds?.length) return null
  const have = new Set(wordsOf(title).map(canon))
  let best: { kind: SearchKind; term: string } | null = null
  let bestN = 0
  for (const kind of kinds) for (const term of kind.terms) {
    const ws = termWords(term)
    if (!ws.includes(noun) || !ws.every((w) => have.has(w))) continue
    if (ws.length > bestN || (ws.length === bestN && best && kind.size < best.kind.size)) { best = { kind, term }; bestN = ws.length }
  }
  return best
}

// ---- Season words that leave no doubt (linen = summer). "Coat", "knit" or "floral" are not here: their searches decide
const SUMMER = /\b(linen|summer|swim\w*|bikinis?|sandals?|shorts|sundress(es)?|beach\w*)\b/i
// "Fur-free" says there is no fur (audit, 22 Dec 2026)
const WINTER = /\b(winter|puffers?|parkas?|fleece|sherpa|thermal|heated|teddy|fur(?![\s-]*free\b)|snow)\b/i
export function seasonWord(title: string): "summer" | "winter" | null {
  const s = SUMMER.test(title), w = WINTER.test(title)
  return s === w ? null : s ? "summer" : "winter"
}
// Easter moves every year, so it isn't here
const HOLIDAYS: { name: string; re: RegExp; month: number; day: number }[] = [
  { name: "Valentine's", re: /\bvalentine/i, month: 2, day: 14 },
  { name: "St Patrick's", re: /\b(st\.?|saint) patrick/i, month: 3, day: 17 },
  { name: "Halloween", re: /\bhalloween\b/i, month: 10, day: 31 },
  { name: "Christmas", re: /\b(christmas|xmas|santa)\b/i, month: 12, day: 25 },
]
export const HOLIDAY_DAYS = { from: 84, to: 14 }
export function holidayWindow(title: string, today: string): { name: string; open: boolean; opens: string } | null {
  const h = HOLIDAYS.find((x) => x.re.test(title))
  if (!h) return null
  const day = (y: number, minus: number) => new Date(Date.UTC(y, h.month - 1, h.day - minus)).toISOString().slice(0, 10)
  const y = Number(today.slice(0, 4))
  const yr = today < day(y, HOLIDAY_DAYS.to) ? y : y + 1
  const opens = day(yr, HOLIDAY_DAYS.from)
  return { name: h.name, open: today >= opens, opens }
}
export type SeasonDates = { key: string; listMonth: number; listDay: number }[]
export const OPEN_BEFORE_DAYS = 35 // the "launch within 5 weeks" of the Product Ideas score
const WEATHER = ["spring", "summer", "autumn", "winter"]
// Open now? else the day it opens. The window ends on the next season's "list by" date.
export function seasonWindow(season: "summer" | "winter", dates: SeasonDates, today: string): { open: boolean; opens: string } | null {
  const day = (y: number, d: { listMonth: number; listDay: number }, minus = 0) => new Date(Date.UTC(y, d.listMonth - 1, d.listDay - minus)).toISOString().slice(0, 10)
  const list = dates.filter((d) => WEATHER.includes(d.key)).sort((a, b) => a.listMonth - b.listMonth || a.listDay - b.listDay)
  const i = list.findIndex((d) => d.key === season)
  if (i < 0 || list.length < 2) return null
  const next = list[(i + 1) % list.length]
  const y = Number(today.slice(0, 4))
  for (const yr of [y - 1, y, y + 1]) {
    const from = day(yr, list[i], OPEN_BEFORE_DAYS)
    const to = day(i + 1 < list.length ? yr : yr + 1, next)
    if (today < from) return { open: false, opens: from }
    if (today < to) return { open: true, opens: from }
  }
  return null
}

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const nice = (d: string) => `${Number(d.slice(8, 10))} ${MONTH[Number(d.slice(5, 7)) - 1]}`
export const SEASON_FALL = -0.3 // same as product-alerts.ts (tested)
export const NORMAL_MONTH = 0.9 // under this share of an average month = below a normal month
// hold = don't pick or tick it by itself
export type Fit = { hold: boolean; mult: number; tag: string; text: string }

export function seasonFit(a: { title: string; kinds: SearchKind[] | null | undefined; dates: SeasonDates; today: string }): Fit | null {
  const h = holidayWindow(a.title, a.today)
  if (h && !h.open) return { hold: true, mult: 1, tag: `${h.name} item: from ${nice(h.opens)}`, text: `${h.name} product: list it from ${nice(h.opens)}` }
  const word = seasonWord(a.title)
  if (word) {
    const w = seasonWindow(word, a.dates, a.today)
    const name = word === "summer" ? "Summer" : "Winter"
    if (w && !w.open) return { hold: true, mult: 1, tag: `${name} item: from ${nice(w.opens)}`, text: `${name} product: list it from ${nice(w.opens)}` }
  }
  const m = kindFor(a.title, a.kinds)
  if (!m) return null
  const k = m.kind
  const text = `Searches for "${m.term}" next month: ${k.growth > 0 ? "+" : ""}${Math.round(k.growth * 100)}%`
  if (k.status === "evergreen") return { hold: false, mult: 1, tag: "Sells all year", text }
  if (k.status === "list_now" || k.status === "indexing") return { hold: false, mult: 1.6, tag: "Season starts soon", text }
  if (k.status !== "push_budget" && k.growth <= SEASON_FALL && k.next < NORMAL_MONTH) return { hold: true, mult: 1, tag: "Season over", text: `${text}, ${Math.round((1 - k.next) * 100)}% under a normal month` }
  if (k.status === "push_budget" && k.growth >= 0) return { hold: false, mult: 1.4, tag: "In season", text }
  if (k.growth <= -0.1) return { hold: false, mult: 0.7, tag: "Searches falling", text }
  return { hold: false, mult: 1, tag: "", text }
}

// ---- Price: no product near this price has sold here
export const PRICE_TIMES = 2
export const PRICE_MIN_UNITS = 30 // fewer sales than this say nothing about the store's top price
export function priceFit(price: number | null | undefined, sold: { price: number | null | undefined; units: number }[]): { hold: boolean; top: number } | null {
  const s = sold.filter((x) => x.units > 0 && Number(x.price) > 0)
  if (!(Number(price) > 0) || s.reduce((n, x) => n + x.units, 0) < PRICE_MIN_UNITS) return null
  const top = Math.max(...s.map((x) => Number(x.price)))
  return { hold: Number(price) > top * PRICE_TIMES, top }
}
