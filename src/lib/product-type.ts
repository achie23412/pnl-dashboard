// The product type of a Google store product, read from its own title (owner, 23 Dec 2026: full batches, "if we have room
// left over it still shows things we can improve"). Imports copied the competitor's type, so live products had none or one
// like "Home", "Clothing" or "Men's Trousers" (on a tracksuit). Our listing prompt puts the product type at
// the end of the part before the dash ("Men's Single Breasted Mac Coat – …"), so that word is the type. No clear word =
// null: never a guess. Checked on all live products of the three stores (23 Dec 2026): 872 of the 877 with a clean type can
// be read, never another kind of product (only finer: Boots → Ankle Boots). Pure, so npm test can run it.
type Word = [match: string, type: string | { us: string; uk: string }]
// Trousers / Trainers / Jumper Dress in the UK and Ireland, Pants / Sneakers / Sweater Dress in the US. Only the stores it
// was checked on: any other store (Lumé, Helen Downey) gets no advice
const WORDING: Record<string, "us" | "uk"> = { "Susan & Allen": "us", "Carter & Collins": "uk", "Walsh & Farley": "uk" }
const both = (us: string, uk: string) => ({ us, uk })
const WORDS: Word[] = [
  ["maxi dress", "Maxi Dress"], ["midi dress", "Midi Dress"], ["mini dress", "Mini Dress"], ["shirt dress", "Shirt Dress"], ["shift dress", "Shift Dress"],
  ["(?:jumper|sweater) dress", both("Sweater Dress", "Jumper Dress")], ["cocktail dress", "Cocktail Dress"], ["party dress", "Party Dress"], ["evening dress", "Evening Dress"],
  ["formal dress", "Formal Dress"], ["casual dress", "Casual Dress"], ["dress", "Dress"],
  ["(?:two|2)[ -]piece set", "Two-Piece Set"], ["(?:lounge|loungewear) set", "Lounge Set"], ["(?:pajama|pyjama|pajamas|pyjamas) set|pajamas|pyjamas", both("Pajama Set", "Pyjama Set")],
  ["tracksuit(?: set)?", "Tracksuit"], ["pant suit", "Pant Suit"], ["suit", "Suit"], ["jumpsuit", "Jumpsuit"],
  ["shirt jacket|shacket", both("Shirt Jacket", "Shacket")], ["puffer jacket", "Puffer Jacket"], ["jacket", "Jacket"], ["coat|overcoat|parka", "Coat"], ["raincoat", "Raincoat"], ["blazer", "Blazer"], ["waistcoat", "Waistcoat"],
  ["(?:sweater|jumper|knit|knitted) vest", "Sweater Vest"], ["gilet|vest", both("Vest", "Gilet")], ["cardigan", "Cardigan"], ["(?:quarter|1/4)[ -]zip(?: (?:pullover|sweater|jumper|sweatshirt|hoodie|top))?", "Quarter-Zip"],
  ["hoodie", "Hoodie"], ["sweatshirt", "Sweatshirt"], ["sweater|jumper|pullover", "Sweater"], ["turtleneck", "Turtleneck"], ["polo(?: shirt)?", "Polo Shirt"], ["henley(?: shirt)?", "Henley Shirt"],
  ["blouse", "Blouse"], ["t[ -]shirt|tee", "T-Shirt"], ["shirt", "Shirt"], ["top|tunic", "Top"], ["skirt", "Skirt"],
  ["cargo (?:trousers|pants)", both("Cargo Pants", "Cargo Trousers")], ["sweatpants|joggers", both("Sweatpants", "Joggers")], ["leggings", "Leggings"], ["jeans", "Jeans"],
  ["trousers|pants|chinos", both("Pants", "Trousers")], ["shorts", "Shorts"], ["dungarees", "Dungarees"],
  ["ankle boots", "Ankle Boots"], ["knee[ -]high boots", "Knee High Boots"], ["snow boots", "Snow Boots"], ["boots", "Boots"], ["trainers|sneakers", both("Sneakers", "Trainers")],
  ["loafers", "Loafers"], ["moccasins", "Moccasins"], ["oxfords|oxford shoes", "Oxfords"], ["dress shoes", "Dress Shoes"], ["mules", "Mules"], ["clogs", "Clogs"], ["slippers", "Slippers"], ["sandals", "Sandals"],
  ["heels|pumps", "Heels"], ["flats", "Flats"], ["slip[ -]ons", "Slip-Ons"], ["shoes", "Shoes"], ["belt", "Belt"], ["scarf", "Scarf"], ["hat|beanie", "Hat"], ["bag", "Bag"],
]
const nameOf = (t: Word[1], store: string) => (typeof t === "string" ? t : t[WORDING[store]])
const COMPILED = WORDS.map(([w, t]) => ({ re: new RegExp(`(?:^|[^a-z0-9])(${w})$`, "i"), t }))

// The type at the very end of the part before the dash; the longest word wins ("Shirt Dress", not "Dress")
export function typeFromTitle(title: string, store: string): string | null {
  if (!WORDING[store]) return null
  const head = title.split(/\s[–—-]\s/)[0].split(/ with /i)[0].trim().replace(/\s+/g, " ")
  let best: { len: number; type: string } | null = null
  for (const { re, t } of COMPILED) {
    const m = head.match(re)
    if (m && (!best || m[1].length > best.len)) best = { len: m[1].length, type: nameOf(t, store) }
  }
  return best?.type ?? null
}

