// The exact same product on 1688, next to a supplier price that is too high (no imports, so tests load it with plain
// node). Owner, 25 Dec 2026: "if USAdrop quoted us but we found a cheaper version, from now on also send this in the
// Slack channels with the exact link" and "when supplier charges us a lot, send the AlphaShop link with it".
// A 1688 price is only the item: USAdrop also pays the shipping, packaging and its own fee. So "too high" is their price
// against the 1688 price plus what they normally add, never against the 1688 price alone.
// EXTRA and FACTOR: measured on 25 Dec 2026 on 209 products with both a USAdrop price and an exact match on 1688 (half of
// them within 12%, 78% within 25%). They decide what we ask in Slack and
// the estimate shown on Product Launch (launch-cost.ts): never a COGS in the P&L, never a price rule.

export type Kind = "coat" | "jacket" | "dress" | "top" | "shoes" | "bottoms" | "knit" | "set"
// cny = the lowest normal price, mid = the middle one of the n exact matches, offer = the link's number, on = checked
// facts = what 1688 says about that listing (only the ones looked up for Product Launch, launch-cost.ts)
export type Facts = { sold: number | null; refund: number | null; service: number | null; seller: string | null; warning: string | null }
export type Match = { type: Kind | null; cny: number; mid: number; n: number; offer: string; on: string; facts?: Facts }
export type Found = Match | { none: true; on: string }
export const isMatch = (f: Found | null | undefined): f is Match => !!f && !("none" in f)

const EXTRA: Record<Kind, number> = { coat: 24.56, jacket: 18.18, dress: 13.12, top: 10.12, shoes: 18.19, bottoms: 12.07, knit: 14.04, set: 17.29 }
const FACTOR: Record<string, number> = { US: 0.99, UK: 0.63, IE: 1.28 } // Australia: USAdrop has given no price there yet
export const TOO_HIGH = 1.25 // more than 25% above the estimate
export const FRESH_DAYS = 14 // an older 1688 price isn't sent; it's looked up again first
export const NEW_A_DAY = 3 // new messages a day, the biggest difference first (owner: "keep it clean and lean")

// What USAdrop would normally ask, in USD. cny = the ECB rate (CNY per 1 USD). null = can't be said: never guessed
export function normalCost(m: Match, country: string | undefined, cny: number | null | undefined): number | null {
  return costOf(m.type, m.mid, country, cny)
}
export function costOf(type: Kind | null, mid: number, country: string | undefined, cny: number | null | undefined): number | null {
  const f = country ? FACTOR[country] : undefined
  return type && f && cny && cny > 0 ? mid / cny + EXTRA[type] * f : null
}
// USAdrop's price for the same product to another country, turned into this one: what they add on top of the item changes
// with the country, the item doesn't. A price under what they normally add counts as all extra, so it never ends below 0
export function fromCountry(type: Kind | null, usd: number, from: string, to: string | undefined): number | null {
  const a = FACTOR[from], b = to ? FACTOR[to] : undefined
  if (!type || !a || !b || !(usd > 0)) return null
  const item = Math.max(0, usd - EXTRA[type] * a)
  return item + ((usd - item) * b) / a
}
export const fresh = (on: string, now: number): boolean => now - Date.parse(on) < FRESH_DAYS * 86_400_000

export const link1688 = (offer: string): string => `https://detail.1688.com/offer/${offer}.html`
export const LINK_FIELD = "Same product on 1688"
export const linkText = (m: Match): string => `¥${Number(m.cny.toFixed(2))} ${link1688(m.offer)}`
export const QUESTION = "Can you buy it there and send us a new price?"

// The matches Claude called the same → the one we link: the lowest price, without prices far below the others (under 60%
// of the middle one: often a deposit, a sample or one small part)
export type Offer = { id: string; cny: number; image: string; sold?: number | null; notes?: string[]; tags?: string[] }
export function pick(same: Offer[]): { best: Offer; mid: number; n: number } | null {
  if (!same.length) return null
  const p = same.map((o) => o.cny).sort((a, b) => a - b)
  const mid = p.length % 2 ? p[(p.length - 1) / 2] : (p[p.length / 2 - 1] + p[p.length / 2]) / 2
  const best = same.filter((o) => o.cny >= 0.6 * mid).sort((a, b) => a.cny - b.cny)[0]
  return { best, mid, n: same.length }
}

