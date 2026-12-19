// One size format in every store (owner, 15 Dec 2026). Variant sizes: plain letters 3XS, 2XS, XS, S, M, L, XL, 2XL,
// 3XL, 4XL, 5XL (never XXL / XXXL, never "8/10 (S)", never mixed), in that order. Matches the top competitors in
// every market. Shoes and waist sizes (UK 8, 30, 32…) keep their numbers.
// The size chart (not the variant) shows the market's number next to the letter (owner, 15 Dec 2026):
//   UK and Ireland: XS (UK 6/8), S (UK 8/10), M (UK 10/12) … 5XL (UK 22/24)
//   US:             XS (US 0-2), S (US 4-6), M (US 8-10) … 5XL (US 32-34)
// Every letter size gets its number (owner, 19 Dec 2026: "xs should be XS (6/8) … for all"); the sizes below S and above
// 5XL follow the same steps. Helen Downey's charts have their own AU column.
export const SIZE_OPTION = /size|größe|maat|taille/i
export const SIZE_ORDER = ["3XS", "2XS", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL", "6XL"]
const X: Record<string, string> = { XXXS: "3XS", XXS: "2XS", XXL: "2XL", XXXL: "3XL", XXXXL: "4XL", XXXXXL: "5XL" }
const WORD: Record<string, string> = {
  "X-SMALL": "XS", XSMALL: "XS", "XX-SMALL": "2XS", SMALL: "S", MEDIUM: "M", LARGE: "L", "X-LARGE": "XL", XLARGE: "XL", "XX-LARGE": "2XL",
  // 17 Dec 2026: a C&C/S&A draft came in as "XX-Large, 3X-Large"
  "2X-LARGE": "2XL", "3X-LARGE": "3XL", "4X-LARGE": "4XL", "5X-LARGE": "5XL", "XXX-LARGE": "3XL",
}

// The plain letter for a size label, or null when it is not a letter size we can read safely
export function letterSize(v: string): string | null {
  const u = v.trim().toUpperCase()
  const k = u.replace(/\s+/g, "")
  if (SIZE_ORDER.includes(k)) return k
  if (X[k]) return X[k]
  if (WORD[k]) return WORD[k]
  let m = u.match(/^(?:UK\s*)?\d+(?:[/-]\d+)?\s*\(([A-Z0-9]+)\)$/) // 8/10 (S), UK 6/8 (S), 12-14 (L)
  if (m) return letterSize(m[1])
  m = u.match(/^([0-9]?X{0,3}[SML]|[2-6]XL|XL)\s*[(\s]\s*(?:UK|US|EU)?\s*[\d/\-.]+\)?$/) // S (UK 8/10), S(4-6), XS (28-29)
  if (m) return letterSize(m[1])
  m = u.match(/^(SMALL|MEDIUM|LARGE|X-LARGE)\s+[\d-]+$/) // Small 0-2
  if (m) return WORD[m[1]]
  return null
}

// Variant size label in the store's format (unchanged when it is not a letter size, e.g. shoes or waist sizes)
export function standardSize(v: string): string {
  return letterSize(v) || v
}

// Store's sizes in the standard order (letters first in SIZE_ORDER, anything else keeps its place after them)
export function sortSizes(vals: string[]): string[] {
  const r = (v: string) => { const i = SIZE_ORDER.indexOf(v); return v === "1XL" ? SIZE_ORDER.indexOf("XL") + 0.5 : i < 0 ? 99 : i }
  return [...vals].sort((a, b) => r(a) - r(b))
}

const UK: Record<string, string> = { "3XS": "UK 2/4", "2XS": "UK 4/6", XS: "UK 6/8", S: "UK 8/10", M: "UK 10/12", L: "UK 12/14", XL: "UK 14/16", "2XL": "UK 16/18", "3XL": "UK 18/20", "4XL": "UK 20/22", "5XL": "UK 22/24", "6XL": "UK 24/26", "7XL": "UK 26/28", "8XL": "UK 28/30" }
const US: Record<string, string> = { "3XS": "US 000", "2XS": "US 00", XS: "US 0-2", S: "US 4-6", M: "US 8-10", L: "US 12-14", XL: "US 16-18", "2XL": "US 20-22", "3XL": "US 24-26", "4XL": "US 28-30", "5XL": "US 32-34", "6XL": "US 36-38", "7XL": "US 40-42", "8XL": "US 44-46" }
const CHART: Record<string, Record<string, string>> = { "Walsh & Farley": UK, "Carter & Collins": UK, "Susan & Allen": US }

// The letter of a size chart row. Reads a little more than letterSize does: 7XL, 8XL and a letter with a chest size behind
// it ("XS | 32 - 34"). Only for the chart: the variant sizes on the product are never changed by these (owner, 19 Dec 2026:
// "dont change the variant sizes on the product. only in the sizechart"). A label with the product's own market numbers
// ("M (UK 8 / US 4)" on an item that runs small) is left as it is: the standard number would point to the wrong size.
function chartLetter(size: string): string | null {
  const l = letterSize(size)
  if (l) return l
  const u = size.trim().toUpperCase()
  if (/^[78]XL$/.test(u)) return u
  const m = u.match(/^([0-9]?X{0,3}[SML]|[2-8]XL|XL)\s*[|/]\s*\d+\s*[-–]\s*\d+$/)
  return m ? letterSize(m[1]) : null
}

// A chart label that already has the product's own market numbers in another style: the same number in the store's style
// (owner, 19 Dec 2026: "all sizes should be good not just only xs"). "M (UK 12–14 / US 8–10)" → "M (UK 12/14)" in the UK
// and Irish store, "M (US 8-10)" in the US store; "US 2 (S)" → "S (US 2)"; "UK 6 / XS" → "XS (UK 6)".
const CHART_LETTER = /^(\d?X{0,3}[SML]|\dX|P[SML])$/
function ownNumber(store: string, size: string): string | null {
  const mk = chartMarket(store)
  if (!mk) return null
  const u = size.trim().toUpperCase().replace(/\s*[–—~]\s*/g, "-")
  const letter = (x: string) => letterSize(x) || (CHART_LETTER.test(x) ? x : null)
  const span = (n: string) => `${mk} ${mk === "UK" ? n.replace("-", "/") : n}`
  // XS-S: from the lowest number of the first size to the highest of the second
  const two = u.match(/^(\d?X{0,3}[SML])-(\d?X{0,3}[SML])$/)
  if (two && CHART[store][two[1]] && CHART[store][two[2]]) {
    const n = (l: string) => CHART[store][l].match(/\d+/g) || []
    return `${two[1]}-${two[2]} (${span(`${n(two[1])[0]}-${n(two[2]).at(-1)}`)})`
  }
  const us = u.match(/^(\S+) \/ UK (\S+)$/) // S / UK XS: the US letter first
  if (us && mk === "US" && letterSize(us[1]) && letterSize(us[2])) return `${letterSize(us[1])} (${CHART[store][letterSize(us[1])!]})`
  const m = u.match(/^(.+?)\s*\((.+)\)$/) || u.match(/^((?:UK|US) \d\S*)\s*\/\s*(\S+)$/)
  if (!m) return null
  const l = letter(m[1]) || letter(m[2])
  if (!l) return null
  const tokens = (letter(m[1]) ? m[2] : m[1]).split(/\s*\/\s*/)
  const own = tokens.map((t) => t.match(/^(UK|US) ?(\d+(?:-\d+)?)$/)).filter(Boolean) as RegExpMatchArray[]
  const hit = own.find((t) => t[1] === mk)
  if (hit) return `${l} (${span(hit[2])})`
  // Men's chest sizes in inches (34 and up) are the same number in the UK and the US
  if (own.length === 1 && tokens.length === 1 && Number(own[0][2].split("-")[0]) >= 34) return `${l} (${span(own[0][2])})`
  return /^(UK|US|EU|AU) ?\d/.test(tokens[0]) && CHART[store][l] ? `${l} (${CHART[store][l]})` : null
}

// Size chart row label: "S (UK 8/10)" for the UK / IE stores, "S (US 4-6)" for the US store; other labels unchanged
export function chartLabel(store: string, size: string): string {
  if (/^[A-Z0-9]+ \(AU \d+\)$/.test(size)) return size // Helen Downey's own style, auLabel below
  const mk = CHART[store] === UK ? /^[A-Z0-9-]+ \(UK \d+(\/\d+)?\)$/ : CHART[store] === US ? /^[A-Z0-9-]+ \(US \d+(-\d+)?\)$/ : null
  if (mk?.test(size)) return size // already in the store's style
  const own = /[A-Z]/i.test(size) ? ownNumber(store, size) : null
  if (own) return own
  const l = chartLetter(size)
  const n = l && CHART[store]?.[l]
  return n ? `${l} (${n})` : l || size
}

// Helen Downey's chart labels, as her general charts in the theme have them: women's letters with the AU number,
// "S (AU 8)"; men's and unknown stay the plain letter (owner, 19 Dec 2026: the competitor's own chart in our formatting).
const AU: Record<string, string> = { "2XS": "4", XS: "6", S: "8", M: "10", L: "12", XL: "14", "2XL": "16", "3XL": "18", "4XL": "20", "5XL": "22", "6XL": "24" }
export function auLabel(title: string, size: string): string {
  const l = letterSize(size)
  return /\bwomen/i.test(title) && l && AU[l] && !/\(/.test(size) ? `${size.trim()} (AU ${AU[l]})` : size
}

// The market whose size numbers a store's chart labels use (Helen Downey's own labels are AU: none here)
export const chartMarket = (store: string): "UK" | "US" | null => CHART[store] === UK ? "UK" : CHART[store] === US ? "US" : null

// The size number the chart itself gives for the store's market, read from its own UK / US column:
//  - Letter sizes (owner, 19 Dec 2026: "take exact competitor sizechart and sizeformat just in our wording"): the
//    competitor's number wins over our standard one: M with UK 12-14 → "M (UK 12/14)", men's S with UK 36-38 → "S (UK 36/38)".
//    Only when every row has a number; the column then repeats the label and goes (chart-clean.ts).
//  - Shoes sold in another market's sizes (owner, 19 Dec 2026: "in the sizechart yes can be named uk"): button "5" with
//    UK 3 → "5 (UK 3)", "AU 7" with UK 5 → "AU 7 (UK 5)", "39 (5)" with UK 5 → "39 (UK 5)", "6.5" that is UK 6.5 → "UK 6.5".
// Only in the chart, never on the product.
export function ownMarketLabels(store: string, columns: string[], rows: string[][]): string[][] {
  const mk = chartMarket(store)
  if (!mk) return rows
  const k = columns.findIndex((c) => new RegExp(`^${mk}(\\s+size)?$`, "i").test(c.trim()))
  if (k < 0) return rows
  const letters = rows.map((r) => chartLetter(r[0]))
  if (rows.length && letters.every(Boolean)) {
    const nums = rows.map((r) => (r[k + 1] || "").trim().replace(/\s*[-–—/]\s*/g, mk === "UK" ? "/" : "-"))
    const ok = nums.every((n) => /^\d+([/-]\d+)?$/.test(n)) && new Set(nums).size > 1
    return ok ? rows.map((r, i) => [`${letters[i]} (${mk} ${nums[i]})`, ...r.slice(1)]) : rows
  }
  return rows.map((r) => {
    const size = r[0].trim()
    const own = (r[k + 1] || "").trim()
    if (!/^\d+(\.\d+)?$/.test(own) || letterSize(size) || new RegExp(`\\b${mk}\\b`, "i").test(size)) return r
    if (size === own) return [`${mk} ${own}`, ...r.slice(1)]
    const m = size.match(/^(\S+) \((\d+(?:\.\d+)?)\)$/)
    return [`${m && m[2] === own ? m[1] : size} (${mk} ${own})`, ...r.slice(1)]
  })
}

// What a product's size option needs to be in the store's one format, or null when it is already right or can't be
// done safely (shoes and waist sizes keep their numbers; labels we can't read, or two sizes that would get the same
// name, are left for the owner). Same rules as the 15 Dec 2026 list.
// Also reads three labels letterSize doesn't (owner, 19 Dec 2026: a change to the size buttons = Product Actions):
//   "XS | 32 - 34" (the letter with its chest size) → XS
//   "S / UK XS" (the US and the UK letter) → S in the US store, XS in the UK and Irish store
//   1XL next to XL is its own size: it stays, between XL and 2XL
function buttonLetter(v: string, store?: string): string | null {
  const l = letterSize(v)
  if (l) return l
  const u = v.trim().toUpperCase()
  if (u === "1XL") return u
  const chest = u.match(/^(\S+)\s*[|/]\s*\d{2}\s*[-–]\s*\d{2}$/)
  if (chest) return letterSize(chest[1])
  const two = u.match(/^(\S+)\s*\/\s*UK\s+(\S+)$/)
  const mk = store ? chartMarket(store) : null
  return two && mk && letterSize(two[1]) && letterSize(two[2]) ? letterSize(mk === "US" ? two[1] : two[2]) : null
}
export type SizeFix = { option: string; from: string[]; to: string[]; map: Record<string, string>; reorder: boolean }
export function sizeFixFor(options: { name: string; values: string[] }[] | undefined, store?: string): SizeFix | null {
  const o = (options || []).find((x) => SIZE_OPTION.test(x.name || ""))
  if (!o || !o.values?.length) return null
  const v = o.values.map((x) => String(x))
  if (v.some((x) => /^\d+(\.\d+)?$/.test(x.trim()) || (/^(UK|EU|US|AU)\s*\d/i.test(x.trim()) && !x.includes("(")))) return null
  if (v.some((x) => /^(one size|os)$/i.test(x.trim()))) return null
  const mapped = v.map((x) => buttonLetter(x, store))
  if (mapped.some((x) => !x)) return null
  const to = sortSizes(mapped as string[])
  if (new Set(to).size !== to.length) return null
  const reorder = to.some((x, i) => x !== mapped[i])
  const map: Record<string, string> = {}
  v.forEach((x, i) => { if (mapped[i] !== x) map[x] = mapped[i] as string })
  if (!Object.keys(map).length && !reorder) return null
  return { option: o.name, from: v, to, map, reorder }
}