// Our own type names, also in the plural ("Dresses"): a product that has one of these is left alone, also when the title
// is more exact ("Midi Dress"). That isn't worth one of the day's feed changes
const OWN = new Set(WORDS.flatMap(([, t]) => (typeof t === "string" ? [t] : [t.us, t.uk])).map((t) => t.toLowerCase()))
export const isOwnType = (type: string) => { const t = type.trim().toLowerCase(); return [t, t.replace(/s$/, ""), t.replace(/es$/, "")].some((x) => OWN.has(x)) }

// The type of a new draft: one of ours stays, else what its new title says, else what the competitor had ("import right
// first time", so a launch doesn't need this fix later)
// Maeve & Shelby ("Helen Downey" in the code) sorts its collections by product type, with one plain type per kind from its
// Australian wording guide ("Dress", never "Maxi Dress"). The importer copied the competitor's type there (none, or
// "#AF-0576 Cherie"), so new drafts missed their collection (27 Dec 2026). Checked on its 300 live products: all right.
const AU_STORE = "Helen Downey"
const AU: [string, string][] = [
  ["dress|gown|sundress", "Dress"], ["two[ -]piece set|set", "Two-Piece Set"], ["suit", "Suit"], ["jumpsuit|playsuit", "Jumpsuit"], ["shacket|shirt jacket", "Shacket"], ["jacket", "Jacket"],
  ["coat|overcoat|parka|raincoat", "Coat"], ["blazer", "Blazer"], ["waistcoat", "Waistcoat"], ["vest", "Vest"], ["cardigan", "Cardigan"], ["quarter[ -]zip(?: jumper)?", "Quarter-Zip"],
  ["hoodie", "Hoodie"], ["sweatshirt", "Sweatshirt"], ["jumper", "Jumper"], ["turtleneck", "Turtleneck"], ["polo(?: shirt)?", "Polo Shirt"], ["henley(?: shirt)?", "Henley Shirt"],
  ["blouse", "Blouse"], ["t[ -]shirt", "T-Shirt"], ["shirt", "Shirt"], ["top|tunic|camisole", "Top"], ["skirt", "Skirt"], ["skort", "Skort"], ["trackpants", "Trackpants"], ["leggings", "Leggings"],
  ["jeans", "Jeans"], ["pants", "Pants"], ["boardshorts", "Boardshorts"], ["shorts", "Shorts"], ["boots", "Boots"], ["sneakers", "Sneakers"], ["loafers", "Loafers"], ["oxford shoes|oxfords", "Oxford Shoes"],
  ["espadrilles", "Espadrilles"], ["mules", "Mules"], ["sandals", "Sandals"], ["thongs", "Thongs"], ["heels", "Heels"], ["flats", "Flats"],
]
const AU_COMPILED = AU.map(([w, type]) => ({ re: new RegExp(`(?:^|[^a-z0-9])(${w})$`, "i"), type }))
export function auType(title: string): string | null {
  const head = title.split(/\s[–—-]\s/)[0].split(/ with /i)[0].trim().replace(/\s+/g, " ")
  let best: { len: number; type: string } | null = null
  for (const { re, type } of AU_COMPILED) {
    const m = head.match(re)
    if (m && (!best || m[1].length > best.len)) best = { len: m[1].length, type }
  }
  return best?.type ?? null
}

export const draftType = (title: string, before: string, store: string): string =>
  store === AU_STORE ? auType(title) || (AU.some(([, t]) => t === before.trim()) ? before.trim() : "") // not clear = empty, never the competitor's
    : isOwnType(before) ? before.trim() : typeFromTitle(title, store) || before

// A copied type that already names this product is fine as it is, also with "Men's" or a season code around it: every word
// of it is in the title ("Wedding Dress", "Winter Coats"), or it says the same or a wider type ("Jumpers", "Women's Boots" on
// ankle boots). Changing it would make nothing better and still use one of the day's feed changes
const NOISE = new Set("mens men womens women male female ladies kids unisex and aw ss as".split(" "))
const one = (w: string) => (/(?:ss|sh|ch|x)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w)
const wordsOf = (s: string) => s.toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter((w) => w && !NOISE.has(w) && !/^\d+$/.test(w))
function namesIt(type: string, title: string, to: string, store: string): boolean {
  const words = wordsOf(type.split(">").pop() || "")
  if (!words.length) return false
  const head = new Set(wordsOf(title.split(/\s[–—-]\s/)[0]).map(one))
  if (words.every((w) => head.has(one(w)))) return true
  const last = words[words.length - 1]
  const says = [last, one(last)].map((w) => typeFromTitle([...words.slice(0, -1), w].join(" "), store)).find(Boolean)
  return !!says && (to === says || to.endsWith(` ${says}`))
}

// The fix for a live product: a missing or wrong type → the type its title says. null = fine, or not clear from the title
export function typeFix(p: { title: string; productType: string }, store: string): { from: string; to: string } | null {
  const from = p.productType.trim()
  if (from && isOwnType(from)) return null
  const to = typeFromTitle(p.title, store)
  return to && to !== from && !namesIt(from, p.title, to, store) ? { from, to } : null
}
