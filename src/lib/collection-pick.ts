// A new product goes into ONE gender collection and ONE category collection (owner rule: "1 gender + 1 category tag").
// Claude picks the collections (listing-workflow.ts planCollections); its reply could hold two categories, which put a
// draft in two category collections (audit, 20 Dec 2026). onePerKind keeps the first gender pick (both genders only when
// the title says unisex) and the first category pick (a women-… / men-… tag first, else the first other pick).
// Owner, 31 Dec 2026: "always already auto sort them in the right collections when importing". So what Claude leaves out
// comes from the title and the table below (fillPick), and what still can't be sorted says why in plain words.
// Pure (no imports): tests/collection-pick.test.mjs loads this file directly.

export const GENDER_TAG = /^(women|men)$/i
export const CATEGORY_TAG = /^(women|men)-[a-z0-9-]+$/i

export type PickOption = { title: string; tags?: string[]; collectionId?: string }
export type Gender = "men" | "women"

const isGender = (o: PickOption) => (o.tags?.length ? o.tags.every((t) => GENDER_TAG.test(t.trim())) : GENDER_TAG.test(o.title.trim()))
const isCategory = (o: PickOption) => !!o.tags?.some((t) => CATEGORY_TAG.test(t.trim()))
const genderOf = (o: PickOption) => (o.tags?.[0] || o.title).trim().toLowerCase()

export function onePerKind<T extends PickOption>(picked: T[], productTitle: string): T[] {
  const unisex = UNISEX.test(productTitle)
  const genders: T[] = []
  for (const o of picked.filter(isGender)) {
    if (!genders.length) genders.push(o)
    else if (unisex && genders.length < 2 && genderOf(o) !== genderOf(genders[0])) genders.push(o)
  }
  const rest = picked.filter((o) => !isGender(o))
  const category = rest.find(isCategory) || rest[0]
  return picked.filter((o) => genders.includes(o) || o === category)
}

// ── What the title says by itself
const UNISEX = /\bunisex\b/i
// "Men's" / "Women's" in the title. Both, unisex or neither = null: never a guess
export function genderFromTitle(title: string): Gender | null {
  if (UNISEX.test(title)) return null
  const women = /\b(?:women|woman|ladies)(?:['’]?s)?\b/i.test(title), men = /\bmen(?:['’]?s)?\b/i.test(title)
  return women === men ? null : women ? "women" : "men"
}

// Kind of product → the ends of the category tag to try, in this order. The stores name them differently: women-coats at
// Carter & Collins, women-coats-jackets at Walsh & Farley and Susan & Allen; jumpsuits are in women-sets at Carter & Collins
type Kind = { name: string; words: string; ends: string[] | Record<Gender, string[]> }
const KINDS: Kind[] = [
  { name: "coats and jackets", words: "coats?|overcoats?|raincoats?|parkas?|jackets?|blazers?|vests?|gilets?|waistcoats?|shackets?|windbreakers?|anoraks?", ends: ["coats-jackets", "coats"] },
  { name: "sweaters", words: "sweaters?|jumpers?|pullovers?|cardigans?|turtlenecks?|knitwear|(?:sweater|jumper|knit|knitted) vests?|(?:quarter|half|1/4|1/2)[ -]zips?(?: (?:pullover|sweater|jumper|sweatshirt|top))?", ends: ["sweaters"] },
  { name: "hoodies", words: "hoodies?|sweatshirts?", ends: ["hoodies"] },
  { name: "trousers", words: "trousers|pants?|jeans?|joggers?|sweatpants|chinos|shorts|leggings?", ends: ["trousers", "pants"] },
  { name: "skirts", words: "skirts?", ends: ["skirts"] },
  { name: "jumpsuits", words: "jump ?suits?|play ?suits?|rompers?", ends: ["jumpsuits", "sets"] },
  { name: "sets", words: "(?:track)?suits?(?: sets?)?|(?:two|three|2|3)[ -]piece(?: set)?|co-?ords?(?: set)?|loungewear|pyjamas?|pajamas?|(?:lounge|loungewear|pyjamas?|pajamas?|matching) sets?", ends: ["sets"] },
  { name: "dresses", words: "dress|dresses|gowns?", ends: ["dresses"] },
  { name: "shoes", words: "shoes?|boots?|booties|trainers?|sneakers?|loafers?|moccasins?|oxfords?|brogues?|mules?|clogs?|slippers?|sandals?|heels|pumps|flats|slip[ -]ons?|high[ -]tops|espadrilles?", ends: ["shoes"] },
  { name: "shirts", words: "shirts?|t[ -]?shirts?|tees?|polos?|polo shirts?|henleys?|henley shirts?", ends: { men: ["shirts"], women: ["tops"] } },
  { name: "tops", words: "tops?|blouses?|tunics?|camisoles?", ends: ["tops"] },
  { name: "gloves", words: "gloves?|mittens?", ends: ["accessories"] },
  { name: "bags", words: "bags?|handbags?|backpacks?|totes?|holdalls?", ends: ["accessories"] },
  { name: "scarves", words: "scarf|scarves|shawls?", ends: ["accessories"] },
  { name: "hats", words: "hats?|beanies?|caps?", ends: ["accessories"] },
  { name: "belts", words: "belts?", ends: ["accessories"] },
  // Only here so they are never taken for a dress (gown), a suit or trousers (shorts)
  { name: "robes", words: "robes?|bathrobes?|dressing gowns?", ends: ["robes"] },
  { name: "swimwear", words: "swimwear|swimsuits?|bikinis?|(?:swim|swimming|bathing) suits?|(?:swim|swimming|board) (?:shorts|trunks)", ends: ["swimwear"] },
  { name: "underwear", words: "underwear|boxers?|boxer (?:shorts|briefs)|briefs", ends: ["underwear"] },
]
const ACCESSORIES: Kind = { name: "accessories", words: "", ends: ["accessories"] }
const SETS = KINDS.find((k) => k.name === "sets")!
const NOT_SETS = KINDS.filter((k) => ["robes", "swimwear", "underwear"].includes(k.name))
const isAccessory = (k: Kind) => Array.isArray(k.ends) && k.ends[0] === "accessories"
const AT_END = KINDS.map((k) => ({ k, re: new RegExp(`(?:^|[^a-z0-9])(${k.words})$`, "i") }))
const ANYWHERE = KINDS.filter((k) => k !== SETS).map((k) => ({ k, re: new RegExp(`(?:^|[^a-z0-9])(?:${k.words})(?![a-z0-9])`, "i") }))

