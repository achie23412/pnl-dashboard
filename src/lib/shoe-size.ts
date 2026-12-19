// Size numbers in the store's own market (owner, 19 Dec 2026: "make sure the conversion size is always right"). The
// imports used to copy a competitor's bare number as it was, so a UK 5 went into Helen Downey as "AU 5" (it is AU 7).
// A number is only converted when the source's country is known for sure, from (in this order):
//   1. the size itself ("US 7", "5 UK / 6 US / 38 EU")      2. the option's name ("Size (US)")
//   3. the shop's own size chart (the one UK / US / AU column that has every size)   4. the shop's currency (GBP, USD, AUD:
//      right for all 64 shoes of 7 shops whose chart or option name says the country, 19 Dec 2026)
// Not known = `unsure`: the draft keeps the source's sizes and can't go live until a person sets them. Never a guess.
//   Women: US = AU = UK + 2 · Men: US = UK + 1, AU = UK · Women's clothes in numbers: UK = AU = US + 4
// No imports here, so the tests can load it.
export type Market = "UK" | "US" | "AU"
// about: the source's product type and tags, only read for the gender when no title says it
export type SizeSource = { currency?: string | null; tables?: { rows: string[][] }[]; about?: string }
export type NumberPlan = { option: string; from: string[]; to: string[]; map: Record<string, string>; market: Market | "EU" | null; via: string }
export const STORE_MARKET: Record<string, Market> = { "Carter & Collins": "UK", "Walsh & Farley": "UK", "Susan & Allen": "US", "Helen Downey": "AU" }

