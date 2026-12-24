// Pure helpers for supplier-stock.ts (tested in tests/supplier-stock.test.mjs). No imports: the tests load this file.

// How much a supplier's "out of stock" takes offline. Their words decide, never a guess (owner, 21 Dec 2026: USAdrop
// "this color is out of stock" / "This color needs to be taken down" → the colour goes, in every size):
// - "the entire style is out of stock", "all colours are sold out" → the whole product
// - "colour" / "color" and no "size", or "all sizes are out of stock" → that colour in every size
// - anything else ("size not available", "out of stock") → only the variant that was ordered
const NO_STOCK = String.raw`(?:out\s*of\s*(?:stock|shock|stok)|sold\s*out|not\s*available|unavailable|not\s*in\s*stock|discontinued)`
const WHOLE_OUT = new RegExp(String.raw`\b(?:(?:entire|whole|complete)\s+(?:style|product|item|model|design)|all\s+(?:the\s+|of\s+the\s+)?colou?rs?(?:\s*(?:and|&|\/|,)\s*(?:all\s+)?sizes?)?|all\s+sizes?\s*(?:and|&|\/|,)\s*(?:all\s+)?colou?rs?)\s+(?:(?:is|are|was|were|now|currently|also|all)\s+)*${NO_STOCK}`, "i")
const SIZES_OUT = new RegExp(String.raw`\ball\s+(?:the\s+)?sizes?\s+(?:(?:of|in)\s+(?:this|that|the)\s+colou?r\s+)?(?:(?:is|are|was|were|now|currently|also|all)\s+)*${NO_STOCK}`, "i")
export function scopeOf(words: string): "whole" | "colour" | "variant" {
  const t = words.replace(/[*_`]/g, " ")
  if (WHOLE_OUT.test(t)) return "whole"
  return SIZES_OUT.test(t) || (/colou?r/i.test(t) && !/\bsizes?\b/i.test(t)) ? "colour" : "variant"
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

// It can be ordered again: an older "out of stock" in the same thread no longer counts. Only what is so now: "will be back
// in stock next week", "once it's back in stock", a question, or a message that also says something is out doesn't count.
const NOT_NOW = /\?|(?:n't|\bnot)\s+(?:\w+\s+){0,2}?(?:in\s+stock|re-?stocked)|\b(?:will|won't|when|whenever|once|if|until|till|before|after|soon|next|expect\w*|tomorrow|later|should|might|maybe|coming|then)\b|\bin\s+\d+\s*(?:days?|weeks?|months?)\b/
export const backInStock = (text: string) => {
  const t = plain(text).replace(/(?:n't|\bnot|\bno\s+longer)\s+(?:\w+\s+)?out\s*of\s*stock\b/g, " ")
  return !new RegExp(String.raw`\b${NO_STOCK}`).test(t) && (t.match(/[^.,;!?\n]+[?]?/g) || []).some((p) => /\b(?:back|again|now)\s+in\s+stock\b|\bin\s+stock\s+(?:again|now)\b|\bre-?stocked\b/.test(p) && !NOT_NOW.test(p))
}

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