// Our titles end the part before the dash with the kind of product ("Men's Single Breasted Mac Coat – …"); the longest
// word wins ("Dressing Gown", not "Gown"). Not clear = null
function kindIn(text: string): Kind | null {
  const head = text.split(/\s[|–—-]\s/)[0].split(/ with /i)[0].trim().replace(/\s+/g, " ")
  let best: { len: number; k: Kind } | null = null
  for (const { k, re } of AT_END) {
    const m = head.match(re)
    if (m && (!best || m[1].length > best.len)) best = { len: m[1].length, k }
  }
  if (!/ (?:sets?|piece)$/i.test(head)) return best?.k ?? null
  // "Beanie Scarf and Gloves Set" is accessories, "Hat and Trousers Set" is a set, "Floral Set" says nothing
  const inside = ANYWHERE.filter((x) => x.re.test(head)).map((x) => x.k)
  if (inside.length && inside.every(isAccessory)) return ACCESSORIES
  // "Bikini Set", "Boxer Shorts Set", "Robe Set": not the two-piece outfits of the Sets collection
  return best?.k ?? inside.find((k) => NOT_SETS.includes(k)) ?? (inside.length ? SETS : null)
}
const endsOf = (k: Kind, g: Gender) => (Array.isArray(k.ends) ? k.ends : k.ends[g])

