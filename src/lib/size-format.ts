// One size format in every store (owner, 15 Dec 2026). Variant sizes: plain letters 3XS, 2XS, XS, S, M, L, XL, 2XL,
// 3XL, 4XL, 5XL (never XXL / XXXL, never "8/10 (S)", never mixed), in that order. Matches the top competitors in
// every market. Shoes and waist sizes (UK 8, 30, 32…) keep their numbers.
// The size chart (not the variant) shows the market's number next to the letter (owner, 15 Dec 2026):
//   UK and Ireland: S (UK 8/10), M (UK 10/12) … 5XL (UK 22/24)
//   US:             S (US 4-6), M (US 8-10) … 5XL (US 32-34)
// Sizes the owner gave no number for (XS, 2XS, 3XS, 6XL) and Helen Downey keep the plain letter in the chart.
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
  const r = (v: string) => { const i = SIZE_ORDER.indexOf(v); return i < 0 ? 99 : i }
  return [...vals].sort((a, b) => r(a) - r(b))
}

const UK: Record<string, string> = { S: "UK 8/10", M: "UK 10/12", L: "UK 12/14", XL: "UK 14/16", "2XL": "UK 16/18", "3XL": "UK 18/20", "4XL": "UK 20/22", "5XL": "UK 22/24" }
const US: Record<string, string> = { S: "US 4-6", M: "US 8-10", L: "US 12-14", XL: "US 16-18", "2XL": "US 20-22", "3XL": "US 24-26", "4XL": "US 28-30", "5XL": "US 32-34" }
const CHART: Record<string, Record<string, string>> = { "Walsh & Farley": UK, "Carter & Collins": UK, "Susan & Allen": US }

// Size chart row label: "S (UK 8/10)" for the UK / IE stores, "S (US 4-6)" for the US store; other labels unchanged
export function chartLabel(store: string, size: string): string {
  const l = letterSize(size)
  const n = l && CHART[store]?.[l]
  return n ? `${l} (${n})` : l || size
}

// What a product's size option needs to be in the store's one format, or null when it is already right or can't be
// done safely (shoes and waist sizes keep their numbers; labels we can't read, or two sizes that would get the same
// name, are left for the owner). Same rules as the 15 Dec 2026 list.
export type SizeFix = { option: string; from: string[]; to: string[]; map: Record<string, string>; reorder: boolean }
export function sizeFixFor(options: { name: string; values: string[] }[] | undefined): SizeFix | null {
  const o = (options || []).find((x) => SIZE_OPTION.test(x.name || ""))
  if (!o || !o.values?.length) return null
  const v = o.values.map((x) => String(x))
  if (v.some((x) => /^\d+(\.\d+)?$/.test(x.trim()) || (/^(UK|EU|US|AU)\s*\d/i.test(x.trim()) && !x.includes("(")))) return null
  if (v.some((x) => /^(one size|os)$/i.test(x.trim()))) return null
  const mapped = v.map(letterSize)
  if (mapped.some((x) => !x)) return null
  const to = sortSizes(mapped as string[])
  if (new Set(to).size !== to.length) return null
  const reorder = to.some((x, i) => x !== mapped[i])
  const map: Record<string, string> = {}
  v.forEach((x, i) => { if (mapped[i] !== x) map[x] = mapped[i] as string })
  if (!Object.keys(map).length && !reorder) return null
  return { option: o.name, from: v, to, map, reorder }
}
