// Size chart text and columns that read wrong on the product page (owner, 18 Dec 2026, W&F penny loafers chart).
// Pure: no @/ imports, so tests/chart-notes.test.mjs runs it directly.

// 1. The note under a chart stays the same in the IN and the CM view, so it must not name one unit
//    ("Foot length in centimetres" under a chart switched to IN).
const UNIT = "(?:centimetres|centimeters|cm|inches)"
// "Foot length in centimetres, with UK sizes." → "Foot length in CM or IN (switch above), with UK sizes."
// (?!…or IN): a note already rewritten is left as it is
const NAMED = new RegExp(`\\b(Foot length|Measurements|All measurements|Garment measurements|Body measurements|Jacket measurements)\\s+(?:are\\s+)?(?:shown\\s+|given\\s+)?in\\s+${UNIT}\\b(?!\\s+or\\s+IN)`, "gi")
// "laid flat and measured, in cm." → "laid flat and measured."
const TRAILING = new RegExp(`,\\s*in\\s+${UNIT}\\b(?!\\s+or\\s+IN)`, "gi")

export function neutralNote(text: string): string {
  return text.replace(NAMED, "$1 in CM or IN (switch above)").replace(TRAILING, "")
}

// 2. A column that repeats what the size label already says: SIZE "UK 3.5 / EU 36" next to an EU column "36".
//    Dropped only when every row's label holds that same number.
const MARKET_COL = /^(EU|UK|US)(?:\s+size)?$/i
// A range counts as the same however it is written: "S (UK 36/38)" and "36–38"
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s*[-–—/]\s*/g, "\\s*[-–—/]\\s*")

export function dropRepeatedColumns(columns: string[], rows: string[][]): { columns: string[]; rows: string[][]; dropped: string[] } {
  const drop = new Set<number>()
  columns.forEach((name, k) => {
    const m = name.trim().match(MARKET_COL)
    if (!m || !rows.length) return
    const all = rows.every((r) => {
      const v = (r[k + 1] || "").trim()
      return !!v && new RegExp(`\\b${m[1]}\\s*${esc(v)}(?![\\d.])`, "i").test(r[0] || "")
    })
    if (all) drop.add(k)
  })
  if (!drop.size) return { columns, rows, dropped: [] }
  return {
    columns: columns.filter((_, k) => !drop.has(k)),
    rows: rows.map((r) => [r[0], ...r.slice(1).filter((_, k) => !drop.has(k))]),
    dropped: columns.filter((_, k) => drop.has(k)),
  }
}