// ── Claude's pick first, the table for what it left out
export type Filled<T> = {
  picked: T[] // new for this product: at most one gender (two when unisex) and one category
  missing: ("gender" | "category")[]
  why: string | null // why something is missing, in plain words
  needs: string | null // the collection this store doesn't have: "accessories", "women's hoodies"
}
// own = the tags the product already has in Shopify: a gender or category it has is never added a second time
export function fillPick<T extends PickOption>(options: T[], claude: T[], p: { title: string; productType: string }, own: string[] = []): Filled<T> {
  const has = own.map((t) => t.trim().toLowerCase())
  const said = genderFromTitle(p.title)
  // The other gender than the title says never counts ("women-coats" on a "Men's" title)
  const fits = (o: T, g: Gender | null) => !g || !(sideOf(o) && sideOf(o) !== g)
  // Only a women-… / men-… tag is a category here: never a season, sale or New In collection next to it
  const counts = (o: T) => fits(o, said) && (isGender(o) || isCategory(o))
  const mine = options.filter((o) => counts(o) && o.tags?.length && o.tags.every((t) => has.includes(t.trim().toLowerCase())))
  const picks = onePerKind([...mine, ...claude.filter(counts)], p.title)
  const genders = picks.filter(isGender)
  let category = picks.find((o) => !isGender(o)) || null
  const unisex = UNISEX.test(p.title)
  // No gender in the title: the one Claude picked, else the one of the category it picked
  const side = said || (unisex ? null : (genders[0] && sideOf(genders[0])) || (category && sideOf(category)) || null)
  if (category && !fits(category, side)) category = null
  if (!genders.length && side) genders.push(...options.filter((o) => isGender(o) && genderOf(o) === side).slice(0, 1))
  const kind = kindIn(p.title) || kindIn(p.productType.split(">").pop() || "")
  // The collection with only this tag first: "Winter Coats" (women-coats + winter) would add the winter tag as well
  const byTag = (tag: string) => options.filter((o) => o.tags?.some((t) => t.trim().toLowerCase() === tag)).sort((a, b) => a.tags!.length - b.tags!.length)[0] || null
  if (!category && side && kind) for (const end of endsOf(kind, side)) category = category || byTag(`${side}-${end}`)

  const why: string[] = []
  let needs: string | null = null
  if (!genders.length) why.push(side ? `no ${side}'s collection in this store` : "the title doesn't say Men's or Women's")
  if (!category && kind && side) {
    const other: Gender = side === "men" ? "women" : "men"
    const onlyOther = endsOf(kind, side).some((end) => byTag(`${other}-${end}`))
    needs = `${onlyOther ? `${side}'s ` : ""}${endsOf(kind, side)[0].replace(/-/g, " and ")}`
    why.push(`no ${onlyOther ? `${side}'s ` : ""}collection for ${kind.name} in this store`)
  } else if (!category && genders.length) why.push(unisex ? "unisex, so no category is guessed" : "no category collection fits it")
  const all = [...genders, ...(category ? [category] : [])]
  return {
    picked: all.filter((o) => !mine.includes(o)),
    missing: [...(genders.length ? [] : ["gender" as const]), ...(category ? [] : ["category" as const])],
    why: why.join(", ") || null, needs,
  }
}
function sideOf(o: PickOption): Gender | null {
  const tag = o.tags?.map((t) => t.trim().toLowerCase().match(/^(women|men)(?:-|$)/)?.[1]).find(Boolean)
  return tag ? (tag as Gender) : o.tags?.length ? null : genderFromTitle(o.title)
}
// A store that sorts by these tags (the three Google stores). Any other store: only what Claude picks
export const sortsByTag = (options: PickOption[]) => options.some((o) => !!o.tags?.length && isGender(o)) && options.some(isCategory)

// ── What Product Launch says about a draft without its collection. By itself = the hourly job (cron/listing-drafts) does it
export const SORT_PER_RUN = 15
export type ColInfo = { gender: string; category: string; in: string[]; why?: string | null; needs?: string | null; at?: string | null }
const missingIn = (c: ColInfo) => (["gender", "category"] as const).filter((k) => c[k] === "missing")
const when = (queue: number) => (queue > SORT_PER_RUN ? `${SORT_PER_RUN} an hour` : "within the hour")
const cap = (s: string) => s[0].toUpperCase() + s.slice(1)
const clock = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/Amsterdam", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

// queue = every draft still to be sorted by itself, all stores together: the job does 15 a run
export function colNote(c: ColInfo, queue: number): { label: string; stuck: boolean; tip: string } {
  const now = `Not in its ${missingIn(c).join(" and ")} collection in Shopify. In now: ${c.in.join(", ") || "no collection"}.`
  if (!c.why) return { label: queue > SORT_PER_RUN ? "Collection by itself" : "Collection within the hour", stuck: false, tip: `${now}\nIt is sorted by itself ${when(queue)}. Sort into collections (the store's to-do line) does it now.` }
  return {
    label: c.needs ? `No ${c.needs} collection in this store` : "No collection fits", stuck: true,
    tip: `${now}\n${cap(c.why)}${c.at ? ` (looked at ${clock(c.at)})` : ""}.\nLooked at again once a day, and within the hour when the store gets a new collection.`,
  }
}

export function colTodo(list: ColInfo[], queue: number): { text: string; stuck: boolean; tip: string } {
  const stuck = list.filter((c) => c.why), auto = list.length - stuck.length
  const s = (n: number) => (n === 1 ? "" : "s"), one = stuck.length === 1
  const needs = Array.from(new Set(stuck.map((c) => c.needs || ""))).sort()
  const none = needs.every(Boolean) ? `${one ? "has" : "have"} no ${needs.join(" or ")} collection in this store` : `${one ? "fits" : "fit"} no collection`
  return {
    text: !stuck.length ? `draft${s(auto)} without ${auto === 1 ? "its" : "their"} collection, sorted by ${auto === 1 ? "itself" : "themselves"} ${when(queue)}`
      : !auto ? `draft${s(stuck.length)} ${none}` : `drafts without their collection: ${auto} sorted ${when(queue)}, ${stuck.length} ${none}`,
    stuck: stuck.length > 0,
    tip: [
      auto ? `${auto} sorted by itself ${when(queue)}, into the gender and category collection. The button does it now.` : "",
      ...Array.from(new Set(stuck.map((c) => c.why!))).map((w) => `${stuck.filter((c) => c.why === w).length}: ${w}.`),
      stuck.length ? "Looked at again once a day, and within the hour when the store gets a new collection." : "",
    ].filter(Boolean).join("\n"),
  }
}
