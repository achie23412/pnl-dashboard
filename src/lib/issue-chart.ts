// A supplier's size chart on a USAdrop issue, matched to the sizes we sell. No server imports: the page (Fixes for our
// products) and the server (issue-size-chart.ts, issue-fix-apply.ts) use the same rules.
// Owner, 30 Dec 2026: "these should go to the Fixes for our products (found in these issues) the sizechart for products
// automatic". USAdrop puts its chart in the "Alternative" box, which wasn't read: 7 live products had no size chart.
import { letterSize } from "./size-format"
import { STORE_MARKET, convert, genderOf, isShoe, readSize, type Market } from "./shoe-size"
import type { IssuePhoto, SupplierIssue } from "./supplier-issues"

export type Read = { columns: string[]; rows: string[][] } // rows: their size label, then one value for each column
// The chart Claude read, kept on the issue (product_fixes, next to the decisions) so Approve writes exactly what the page
// shows. No columns = these photos show no chart: not read again until USAdrop adds a photo.
export const CHART_READ = "size-chart-read"
export type ChartRead = { at: string; photo: string | null; ours: string[] } & Partial<Read>

// USAdrop's photos that can hold its chart: both boxes, not what Keano rejected
export const chartPhotos = (it: Pick<SupplierIssue, "photos">): IssuePhoto[] => (it.photos || []).filter((p) => p.by === "USAdrop" && p.kind !== "rejected")
export const readNote = (it: Pick<SupplierIssue, "product_fixes">): ChartRead | null => ((it.product_fixes || {}) as unknown as Record<string, ChartRead>)[CHART_READ] || null
export function chartRead(it: Pick<SupplierIssue, "product_fixes">): (ChartRead & Read) | null {
  const r = readNote(it)
  return r?.columns?.length && r.rows?.length ? (r as ChartRead & Read) : null
}

const MARKET = /^(UK|US|AU|EU)(?:\s+size)?$/i
export const isCountry = (column: string) => MARKET.test(column.trim())
const marketCol = (r: Read, mk: string) => r.columns.findIndex((c) => c.trim().match(MARKET)?.[1].toUpperCase() === mk)
const cell = (r: Read, i: number, c: number) => Number(String(r.rows[i][c + 1]).replace(",", "."))

