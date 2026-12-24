// Out of stock at the supplier, by itself (owner, 24 Dec 2026: "for things like out of stock color or size we should …
// make it a automation … we turn off continue when selling out of stock on that exact variation size or color. then …
// we sent a message in slack for the supplier we turned it off. and then later we ask the supplier to check if its in
// stock again. supplier says yes or no and if its yes we then also turn it on in the store again").
// The rules and the exact Slack texts. Pure, no imports: tests/stock-auto.test.mjs loads this file. The work itself is in
// stock-auto.ts (Shopify + the case), the thread is read by slack-cases.ts.
// My own choices (not the owner's words): asked again after 7 days, a statement older than 14 days goes to Product Actions
// for a look instead of by itself.
export const ASK_AFTER_DAYS = 7
export const MAX_AGE_DAYS = 14
const DAY = 86400000

// What was turned off in one store. tracked = "Track quantity" as it was before (put back with it). on_said_at = when the
// supplier said it's back: an "out of stock" from after that still counts, also when we turned it on later
export type OffStore = { store: string; product_id: string; url?: string | null; live?: boolean; variants: { id: string; title: string; tracked?: boolean }[]; off_at: string; on_at?: string | null; on_said_at?: string | null }
// On the case (slack_cases.data). The thread only writes the times, stock-auto.ts only writes offs, so a reply that comes
// in during a run is never overwritten.
export type StockData = {
  group: string; value: string; colour: boolean; offs: OffStore[]
  ask_at?: string | null // the next question goes out on this day
  asked_at?: string | null // the last question
  back_at?: string | null // the supplier said it's back: on again in the next run
  off_again_at?: string | null // "sorry, still out" after it went on again: off again in the next run
  team_at?: string | null // someone of us wrote in the thread: a bare "yes" may answer them, not our question
  back_by?: string | null // Keano clicked it on the dashboard: no "Thank you" to the supplier
}

export const WHOLE = "whole product" // every variant: "the entire style", or the colour of a product that has only one
export const offReason = (value: string) => `Supplier out of stock: ${value}`
const BACK = "Back in stock at the supplier: "
export const onReason = (value: string) => `${BACK}${value}`
export const isOnReason = (reason: string | null) => (reason || "").startsWith(BACK)

const same = (s: string) => s.toLowerCase().replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim()
export const groupOf = (supplier: string, title: string, value: string) => `${supplier}|${same(title)}|${same(value)}`

// ---- The Slack texts (plain, no emojis; the supplier's people are tagged where it is sent) ----
export const offText = (value: string, colour: boolean) => (value === WHOLE ? "the whole product" : colour ? `${value} (all sizes)` : value)
const it = (value: string) => (value === WHOLE ? "this product" : value)
const dayText = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
// Shown after "Status: "
export const offNote = (askAt: string) => `off in our store. We ask you again on ${dayText(askAt)}. Back in stock earlier? Please tell us in this thread.`
export const BACK_NOTE = "back in stock. We turn it on again in our store."
export const askLine = (value: string) => `Is ${it(value)} back in stock? Please answer yes or no.`
export const ASK_NOTE = "off in our store. Is it back in stock?"
export const ASK_REMINDER = "Is it back in stock? Please answer yes or no."
export const onLine = (value: string, thanks = true) => `${thanks ? "Thank you. " : ""}${value === WHOLE ? "This product" : value} is on sale again in our store.`
export const ON_NOTE = "on sale again in our store"
export const NOT_LIVE_NOTE = "back in stock" // the product itself isn't in our store at the moment
export const DELETED_NOTE = "not in our store any more"
export const GONE_NOTE = "not coming back, stays off in our store"

