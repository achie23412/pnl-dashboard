// Competitor rules shared by Competitors and Product Ideas (pure, client + server).

// Fast grower (coach Kevin, 10 Dec 2026): a store that shot up, like 0 → 30k visits in a month. Those
// are the stores to spot and take products from. Rule: last full month 30k+ visits AND the month
// before under 10k, or at least doubled (+100%).
export const FAST_MIN = 30_000
export const FAST_FROM = 10_000
export function isFastGrower(c: { last_full_month_visits: number | null; prior_month_visits: number | null }): boolean {
  const last = c.last_full_month_visits, prior = c.prior_month_visits
  if (last == null || last < FAST_MIN || prior == null) return false
  return prior < FAST_FROM || (last - prior) / prior >= 1
}

// Visit brackets (coach Kevin, 10 Dec 2026: "0–5k visits, 10–50k visits etc." so 1,400 stores can be
// filtered instead of shown in one list). Uses the newest full month's visits.
export const VISIT_BRACKETS = [
  { key: "0-5k", label: "0–5K", min: 0, max: 5_000 },
  { key: "5-10k", label: "5–10K", min: 5_000, max: 10_000 },
  { key: "10-50k", label: "10–50K", min: 10_000, max: 50_000 },
  { key: "50-100k", label: "50–100K", min: 50_000, max: 100_000 },
  { key: "100-250k", label: "100–250K", min: 100_000, max: 250_000 },
  { key: "250k-1m", label: "250K–1M", min: 250_000, max: 1_000_000 },
  { key: "1m+", label: "1M+", min: 1_000_000, max: Infinity },
] as const
export const NO_VISITS = "none"
export function bracketOf(visits: number | null | undefined): string {
  if (visits == null) return NO_VISITS
  return (VISIT_BRACKETS.find((b) => visits >= b.min && visits < b.max) || VISIT_BRACKETS[0]).key
}

// ---- Strong competitors: the only stores products are picked from (owner, 22 Dec 2026: "look at competitors that have
// great high monthly visitors, we take their bestsellers and the ones with most growth month over month … we don't just
// take random products of competitors with only 1K monthly visitors"). Strong = 20K+ visits last month (the owner's
// earlier bar for a good competitor), or 10K+ and at least doubled in a month (sagebailey.com in the owner's example:
// 165 → 13.3K). Counted on 4,481 tracked stores that day: 63% had under 5K visits, 14% had 20K+.
// The 10K floor, the points and the top 20 are our own numbers (coach: "10–20 best-sellers each"), no numbers were given.
// And never a store that is losing visits, however big (owner, later that day: "good competitors with high monthly
// visitors and good MoM").
// No growth number (nothing saved for the month before, or 0) = only a really big store counts: 100K+ visits, the "high"
// of the owner's competitor check. Owner, 23 Dec 2026, on a store with 15.5K visits and 0 the month before: "dont look at
// those competitors … only if it says MoM or high visitors or high MoM they should get picked". Until then 0 counted as
// "doubled" and got all growth points. (Coach Kevin's 0 → 30K stores stay to be spotted on Competitors: isFastGrower.)
// IDEA_RULE: change it with every change of what becomes an idea, then the list is rebuilt by itself (scan-watchdog).
export const IDEA_RULE = "2026-12-23 proven"
export const HIGH_VISITS = 20_000
export const GROW_MIN = 10_000
export const BIG_VISITS = 100_000
export const TOP_BESTSELLERS = 20
export type StoreVisits = { last_full_month_visits?: number | null; prior_month_visits?: number | null; monthly_visits?: number | null }
// points 0–60: size and growth weigh the same (25 each). 10K visits = 0, 100K = 12.5, 1M = 25; doubled = 12.5, 4x = 25.
// No growth number = no growth points, never a guess.
export type Strength = { visits: number; before: number | null; growing: boolean; points: number }
export function strengthOf(c: StoreVisits): Strength | null {
  const visits = c.last_full_month_visits ?? c.monthly_visits ?? null
  const before = c.last_full_month_visits != null ? c.prior_month_visits ?? null : null
  const known = before != null && before > 0 // from 0 there is no growth number
  if (visits == null || (known && visits < before)) return null
  const growing = known && visits >= GROW_MIN && visits >= before * 2
  if (known ? visits < HIGH_VISITS && !growing : visits < BIG_VISITS) return null
  const within = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
  const size = within(Math.log10(visits / GROW_MIN) * 12.5, 0, 25)
  const growth = known ? within(Math.log2(visits / before) * 12.5, 0, 25) : 0
  return { visits, before, growing, points: Math.round(10 + size + growth) }
}