const SIZE_NAME = /size|größe|maat|taille/i
// The product noun in the title's first part ("Men's Leather Low-Top Lace-Up Sneakers – Round Toe …")
const SHOE = /\b(shoes?|sneakers?|trainers?|runners|boots?|booties?|loafers?|sandals?|heels|pumps|flats|mules?|slippers?|clogs?|espadrilles?|oxfords|brogues|moccasins?|wedges|slides|slip-ons?|thongs|flip[- ]flops|ballerinas|mary janes?|stilettos?|slingbacks?|derbys|derbies)\b/i
const CLOTHES = /\b(dress(?! (shoes?|boots?|loafers?|sandals?|heels))|pants|trousers|jeans|shorts|skirt|shirt|blouse|top|jacket|coat|suit|tuxedo|jumpsuit|leggings|sweater|jumper|cardigan|blazer|belt|socks)\b/i
export function isShoe(title: string): boolean {
  const head = title.split(/\s+[–—-]\s+/)[0].replace(/\b(low|high|mid)[- ]?top\b/gi, "")
  return SHOE.test(head) && !CLOTHES.test(head)
}
export function genderOf(title: string): "women" | "men" | null {
  const w = /\b(women|woman|ladies|lady|female)/i.test(title), m = /\b(men|man|male|gentlemen)(?=\b|['’]?s\b)/i.test(title)
  if (/\b(unisex|kids?|child|children|boys?|girls?|toddler|baby)\b/i.test(title)) return null
  if (w !== m) return w ? "women" : "men"
  return !w && /\b(heels|stilettos?|pumps|slingbacks?|mary janes?|ballerinas|ballet flats|high heels?)\b/i.test(title) ? "women" : null
}
// How much higher a market's number is than the UK number
const OVER_UK = (mk: Market, g: "women" | "men", shoe: boolean): number =>
  shoe ? (mk === "UK" ? 0 : g === "women" ? 2 : mk === "US" ? 1 : 0) : mk === "US" ? -4 : 0
export function convert(n: number, from: Market, to: Market, g: "women" | "men", shoe = true): number {
  return Math.round((n - OVER_UK(from, g, shoe) + OVER_UK(to, g, shoe)) * 10) / 10
}

type Read = { UK?: number; US?: number; AU?: number; EU?: number; bare?: number }
const num = (s: string) => Number(s.replace(",", "."))
// Every number in a size label: "5 UK / 6 US / 38 EU", "EU: 36 | US: 6 | UK: 3.5", "39 (5)", "UK 6", "6.5". null = not readable
export function readSize(label: string): Read | null {
  const s = label.trim().replace(/(\d),(\d)/g, "$1.$2")
  const out: Read = {}
  const before = /\b(UK|US|AU|EU|EUR)\s*(?:size)?\s*:?\s*(\d+(?:\.\d+)?)(?![\d.]*\s*[-–]\s*\d)/gi
  const after = /(\d+(?:\.\d+)?)\s*(UK|US|AU|EUR|EU)\b/gi
  // "5 UK / 6 US": the country comes behind its number; "UK 5 / US 6": in front. The label starts with one or the other.
  const tokens = /^\d/.test(s) ? Array.from(s.matchAll(after)).map((m) => [m[2], m[1]]) : Array.from(s.matchAll(before)).map((m) => [m[1], m[2]])
  for (const [k, v] of tokens) { const key = (k.toUpperCase() === "EUR" ? "EU" : k.toUpperCase()) as keyof Read; if (out[key] == null) out[key] = num(v) }
  if (Object.keys(out).length) return out
  if (/[a-z]/i.test(s)) return null
  const two = s.match(/^(\d+(?:\.\d+)?)\s*\((\d+(?:\.\d+)?)\)$/)
  if (two) { const [a, b] = [num(two[1]), num(two[2])]; return a >= 33 && b < 20 ? { EU: a, bare: b } : b >= 33 && a < 20 ? { EU: b, bare: a } : null }
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  return num(s) >= 33 ? { EU: num(s) } : { bare: num(s) }
}

const CURRENCY: Record<string, Market> = { GBP: "UK", USD: "US", AUD: "AU" }
const marketIn = (s: string): Market | null => { const m = s.match(/\b(UK|US|AU)\b/g); return m && new Set(m).size === 1 ? (m[0] as Market) : null }

// The country of the source's bare numbers, or null when nothing says it
export function sourceMarket(optionName: string, bare: number[], src: SizeSource): { market: Market; via: string } | null {
  const named = marketIn(optionName.toUpperCase())
  if (named) return { market: named, via: `the option is called "${optionName}"` }
  const cur = src.currency ? CURRENCY[src.currency] : undefined
  // Charts with a UK / US / AU column: the column that has every one of these sizes
  const hits = new Set<Market>()
  for (const t of src.tables || []) {
    const head = t.rows[0] || []
    head.forEach((h, i) => {
      const mk = h.trim().match(/^(UK|US|AU)\b/i)?.[1].toUpperCase() as Market | undefined
      if (!mk) return
      const have = new Set(t.rows.slice(1).flatMap((r) => String(r[i] || "").split(/\s*[-–/]\s*/).map((x) => Number(x.replace(",", ".")))))
      if (bare.every((n) => have.has(n))) hits.add(mk)
    })
  }
  if (hits.size === 1) return { market: Array.from(hits)[0], via: "the shop's own size chart" }
  if (cur && (!hits.size || hits.has(cur))) return { market: cur, via: `the shop sells in ${src.currency}` }
  return null
}

// What the size option must become in this store. null = nothing to do here (letters, waist sizes, one size, not a Google
// store, or already right); unsure = the country isn't known, so a person has to set the sizes.
// title: one title, or ours and the source's (the first that names the gender / the shoe counts).
export function numberSizes(store: string, title: string | string[], options: { name: string; values: string[] }[] | undefined, src: SizeSource = {}): NumberPlan | { unsure: string; option: string } | null {
  const to = STORE_MARKET[store]
  const o = (options || []).find((x) => SIZE_NAME.test(x.name || ""))
  if (!to || !o?.values?.length) return null
  const from = o.values.map(String)
  const titles = ([] as string[]).concat(title).filter(Boolean)
  const shoe = titles.some(isShoe)
  const read = from.map(readSize)
  if (read.some((r) => !r)) return null
  const rs = read as Read[]
  // Unisex stays unisex, whatever the source's tags say: women's and men's numbers differ, so it is never converted
  const g = titles.some((t) => /\bunisex\b/i.test(t)) ? null : [...titles, src.about || ""].map(genderOf).find(Boolean) ?? null
  // UK numbers are the same for women and men, so from UK our own title is enough ("unisex" at the source, women's here)
  const own = genderOf(titles[0] || "")
  const onlyEU = rs.every((r) => r.EU != null && r.bare == null && r.UK == null && r.US == null && r.AU == null)
  const clothes = titles.some((t) => CLOTHES.test(t))
  if (!shoe) {
    if (onlyEU) return null // chest, belt or ring numbers
    // A size run like 5, 6, 6.5 … on something that isn't called a shoe or a piece of clothing: a person has a look
    if (!clothes && rs.every((r) => r.bare != null && r.bare <= 16) && rs.length >= 4) return { option: o.name, unsure: `${from[0]} … ${from[from.length - 1]}: the title doesn't say if these are shoes` }
    // Women's clothes in dress sizes (6, 8, 10 …): whole numbers up to 30, not waist inches (24-34 jeans)
    const ns = rs.map((r) => r.bare ?? r[to] ?? r.UK ?? r.US ?? r.AU)
    if (g !== "women" || !clothes || ns.some((n) => n == null || n % 2 !== 0 || n > 30)) return null
    if (titles.some((t) => /\b(jeans|pants|trousers|shorts|leggings|belt)\b/i.test(t)) && Math.max(...(ns as number[])) >= 24) return null
  }
  // Only EU numbers: 38 is EU 38 in every store, so it says so (no other chart decides what UK size it is)
  let market: Market | null = null
  let via = "the sizes say the country"
  const bare = rs.filter((r) => r.bare != null).map((r) => r.bare!)
  if (!onlyEU && bare.length) {
    const m = sourceMarket(o.name, bare, src)
    if (!m) return { option: o.name, unsure: `${from[0]} … ${from[from.length - 1]}: the source doesn't say if these are UK, US or AU sizes` }
    market = m.market; via = m.via
  }
  const names: string[] = []
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i]
    const eu = store === "Walsh & Farley" && r.EU != null ? ` / EU ${r.EU}` : "" // this store's shoes show both
    if (onlyEU) { names.push(`EU ${r.EU}`); continue }
    if (r[to] != null) { names.push(from[i].startsWith(`${to} `) ? from[i] : `${to} ${r[to]}${eu}`); continue }
    const k = (["UK", "US", "AU"] as Market[]).find((x) => r[x] != null)
    const n = k ? r[k]! : r.bare
    const mk = k || market
    if (n == null || !mk) return { option: o.name, unsure: `${from[i]}: no UK, US or AU number` }
    const who = g || (mk === "UK" ? own : null)
    if (mk !== to && !who) return { option: o.name, unsure: `${mk} ${n}: the title doesn't say women's or men's, so the ${to} size isn't sure` }
    const c = mk === to ? n : convert(n, mk, to, who!, shoe)
    if (c < 0) return { option: o.name, unsure: `${mk} ${n} has no ${to} size` }
    names.push(`${to} ${c}${eu}`)
  }
  if (new Set(names).size !== names.length) return { option: o.name, unsure: `two sizes would both become ${names.find((x, i) => names.indexOf(x) !== i)}` }
  const map: Record<string, string> = {}
  from.forEach((x, i) => { if (names[i] !== x) map[x] = names[i] })
  return Object.keys(map).length ? { option: o.name, from, to: names, map, market: onlyEU ? "EU" : market, via } : null
}

