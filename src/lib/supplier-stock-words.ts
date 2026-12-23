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

// ---- A supplier message without an order (Read Slack, owner 23 Dec 2026: "read slack channels to see if we need to
// change products"). Exact or nothing: what can't be matched is shown to Keano as "check in Slack", never guessed.
const plain = (s: string) => s.replace(/<https?:[^>]*>/gi, " ").replace(/https?:\/\/\S+/gi, " ").replace(/<[@!#][^>]*>/g, " , ").replace(/&amp;/g, "&")
  .replace(/[*_`]/g, " ").replace(/[\u2018\u2019]/g, "'").toLowerCase().replace(/\bgray\b/g, "grey").replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim()
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
const GONE = String.raw`(?:is|are|was)?\s*(?:now\s+|currently\s+|also\s+|all\s+)?(?:out\s*of\s*(?:stock|shock|stok)|sold\s*out|not\s*available|unavailable|not\s*in\s*stock)\b`

// The colour or size the supplier names as gone ("gray is out of stock, only black and brown are available", "Size 38 is
// out of stock"): exactly one of the product's own values, right before the words. A size needs the word "size" before it
// ("it's out of stock" is not size S); a colour stands alone ("navy blue is out of stock" is not Blue). Else null.
export function namedGone(text: string, options: { name: string; values: string[] }[]): { option: string; value: string; colour: boolean } | null {
  const t = plain(text)
  const hits: { option: string; value: string; colour: boolean }[] = []
  for (const o of options) {
    const colour = /^colou?rs?$/i.test(o.name.trim())
    if (!colour && !/size/i.test(o.name)) continue
    for (const value of Array.from(new Set(o.values))) {
      const v = esc(plain(value))
      if (!v) continue
      const re = colour
        ? new RegExp(String.raw`(?:^|[,.;:!?()"-]\s*|\b(?:the|this|that|in|colou?r|but|because|hi|hello)\s+)${v}\s*(?:colou?r|one|version)?\s*${GONE}`)
        : new RegExp(String.raw`\bsize\s*:?\s*${v}\s*${GONE}|\bno\s+size\s+${v}(?![a-z0-9.])|(?:n't|\bnot)\s+have\s+(?:an?\s+|the\s+)?(?:size\s+${v}(?![a-z0-9.])|${v}\s+size\b)`)
      if (re.test(t)) hits.push({ option: o.name, value, colour })
    }
  }
  return hits.length === 1 ? hits[0] : null
}

// It can be ordered again: an older "out of stock" in the same thread no longer counts
export const backInStock = (text: string) => /\b(?:back|again|now)\s+in\s+stock\b|\bin\s+stock\s+(?:again|now)\b|\bre-?stocked\b/.test(plain(text)) && !/\bnot\s+(?:back|now)?\s*in\s+stock\b/.test(plain(text))

// Our own product in a message: its Product ID, a link to our store, or its exact title (the longest one when a title is
// part of another). store = the only store named in the text. Same title in more stores: the first (each store gets it).
export type OwnRow = { store: string; id: string; title: string; handle: string | null }
export function ownProductIn(text: string, own: OwnRow[], domains: Record<string, string>, store: string | null): OwnRow | null {
  const raw = text.replace(/&amp;/g, "&")
  const ids = new Set(Array.from(raw.matchAll(/\b\d{12,15}\b/g)).map((m) => m[0]))
  const byId = own.filter((p) => ids.has(p.id))
  if (byId.length === 1) return byId[0]
  const links: OwnRow[] = []
  for (const m of Array.from(raw.matchAll(/https?:\/\/(?:www\.)?([a-z0-9.-]+)\/(?:[^\s>|?#]*\/)?products\/([^\s>|?#/]+)/gi))) {
    const p = own.find((x) => domains[x.store] === m[1].toLowerCase() && (x.handle || "").toLowerCase() === decodeURI(m[2]).toLowerCase())
    if (p && !links.includes(p)) links.push(p)
  }
  if (links.length) return links.length === 1 ? links[0] : null
  const t = ` ${plain(text)} `
  const hits = own.filter((p) => (!store || p.store === store) && p.title.length >= 15 && t.includes(plain(p.title)))
  const top = hits.filter((p) => !hits.some((q) => q !== p && plain(q.title) !== plain(p.title) && plain(q.title).includes(plain(p.title))))
  return top.length && new Set(top.map((p) => plain(p.title))).size === 1 ? top[0] : null
}

// The one variant named in full in the text ("… Sneakers - Blue / US 10"), or null
export function variantIn(text: string, titles: string[]): string | null {
  const t = plain(text)
  const hits = titles.filter((v) => v.includes("/") && new RegExp(String.raw`(?<![a-z0-9])${esc(plain(v))}(?![a-z0-9.])`).test(t))
  const top = hits.filter((v) => !hits.some((w) => w !== v && plain(w).includes(plain(v))))
  return top.length === 1 ? top[0] : null
}
