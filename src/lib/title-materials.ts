// Material words in a product title. Owner, 23 Dec 2026, about a "Material / quality" issue from USAdrop: "this issue
// should then change the product title that it mentions non materials". Pure (no imports): the page, the server and npm
// test use the same words. A finish counts too ("Suede Look", "Fleece-Lined", "Wool Blend"): it still promises a material.
// Not a material: quilted, padded, ribbed, embroidered, and "Lace-Up" (how it closes).
const CORE = [
  "leatherette", "pleather", "leather", "microsuede", "suede", "nubuck", "patent", "cowhide", "sheepskin", "lambskin",
  "shearling", "sherpa", "fur", "fleece", "fleecy", "teddy", "plush", "wool(?:len|en|ly)?", "cashmere", "merino", "alpaca", "mohair", "angora",
  "cotton", "linen", "silk", "satin", "sateen", "velvet", "velour", "velveteen", "corduroy", "cord(?=[\\s-](?:look|trousers|pants|jacket|shirt|overshirt|skirt|dress)\\b)",
  "denim", "chambray", "canvas", "twill", "tweed", "flannel", "jersey", "terry(?:[\\s-]towelling)?", "towelling", "poplin", "muslin", "gauze", "seersucker",
  "chiffon", "organza", "tulle", "georgette", "crepe", "taffeta", "lace(?![\\s-]*(?:ups?|front|closure)\\b)", "mesh", "chenille", "boucl[eé]",
  "viscose", "rayon", "modal", "bamboo", "tencel", "lyocell", "hemp", "jute", "raffia", "straw", "rattan", "wicker",
  "polyester", "nylon", "acrylic", "spandex", "elastane", "lycra", "neoprene", "microfib(?:er|re)", "rubber", "metal", "feather",
  "down(?=[\\s-](?:filled|alternative|insulated)\\b)", "(?:(?:cable|waffle|chunky|fine|open|rib|diagonal)[\\s-]+)?knit(?:ted)?", "crochet",
].join("|")
const BEFORE = "(?:(?:100\\s?%|genuine|real|pure|faux|vegan|imitation|artificial|synthetic|fake|man[\\s-]made|pu)[\\s-]+)*"
const FINISH = "(?:look|effect|style|feel|touch|blend|mix|lined|lining|filled|alternative|insulated|trim(?:med|s)?|sheen|textured?|like)"
const AFTER = `(?:[\\s-]+${FINISH}\\b)?`
const MATERIAL = () => new RegExp(`\\b${BEFORE}(?:${CORE})\\b(?:(?:[\\s-]+|\\s*(?:&|and|\\/)\\s*)(?:${CORE})\\b)*${AFTER}`, "gi")

// The material words in a text, as written, each once ("Faux Leather Look", "Sherpa-Lined")
export function materialsIn(text: string): string[] {
  const seen = new Map<string, string>()
  for (const m of (text || "").match(MATERIAL()) || []) {
    const k = m.toLowerCase().replace(/[\s-]+/g, " ").trim()
    if (!seen.has(k)) seen.set(k, m.trim())
  }
  return Array.from(seen.values())
}
// The same without the finish word, for a short list: "Faux Leather Look" and "faux leather" are one ("faux leather")
export const materialNames = (text: string) =>
  Array.from(new Set(materialsIn(text).map((m) => m.toLowerCase().replace(/[\s-]+/g, " ").replace(new RegExp(` ${FINISH}$`), ""))))

// The title with only its material words taken out and what that leaves behind tidied up
export function withoutMaterials(title: string): string {
  const t = (title || "").replace(MATERIAL(), " ")
    .replace(/(\w)-(?=\s|$)/g, "$1").replace(/\s+/g, " ")
    .replace(/\s+,/g, ",").replace(/,(?:\s*,)+/g, ",")
    .replace(/\s*\b(?:with|and|in|of|for|from)\s*(?=,|[–—]|$)/gi, "").replace(/\s*&\s*(?=,|[–—]|$)/g, "")
    .replace(/([–—])\s*(?:,|&|and\b)\s*/gi, "$1 ").replace(/,\s*([–—])/g, " $1")
    .replace(/[\s,–—-]+$/g, "").replace(/^[\s,–—-]+/g, "").replace(/\s+/g, " ").trim()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

// Why this can't be the new title (null = it can). Also checked by the server before Shopify is changed.
export function titleProblem(title: string, current: string): string | null {
  const t = title.trim()
  if (!/[a-z]{3}/i.test(t)) return "write the new title first"
  if (/\*\*|^title:/i.test(t)) return "it has leftover AI text"
  const m = materialsIn(t)
  if (m.length) return `it still names a material: ${m.join(", ")}`
  if (t.length > 150) return `${t.length} characters, Google cuts off at 150`
  if (t === current.trim()) return "it is the title the product has now"
  return null
}

// A title Claude wrote, against our own product page. hard = never shown (a material, a colour, a word that isn't on the
// page: nothing made up); soft = worth one more try (the listing prompt's 70-100 characters, one en dash, no word twice).
const SMALL = new Set("a an and at by for from in of on or the to up with men mens women womens man woman unisex".split(" "))
const stem = (w: string) => w.replace(/(?:es|s)$/, "")
const wordsOf = (t: string) => t.toLowerCase().replace(/['’]/g, "").split(/[^a-zà-ÿ0-9]+/).filter(Boolean)
export function ideaProblems(title: string, page: { title: string; text: string; colours: string[] }): { hard: string[]; soft: string[] } {
  const hard: string[] = [], soft: string[] = []
  const p = titleProblem(title, page.title)
  if (p) hard.push(p)
  const known = new Set(wordsOf(`${page.title} ${page.text}`).map(stem))
  const made = wordsOf(title).filter((w) => !SMALL.has(w) && !known.has(stem(w)))
  if (made.length) hard.push(`not on our product page: ${Array.from(new Set(made)).join(", ")}`)
  const words = wordsOf(title)
  const colours = page.colours.filter((c) => c && wordsOf(c).every((x) => words.includes(x)))
  if (colours.length) hard.push(`a colour in the title: ${colours.join(", ")}`)
  const who = (t: string) => (/^(women|ladies)/i.test(t.trim()) ? "women" : /^men/i.test(t.trim()) ? "men" : "")
  if (who(page.title) && who(title) !== who(page.title)) hard.push(`it must start with ${who(page.title) === "men" ? "Men's" : "Women's"}`)
  if (title.trim().length > 100) hard.push(`${title.trim().length} characters, at most 100`)
  if (title.trim().length < 70) soft.push(`${title.trim().length} characters, aim for 70 to 100 with attributes from the product page`)
  if ((title.match(/–/g) || []).length !== 1) soft.push("use exactly one en dash (–)")
  const twice = words.filter((w, i) => w.length > 3 && words.indexOf(w) !== i)
  if (twice.length) soft.push(`a word twice: ${Array.from(new Set(twice)).join(", ")}`)
  return { hard, soft }
}