// The kind of product, from its title: what USAdrop adds differs (a coat ships heavier than a top). null = not clear
const KINDS: [Kind, RegExp][] = [
  ["shoes", /\bshoes?\b|\bboots?\b|sneaker|trainers?\b|loafer|slipper|\bclogs?\b|sandal|\bheels\b|moccasin|\bmules?\b|\bpumps\b|\boxfords?\b|\bbrogues?\b|\bflats\b|slingback|slip[- ]ons?\b|espadrille|ballerina|mary jane|booties/],
  ["set", /two.piece|2.piece|\bset\b|tracksuit|three.piece|pyjama|pajama|co-ord/],
  ["coat", /coat\b|coats\b|parka|puffer|poncho|\bcape\b|down jacket|quilted jacket|shearling|\bsuits?\b|sherpa/],
  ["jacket", /jacket|blazer|gilet|\bvest\b|waistcoat|\bshacket/],
  ["dress", /dress|gown|jumpsuit|overall|dungaree|romper|playsuit/],
  ["knit", /sweater|jumper|cardigan|\bknit|hoodie|sweatshirt|fleece|pullover/],
  ["bottoms", /trouser|\bpants\b|jeans|skirt|\bshorts\b|jogger|legging|sweatpants|chino/],
  ["top", /shirt|\btops?\b|blouse|\bpolo|\btee\b|henley|bodysuit|camisole|tunic/],
]
const NOT_THE_KIND = /\bbutton[- ]?down\b|\bshort[- ]sleeves?\b|\bset[- ]in\b|\boxford (?=shirt|cotton|button)|\bdress (?=shirt|shoes?|trousers|pants|boots?)|\bsuit (?=trousers|pants)|\b(?:for|with|over) .*$/g
export function kindOf(title: string): Kind | null {
  const full = title.toLowerCase()
  const name = full.split(" – ")[0].replace(NOT_THE_KIND, "")
  if (/gilet|\bvest\b|waistcoat/.test(name) && !/suit|set\b|dress|shirt|sweater|knit/.test(name)) return "jacket"
  for (const text of [name, full]) for (const [k, re] of KINDS) if (re.test(text)) return k
  return null
}

// The lines of a price message: CHEAPER ON 1688 only shows what they need, and the link is always above our own product
type Line = { k: string; v: string }
const SHOWN = ["We pay", "ShipGoods quoted", LINK_FIELD, "Question", "New price", "Answer", "Agreed", "Link", "Product ID"]
export function costLines(fields: Line[]): Line[] {
  if (fields.some((f) => f.k === "Mode" && f.v === "1688")) return SHOWN.flatMap((k) => fields.filter((f) => f.k === k))
  const link = fields.filter((f) => f.k === LINK_FIELD), rest = fields.filter((f) => f.k !== LINK_FIELD)
  const at = rest.findIndex((f) => f.k === "Link")
  return at < 0 ? [...rest, ...link] : [...rest.slice(0, at), ...link, ...rest.slice(at)]
}

// The price they answer in a "cheaper on 1688" thread: "21.50", "can do $21". Links, the word 1688 and yuan prices are no
// price for us; two different prices, or none = null and a person (or Claude) reads the answer
export function priceSaid(text: string): number | null {
  const t = String(text || "").replace(/<[^>]*>|https?:\/\/\S+/g, " ").replace(/\b1688\b/g, " ")
    .replace(/[¥￥]\s*\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s*(?:rmb|cny|yuan|[¥￥元])/gi, " ")
    .replace(/\d+(?:[.,]\d+)?\s*(?:%|days?|hours?|weeks?|pcs|pieces?|units?|kg|g|cm)\b|\d+\s*%/gi, " ")
  const all = Array.from(new Set((t.match(/\d+(?:[.,]\d{1,2})?/g) || []).map((x) => Number(x.replace(",", ".")))))
  return all.length === 1 && all[0] >= 3 && all[0] < 1000 ? all[0] : null
}

// Which too-high products get a message now: the ones asked before stay; new ones up to NEW_A_DAY a day, the biggest
// difference first, and only on the supplier's working days. over = their price minus the estimate, in USD
export type Candidate = { key: string; over: number; asked: boolean; quiet: boolean }
export function toAskNow(list: Candidate[], askedToday: number, open: boolean): Set<string> {
  const fit = open ? list.filter((c) => !c.asked && !c.quiet).sort((a, b) => b.over - a.over).slice(0, Math.max(0, NEW_A_DAY - askedToday)) : []
  return new Set([...list.filter((c) => c.asked && !c.quiet), ...fit].map((c) => c.key))
}
export const chinaWeekday = (at: number): boolean => { const d = new Date(at + 8 * 3_600_000).getUTCDay(); return d >= 1 && d <= 5 }