export const hostOfStore = (raw: string | null | undefined): string | null => {
  try { return raw ? new URL(raw.startsWith("http") ? raw : `https://${raw}`).hostname.replace(/^www\./, "").toLowerCase() : null } catch { return null }
}
export function strongStores(rows: (StoreVisits & { domain: string | null; store_url?: string | null; status?: string | null })[]): Map<string, Strength> {
  const out = new Map<string, Strength>()
  for (const r of rows) {
    const host = hostOfStore(r.domain || r.store_url)
    const s = host && r.status !== "dead" ? strengthOf(r) : null
    if (host && s) out.set(host, s)
  }
  return out
}

// A strong bestseller may go in every one of our stores, not only the one in the competitor's own country (owner + Kevin,
// 18 Dec 2026: "a cardigan is a cardigan"; of 642 strong stores counted on 22 Dec none was Irish, so Walsh & Farley
// would get nothing). English-speaking markets only: a German or French title can't be matched to a product type.
// No market saved = allowed: the type still has to be readable from the title.
export const ENGLISH_MARKETS = ["US", "UK", "GB", "IE", "AU", "CA", "NZ"]
export const inEnglish = (markets: string[] | null | undefined) => !markets?.length || markets.some((m) => ENGLISH_MARKETS.includes(m.toUpperCase()))

// How an idea says where it comes from. Pages read the start of the line, so an idea from before this rule (neither
// start) is told apart from one that was checked and isn't a strong bestseller.
export const shortVisits = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M` : n >= 1e5 ? `${Math.round(n / 1e3)}K` : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, "")}K` : String(n))
export const growthText = (visits: number, before: number | null | undefined) =>
  before == null ? "growth not known yet" : before === 0 ? "had 0 visits the month before" : visits === before ? "same as the month before" : `${visits > before ? "+" : ""}${Math.round((visits / before - 1) * 100).toLocaleString("en-US")}% in a month (was ${shortVisits(before)})`
export const bestsellerLine = (rank: number, domain: string, s: Pick<Strength, "visits" | "before">, others = 0) =>
  `Bestseller #${rank} at ${domain} · ${shortVisits(s.visits)} visits a month · ${growthText(s.visits, s.before)}${others ? ` · also a bestseller at ${others} other validated competitor${others === 1 ? "" : "s"}` : ""}`
