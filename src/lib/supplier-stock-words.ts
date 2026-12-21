// Pure helpers for supplier-stock.ts (tested in tests/supplier-stock.test.mjs). No imports: the tests load this file.

// How much a supplier's "out of stock" takes offline. Their words decide, never a guess (owner, 21 Dec 2026: USAdrop
// "this color is out of stock" / "This color needs to be taken down" → the colour goes, in every size):
// - "colour" / "color" and no "size" → that colour in every size
// - anything else ("size not available", "out of stock") → only the variant that was ordered
export function scopeOf(words: string): "colour" | "variant" {
  return /colou?r/i.test(words) && !/\bsizes?\b/i.test(words) ? "colour" : "variant"
}

export const normTitle = (s: string) => s.toLowerCase().replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim()

// Which order line the case is about: the line whose product title is in the case's own text ("Product" or "Items
// without a quote"). One line in the order = that line. More than one match, or none, = null (left out, not guessed).
export function lineFor<L extends { title: string }>(lines: L[], caseText: string): L | null {
  if (lines.length === 1) return lines[0]
  const text = normTitle(caseText)
  const hits = lines.filter((l) => l.title && text.includes(normTitle(l.title)))
  return hits.length === 1 ? hits[0] : null
}

// The value of the colour option in a variant ("Blue / XL" with options Color, Size → "Blue"), or null
export function colourOf(options: { name: string; value: string }[]): { option: string; value: string } | null {
  const o = options.find((x) => /^colou?rs?$/i.test(x.name.trim()))
  return o ? { option: o.name, value: o.value } : null
}