// That day, or the first day after it that isn't a weekend or the supplier's holiday (09:00 in China)
export type Days = { from: string; to: string }[]
export function workDay(iso: string, holidays: Days = []): string {
  let d = Date.parse(`${iso.slice(0, 10)}T01:00:00Z`)
  for (let i = 0; i < 90; i++, d += DAY) {
    const wd = new Date(d).getUTCDay(), day = new Date(d).toISOString().slice(0, 10)
    if (wd !== 0 && wd !== 6 && !holidays.some((h) => h.from <= day && day <= h.to)) break
  }
  return new Date(d).toISOString()
}
// The day we ask again: 7 days later, at the earliest tomorrow
export const nextAsk = (from: string, now: string, holidays: Days = []) =>
  workDay(new Date(Math.max(Date.parse(from) + ASK_AFTER_DAYS * DAY, Date.parse(now) + DAY)).toISOString(), holidays)

// ---- What the supplier answers. Never guessed: anything that isn't clear is null and a person reads it. ----
//   yes  = it is in stock again          no   = not (yet)
//   gone = it won't come back            ack  = "ok, noted", "let me check": nothing changes
//   later = "will be back next week": not yet
// asked: our own question is the last one in the thread, so a bare "yes" or "no" answers it. Otherwise only a full
// sentence counts ("it's back in stock"): "yes" under "we turned it off" only means they read it.
export type StockAnswer = "yes" | "no" | "later" | "gone" | "ack" | null
const set = (s: string) => new Set(s.split(/\s+/))
const YES = set("yes yep yeah yup ja")
// Every word of a yes must be one of these (or name our own colour / size): "yes, only black", "light green is back",
// "yes 5 pcs left" and "yes, but the fabric is different" all have a word that isn't, so they're read by a person
const FINE = set(`it its is are the this that these they all size sizes color colour colors colours item items product products style one ones
  back in stock now again already available restocked have has we i been and so can could ship order sell you turn on online please pls ok okay
  great good news thanks thank hi hello hey dear keano team friend sir for your at our side warehouse factory today currently got
  coat jacket dress trousers pants shirt blouse sweater jumper hoodie shoes boots sneakers loafers skirt top cardigan jeans suit frame glasses`)
const ACK = set(`ok okay noted note thanks thank thx you got it its sure fine good great well received understood understand yes dear hi hello hey
  keano team friend sir will ill let know update inform check checking moment wait waiting please pls ask asking factory supplier warehouse now
  today tomorrow and we i us our with for a the to this that is again first once soon back get reply`)