// "Validated competitor" = how the pages call a strong one (owner, 22 Dec 2026: "it should say validated competitors and
// what rank the bestseller this product is")
export const VALIDATED = `${HIGH_VISITS / 1000}K+ visits a month and not falling, or ${GROW_MIN / 1000}K+ and at least doubled in a month; no growth number = only from ${BIG_VISITS / 1000}K visits`
export const NOT_STRONG = `Not a bestseller of a validated competitor (${VALIDATED})`
export const isStrongPick = (reason: string | null | undefined) => /^Bestseller #\d/.test(reason || "") && !weakSource(reason)
export const isNotStrong = (reason: string | null | undefined) => /^Not a bestseller of a (strong|validated)/.test(reason || "") || !!weakSource(reason)
export const pickLine = (reason: string | null | undefined) => (reason || "").split(". Potential ")[0]
export const pickRank = (reason: string | null | undefined) => Number(/^Bestseller #(\d+)/.exec(reason || "")?.[1]) || null
// The same line in parts, for the product card. growth also reads the line from before IDEA_RULE: "(1.4K the month before)"
export type PickSource = { rank: number; domain: string; visits: string; growth: string; up: boolean; others: number }
export function pickSource(reason: string | null | undefined): PickSource | null {
  const m = /^Bestseller #(\d+) at (\S+) · (\S+) visits a month(?: \((\S+) the month before\))?(?: · ([^·]+?))?(?: · also a bestseller at (\d+) .*)?$/.exec(pickLine(reason))
  if (!m) return null
  const also = /^also a bestseller at (\d+)/.exec(m[5] || "")
  const growth = m[4] ? `${m[4]} the month before` : (!also && m[5]) || ""
  return { rank: Number(m[1]), domain: m[2], visits: m[3], growth, up: growth.startsWith("+"), others: Number(m[6] || also?.[1] || 0) }
}

// A saved line whose store has no growth number and isn't really big: picked before 23 Dec 2026, not validated any more.
// Read from the line itself, so it counts at once everywhere (batches, Full process, Product Launch), also before the
// list is rebuilt
export function weakSource(reason: string | null | undefined): PickSource | null {
  const s = pickSource(reason)
  if (!s || !/^$|^growth not known|^had 0 |^0 the month before/.test(s.growth)) return null
  return parseFloat(s.visits) * (/M$/.test(s.visits) ? 1e6 : /K$/.test(s.visits) ? 1e3 : 1) < BIG_VISITS ? s : null
}

// Why this competitor, next to its link on Product Launch (owner, 22 Dec 2026: "also show why that competitor: high
// monthly volume, MoM"). at = only when the numbers are of another store than the link (the product was read from a second
// competitor): numbers are never shown next to a store they don't belong to
export function whyStore(reason: string | null | undefined, linkHost: string): { at: string | null; visits: string; growth: string; up: boolean; others: number } | null {
  const s = pickSource(reason)
  return s && { at: s.domain === linkHost.toLowerCase() ? null : s.domain, visits: s.visits, growth: s.growth.replace(/ \(was [^)]*\)$/, ""), up: s.up, others: s.others }
}

// A real brand's product (or its model name) in a title: never picked. The owner's rule is "no real brands"; the list is
// ours: names that can't mean anything else (not "mango", "roman", "joseph"). bylainy.com's top 3 on 22 Dec 2026 were
// On's Cloudtilt, Salomon's XT-6 and Birkenstock's Boston.
const REAL_BRAND = /\b(north face|carhartt|red wing|hokas?|salomon|new balance|uggs?|nike|adidas|patagonia|levi'?s|barbour|dr\.? martens?|birkenstocks?|boston soft footbed|timberlands?|lululemon|skims|ralph lauren|tommy hilfiger|calvin klein|michael kors|crocs|gucci|prada|chanel|dior|burberry|moncler|canada goose|arc'?teryx|asics|cloud(tilt|monster|nova)|xt-?6|golden goose|allbirds|reebok|puma|skechers|yeezy|air jordan|jordan \d+|balenciaga|versace|fendi|lacoste|hugo boss|louis vuitton|hermes|stussy)\b/i
export const isRealBrand = (title: string | null | undefined) => REAL_BRAND.test(title || "")

// The Google stores sell fashion: other scanned categories (gifts, toys, garden, gadgets…) are left out
const NON_FASHION = /^(general|home|gifts?|toys?|garden|gadgets?|pets?|crafts?|auto|beauty|health|kitchen|electronics|office|sports? equipment)\b/i
const FASHION = /coat|jacket|knit|cardigan|sweater|jumper|dress|top|shirt|blouse|trouser|pant|jean|shoe|boot|sneaker|loafer|sandal|heel|bag|skirt|short|suit|blazer|hoodie|sweat|jumpsuit|lounge|activewear|set|accessor|scarf|hat|belt|jewel|outerwear|vest|waistcoat|lingerie|swim/i
export const isFashion = (c: string) => !NON_FASHION.test(c) && FASHION.test(c)

// A strong store counts only when at least 40% of its top 20 is clothing, shoes or bags (our own number). Of 129 strong
// stores read on 22 Dec 2026, 42 were under it: gadgets, decor, suits by measure. Their "gloves" and "belts" would have
// filled the Accessories places. "Accessories" itself doesn't count: gadget stores use it for anything.
export const FASHION_SHARE = 0.4
export const fashionShare = (types: (string | null)[]) => (types.length ? types.filter((c) => c && c !== "Accessories" && isFashion(c)).length / types.length : 0)