// The one of our labels that is the same size: "UK 5" = "UK 5 / EU 38" in a UK store, "EU 38" = "EU 38"
export function sameSize(store: string, label: string, ours: string[]): string | undefined {
  if (ours.includes(label)) return label
  const mk = STORE_MARKET[store]
  const key = (x: string) => { const r = readSize(x); return !r ? null : mk && r[mk] != null ? `${mk}${r[mk]}` : r.EU != null && r.bare == null ? `EU${r.EU}` : null }
  const k = key(label)
  return k ? ours.find((o) => key(o) === k) : undefined
}

// The label of a chart row after a size rename: the row keeps its measurements. "7 (UK 5)" and "AU 7 (UK 5)" follow
// the size they were made from. undefined = a row of another size (left as it is).
export function renamedRow(label: string, map: Record<string, string>): string | undefined {
  const base = label.replace(/\s*\((?:UK|US|AU) [\d./-]+\)$/, "")
  for (const k of [label, base, base.replace(/^(UK|US|AU) /, "")]) if (map[k] != null) return map[k]
  return undefined
}

// ── The sizes a product shows, checked against the product it was copied from (owner, 19 Dec 2026: "make it so this never
// goes wrong again"). On 5 Dec 2026 a hand conversion put "AU" in front of UK numbers on Helen Downey: the labels looked
// right, so only the source's own sizes can show such a mistake. Used by the hourly size check, Put live and Back live.
//   ok        every size is one the source sells, in this store's numbers
//   wrong     the source proves another number: map = the rename · foreign = the label is true, but another country's (US 5
//             on a UK store)
//   unsure    the source doesn't prove which number is right: a person has a look, never a guess
//   unproven  nothing to compare with (no source, or it only has EU sizes), and the labels name this store's country
export type SizeCheck =
  | { v: "ok" | "unproven" }
  | { v: "wrong"; from: string[]; to: string[]; map: Record<string, string>; via: string; foreign: boolean }
  | { v: "unsure"; why: string }
