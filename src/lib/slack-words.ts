// The suppliers' own words, read without a fill-in form (server and tests; no imports, so tests/slack-words.test.mjs can
// load it with plain node). Every phrase that was ever missed is a test case (owner, 17 Dec 2026: "fix all and learn it
// and don't make these mistakes again"). Add the new wording here AND as a test when a supplier answer isn't understood.
// ---- Replies: the supplier's own words ----
// "shipped UL756843338YP", "ship 16 Dec", "will resend", "lost", "on the way", "delivered", "out of stock",
// "can intercept", "already shipped UL…", "done", "price 19.44", "need photo", "not ours". "Key: value" lines still work.
const TRACK = /\b(?=[A-Z0-9]*\d{6})[A-Z]{0,6}\d[A-Z0-9]{8,30}\b/i
// Out of stock in the suppliers' own words (owner, 17 Dec 2026, Slack findings: "out of shock", "doesn't have an S size",
// "maximum size is 44", "largest size is EU 49", "only available in S-L" were all missed, so #51037/#51066/#51071/#51097
// kept waiting for USAdrop). STOCK = the item; SIZE_GONE = the customer's size isn't made / not available.
// A similar item offered instead = ours isn't available (17 Dec 2026: "this is the closest similar style we could find, please
// confirm" on #51097 and "can we ship this similar style" on #51071 were missed, so both kept waiting for USAdrop)
// 21 Dec 2026 (#51080): "This color needs to be taken down" and "we couldn't find this color available on the market" were
// not read as out of stock
export const STOCK = /out\s*of\s*(?:stock|stok|stocks|shock)|sold\s*out|no\s*(?:more\s*)?stock|not\s*in\s*stock|\bstock\s*(?:is\s*)?(?:out|empty|finished)\b|\bno\s*inventory\b|\bdiscontinued\b|\bclosest\s*similar\b|\bsimilar\s*(?:style|product|item|model|one)\b|\b(?:needs?|has|have)\s*to\s*be\s*taken\s*(?:down|offline)\b|\bcould\s*(?:n'?t|not)\s*find\s*(?:this|that|the)\s*colou?r\b/
export const SIZE_GONE = new RegExp([
  String.raw`\b(?:does|do|did)\s*(?:n'?t|not)\s*have\s*(?:an?\s+|the\s+|this\s+|that\s+)?(?:[2-5]?x{0,3}[sml]|xxs|xs|(?:eu|uk|us)?\s*\d{1,2}(?:\.\d)?)\s*size\b`, // doesn't have an S size
  String.raw`\b(?:does|do|did)\s*(?:n'?t|not)\s*have\s*(?:an?\s+|the\s+)?size\s+(?:[2-5]?x{0,3}[sml]|xxs|xs|(?:eu|uk|us)?\s*\d{1,2})\b`, // doesn't have size S
  String.raw`\b(?:does|do|did)\s*(?:n'?t|not)\s*have\s*(?:this\s+|that\s+|the\s+|your\s+|their\s+)?size\b(?!\s*(?:chart|guide|info))`, // don't have this size
  String.raw`\bno\s*size\s*[a-z0-9]{1,4}\b`, // no size XL
  String.raw`\b(?:max(?:imum)?|largest|biggest|smallest|min(?:imum)?)\s*size\b`, // maximum size is 44, largest size is EU 49
  String.raw`\bonly\s*(?:available|have|has|comes?|made)\s*(?:in\s*)?(?:size\s*)?(?:[2-5]?x{0,3}[sml]\b|\d{1,2}\b)`, // only available in S-L
  String.raw`\bsize\s*[a-z0-9]{0,5}\s*(?:is\s*)?(?:not\s*available|unavailable|sold\s*out|out\s*of\s*stock)`,
  String.raw`(?:not\s*available|unavailable)\s*in\s*(?:this\s*|that\s*|the\s*)?size`,
].join("|"))
// The order isn't theirs (owner, 17 Dec 2026: USAdrop wrote "might not be fulfilled by us", "not within our scope",
// "couldn't find this order" about old orders that ShipGoods ships)
export const NOT_OURS = /not\s*ours|not\s*(?:shipped|fulfill?ed|sent|handled|processed)\s*by\s*us|other\s*supplier|(?:might|may)\s*not\s*(?:be\s*)?(?:fulfill?ed|shipped|sent)\s*by\s*us|not\s*(?:within|in)\s*our\s*scope|(?:can'?t|cannot|couldn'?t|could\s*not|unable\s*to)\s*find\s*(?:this|the|that|your)\s*order|no\s*(?:such|this)\s*order|not\s*(?:in|on)\s*our\s*(?:system|list|dashboard|order\s*list)/
// "ship 16 Dec", "ship Dec 16th", "ship tomorrow". Only month names: "ship size 45" and "ship these 2" were read as a
// promise to ship, and the reminders stopped. "ship within 3 days", "before 25 Dec" and "the 23rd" stay a promise
// (audit, 22 Dec 2026)
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
const SHIP_DATE = new RegExp(String.raw`\bship(?:s|ping)?\s*(?:on|out)?\s*((?:(?:before|around|about|after|from|this|the)\s+)?(?:\d{1,2}(?:st|nd|rd|th)?\s*${MONTH}|${MONTH}\s*\d{1,2}(?:st|nd|rd|th)?)|the\s+\d{1,2}(?:st|nd|rd|th)|(?:within|around|about|next)\s*\d{1,2}\s*(?:(?:working|business)\s*)?(?:hours?|days?|weeks?)|today|tomorrow|monday|tuesday|wednesday|thursday|friday)\b`)
export function parseWords(text: string): Record<string, string> {
  const t = text.replace(/[*_`]/g, " ").replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim()
  // Links are not words: a 1688 product link's number was read as a tracking code (#51037/#51066/#51071/#51097,
  // 14-17 Dec 2026: "out of stock, closest similar style <https://detail.1688.com/offer/1067773481076.html>")
  // nor are the people tagged in front of an answer, and "，" is a comma ("@Angel Yes ，updated", #121016, 24 Dec 2026)
  const bare = t.replace(/<https?:[^>]*>/gi, " ").replace(/https?:\/\/\S+/gi, " ").replace(/<@[^>]*>/g, " ").replace(/\s*，\s*/g, ", ").replace(/\s+/g, " ").trim()
  const low = bare.toLowerCase()
  const out: Record<string, string> = { raw: t }
  const tr = bare.match(TRACK)?.[0]
  if (/already\s*(been\s*)?(shipped|sent)/.test(low)) out.supplier_confirmed = `No, shipped${tr ? ` ${tr}` : ""}`
  // "sorry,it shipped" (#51083, 24 Dec 2026)
  else if (/(?:^|\bsorry[\s,.!]*|[.!]\s*)it(?:'s| is| has| was)?(?:\s+been)?\s+shipped\b/.test(low)) out.supplier_confirmed = `No, shipped${tr ? ` ${tr}` : ""}`
  else if (/can\s*(still\s*)?(be\s*)?intercept/.test(low)) out.supplier_confirmed = "intercept"
  else if (/^(?:yes|ok|okay)[\s,.!]*(?:it'?s\s+|it is\s+)?(?:already\s+|been\s+)*(?:updated|changed|modified|done|cancel+ed)\b/.test(low)) out.supplier_confirmed = "Yes"
  else if (/^(done|ok done|cancelled|canceled|changed|stopped)\b|\b(is|has been|have)\s+(cancelled|canceled|changed|stopped)\b/.test(low)
    && (!IS_CANCELLED.test(low) || saysCancelled(bare))) out.supplier_confirmed = "Yes" // "if the order is cancelled, tell us" confirms nothing (audit, 22 Dec 2026)
  // "The order was cancelled on December 21st and we did not charge for it" (6 answers of 24 Dec 2026 nobody read)
  else if (saysCancelled(bare)) out.supplier_confirmed = "Yes"
  if (NOT_OURS.test(low)) out.not_ours = "1"
  if (wrongAddress(bare)) out.address_wrong = "1"
  if (/need(s)?\s*(a\s*)?(photo|picture|proof)|send\s*(a\s*)?photo|circle/.test(low)) out.need_photo = "1"
  // "not out of stock, will ship tomorrow" is the opposite (audit, 22 Dec 2026)
  if (STOCK.test(low.replace(/\bnot\s+out\s*of\s*stock|\bback\s+in\s+stock/g, " "))) out.problem = "out of stock"
  if (SIZE_GONE.test(low)) out.size_missing = "1"
  const fee = low.match(/\b(price|cost|fee|charge)\b[^0-9]{0,12}(\d+(?:[.,]\d{1,2})?)/)
  if (fee && !/old|new/.test(low)) out.fee = fee[2].replace(",", ".")
  if (/\blost\b/.test(low)) out.parcel_status = "Lost"
  else if (/return(ed)?\s*(to\s*sender)?\b/.test(low) && !/not\s*received/.test(low)) out.parcel_status = "Returned"
  else if (/\bdelivered\b/.test(low)) out.parcel_status = "Delivered"
  else if (/on\s*the\s*way|in\s*transit|moving/.test(low)) out.parcel_status = "On the way"
  if (/re-?send|re-?ship|send\s*(it\s*)?again|replacement/.test(low)) out.fix = "Resend"
  if (tr && !out.supplier_confirmed) out.tracking = tr
  const ship = low.match(SHIP_DATE)
  if (ship && !tr) out.ship_date = ship[1]
  if (/^shipped\b|\bhas\s*(been\s*)?shipped|sent\s*out/.test(low) && tr) out.tracking = tr
  return out
}

// A reply in a case's thread, by who wrote it. The word list is for the supplier's answers: our own "is this out of
// stock?" or "did you ship today?" is a question, not an answer (audit, 22 Dec 2026). "Please resend" still counts.
export function replyWords(text: string, fromSupplier: boolean): Record<string, string> {
  const w = parseWords(text)
  return fromSupplier ? w : { raw: w.raw, ...(w.fix ? { fix: w.fix } : {}) }
}

// USAdrop's price for an order without a quote: only a plain price ("23.50", "quote: $23.50", "The price is $23.50
// including shipping."), so an order number or a tracking code is never read as one. null = no plain price.
export function plainQuote(raw: string): string | null {
  const m = raw.trim().match(/^(?:(?:the\s+|order\s+)?(?:quote|price|cost)\s*(?:is)?\s*:?\s*)?\$?\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:usd|\$)?\s*(?:incl\w*\.?\s*shipping|with shipping)?\s*\.?$/i)
  return m ? m[1].replace(",", ".") : null
}

// ---- Order numbers and cancels in a message (moved from slack-channel-read.ts) ----
const lowq = (s: string) => s.replace(/[\u2018\u2019`]/g, "'").toLowerCase()
// "#1169", "order 1169", or a message that starts with the number ("@Celine 1169 - cancel order")
export function orderNumbersIn(text: string): string[] {
  const t = text.replace(/<[@!#][^>]*>/g, " ")
  const out = new Set<string>()
  for (const m of Array.from(t.matchAll(/#\s?(\d{3,6})\b/g))) out.add(m[1])
  for (const m of Array.from(t.matchAll(/\border\s*(?:no\.?|number)?\s*#?\s?(\d{3,6})\b/gi))) out.add(m[1])
  const lead = t.match(/^[\s,:-]*(?:(?:hi|hello|dear)\b[\s,]*)?(?:team\b[\s,:-]*)?(\d{3,6})\b/i)
  if (lead) out.add(lead[1])
  return Array.from(out)
}

// "Incorrect address", "This order address is incorrect. Can you help provide it" (#121130, #121147, Dec 2026): nothing
// ships until the customer gives the right one. Per sentence: "if the address is wrong, tell us" says nothing.
const ADDRESS_WRONG = /\b(?:incorrect|wrong|invalid|incomplete)\s+(?:shipping\s+|delivery\s+)?add?ress(?:es)?\b|\badd?ress\b[^.?!\n]{0,15}\b(?:is|was|seems|looks)\s+(?:incorrect|wrong|invalid|incomplete|not\s+(?:correct|right|valid|complete))\b|\bmissing\s+(?:a\s+|the\s+)?(?:house|street|apartment|unit)\s*(?:number|no\b|name)/
export const wrongAddress = (text: string): boolean =>
  (lowq(text).match(/[^.!?\n]+[.!?]*/g) || []).some((s) => ADDRESS_WRONG.test(s) && !/\?\s*$/.test(s) && !/\b(?:if|whether|when|not\s+(?:a|an|the)?\s*(?:wrong|incorrect))\b/.test(s))

// The supplier says the order IS cancelled (not "can't cancel", "not cancelled yet", "already shipped")
// Judged per sentence (audit, 22 Dec 2026): "should this order be cancelled?", "if the order is cancelled please tell us"
// and "the flight was cancelled" are not a cancelled order; "we cancelled it. Do you want a refund?" is one.
const IS_CANCELLED = /\bcancel+ed\b|\bcancel+ation (is |was )?(done|completed)\b/
const CANCELLED_IF = /\b(should|shall|if|whether|do you want|needs? to be|wants? (it|this)( to be)?)\b.*\bcancel+ed\b|\b(flight|pickup|shipment|delivery)\s+(was|is|got|has been)\s+cancel+ed/
export function saysCancelled(text: string): boolean {
  const t = lowq(text)
  if (/(can't|cannot|can not|unable to|not able to|couldn't|could not|won't|will not)\s+(be\s+)?cancel|\bnot\s+(been\s+|yet\s+)?cancel+ed|\b(isn't|wasn't|hasn't been|has not been|haven't)\s+(been\s+)?cancel|already\s+(been\s+)?(shipped|sent)|too late/.test(t)) return false
  return t.split(/(?<=[.!?])\s+|\n+/).some((s) => IS_CANCELLED.test(s) && !/\?\s*$/.test(s) && !CANCELLED_IF.test(s))
}

// ---- Which supplier ships an order (owner, 17 Dec 2026, Slack findings: old orders were asked about in the USAdrop chats,
// and USAdrop answered "might not be fulfilled by us") ----
// By the store's first USAdrop order number (Store Settings; "all" = #1). No switch = every order is the old supplier's.
// Susan & Allen: Shopify says #51037 where the old supplier wrote 1037, so a shorter number is compared with the same
// number of last digits (same rule as usadrop-switch.ts isUsadropOrderNo).
export type SupplierId = "usadrop" | "shipgoods"
export function supplierByNumber(firstUsadrop: number | null | undefined, orderNo: string | number): SupplierId | null {
  const n = Number(String(orderNo).replace(/\D/g, "")) || 0
  if (!(n > 0)) return null
  if (!firstUsadrop || !(firstUsadrop > 0)) return "shipgoods"
  const len = String(n).length
  const from = String(firstUsadrop).length > len ? firstUsadrop % 10 ** len : firstUsadrop
  return n >= from ? "usadrop" : "shipgoods"
}
// The order was asked about in the wrong supplier's chat: every store that has this order number ships it through the
// other supplier. Two stores with the same number that disagree = not sure, so nothing is said.
export function wrongChat(found: { store: string; supplier: SupplierId }[], chat: SupplierId): SupplierId | null {
  if (!found.length) return null
  const s = new Set(found.map((f) => f.supplier))
  if (s.size !== 1) return null
  const only = found[0].supplier
  return only !== chat ? only : null
}

// ---- One best-seller check per product (owner, 17 Dec 2026, Slack findings: "Semi" and "Semi." were two checks of the
// same Lumé frame). A product is the same when its Shopify product id is the same, or its title is the same apart from
// case, spaces and punctuation.
export const normTitle = (t: string | null | undefined) => String(t || "").toLowerCase().replace(/&amp;/g, "&").replace(/[^a-z0-9&]+/g, " ").trim()
export function productKeys(store: string, title: string | null | undefined, productId: string | number | null | undefined): string[] {
  const id = String(productId ?? "").split("/").pop() || ""
  return [`${store}|t:${normTitle(title)}`, ...(/^\d{6,}$/.test(id) ? [`${store}|id:${id}`] : [])]
}

// ---- What our team asks the supplier about an order (owner, 17 Dec 2026, Slack findings: Angel's own cancel, change and
// address requests (#1197, #1215, #1194, #51096) had no case, so nobody saw when the supplier didn't answer) ----
// A change names what changes (owner, 24 Dec 2026: "I WILL SWITCH AND DO BUSINESS WITH SOMEONE ELSE" in the #1265 thread
// was read as a change of the order, and the bot asked Celine to answer it 2 hours later)
export type RequestKind = "Cancel" | "Address" | "Change"
const CHANGES = /\b(?:change|swap|switch|exchange|replace)\b[^.?!\n]{0,40}\b(?:sizes?|colou?rs?|items?|products?|orders?|variants?|models?|styles?|quantity|qty|name|phone)\b|\bupdate\s+(?:the\s+)?(?:size|colou?r|order)\b|\b(?:size|colou?r)\s+(?:to|from)\b|\b(?:change|swap|switch|exchange)\s+(?:it\s+|this\s+)?(?:to|for)\s+(?:an?\s+|the\s+)?(?:size\s*)?(?:[2-5]?x{0,3}[sml]\b|\d{1,2}\b|black|white|blue|red|green|grey|gray|beige|brown|pink|navy|khaki)/
const NOT_A_CHANGE = /\b(?:do(?:ing)?\s+business|some(?:one|body)\s+else|(?:other|another|different|new)\s+(?:supplier|agent|company|partner)|margins?)\b/
export function requestKind(text: string): RequestKind | null {
  const t = lowq(text)
  if (/\bcancel+ed\b/.test(t) && !/\bplease\s+cancel\b|\bcan you cancel\b/.test(t)) return null // a cancel that's done, not a request
  if (/\bcancel\b|\bdon'?t\s+ship\b|\bdo\s+not\s+ship\b|\bstop\s+(?:the\s+)?(?:order|shipment|shipping)\b|\bhold\s+(?:the\s+|this\s+)?order\b/.test(t)) return "Cancel"
  if (/\baddress\b|\bpost\s*code\b|\bzip\s*code\b|\beircode\b|\bstreet\b|\bapartment\b|\bapt\b|\bhouse\s*number\b/.test(t)) return "Address"
  if (NOT_A_CHANGE.test(t)) return null
  if (CHANGES.test(t) || (/\binstead\b/.test(t) && !/\brefund\b/.test(t))) return "Change"
  return null
}

// Does a message ask US something? Returns the asking sentence, or null (owner, 20 Dec 2026, Slack read-back: 12 supplier
// questions waited 3–10 days for our answer: "please confirm", "can we send out size 45", "which store is it?"). A
// question mark counts, and so do the asks the suppliers write without one. Links are no words (a 1688 link has "?" in it).
const ASKS = /\?|\b(?:please|pls|plz|kindly)\s+(?:confirm|advise|check|let\s+(?:us|me)\s+know|reply|answer|decide)\b|\bconfirm\s+(?:please|pls)\b|\b(?:can|could|shall|should|may)\s+(?:we|i|you)\b|\b(?:would|do|did|will)\s+you\b|\bwhich\s+(?:store|size|colou?r|one|order|address)\b|\bwhat\s+(?:should|do)\s+(?:we|i)\b/i
export function asksUs(text: string): string | null {
  const t = String(text || "").replace(/<[^>|]+(?:\|([^>]*))?>/g, (_, label) => label || " ").replace(/https?:\/\/\S+/g, " ").replace(/&amp;/g, "&")
  // the sentence that asks (sentences end at . ! ? ！ ？ or a new line)
  for (const s of t.split(/(?<=[.!?！？])\s+|\n+/)) {
    const x = s.replace(/\s+/g, " ").trim()
    if (x.length >= 3 && ASKS.test(x) && /[a-z]/i.test(x)) return x.slice(0, 200)
  }
  return null
}

// The supplier's own cost for a product ("The COG for this product is $52.90, and the selling price is $59", USAdrop on
// #51124, 18 Dec 2026). Only a cost word counts (COG/COGS, cost price, product/purchase/unit cost, "the cost of this
// product"), never "selling price", "your price" or a resend cost. null = no cost said.
export function supplierCost(text: string): number | null {
  const low = String(text || "").toLowerCase().replace(/<[@!#][^>]*>/g, " ").replace(/\s+/g, " ")
  const m = low.match(/\b(?:cogs?|cost\s*price|(?:product|purchase|item|unit)\s*(?:cost|price)|(?:the\s*)?cost\s*(?:of|for)\s*(?:this|the)\s*(?:product|item))\b(?:\s*(?:for|of)\s*(?:this|the)\s*(?:product|item|order))?\s*(?:is|=|:|was|will\s*be)?\s*(?:us\s*)?\$?\s*(\d{1,4}(?:[.,]\d{1,2})?)\b/)
  if (!m) return null
  const n = Number(m[1].replace(",", "."))
  return n > 0 && n < 1000 ? n : null
}

// The supplier's people tagged in a case message as Slack gets it (owner, 21 Dec 2026: "start tagging them in the
// messages, ShipGoods it's Cici, USAdrop Celine and Becky"; 22 Dec: "tag them in each message you sent"): in front of the
// answer line while we wait for them, else on a last line of its own, so an edit never takes them out again.
export const ANSWER_LINE = "_Answer in this thread._"
export function withTags(text: string, tag: string): string {
  if (!tag) return text
  if (text.endsWith(ANSWER_LINE)) return `${text.slice(0, -ANSWER_LINE.length)}${tag} ${ANSWER_LINE}`
  return `${text}\n${tag}`
}

// Any other post in a supplier's chat (slack-tags.ts): only the people who aren't in it yet. A message gets them on its
// last line; an answer in a thread in front, like the reminders ("@Celine @Becky Day 5. Please ship today."), above a list,
// or behind a text that starts with someone else's tag (the question to Angel that ends with "USAdrop: please hold …").
export function tagPost(text: string, ids: string[], inThread: boolean): string {
  const tag = ids.filter((u) => !text.includes(`<@${u}>`)).map((u) => `<@${u}>`).join(" ")
  if (!tag) return text
  if (!inThread || text.endsWith(ANSWER_LINE)) return withTags(text, tag)
  if (text.startsWith("<@")) return `${text} ${tag}`
  return /^[•-] /.test(text) ? `${tag}\n${text}` : `${tag} ${text}`
}

// ---- Answers in an ADDRESS PROBLEM thread (owner, 24 Dec 2026: nothing ships before the address is checked) ----
// Our team's answer (Angel). A wrong "you can ship" sends a parcel to the wrong address, so only what is clear counts;
// anything else = null and a person looks. Angel writes the address in one go with the supplier tagged ("@Cici Name: …
// Adress: … Postal: …", "@Cici 120845 • Street number … • City …"), never with a fixed label, and before this none of
// those were read (#120628, #120845, #121095: the message kept saying "don't ship yet").
const ADDRESS_TALK = /\?|\b(?:e-?mail(?:ed|ing)?|wait(?:ing)?|ask(?:ed)?|repl(?:y|ied)|answer(?:ed)?|refund(?:ed)?|cancel+(?:ed)?|hold|wrong|incorrect|incomplete|missing|needs?|needed|not|never|dont|\w+n't|yet|still|until|unless|tracking|shipped|old|previous|moved|same)\b/
const ADDRESS_SIGNS = [
  /\b(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|court|close|place|boulevard|blvd|parkway|pkwy|highway|hwy|terrace|crescent|square|estate|strada|via|viale|rue|calle|weg|straat|laan|gade|vej|ulica)\b/,
  /\b(?:apartment|apt|unit|suite|flat|house|floor|nr)\b/,
  /\b(?:zip|post(?:al)?\s*code|postcode|postal|eircode)\b|\b\d{5}(?:-\d{4})?\b|\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b|\b[a-z]\d[\dw]\s?[a-z\d]{4}\b/,
  /\b(?:city|town|state|province|county|country)\b/,
  /\b(?:full\s*name|name|addres+|adres+)\s*:/,
]
const signs = (t: string) => ADDRESS_SIGNS.filter((r) => r.test(t)).length
const words = (t: string) => t.split(/\s+/).filter((w) => /[a-z0-9\u00c0-\u024f]/i.test(w)).length
const ADDRESS_IS = /\b(?:new|right|correct(?:ed)?|updated|full)\s+add?ress?(?:\s+is\b)?\s*([:\u2013-]|\n|\s)\s*/i
const ADDRESS_OK = /\badd?ress?\s+(?:is|was|looks)\s+(?:right|correct|ok(?:ay)?|fine|good|valid|confirmed|complete)\b|\badd?ress?\s+(?:confirmed|ok|correct|right)\b|\bconfirmed\s+(?:the\s+|their\s+|his\s+|her\s+)?add?ress?\b|\b(?:you\s+can|ok(?:ay)?\s+to|good\s+to|can\s+be|please|pls)\s+ship(?:ped)?\b|^\s*ship\s+(?:it|this|now)\b/
const NOT_OK = /\?|\b(?:not|no|never|new|old|wrong|incorrect|incomplete|missing|until|unless|if|when|once|after|before|wait(?:ing)?|hold|cancel\w*|refund\w*|resend|dont|cant|cannot|\w+n't)\b/
const EMAILED = /\b(?:e-?mailed|messaged|contacted|wrote\s+to)\b|\bsent\s+(?:the\s+|an?\s+)?(?:customer\s+)?(?:an?\s+)?(?:e-?mail|message)\b/
const NOT_EMAILED = /\?|\b(?:not|never|dont|\w+n't|should|must|please\s+(?:e-?mail|contact|message)|to\s+be\s+(?:e-?mailed|contacted))\b/
export function addressAnswer(text: string, orderNo?: string | null): { address?: string; ok?: true; emailed?: true } | null {
  const order = String(orderNo || "").replace(/\D/g, "")
  // The customer's email stays out of the supplier's chat, so it isn't repeated either
  let t = String(text || "").replace(/<mailto:[^>]*>|\S+@\S+\.\S+/gi, " ").replace(/\be-?mail\s*(?:address)?\s*:/gi, " ")
    .replace(/<[@!#][^>]*>/g, " ").replace(/<[^>|]+\|([^>]*)>/g, "$1").replace(/&amp;/g, "&").replace(/[*_`]/g, " ").replace(/[\u2018\u2019]/g, "'")
  if (order) t = t.replace(new RegExp(`(^|[^0-9])#?${order}(?![0-9])`, "g"), "$1 ")
  t = t.split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n").replace(/^[\s\u2022\u00b7:,\u2013-]+/, "").trim()
  const low = t.toLowerCase()
  const m = t.match(ADDRESS_IS)
  if (m) {
    const rest = t.slice((m.index || 0) + m[0].length).trim()
    const r = rest.toLowerCase()
    if (!ADDRESS_TALK.test(r) && (/[:\n]/.test(m[1]) ? words(rest) >= 3 : /\d/.test(r) && words(rest) >= 3 && signs(r) >= 1)) return { address: rest }
  }
  if (!ADDRESS_TALK.test(low) && /\d/.test(low) && words(t) >= 4 && signs(low) >= 2) return { address: t }
  if (ADDRESS_OK.test(low) && !NOT_OK.test(low)) return { ok: true }
  if (EMAILED.test(low) && !NOT_EMAILED.test(low)) return { emailed: true }
  return null
}

// The supplier's answer to "keep it on hold": "okay, will hold it" (#1186) was put on Keano's list as not understood.
// hold = they say so in words; ok = read, nothing to do; null = a person looks ("ok, will ship tomorrow" is no hold).
export function holdAnswer(text: string): "hold" | "ok" | null {
  const t = lowq(String(text || "")).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
  if (/\?|\b(?:can't|cannot|can not|couldn't|unable|too late|already|shipped|sent)\b/.test(t)) return null
  if (/\b(?:hold|holding|held|paus(?:e|ed|ing)|won't ship|will not ship|not ship|don't ship)\b/.test(t)) return "hold"
  if (/\bship/.test(t)) return null
  return /^(?:ok(?:ay)?|got(?: it)?|noted|sure|well (?:noted|received)|received|thanks?|thank you|will do|copy|understood|yes|alright|no problem)\b/.test(t) && t.split(" ").length <= 8 ? "ok" : null
}

// The daily "ready for quotation" message to USAdrop (coach Kevin, 12 Dec 2026; live products first: owner, 24 Dec 2026)
export function quotationText(p: { mention: string; total: number; page: string; live: [string, number][]; fresh: [string, number][]; urgent: { title: string; store: string; qty: number }[] }): string {
  const per = (l: [string, number][]) => l.map(([s, n]) => `${s} ${n}`).join(" · ")
  return [
    `${p.mention}*${p.total} product${p.total === 1 ? "" : "s"} ready for quotation, please quote them from top to bottom:* <${p.page}|To quote list on our dashboard>`,
    ...(p.live.length ? [`First, all our live products without a price from you (best sellers on top): ${per(p.live)}`] : []),
    ...(p.fresh.length ? [`${p.live.length ? "Then, new" : "New"} listings: ${per(p.fresh)}`] : []),
    ...(p.urgent.length ? ["Most urgent, sold 5+ times in 7 days and no price yet:", ...p.urgent.map((u) => `- ${u.title} · ${u.store} (${u.qty} sold)`)] : []),
    "Click Download Excel there, fill in the price per item incl. shipping (USD), or No under In stock if you can't get it, and click Import filled-in Excel. The Excel has the same order. Please don't answer here.",
  ].join("\n")
}

// ---- Emojis ----
// Any emoji a supplier puts on our message, or sends as their whole answer = they're working on it (owner, 31 Dec 2026: "any
// emoji also counts as response that they're working on it"). A tick keeps its own meaning: they say it's done.
export const TICKS = ["white_check_mark", "heavy_check_mark", "ballot_box_with_check"]
const EMOJI: Record<string, string> = {
  white_check_mark: "✅", heavy_check_mark: "✔️", ballot_box_with_check: "☑️", eyes: "👀", "+1": "👍", thumbsup: "👍", ok_hand: "👌", pray: "🙏", raised_hands: "🙌", saluting_face: "🫡", muscle: "💪", clap: "👏", handshake: "🤝",
  heart: "❤️", smile: "😄", blush: "😊", slightly_smiling_face: "🙂", grinning: "😀", hourglass: "⌛", hourglass_flowing_sand: "⏳", arrows_counterclockwise: "🔄", rocket: "🚀", fire: "🔥", x: "❌", "-1": "👎", thumbsdown: "👎",
}
const bare = (name: string) => name.replace(/:/g, " ").trim().split(/\s+/)[0] // "+1::skin-tone-2" = "+1"
const emojiText = (name: string) => EMOJI[bare(name)] || `:${bare(name)}:`
const CODE = /:[a-z0-9_+'-]+:(?::skin-tone-\d:)?/g, PICTURE = /[\uD83C-\uD83E][\uDC00-\uDFFF]|[\u231A-\u23FF\u2600-\u27BF\u2B00-\u2BFF]/g
export function emojiFrom(reactions: { name: string; users?: string[] }[] | undefined, theirs: (user: string) => boolean): string | undefined {
  const names = (reactions || []).filter((r) => !TICKS.includes(bare(r.name)) && (r.users || []).some(theirs)).map((r) => emojiText(r.name))
  return Array.from(new Set(names)).slice(0, 3).join("") || undefined
}
// A message that is nothing but emojis: those emojis. Words, a number or only a tick = not this
export function emojiOnly(text: string): string | undefined {
  const t = text.replace(/<@\w+>|\uD83C[\uDFFB-\uDFFF]/g, ""), found = [...(t.match(CODE) || []).map(emojiText), ...(t.replace(CODE, "").match(PICTURE) || [])]
  if (!found.length || t.replace(CODE, "").replace(PICTURE, "").replace(/[\uFE0F\u200D\s]/g, "")) return undefined
  return found.every((x) => /[\u2705\u2714\u2611]/.test(x)) ? undefined : Array.from(new Set(found)).slice(0, 3).join("")
}

// ---- One message with everything that still needs an answer ----
// Copied by a person on Slack Overview and pasted in Slack by hand; the dashboard never posts it (owner, 31 Dec 2026)
const ASK: Record<string, (shipped: boolean) => string> = {
  Cancel: () => "needs to be cancelled and we need the COG refunded. Is it done?",
  "Not shipped": () => "not shipped yet. On which day does it ship?",
  Address: (s) => (s ? "to which address did you send it?" : "is the address changed? Please don't ship it before that."),
  Change: (s) => (s ? "did it ship with the change we asked for?" : "is the change done?"),
  "Wrong item": () => "the customer got a wrong item. Do you resend it or not?",
  Tracking: () => "the tracking doesn't move. Where is the parcel?",
  Credits: () => "please confirm the credits.",
}
export const askLine = (kind: string, subject: string, shipped: boolean): string => `${subject.replace(/,\s*$/, "")}: ${(ASK[kind] || (() => "please answer."))(shipped)}`
// Which question a line of that message is: "2. #1195 (Carter & Collins): not shipped yet. On which day does it ship?"
export const askKind = (line: string): string | null => Object.keys(ASK).find((k) => [true, false].some((s) => line.trim().endsWith(ASK[k](s)))) || null
export const ASK_MAX = 10 // a longer message isn't answered line by line
// to = the people it is for ("Celine and Becky"), so it is clear which supplier gets it (owner, 31 Dec 2026: "what supplier")
export function askText(lines: string[], to = ""): string {
  const l = lines.slice(0, ASK_MAX)
  return l.length ? `Hi${to ? ` ${to}` : ""}, ${l.length === 1 ? "this one still needs" : `these ${l.length} still need`} an answer from you today. Please reply per line:\n${l.map((x, i) => `${i + 1}. ${x}`).join("\n")}` : ""
}
// That message when somebody pasted it in Slack: it asks again about things that are open already, so it is no new request.
// Its "please don't ship it before that" was read as "cancel every order in here" (31 Dec 2026)
export const isAskList = (text: string): boolean => /\bstill needs? an answer from you today\b/i.test(text)

// ---- One message about several orders ----
// "#1195 cancelled, #1086 ships tomorrow", or "1. cancelled / 2. it ships tomorrow" under a numbered list: every order only
// gets its own part. Before, the whole answer counted for every order in it: one "cancelled" closed them all (31 Dec 2026).
// sure = false: it can't be told which part is whose, so a person reads it and nothing changes by itself.
export type Part = { num: string; text: string; sure: boolean }
const LIST_LINE = /^\s*(\d{1,2})\s*[.):]\s+(.+)$/
// "2 days more" or "3 pcs left" starts with a number but is no line 2 or 3
export const COUNTED = /^\s*\d+\s*(?:-\s*\d+\s*)?(?:(?:more|working|business)\s+)?(?:days?|weeks?|months?|hours?|hrs?|pcs|pieces?|units?|items?|pairs?|orders?|parcels?|more|left|usd|eur|euros?|dollars?)\b/i
const NUM = /(?:\border\s*(?:no\.?|number)?\s*)?#?\s?\b(\d{3,6})\b/gi
const JOINS = /^(?:[\s,;&+/|:-]|\band\b|\bor\b|\border\b|\(lum[eé]\))*$/i
const wordy = (t: string) => /[a-z]{2,}/i.test(t.replace(/\b(?:hi|hello|dear|friend|team|and|for|order|orders|the|pls|please|lum[eé])\b/gi, " "))
export function perOrder(text: string, rootText: string | null): Part[] {
  const nums = orderNumbersIn(text)
  const rootNums = nums.length || !rootText ? [] : orderNumbersIn(rootText)
  const all = nums.length ? nums : rootNums
  if (all.length < 2) return all.map((num) => ({ num, text, sure: true }))
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean)
  if (!nums.length) {
    // The answer names no order: by the line numbers of the list above it
    const at = new Map<string, string[]>()
    for (const l of rootText!.split(/\n+/)) { const m = l.match(LIST_LINE); if (m) { const o = orderNumbersIn(m[2]); if (o.length) at.set(m[1], o) } }
    if (at.size < 2) return all.map((num) => ({ num, text, sure: true })) // one request for all of them: "please cancel #1 and #2", "done"
    const out = new Map<string, string>()
    let cur: string[] | null = null
    for (const l of lines) {
      const m = l.match(LIST_LINE) || (COUNTED.test(l) ? null : l.match(/^\s*(\d{1,2})\s*[-–]?\s*([a-z].*)$/i))
      if (m) cur = at.get(m[1]) || []
      if (cur) for (const n of cur) out.set(n, `${out.get(n) ? `${out.get(n)}\n` : ""}${m ? m[2] : l}`)
    }
    return out.size ? Array.from(out.entries()).map(([num, t]) => ({ num, text: t, sure: true })) : all.map((num) => ({ num, text, sure: false }))
  }
  const own = new Map<string, Part>()
  const add = (num: string, t: string, sure: boolean) => { const p = own.get(num); own.set(num, p ? { num, text: `${p.text}\n${t}`, sure: p.sure && sure } : { num, text: t, sure }) }
  let last: string[] = []
  let loose = "" // words above the first order: "Cancelled:" and then the numbers
  for (const l of lines) {
    // The places in this line that name one of the orders; numbers next to each other belong together ("1195, 1196 cancelled")
    const hits = Array.from(l.matchAll(NUM)).filter((m) => all.includes(m[1])).map((m) => ({ num: m[1], from: m.index!, to: m.index! + m[0].length }))
    if (!hits.length) { if (last.length) last.forEach((n) => add(n, l, true)); else loose += `${loose ? "\n" : ""}${l}`; continue }
    const groups: { nums: string[]; from: number; to: number }[] = []
    for (const h of hits) { const g = groups[groups.length - 1]; if (g && JOINS.test(l.slice(g.to, h.from))) { g.nums.push(h.num); g.to = h.to } else groups.push({ nums: [h.num], from: h.from, to: h.to }) }
    if (groups.length === 1) { last = groups[0].nums; last.forEach((n) => add(n, l, true)); continue }
    // Several orders with words in between: each takes the words after it, when they all have some and nothing stands in front
    const after = groups.map((g, i) => l.slice(g.from, groups[i + 1]?.from ?? l.length))
    const sure = !wordy(l.slice(0, groups[0].from)) && groups.every((g) => wordy(l.slice(g.to, groups[groups.indexOf(g) + 1]?.from ?? l.length)))
    groups.forEach((g, i) => g.nums.forEach((n) => add(n, sure ? after[i].replace(/[\s,;]+$/, "") : l, sure)))
    last = []
  }
  // Words above a bare list of numbers say what it is about: "These are cancelled:" with the orders under it
  return Array.from(own.values()).map((p) => (loose && !wordy(p.text) ? { ...p, text: `${loose}\n${p.text}` } : p))
}

// ---- "I will do it" and "no" ----
const PROMISE = /\b(will|i'll|we'll|gonna|going to)\b[^.!?\n]{0,60}\b(refund|deduct|credit|resend|ship|provide|follow up|update|check|unify)|\blet me check\b/i
const REFUSED = /\b(can'?t|can\s?not|couldn'?t|unable to|not able to|won'?t)\s+(\w+\s+){0,3}(refund|credit)|\bno room for\b|\bno\s+(cogs?\s+)?refund\b|\bdid\s?n'?t\s+overcharge\b/i
export const refused = (text: string) => REFUSED.test(lowq(text))
export const promised = (text: string) => PROMISE.test(lowq(text)) && !refused(text)
// "Ships tomorrow" is a promise too, for the bot's one follow-up line (slack-nudge.ts openPromise)
export const saidLater = (text: string) => promised(text) || (!!parseWords(text).ship_date && !refused(text))