// "102 / 40.16": the same measure in cm and inches. Only the cm stays, and only when the inches prove that it is the cm.
// A country's shoe size "8.0" is an 8.
export function cmOnly(r: Read): Read {
  const one = (v: string, c: number) => {
    if (isCountry(r.columns[c])) return v.replace(/\.0$/, "")
    const m = v.match(/^(\d+(?:\.\d+)?)\s*(?:cm)?\s*\/\s*(\d+(?:\.\d+)?)\s*(?:in|inch|")?$/i)
    return m && Math.abs(Number(m[1]) / 2.54 - Number(m[2])) < 0.06 ? m[1] : v
  }
  return { ...r, rows: r.rows.map((x) => [x[0], ...x.slice(1).map((v, c) => one(v, c))]) }
}

// A row's name for the page and for USAdrop: "XXL", or for a shoe chart every country's number: "US 7 / UK 6 / EU 40"
export function rowName(r: Read, i: number): string {
  const named = ["US", "UK", "AU", "EU"].map((mk) => [mk, marketCol(r, mk)] as const).filter(([, c]) => c >= 0)
  return named.length > 1 ? named.map(([mk, c]) => `${mk} ${r.rows[i][c + 1]}`).join(" / ") : r.rows[i][0]
}

// The letter in their label, or none: "170/M" and "M(170)" are M
export const letterOrNone = (s: string) => letterSize(s.trim().replace(/^\d+\s*\/\s*/, "")) || letterSize(s)
const plain = (s: string) => letterOrNone(s) || s.trim().toUpperCase()

// Which of their rows is each of our sizes?
//   Shoes: their column of our own country, or the country with the same number (men AU = UK, women AU = US; the rule
//   every shoe import uses). Two rows with that number: the one whose other countries fit that rule too. Never a guess.
//   Letters: the same letter. Factory labels (170/M, 175/XL …) that don't line up: smallest to smallest when both have the
//   same number of sizes (owner, 14 Dec 2026).
// many = more than one row fits, none = no row fits.
export type Match = { map: Record<string, string>; many: string[]; none: string[] }
export function matchSizes(r: Read, ours: string[], store: string, title: string): Match {
  const names = r.rows.map((_, i) => rowName(r, i))
  let hits: number[][]
  if (["UK", "US", "AU", "EU"].some((mk) => marketCol(r, mk) >= 0) && ours.every((o) => readSize(o) && !letterSize(o))) {
    hits = ours.map((o) => shoeRows(r, o, store, title))
  } else {
    const theirs = r.rows.map((x) => plain(x[0]))
    hits = ours.map((o) => theirs.flatMap((t, i) => (t === plain(o) ? [i] : [])))
    const factory = r.rows.every((x) => !letterSize(x[0]) || /\d{3}/.test(x[0]))
    if (factory && r.rows.length === ours.length && hits.some((h) => h.length !== 1)) hits = ours.map((_, i) => [i])
  }
  const out: Match = { map: {}, many: [], none: [] }
  ours.forEach((o, k) => {
    if (hits[k].length === 1) out.map[o] = names[hits[k][0]]
    else (hits[k].length ? out.many : out.none).push(o)
  })
  return out
}
function shoeRows(r: Read, size: string, store: string, title: string): number[] {
  const mk = STORE_MARKET[store], s = readSize(size), g = genderOf(title)
  const all = r.rows.map((_, i) => i)
  const eu = marketCol(r, "EU")
  const fitsEu = (i: number) => s?.EU == null || eu < 0 || cell(r, i, eu) === s.EU
  const n = mk && s ? s[mk] : undefined
  if (!mk || n == null) return s?.EU != null && eu >= 0 ? all.filter(fitsEu) : []
  const others = (["UK", "US", "AU"] as Market[]).filter((x) => x !== mk && marketCol(r, x) >= 0)
  const as = (x: Market) => (g ? convert(n, mk, x, g, isShoe(title)) : null)
  const by = marketCol(r, mk) >= 0 ? mk : others.find((x) => as(x) === n)
  if (!by) return []
  const rows = all.filter((i) => cell(r, i, marketCol(r, by)) === n && fitsEu(i))
  if (rows.length < 2) return rows
  const sure = rows.filter((i) => others.filter((x) => x !== by).every((x) => cell(r, i, marketCol(r, x)) === as(x)))
  return sure.length ? sure : rows // still two = Keano picks
}

// A measurement that gets smaller in a bigger size: read wrong, or wrong in their chart. A person looks before it goes live.
export function goesDown(r: Read): string[] {
  const low = (v: string) => Number(v.split(/\s*[-–]\s*/)[0])
  return r.columns.filter((_, c) => r.rows.some((x, i) => i > 0 && low(x[c + 1]) < low(r.rows[i - 1][c + 1])))
}

// Can it go on the product by itself? Every size we sell has exactly one row, and the numbers run up
export const isSure = (r: Read, m: Match) => !m.many.length && !m.none.length && !goesDown(r).length

// Our chart's rows with the chosen match, in our own size order
export function pickRows(r: Read, ours: string[], map: Record<string, string>): string[][] {
  const at = new Map(r.rows.map((x, i) => [rowName(r, i), x] as const))
  return ours.flatMap((o) => { const x = map[o] ? at.get(map[o]) : undefined; return x ? [[o, ...x.slice(1)]] : [] })
}
// "XL, 2XL and 3XL"
export const listed = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`)

// Does a line of the dashboard go to the issue's Slack thread? What it did with a size chart stays on USAdrop Issues,
// unless USAdrop has to do something with it: add a size, or ship by another size.
export const forUsadrop = (text: string) => !/^Size chart /.test(text) || /Please add a photo|Ship by this size mapping/.test(text)