export type SizeOptions = { name: string; values: string[] }[]
export const sizeValues = (options: SizeOptions | undefined): string[] => (options || []).find((o) => SIZE_NAME.test(o.name || ""))?.values?.map(String) || []

export function checkNumbers(store: string, title: string | string[], live: SizeOptions | undefined, source: { options?: SizeOptions } & SizeSource | null): SizeCheck | null {
  const to = STORE_MARKET[store]
  const ours = sizeValues(live)
  const read = ours.map(readSize)
  if (!to || !ours.length || read.some((r) => !r)) return null
  const rs = read as Read[]
  const named = rs.every((r) => r[to] != null)
  const own = numberSizes(store, title, live, {})
  const src = sizeValues(source?.options)
  const srcRead = src.map(readSize)
  if (!src.length || srcRead.some((r) => !r)) {
    if (!own) return named && [title].flat().some(isShoe) ? { v: "unproven" } : null
    return "unsure" in own ? { v: "unsure", why: own.unsure } : { v: "wrong", from: own.from, to: own.to, map: own.map, via: own.via, foreign: true }
  }
  const plan = numberSizes(store, title, source!.options, source!)
  if (!plan && !own && !named) return null // waist, chest, belt: not a country's number
  if (plan && "unsure" in plan) return named ? { v: "unsure", why: plan.unsure } : own && "unsure" in own ? { v: "unsure", why: own.unsure } : { v: "unsure", why: plan.unsure }
  const right = plan ? plan.to : src
  const r2 = right.map((x) => readSize(x)!)
  // The source only shows EU sizes: a UK / US / AU number can't be proven from them
  if (r2.every((r) => r[to] == null)) return rs.every((r) => r.EU != null && r2.some((x) => x.EU === r.EU)) ? { v: "ok" } : named ? { v: "unproven" } : { v: "unsure", why: "the source only shows EU sizes" }
  const same = (a: Read, i: number) => (a[to] ?? a.bare) === r2[i][to] || (a[to] == null && a.bare == null && a.EU != null && a.EU === r2[i].EU)
  if (rs.every((a) => r2.some((_, i) => same(a, i)))) return { v: "ok" }
  // Which of the source's sizes is each of ours? The same label or number (copied), else the same place in a list that is
  // equally long and off by one and the same amount (converted the wrong way). Anything else isn't proven.
  const n = (r: Read) => r[to] ?? r.bare ?? r.UK ?? r.US ?? r.AU
  const raw = srcRead as Read[]
  const copied = rs.map((a, i) => src.indexOf(ours[i]) >= 0 ? src.indexOf(ours[i]) : raw.findIndex((b) => n(a) != null && n(a) === (b.bare ?? b.UK ?? b.US ?? b.AU)))
  let at: number[] | null = copied.every((i) => i >= 0) ? copied : null
  if (!at && rs.length === right.length && rs.every((a) => n(a) != null)) {
    const order = (v: (number | undefined)[]) => v.map((x, i) => [x ?? 0, i]).sort((x, y) => x[0] - y[0]).map((x) => x[1])
    const a = order(rs.map(n)), b = order(r2.map((r) => r[to]))
    const off = a.map((x, k) => Math.round((r2[b[k]][to]! - n(rs[x])!) * 10) / 10)
    if (new Set(off).size === 1 && Math.abs(off[0]) <= 3) { at = []; a.forEach((x, k) => { at![x] = b[k] }) }
  }
  if (!at || new Set(at).size !== at.length) return { v: "unsure", why: `here ${ours[0]} … ${ours[ours.length - 1]}, the source's sizes would be ${right[0]} … ${right[right.length - 1]}` }
  const names = at.map((i) => right[i])
  const map: Record<string, string> = {}
  ours.forEach((x, i) => { if (names[i] !== x) map[x] = names[i] })
  // True label, other country: "US 5" here and US 5 at the source
  const foreign = rs.every((a, i) => {
    const k = (["UK", "US", "AU"] as Market[]).find((x) => x !== to && a[x] != null)
    const b = raw[at![i]]
    return a[to] == null && !!k && (b[k] ?? (plan?.market === k ? b.bare : undefined)) === a[k]
  })
  return { v: "wrong", from: ours, to: names, map, via: plan ? plan.via : "the source's sizes say the country", foreign }
}