const IN_STOCK = /\bin\s+stock\b|\bre-?stocked\b|\bavailable\b|\b(?:have|has|got)\s+stock\b|\b(?:is|its|it's|are|now)\s+back\b|\bback\s+now\b/
const OUT = String.raw`\b(?:out\s*of\s*(?:stock|shock|stok)|sold\s*out|unavailable|no\s+(?:more\s+)?(?:stock|inventory))\b|\bnot\s+(?:yet|back|in\s+stock|available|restocked)\b|(?:n't|\bnot|\bcannot)\s+(?:\w+\s+){0,3}?(?:stock|available|back|restock\w*|yet)\b|\bstill\s+(?:no|not|out|waiting)\b(?:\s+(?:in\s+stock|back|available|restocked)\b)?`
const FOREVER = /\bdiscontinu\w*|\bno\s+longer\s+(?:available|produced?|made|make|sold|in\s+production)\b|\bout\s+of\s+production\b|\bstop(?:ped)?\s+(?:producing|production|making)\b|\b(?:won't|will\s+not|never|not\s+going\s+to)\s+(?:be\s+)?(?:come|coming|restock\w*|produced?)\b|\bnot\s+(?:coming|come)\s+back\b|(?:n't|\bnot)\s+(?:make|produce|sell|have)\s+(?:\w+\s+){0,3}?any\s?more\b/
const LATER = /\b(?:will|soon|next|expect\w*|coming|tomorrow|until|till|later|after|then)\b|\bin\s+\d+\s*(?:days?|weeks?|months?)\b/
// "yes, but size M is not available": part of it, so never a plain no
const PARTLY = /\b(?:only|except|but|others?|rest|some|partly|yes)\b/
const FOR_NOW = /\b(?:yet|soon|for\s+now|at\s+the\s+moment|until|till|before|this\s+(?:week|month|year)|temporar\w*|next)\b/
// "It's not out of stock any more", "not discontinued": the opposite of what the words look like, so a person reads it
const NEGATED = /(?:n't|\bnot|\bnever|\bno\s+longer)\s+(?:(?!available|yet|back|in\b)\w+\s+){0,2}?(?:out\s*of\s*(?:stock|shock|stok)|sold\s*out|unavailable|discontinu\w*)/
// "We will let you know if it's out of stock again": nothing is out of stock now
const IF_OUT = new RegExp(String.raw`\b(?:if|when|whenever|once|in\s+case)\b[^.,;!?]*?(?:${OUT})`, "g")
// "Yes, it's back in stock. We will ship the order tomorrow": the second part is about sending the order
const SHIP = set(`will ll send sending ship shipping shipped dispatch out tomorrow soon asap orders them him her customer customers within hours day days
  then right away immediately`)
// Another colour or size than ours in the message: never this one's answer
const COLOURS = set(`black white red blue navy green olive khaki grey gray brown beige cream ivory pink purple yellow orange burgundy wine camel tan teal
  coffee apricot gold silver charcoal mustard lilac turquoise mint rose rust maroon nude`)
const OTHER_SIZE = /\bsizes?\s*:?\s*((?:\d{0,2}x{0,3}[sml]|\d{1,2}(?:\.\d)?)\b)|\b((?:\d|x{1,3})x?[sl]|x[sl])\b/g
// Words that may stand before "out of stock" in a plain no
const PLAIN = set(`no not nope nee none still sorry unfortunately do does did dont doesnt isnt arent cant cannot as also but because says said told confirmed
  checked asked just very again yet more long temporarily completely all both stock`)

export function stockAnswer(raw: string, value: string, asked: boolean): StockAnswer {
  const t = raw.replace(/<https?:[^>]*>/gi, " ").replace(/https?:\/\/\S+/gi, " ").replace(/<[@!#][^>]*>/g, " ").replace(/:[a-z0-9_+'-]+:/gi, " ").replace(/&amp;/g, "&")
    .replace(/[\u2018\u2019`]/g, "'").replace(/[*_~]/g, " ").replace(/[\uFF0C\u3002\uFF01\u3001]/g, ", ").replace(/\uFF1F/g, "?").replace(/[\u2010-\u2015]/g, " - ").replace(/[\u201C\u201D\u2026]/g, " ")
    .replace(/[\u2600-\u27BF\uFE0F\u200D]|[\uD83C-\uD83E][\uDC00-\uDFFF]/g, " ").toLowerCase().replace(/\s+/g, " ").trim()
  const link = /https?:\/\//i.test(raw), question = t.includes("?")
  const body = t.replace(/\bno\s+(?:problem|worries|worry)s?\b/g, " ").replace(/\bstill\s+(?=in\s+stock|available)/g, " ")
  const words = body.replace(/'/g, "").split(/[^a-z0-9\u0080-\uFFFF]+/).filter(Boolean)
  if (!words.length) return !link && !question && raw.trim() && (/\bno\s+(?:problem|worr)/.test(t) || (!asked && !/[a-z0-9\u00C0-\u1FFF\u3040-\uD7FF]/i.test(t))) ? "ack" : null // "no problem", a thumbs up
  if (NEGATED.test(body)) return null
  // Our own colour / size in full or not at all: "green is back" isn't "Dark Green"
  const split = (x: string) => x.replace(/'/g, "").split(/[^a-z0-9\u0080-\uFFFF]+/).filter(Boolean)
  const parts = value.split(" / ").map((p) => split(same(p).replace(/\([^)]*\)/g, " ")))
  const own = new Set([...parts.flat(), ...split(same(value))])
  // "if it's out of stock again": without that part, nothing says it's out of stock
  const said = body.replace(IF_OUT, " ")
  const conditional = said !== body, out = new RegExp(OUT).test(said)
  const rest = said.replace(new RegExp(OUT, "g"), " ").replace(new RegExp(FOREVER.source, "g"), " ") // without the "not in stock" parts
  if (conditional && !out && !FOREVER.test(said)) return !question && !link && !IN_STOCK.test(rest) && !split(said).some((w) => YES.has(w)) ? "ack" : null
  // Another colour or size, or something else than ours right before "out of stock" ("Black is out of stock too", "the
  // fabric is sold out"): not this one's answer
  const sizes = Array.from(said.matchAll(OTHER_SIZE)).map((m) => m[1] || m[2])
  const other = words.some((w) => COLOURS.has(w) && !own.has(w)) || sizes.some((w) => !own.has(w))
    || said.split(/[.,;!?\n]|\bbut\b/).some((p) => {
      const at = p.search(new RegExp(`${OUT}|${FOREVER.source}`))
      return at >= 0 && split(p.slice(0, at)).some((w) => !own.has(w) && !FINE.has(w) && !ACK.has(w) && !YES.has(w) && !PLAIN.has(w))
    })

  if (FOREVER.test(said) && !FOR_NOW.test(said)) return other || IN_STOCK.test(rest) ? null : "gone"

  const named = parts.every((p) => p.every((w) => words.includes(w) || FINE.has(w)) || !p.some((w) => words.includes(w) && !FINE.has(w)))
  const known = (w: string) => FINE.has(w) || YES.has(w) || own.has(w)
  const fine = !link && !question && named && !/\bgot\s+it\b/.test(body)
  if (fine && words.every(known) && (IN_STOCK.test(body) || (asked && words.some((w) => YES.has(w))))) return "yes"
  // In stock now, and the other parts only say they will send the order: still a yes. "Back in stock soon" isn't one.
  const clauses = body.split(/[.,;!\n]|\bbut\b|\band\b|\bso\b/).map((x) => x.trim()).filter(Boolean)
  const now = clauses.filter((x) => IN_STOCK.test(x) && !LATER.test(x) && !new RegExp(OUT).test(x))
  if (fine && !out && now.length && clauses.every((x) => split(x).every(known) ? !LATER.test(x) || /\b(?:ship|send)/.test(x) : /\b(?:ship|send|dispatch)/.test(x) && !IN_STOCK.test(x) && split(x).every((w) => known(w) || SHIP.has(w)))) return "yes"

  const later = LATER.test(said) && /stock|back|available|arriv/.test(said) && !/\bif\b/.test(said)
  if (later && !out && !words.every((w) => ACK.has(w))) return now.length || other ? null : /^(?:no|nope|nee|not)\b/.test(said) ? "no" : "later"
  // "not sure, let me check": no answer yet, we keep waiting
  if (!out && !question && !IN_STOCK.test(said) && /\bcheck(?:ing)?\b|\bnot\s+sure\b|\blet\s+you\s+know\b/.test(said)) return "ack"
  // "black is out of stock, dark green is back": both in one message, a person reads it
  if (out || (asked && /^(?:no|nope|nee|not)\b/.test(said))) return other || now.length || (IN_STOCK.test(rest) && !LATER.test(rest)) || (asked && PARTLY.test(said)) ? null : "no"
  if (!question && !link && words.every((w) => ACK.has(w)) && !words.every((w) => YES.has(w))) return "ack"
  return null
}

// What a message in the thread does to the case. null = not clear: a person reads it (Needs us on Supplier chats).
export type StockPatch = { status?: "checking" | "resolved"; note?: string; data?: Partial<StockData> }
export function stockReply(c: { status: string; data: Partial<StockData> }, text: string, fromSupplier: boolean, at: string): StockPatch | null {
  // Our own words never change it
  if (!fromSupplier) return { data: { team_at: at } }
  const d = c.data
  const waiting = c.status === "waiting_supplier"
  const a = stockAnswer(text, d.value || "", waiting && !!d.asked_at && at >= d.asked_at && !(d.team_at && d.team_at > d.asked_at))
  const offs = d.offs || []
  const on = !!d.back_at || offs.some((o) => o.on_at) // on sale again, or about to be
  const allOn = !!d.back_at || (offs.length > 0 && offs.every((o) => o.on_at)) // in every store
  if (a === "yes") return allOn && !d.off_again_at ? {} : backPatch(at)
  // "Will be back next week" while it's on sale again: that doesn't say it's out of stock now
  if (a === "later" && on) return null
  if (a === "gone" && !on) return { status: "resolved", note: GONE_NOTE, data: { ask_at: null, back_at: null } }
  if (a === "no" || a === "later" || a === "gone") return on || waiting ? stillOutPatch(at, on) : {}
  return a === "ack" ? {} : null
}
export const backPatch = (at: string, by: string | null = null): StockPatch => ({ status: "checking", note: BACK_NOTE, data: { back_at: at, ask_at: null, off_again_at: null, back_by: by } })
export function stillOutPatch(at: string, on: boolean): StockPatch {
  const ask_at = nextAsk(at, at)
  return { status: "checking", note: offNote(ask_at), data: { ask_at, back_at: null, ...(on ? { off_again_at: at } : {}) } }
}

// ---- Which statements still count ----
// One "out of stock" is used once. Every time those variants were turned off or on after it was said uses it up, so an old
// message never turns off what the supplier, or Keano by hand, put back on sale.
export type Moment = { store: string; product_id: string; at: string; ids?: string[]; titles?: string[] }
const hits = (m: Moment, i: { store: string; product_id: string; at: string }) => m.store === i.store && m.product_id === i.product_id && Date.parse(m.at) >= Date.parse(i.at)
export const usedUp = (i: { store: string; product_id: string; at: string; variant_ids: string[]; variants: string[] }, moments: Moment[]) =>
  moments.some((m) => hits(m, i) && (i.variant_ids.some((x) => m.ids?.includes(x)) || i.variants.some((x) => m.titles?.includes(x))))
// Only those variants are used up: "blue is out of stock" still counts for Blue / S when only Blue / M went on again later
export function leftOver<T extends { store: string; product_id: string; at: string; variant_ids: string[]; variants: string[]; all: boolean }>(i: T, moments: Moment[]): T | null {
  const ms = moments.filter((m) => hits(m, i))
  const keep = i.variant_ids.map((id, k) => ({ id, title: i.variants[k] })).filter((v) => !ms.some((m) => m.ids?.includes(v.id) || m.titles?.includes(v.title)))
  return !keep.length ? null : keep.length === i.variant_ids.length ? i : { ...i, variant_ids: keep.map((v) => v.id), variants: keep.map((v) => v.title), all: false }
}
export const momentsOf = (offs: OffStore[]): Moment[] => offs.flatMap((o) => [o.off_at, (o.on_at && o.on_said_at) || o.on_at || ""].filter(Boolean)
  .map((at) => ({ store: o.store, product_id: o.product_id, at, ids: o.variants.map((v) => v.id), titles: o.variants.map((v) => v.title) })))

// The variant titles in a feed change ("sold out: Blue / S, Blue / M"): only the product's own titles, in full
export function titlesIn(newValue: string, titles: string[]): string[] {
  const list = `, ${newValue.replace(/^(?:sold out|on sale):\s*/i, "")}, `
  return titles.filter((t) => list.includes(`, ${t}, `))
}

// The case's lines as Slack shows them (one message per product and colour or size, also when more stores have it)
export function stockFields(value: string, colour: boolean, offs: OffStore[], storeName: (s: string) => string): { k: string; v: string }[] {
  const of = (f: (o: OffStore) => string | null | undefined, sep: string) => Array.from(new Set(offs.map(f).filter((x): x is string => !!x))).join(sep) || "-"
  return [{ k: "Turned off", v: offText(value, colour) }, { k: "Store", v: of((o) => storeName(o.store), ", ") }, { k: "Product", v: of((o) => o.url, "\n") }, { k: "Product ID", v: of((o) => o.product_id, ", ") }]
}
