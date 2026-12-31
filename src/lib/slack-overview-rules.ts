// Slack Overview (owner, 29 Dec 2026: "make a page of overview of the open messages sent in slack we dont have replies for
// and what we do have replies for, for both suppliers and channels … double check fact if its actually done … and check the
// refunded amount we need credited back, if we got it back"). Pure rules, no reads: slack-overview.ts gives them the Slack
// messages, the cases, the orders as Shopify has them and the suppliers' own bills.
// "They said yes" is never "done": done = Shopify or their bill shows it. What can't be checked is said, never guessed.
import { askKind, emojiOnly, isAskList, orderNumbersIn, perOrder, promised, refused, saysCancelled, supplierByNumber } from "./slack-words"
import { WEEK_HEAD, numberedAnswers } from "./cost-week-text"
export { promised, refused }

export type Supplier = "usadrop" | "shipgoods"
export type Msg = { ts: string; at: string; who: string; side: string; subtype?: string; text: string; files: string[]; tick?: boolean; emoji?: string; reply_count?: number; replies?: Msg[]; unread?: boolean } // unread = Slack didn't give the thread: not known, never "no answer"; emoji = they put any emoji on it (not a tick): that counts as an answer, they're working on it, and never as done (owner, 31 Dec 2026)
const real = (m: Msg) => !m.subtype || m.subtype === "file_share" || m.subtype === "bot_message"
export type Channel = { name: string; id: string; messages: Msg[]; error?: string }
export type CaseIn = {
  id: number; kind: string; key: string; supplier: Supplier; store: string | null; order_number: string | null; product: string | null; title: string
  fields: { k: string; v: string }[]; status: string; channel: string | null; ts: string | null; opened_at: string; closed_at: string | null; supplier_replied_at?: string | null
  data: Record<string, unknown>
}
// An order as Shopify has it, and what its supplier billed and paid back (USD). billed null = on no bill we can read
export type OrderFact = { store: string; number: string; id: string; ordered: string; shipped: string | null; delivered: string | null; refunded: "full" | "part" | null; billed: number | null; back: number }
export type Facts = { orders: Map<string, OrderFact>; unread: Set<string>; billsRead: boolean; invoicesRead: boolean; firstUsadrop: Record<string, number>; team: Set<string> }

export type Topic = "Orders" | "Money" | "Prices" | "Quality checks" | "Questions"
export type Tab = "none" | "us" | "open" | "done"
export type Row = {
  id: string; tab: Tab; topic: Topic; supplier: Supplier; channel: string; url: string | null
  what: string; full: string // what we asked, one line; full = the whole message (on hover)
  by: string; at: string; times: number // who asked, the last time, how often
  said: { who: string; at: string; text: string } | null // the supplier's last words
  label: string; tone: "red" | "amber" | "green" | "grey"; fact: string // what is really true
  hours?: number | null // from our first message to their first answer. null = no answer, or only a tick, an emoji or a likely answer
  kind: string; first: { at: string; person: boolean; tag: boolean } // the first time it was asked: by a person or by the dashboard, with a name tagged or not
  working?: boolean // they answered with an emoji only
}

export const DAY = 86400_000
const low = (s: string) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'")
const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
const money = (n: number) => `$${n.toFixed(2)}`
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
const brand = (s: string) => (s === "LUMEGLASSES" ? "Lumé" : s === "Helen Downey" ? "Maeve & Shelby" : s)
export const slackUrl = (channel: string, ts: string) => `https://app.slack.com/client/T0CF6LFUYQH/${channel}/thread/${channel}-${ts}`

// Slack's own codes out of a message: links keep their label, people become @, one line
export function plain(text: string): string {
  if (/passw(or|oo)r?d|wachtwoord|\blog\s?in\s*:/i.test(text)) return "(login details, not shown here)"
  return text.replace(/<((?:https?|tel|mailto):[^|>]*)\|([^>]*)>/g, "$2").replace(/<(?:tel|mailto):([^>]*)>/g, "$1").replace(/<https?:[^>]*>/g, "[link]").replace(/<!\w+>/g, "@channel").replace(/<@\w+>/g, "@")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[*`]/g, "").replace(/:[a-z0-9_+-]+:/g, "").replace(/\s*\n+\s*/g, " / ").replace(/\s{2,}/g, " ").trim()
}
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

const STORES: [string, RegExp][] = [
  ["Walsh & Farley", /walsh|farl/i], ["Carter & Collins", /carter|collins/i], ["Susan & Allen", /susan|\ballen\b/i], ["LUMEGLASSES", /\blum[eé]\b/i], ["Helen Downey", /helen|downey|maeve|shelby/i],
]
// The orders one message is about. A number that two stores have and no store named = store null: not looked up, never guessed
export function ordersOf(text: string): { store: string | null; number: string }[] {
  const t = plain(text)
  const named = STORES.filter(([, re]) => re.test(t)).map(([s]) => s)
  // "[1085] - cancel order", "120854 - any update", "#20291 20741 21004(Lumé)": people write the number in many ways
  const nums = new Set<string>(orderNumbersIn(t))
  const list = t.match(/#\s?\d{4,6}(?:[\s,]+#?\d{4,6}\b)+/)
  if (list) for (const n of list[0].match(/\d{4,6}/g) || []) nums.add(n)
  const lead = t.match(/^[\s#[\]*@,:\/-]*(?:(?:hi|hello|team|friend)[\s,，]+)*[#[\s]*(\d{4,6}(?:[\s,]+#?\d{4,6})*)\b/i) || t.match(/\[#?\s?(\d{4,6})\s?\]/) || t.match(/\/ #?(\d{4,6}) - /) || t.match(/\/ #?([125]\d{4,5}) \//) || t.match(/\border\s*(?:number|no\.?)?\s*:?\s*#?(\d{4,6})\b/i)
  if (lead) for (const n of lead[1].match(/\d{4,6}/g) || []) nums.add(n)
  // "Hi team 51096 can we still cancel": Susan & Allen and Lumé numbers without a #. Only at the start: further on it can be a postcode
  const early = t.slice(0, 60).match(/(?:@|@channel|\bteam|\bhi|\border)\s+(5\d{4}|1[12]\d{4})\b/i)
  if (early) nums.add(early[1])
  return Array.from(nums).map((n) => {
    // ShipGoods leaves off the first digit: Lumé #20291 = #120291, Susan & Allen #1014 = #51014
    if (/^2\d{4}$/.test(n)) return { store: "LUMEGLASSES", number: `1${n}` }
    if (/^1[12]\d{4}$/.test(n)) return { store: "LUMEGLASSES", number: n }
    if (/^5\d{4}$/.test(n)) return { store: "Susan & Allen", number: n }
    if (n.length !== 4) return { store: null, number: n }
    if (named.length !== 1) return { store: null, number: n }
    return { store: named[0], number: named[0] === "Susan & Allen" ? `5${n}` : n }
  })
}

// ---- What is asked ----
type Intent = "ship" | "track" | "cancel" | "address" | "change" | "item" | "price" | "qc" | "credits" | "stock" | "question"
const INTENT_OF_KIND: Record<string, Intent> = { not_shipped: "ship", order_quote: "ship", stuck: "track", address: "address", bad_item: "item", price: "price", cost: "price", quote: "price", qc: "qc", credits: "credits", stock: "stock", sizing: "question", question: "question", announcement: "question" }
const TOPIC: Record<Intent, Topic> = { ship: "Orders", track: "Orders", cancel: "Orders", address: "Orders", change: "Orders", item: "Orders", price: "Prices", qc: "Quality checks", credits: "Money", stock: "Questions", question: "Questions" }
export function intentOf(text: string): Intent {
  const t = low(plain(text))
  if (/\bcancel/.test(t)) return "cancel"
  if (/\bchange add?ress|\badd?ress\b/.test(t)) return "address"
  if (/incorrect item|incorrect product|wrong (item|product|glasses|colou?r|size)|different product|damaged|received (this|the wrong)|does not have/.test(t)) return "item"
  if (/no movement|\bpod\b|proof of delivery|not received|no update|tracking number|\brts\b/.test(t)) return "track"
  if (/any update|shipped yet/.test(t)) return "ship"
  if (/\bchange\b|\bremove\b|\binstead\b/.test(t)) return "change"
  if (/top(ped)? up|credited|refund|\bbill\b|invoice|pay\b/.test(t)) return "credits"
  return "question"
}
// A message of our team that waits for an answer: about an order, or a question or request. "okay thank you" is none
const REQUEST = /\?|\bplease\s+(?!use\b|note\b)\w+|\bcan (you|we|i)\b|\bi need\b|\bwe need\b|\bconfirm\b/i
// "Hey @Angel, can you email them" in a supplier's chat is for our own team
const forTeam = (text: string, team: Set<string>) => { const to = text.match(/<@(\w+)>/g) || []; return to.length > 0 && to.every((t) => team.has(t.slice(2, -1))) }
export const isRequest = (text: string) => { const t = plain(text); return t.length >= 8 && REQUEST.test(t) && !/^\W*(ok(ay)?|yes|no|thanks?|thank ?you)\b.{0,25}$/i.test(t) }
// The supplier asks us something back, or for money
const words = (text: string) => plain(text).replace(/\S+\.\S*\/\S*/g, " ") // without links: "?gid=0" is no question
const ASKS = /\?|？|\bplease (check|confirm|provide|send|adjust|take a look|let (me|us) know)\b|\b(please|could you|can you|we need|i need)\b.{0,40}\b(photo|picture|video|address|link)|^\W*need\b.{0,20}\b(photo|picture|video)|\b(can'?t|cannot|can not|couldn'?t)\s+find\s+(this|the)\s+address\b|\baddress(es)?\s+(is|are)\s+(incorrect|wrong)|\barrange payment\b/i
const TRACKING = /\b(tracking|wnbaa|ul\d|yq\b|yp\b|sfcaa|gfus)/i
// "Hello friend, please check" on its own comes with a picture or a link: they show something, they ask nothing
export const asksUs = (text: string) => { const t = words(text); return ASKS.test(t) && !TRACKING.test(t) && !(t.length < 60 && !/\?|？/.test(t) && /please check\W*(thanks?|thank you)?\W*$/i.test(t)) }

// ---- What is really true ----
export type Verdict = { done: "yes" | "no" | "unknown"; fact: string; refund?: boolean } // refund = cancelled at the supplier, but our customer has no money back yet
const ago = (iso: string, now: number) => Math.floor((now - Date.parse(iso)) / DAY)
const shipsBy = (o: OrderFact, f: Facts) => supplierByNumber(f.firstUsadrop[o.store] ?? null, o.number) as Supplier | null
export function orderVerdict(intent: Intent, store: string | null, number: string, f: Facts, supplier: Supplier, now: number, said: Msg | null = null): Verdict {
  // No store named: only when one store has this number at this supplier, else it isn't clear which order is meant
  const all = store ? [] : Array.from(f.orders.values()).filter((x) => x.number === number && shipsBy(x, f) === supplier)
  if (!store && all.length !== 1) return { done: "unknown", fact: all.length ? `No store in the message, ${all.length} stores have an order #${number}` : "No store in the message, and no store has this order at this supplier" }
  if (!store) store = all[0].store
  const o = f.orders.get(`${store}|${number}`)
  if (!o) return { done: "unknown", fact: f.unread.has(store) ? "Shopify didn't answer, not checked" : "Order not found in Shopify" }
  const ships = shipsBy(o, f)
  const wrong = ships && ships !== supplier && o.billed == null ? `${ships === "usadrop" ? "USAdrop" : "ShipGoods"} ships this order, asked in the wrong chat. ` : ""
  const where = o.delivered ? `Delivered ${day(o.delivered)}` : o.shipped ? `Shipped ${day(o.shipped)}, not delivered yet` : `Not shipped, ordered ${day(o.ordered)} (${ago(o.ordered, now)} days ago)`
  const say = (done: Verdict["done"], fact: string): Verdict => ({ done, fact: wrong + fact })
  // Cancelled there is only done when the customer has the money back too (owner, 29 Dec 2026: W&F #1129 and C&C #1057 were
  // cancelled on 15 Dec and not refunded two weeks later)
  const cancelled = (fact: string): Verdict => (o.refunded ? say("yes", fact) : { ...say("no", `${fact}. The customer isn't refunded in Shopify`), refund: true })
  if (intent === "cancel") {
    const who = supplier === "usadrop" ? "USAdrop" : "ShipGoods"
    if (o.billed != null) {
      const left = Math.round((o.billed - o.back) * 100) / 100
      if (left <= 0.5) return cancelled(`${money(o.back)} paid back on their bill`)
      if (o.back > 0) return cancelled(`${money(o.back)} of ${money(o.billed)} paid back on their bill`) // one product of the order was cancelled
      if (supplier === "usadrop") return say("unknown", `Billed ${money(o.billed)}. ${where}. USAdrop pays back to its wallet, which the dashboard can't read`)
      return say("no", `Billed ${money(o.billed)}, nothing paid back. ${where}`)
    }
    if (!(supplier === "usadrop" ? f.invoicesRead : f.billsRead)) return say("unknown", `${who}'s bills couldn't be read. ${where}`)
    if (!o.shipped) return said && saysCancelled(said.text) ? cancelled(`Cancelled, and on no bill of ${who}`) : say("no", `${where}. They haven't said it's cancelled`)
    // ShipGoods bills within days and their bills are read live: not on one after two weeks = nothing was paid
    if (supplier === "shipgoods" && ago(o.ordered, now) >= 14) return cancelled(`Never billed by ${who}, so nothing to get back. ${where}`)
    return say("no", `Not cancelled. ${where}. Not on a bill we have`)
  }
  if (o.refunded === "full") return say("yes", "The customer is refunded in full")
  if (!o.shipped && said && saysCancelled(said.text)) return { ...say("no", `They cancelled it${o.refunded === "part" ? ", the customer is refunded in part" : ", the customer isn't refunded in Shopify"}. ${where}`), refund: !o.refunded }
  if (intent === "ship") return o.delivered || o.shipped ? say("yes", where) : say("no", where)
  if (intent === "track") return o.delivered ? say("yes", where) : say("no", where)
  if (intent === "address") {
    if (o.delivered) return say("yes", where)
    if (!o.shipped) return say("no", where)
    const ok = said && /\b(updated?|upddated|done|got it|changed|yes)\b/i.test(said.text) && !asksUs(said.text)
    if (ok && o.shipped > said.at) return say("yes", `Shipped ${day(o.shipped)}, after they changed the address`)
    return say("unknown", ok ? `Shipped ${day(o.shipped)}, but they only said "changed" on ${day(said.at)}: check where it goes` : `Shipped ${day(o.shipped)}, they never said the address was changed: check where it goes`)
  }
  if (intent === "change") return o.shipped ? say("unknown", `${where}. Which item went out can't be seen in Shopify`) : say("no", where)
  return say("unknown", where)
}
// Quality check answers: real content, or only "we will provide it"
export const qcAnswered = (m: Msg | null | undefined) => !!m && (m.files.length > 0 || /true to size|material\s*:|matches our image|fit\s*:/i.test(m.text))
const CLOSED = ["resolved", "refunded", "cancelled", "unverified"]
const TOO_LATE = /\b(already|has|it)\s+(been\s+)?shipped\b|\bcan(no|')?t be cancel/i

function caseVerdict(c: CaseIn, intent: Intent, reply: Msg | null, f: Facts, now: number): Verdict {
  const note = String(c.data?.note || "")
  const fv = (k: string) => c.fields.find((x) => x.k === k)?.v || ""
  if (intent === "qc") {
    if (qcAnswered(reply)) return { done: "yes", fact: `Answered in Slack ${day(reply!.at)}` }
    return CLOSED.includes(c.status) && c.status !== "unverified" ? { done: "yes", fact: note || "Closed on Supplier Chats" } : { done: "no", fact: reply ? "No photos or answers in the thread yet" : "No photos, video or answers" }
  }
  if (intent === "price") {
    if (CLOSED.includes(c.status) && c.status !== "unverified") return { done: "yes", fact: note || "Closed on Supplier Chats" }
    const q = fv("Quotation"), p = fv("Price"), g = fv("COGS")
    return { done: "no", fact: [q && `Still ${q}`, p && `we sell it for ${p}`, g && `${g} COGS`].filter(Boolean).join(", ") || "No new price yet" }
  }
  if (c.order_number && TOPIC[intent] === "Orders") {
    const o = caseOrder(c)
    const v = orderVerdict(intent, o.store, o.number, f, c.supplier, now, reply)
    if (v.done !== "unknown") return v
    // An address case closes by itself when the parcel leaves: that says nothing about where it goes
    if (intent === "address" && /^shipped/i.test(note) && !/address is right/i.test(note)) return v
    return CLOSED.includes(c.status) && c.status !== "unverified" ? { done: "yes", fact: `${v.fact}. Closed on Supplier Chats${note ? `: ${note}` : ""}` } : v
  }
  if (CLOSED.includes(c.status) && c.status !== "unverified") return { done: "yes", fact: note || "Closed on Supplier Chats" }
  return { done: "no", fact: note || (reply ? "Still open on Supplier Chats" : "No answer yet") }
}

// ---- The rows: one line per order or product, however often it was asked ----
type Ask = { ch: Channel | null; root: Msg | null; c: CaseIn | null; intent: Intent; supplier: Supplier; store: string | null; number: string | null; at: string; by: string; subject: string; full: string; side: "bot" | "team"; list?: number }
const HEAD = /^\*([A-Z][A-Z0-9 ,]+)\*\s*(?:·\s*(.*))?$/
const HEAD_KIND: [RegExp, string][] = [[/^NOT SHIPPED/, "not_shipped"], [/^NO QUOTE/, "order_quote"], [/^ADDRESS PROBLEM$/, "address"], [/^CHANGE/, "change"], [/^TRACKING|^STUCK/, "stuck"], [/^BAD ITEM/, "bad_item"], [/^BEST SELLER CHECK/, "qc"], [/^HIGH COST|^OLD SUPPLIER|^CHEAPER ON|^PRICE REQUEST/, "cost"], [/^SUPPLIER CREDITS/, "credits"], [/^OUT OF STOCK/, "stock"], [/^QUESTION/, "question"], [/^SIZING/, "sizing"]]
const LABEL: Record<Intent, string> = { ship: "Not shipped", track: "Tracking", cancel: "Cancel", address: "Address", change: "Change", item: "Wrong item", price: "Lower price", qc: "Quality check", credits: "Credits", stock: "Out of stock", question: "Question" }
const kindIntent = (kind: string, c: CaseIn | null, text: string): Intent => (kind !== "change" ? INTENT_OF_KIND[kind] || "question" : /^cancel/i.test(c?.fields.find((x) => x.k === "Request")?.v || "") || /\brequest: cancel/i.test(plain(text)) ? "cancel" : "change")
const caseOrder = (c: CaseIn) => (c.store ? { store: c.store as string | null, number: digits(c.order_number) } : ordersOf(`#${digits(c.order_number)} ${c.title}`)[0] || { store: null, number: digits(c.order_number) })
const productKey = (s: string) => low(s).replace(/\([^)]*\)\s*$/, "").replace(/[^a-z0-9|]+/g, "")
export const supOf = (name: string): Supplier => (name.startsWith("usadrop-") ? "usadrop" : "shipgoods")

// What a message says about one order. A list with ten orders gets one answer per line: "1. cancelled" is said about the
// first order only (31 Dec 2026). null = it says nothing about this one
const about = (m: Msg, num: string | null, root: string | null): Msg | null => {
  const inRoot = root ? orderNumbersIn(root).length : 0, parts = num ? perOrder(m.text, root) : []
  if (!parts.length || (parts.length < 2 && inRoot < 2)) return m
  const mine = parts.find((p) => p.num.slice(-4) === num!.slice(-4))
  return mine ? { ...m, text: mine.text } : null
}
export function buildRows(channels: Channel[], cases: CaseIn[], f: Facts, now = Date.now()): Row[] {
  const byTs = new Map(cases.filter((c) => c.channel && c.ts).map((c) => [`${c.channel}|${c.ts}`, c]))
  const used = new Set<number>()
  const asks: Ask[] = []
  // Every supplier message, to find an answer given outside the thread (they often start a new message with the order number)
  type Said = { supplier: Supplier; ch: Channel; m: Msg; orders: Set<string>; root: boolean }
  const theirs: Said[] = [], ours: Said[] = []
  for (const ch of channels) for (const m of ch.messages) for (const x of [m, ...(m.replies || [])])
    if ((x.side === "supplier" || x.side === "team") && real(x)) (x.side === "supplier" ? theirs : ours).push({ supplier: supOf(ch.name), ch, m: x, root: x === m, orders: new Set(ordersOf(x.text).map((o) => o.number)) })

  for (const ch of channels) for (const m of ch.messages) {
    if (!real(m)) continue
    const base = { ch, root: m, supplier: supOf(ch.name), at: m.at, full: plain(m.text) }
    if (m.side === "bot") {
      const c = byTs.get(`${ch.id}|${m.ts}`) || null
      const head = m.text.split("\n")[0].match(HEAD)
      // The weekly price list: one line, whatever the number of products on it
      if (head && head[1] === WEEK_HEAD) { asks.push({ ...base, c: null, intent: "price", store: null, number: null, by: "Dashboard", side: "bot", subject: `list of ${plain(head[2] || "")}`, list: (m.text.match(/^\d+\. /gm) || []).length }); continue }
      const kind = c?.kind || (head && HEAD_KIND.find(([re]) => re.test(head[1]))?.[1])
      if (!kind || ["overflow", "list", "announcement"].includes(kind)) continue // the pinned posts and notices need no answer
      if (c) used.add(c.id)
      const o = c?.order_number ? caseOrder(c) : head?.[2]?.match(/^Order\b/) ? ordersOf(head[2])[0] || null : null
      const subject = kind === "credits" ? `Supplier credits${(head?.[1] || c?.title || "").toLowerCase().match(/, week \d+/)?.[0] || ""}` : plain(head?.[2] || c?.title || m.text)
      asks.push({ ...base, c, intent: kindIntent(kind, c, m.text), store: o?.store ?? c?.store ?? null, number: o?.number ?? null, by: "Dashboard", side: "bot", subject })
    } else if (m.side === "team") {
      const os = ordersOf(m.text)
      if (forTeam(m.text, f.team) || (!os.length && !isRequest(m.text))) continue
      const intent = intentOf(m.text)
      // Our own "still need an answer" list: each line asks its own thing about its own order
      if (isAskList(m.text)) {
        for (const l of m.text.split("\n")) { const k = askKind(l), i = (Object.keys(LABEL) as Intent[]).find((x) => LABEL[x] === k), o = i && ordersOf(l)[0]; if (o) asks.push({ ...base, c: null, intent: i, ...o, by: m.who, side: "team", subject: `#${o.number}${o.store ? ` (${brand(o.store)})` : ""}`, full: plain(l) }) }
        continue
      }
      if (!os.length) asks.push({ ...base, c: null, intent, store: null, number: null, by: m.who, side: "team", subject: short(base.full, 110) })
      else for (const o of os.slice(0, 10)) asks.push({ ...base, c: null, intent, ...o, by: m.who, side: "team", subject: `#${o.number}${o.store ? ` (${brand(o.store)})` : ""}` })
    }
  }
  // Open cases whose message is older than what was read, or was never posted
  for (const c of cases) if (!used.has(c.id) && !c.closed_at && c.kind !== "overflow" && c.kind !== "list") {
    const t = c.data?.thread as { channel?: string; ts?: string } | undefined
    // A lower price waits for the weekly list or is a line on it: nothing was asked about it by itself
    if ((c.kind === "price" || c.kind === "cost") && !c.ts) continue
    if (t?.ts && asks.some((a) => a.root?.ts === t.ts)) continue // the dashboard's own note on a message of our team, already a line
    const o = c.order_number ? caseOrder(c) : null
    asks.push({ ch: channels.find((x) => x.id === (c.channel || t?.channel)) || null, root: null, c, intent: kindIntent(c.kind, c, ""), supplier: c.supplier, store: o?.store ?? c.store, number: o?.number ?? null, at: c.opened_at, by: "Dashboard", side: "bot", subject: plain(c.title), full: plain(c.title) })
  }

  const groups = new Map<string, Ask[]>()
  for (const a of asks) {
    // Address, "not shipped" and "any update" on one order are one line; a cancel or a wrong item is its own
    const what = a.intent === "track" || a.intent === "address" ? "ship" : a.intent
    const k = a.number ? `${a.supplier}|${a.store}|${a.number}|${what}` : ["qc", "price", "stock"].includes(a.intent) ? `${a.supplier}|${a.intent}|${productKey(a.subject)}` : `${a.supplier}|${a.root?.ts || `case${a.c?.id}`}`
    groups.set(k, [...(groups.get(k) || []), a])
  }

  // Asked to ship first and to cancel later: only the cancel still counts
  groups.forEach((list, key) => {
    const cancel = key.endsWith("|ship") ? groups.get(key.replace(/ship$/, "cancel")) : undefined
    if (cancel && cancel.some((c) => c.at > list[0].at)) groups.delete(key)
  })

  const rows: Row[] = []
  groups.forEach((list, key) => {
    list.sort((a, b) => a.at.localeCompare(b.at))
    const last = list[list.length - 1]
    const c = [...list].reverse().find((a) => a.c && !a.c.closed_at)?.c || [...list].reverse().find((a) => a.c)?.c || null
    const intent = list.some((a) => a.intent === "address") ? "address" : list.some((a) => a.intent === "track") ? "track" : last.intent
    // Asked again in the thread by one of us = that is the moment that waits for an answer
    const talk = list.flatMap((a) => (a.root?.replies || []).flatMap((r) => (r.side === "supplier" ? about(r, last.number, a.root!.text) || [] : r))).sort((a, b) => a.at.localeCompare(b.at))
    const again = talk.filter((r) => r.side === "team" && isRequest(r.text) && !forTeam(r.text, f.team))
    const askedAt = [last.at, ...again.map((r) => r.at)].sort().pop()!
    const inThread = talk.filter((r) => r.side === "supplier")
    const outside = theirs.filter((t) => t.supplier === last.supplier && t.m.at > list[0].at && (last.number ? t.orders.has(last.number) : false)).map((t) => about(t.m, last.number, null) || t.m)
    let loose = false
    let heard = [...inThread, ...outside].sort((a, b) => a.at.localeCompare(b.at))
    if (!heard.length && !last.number && last.side === "team") {
      // A question in the chat itself: what they wrote in that chat within 3 days may be the answer
      const next = theirs.find((t) => t.root && t.ch === last.ch && t.m.at > last.at && Date.parse(t.m.at) - Date.parse(last.at) < 3 * DAY)
      if (next) { heard = [next.m]; loose = true }
    }
    const said = heard[heard.length - 1] || null
    const first = loose ? undefined : heard.find((m) => m.at > list[0].at)
    const tick = list.some((a) => a.root?.tick)
    // An emoji on our last question, or on what we or the dashboard wrote after it. On an earlier one it says nothing about now
    const ourWords = [...list.flatMap((a) => (a.root ? [{ at: a.at, emoji: a.root.emoji }] : [])), ...talk.filter((r) => r.side !== "supplier")]
    const put = ourWords.filter((m) => m.emoji).sort((a, b) => a.at.localeCompare(b.at)).pop(), wrote = said && !said.files.length ? emojiOnly(said.text) : undefined
    const emoji = (!!put && put.at >= askedAt) || (!!wrote && said!.at > askedAt)
    const got = last.list ? new Set(inThread.flatMap((r) => numberedAnswers(r.text, last.list!).answers.map((a) => a.n))).size : 0
    const v: Verdict = last.list ? { done: got >= last.list ? "yes" : "no", fact: `${got} of ${last.list} lines answered` } : c ? caseVerdict(c, intent, inThread.filter(qcAnswered).pop() || said, f, now)
      : last.number ? orderVerdict(intent, last.store, last.number, f, last.supplier, now, said)
      : intent === "qc" ? (qcAnswered(inThread.filter(qcAnswered).pop()) ? { done: "yes", fact: `Answered in Slack ${day(inThread.filter(qcAnswered).pop()!.at)}` } : { done: "no", fact: "No photos, video or answers" })
      : { done: "unknown", fact: "Nothing to check it against" }
    const human = talk.filter((r) => r.side !== "bot" && !(r.side === "team" && forTeam(r.text, f.team))) // "@Angel, do we have photos?" is no answer to them
    const back = human[human.length - 1]
    const lastSaid = last.number ? outside.sort((a, b) => a.at.localeCompare(b.at)).pop() : undefined
    const toldThem = (at: string) => !!last.number && ours.some((o) => o.supplier === last.supplier && o.orders.has(last.number!) && o.m.at > at)
    const wantsAnswer = !!lastSaid && asksUs(lastSaid.text) && !toldThem(lastSaid.at) && !inThread.some((m) => m.at > lastSaid.at) && !talk.some((r) => r.side === "team" && r.at > lastSaid.at)
    const waitsForUs = wantsAnswer || !!back && back.side === "supplier" && !toldThem(back.at) && asksUs(back.text) && !qcAnswered(back) && !talk.some((r) => r.side === "bot" && r.at > back.at && !/still waiting|please confirm the credit/i.test(r.text))
    const answered = !!said && !wrote && said.at > askedAt, working = emoji && !answered && !tick
    const no = !!said && refused(said.text), late = !!said && intent === "cancel" && TOO_LATE.test(low(said.text))
    const talkOnly = v.done === "unknown" && !last.number && !c // a question that has its answer: nothing left to do
    const tab: Tab = v.done === "yes" ? "done" : waitsForUs || v.refund ? "us" : answered || tick ? (talkOnly ? "done" : "open") : emoji ? "open" : "none"
    const notRead = tab === "none" && list.some((a) => a.root?.unread)
    const wait = ago(askedAt, now)
    const label = notRead ? "Not read yet" : tab === "done" ? (v.done === "yes" ? (c?.status === "unverified" ? "Done, not closed right" : "Done") : loose ? "Probably answered" : "Answered")
      : tab === "us" ? (waitsForUs ? "They ask us" : "Customer not refunded") : tab === "none" ? (said || put ? "No new answer" : `No answer${wait > 0 ? `, ${wait} d` : ""}`)
      : working ? `Working on it${wait > 0 ? `, ${wait} d` : ""}` : no ? "They said no" : late ? "Too late, shipped" : said && promised(said.text) ? "Promised, not done" : v.done === "unknown" ? "Can't be checked" : intent === "track" && /^Shipped/.test(v.fact) ? "On its way" : "Answered, not done"
    rows.push({
      id: key, tab, topic: TOPIC[intent], supplier: last.supplier, channel: last.ch?.name || "", url: last.ch && last.root ? slackUrl(last.ch.id, last.root.ts) : c?.channel && c.ts ? slackUrl(c.channel, c.ts) : null,
      what: `${LABEL[intent]} · ${last.number ? `#${last.number}${last.store ? ` (${brand(last.store)})` : ""}` : last.subject}`, full: last.full,
      by: last.by, at: askedAt, times: list.length + again.length,
      said: said ? { who: said.who, at: said.at, text: wrote || plain(said.text) || (said.files.length ? `${said.files.length} picture${said.files.length > 1 ? "s" : ""}` : "") } : tick || put ? { who: "Supplier", at: last.at, text: tick ? "ticked it in Slack" : `put ${put!.emoji} on it` } : null,
      label, tone: notRead ? "grey" : tab === "done" ? (loose && v.done !== "yes" ? "grey" : "green") : tab === "none" || ((no || late) && !working) ? "red" : "amber",
      fact: loose ? `They wrote this in the chat, not under the question. ${v.fact}` : v.fact,
      hours: first ? (Date.parse(first.at) - Date.parse(list[0].at)) / 3600_000 : null, ...(working && tab === "open" ? { working: true } : {}),
      kind: LABEL[intent], first: { at: list[0].at, person: list[0].side === "team", tag: /<@\w+>/.test(list[0].root?.text || "") },
    })
  })

  // Their own messages that wait for us: a question or a payment request without an answer
  for (const t of theirs) {
    if (!t.root || t.m.unread || !asksUs(t.m.text) || (t.m.replies || []).some((r) => r.side === "team")) continue
    const os = ordersOf(t.m.text)
    if (/quality-check$/.test(t.ch.name)) continue
    const vs = os.map((o) => orderVerdict("ship", o.store, o.number, f, t.supplier, now))
    const done = vs.length > 0 && vs.every((v) => v.done === "yes")
    // A later message of ours in the same chat about that order, or right after a question without one, is the answer
    const answered = t.ch.messages.some((m) => m.side === "team" && real(m) && m.at > t.m.at && (os.length ? ordersOf(m.text).some((x) => os.some((o) => o.number === x.number)) : Date.parse(m.at) - Date.parse(t.m.at) < 3 * DAY))
    if (answered && !done) continue
    if (os.length && os.every((o) => rows.some((x) => x.supplier === t.supplier && x.topic === "Orders" && x.what.includes(`#${o.number}`)))) continue
    rows.push({
      id: `them|${t.ch.id}|${t.m.ts}`, tab: done ? "done" : "us", topic: os.length ? "Orders" : /balance|payment/i.test(t.m.text) ? "Money" : "Questions", supplier: t.supplier, channel: t.ch.name, url: slackUrl(t.ch.id, t.m.ts),
      what: short(plain(t.m.text), 130), full: plain(t.m.text), by: t.m.who, at: t.m.at, times: 1, said: null,
      label: done ? "Done" : "They ask us", tone: done ? "green" : "amber", fact: vs.map((v, i) => `#${os[i].number}: ${v.fact}`).join(" · ") || "Nobody answered this message",
      kind: "They ask us", first: { at: t.m.at, person: false, tag: false },
    })
  }
  const ORDER: Topic[] = ["Orders", "Money", "Questions", "Quality checks", "Prices"]
  return rows.sort((a, b) => ORDER.indexOf(a.topic) - ORDER.indexOf(b.topic) || (a.tab === "done" ? b.at.localeCompare(a.at) : a.at.localeCompare(b.at)))
}

// ---- The money we want back ----
export type Bill = { store: string; number: string; billed: number; back: number }
export type MoneyLine = { id: string; supplier: Supplier; store: string | null; what: string; order: string | null; asked: number | null; askedAt: string; back: number; state: "back" | "refused" | "promised" | "us" | "none"; label: string; tone: Row["tone"]; said: string; url: string | null; group: string }
const PAYS = /\b(will|i'll|we'll|gonna|going to)\b[^.!?\n]{0,60}\b(refund|deduct|credit|compensate|pay (it |you )?back)|\bapply for the price difference refund\b/i
const paysBack = (text: string) => PAYS.test(low(text)) && !refused(text)
type Item = { key: string; text: string; amount: number | null; paid: boolean; order?: string; shopify_id?: string; back?: number } // back = already paid back when we asked for the rest
const cents = (n: number) => Math.round(n * 100) / 100
// One line per order we asked money back for. back = what their own bill shows; the credits check (case-sources.ts) counts a
// discount on a later invoice for the whole message, so that is spread over its lines, oldest first. No yes from them = no yes:
// "let me check" and "future orders" are not a promise to pay
export function moneyLines(cases: CaseIn[], channels: Channel[], bills: Map<string, Bill>, billed: (c: CaseIn | null, store: string, number: string) => { id: string | null; usd: number | null }): MoneyLine[] {
  const out: MoneyLine[] = []
  const post = (c: CaseIn) => channels.find((x) => x.id === c.channel)?.messages.find((m) => m.ts === c.ts)
  const thread = (c: CaseIn) => post(c)?.replies || []
  const push = (c: CaseIn, x: { id: string; what: string; store: string | null; order: string | null; asked: number | null; back: number }) => {
    const talk = thread(c), mine = talk.filter((r) => r.side === "supplier")
    const about = (t: string) => !!x.order && (t.includes(x.order) || (x.order.length === 6 && t.includes(x.order.slice(1))))
    // Their words on this order count for this order; words that name no order count for the whole message
    const lineOf = (r: Msg) => (about(r.text) ? r.text.split("\n").filter(about).join(" / ") : r.text)
    // "Only for these two orders" = the first two orders of what we had just named, not all of them and not the whole list
    const only = (r: Msg) => {
      const m = r.text.match(/\bonly for (?:this|these|those)\b(?:\s+(\d+|one|two|three|four|five))?/i)
      if (!m) return null
      const text = talk.filter((t) => t.at < r.at && t.side === "team" && ordersOf(t.text).length).pop()?.text || ""
      const at = (n: string) => { const i = text.indexOf(n); return i >= 0 ? i : text.indexOf(n.slice(1)) }
      const names = ordersOf(text).map((o) => o.number).sort((x, y) => at(x) - at(y))
      const many = m[1] ? Number(m[1]) || ["one", "two", "three", "four", "five"].indexOf(m[1].toLowerCase()) + 1 : names.length
      return new Set(names.slice(0, many))
    }
    const here = mine.filter((r) => about(r.text) || (x.order && only(r)?.has(x.order))), general = mine.filter((r) => !here.includes(r) && !only(r) && !/#\s?\d{4,6}/.test(r.text))
    const pick = (l: Msg[], f: (t: string) => boolean) => l.filter((r) => f(lineOf(r))).pop()
    // What they said about this order goes before what they said about the whole message
    const from1 = pick(here, refused) || pick(here, paysBack) ? here : general
    const no = pick(from1, refused), yes = pick(from1, paysBack)
    const named = here[here.length - 1], last = general[general.length - 1] || named
    const open = (r: Msg | undefined) => !!r && asksUs(lineOf(r)) && !talk.some((t) => t.side === "team" && t.at > r.at && !/^\s*<@U\w+>\s*(do we have)?\s*\??\s*$/i.test(t.text))
    const asks = [named, last].find(open), asksHere = open(named) && (!yes || named.at > yes.at)
    const full = c.status === "resolved" && c.kind === "credits"
    const got = cents(full && x.asked != null ? x.asked : Math.min(x.back, x.asked ?? x.back))
    const isBack = full || (got > 0 && (x.asked == null || x.asked - got <= 0.5))
    const [state, label, tone, from]: [MoneyLine["state"], string, Row["tone"], Msg | undefined] = isBack ? ["back", "Got it back", "green", last]
      : asksHere ? ["us", "They ask us first", "amber", named]
      : no && (!yes || no.at > yes.at) ? ["refused", "They said no", "red", no]
      : yes ? ["promised", "Said yes, not seen", "amber", yes]
      : asks ? ["us", "They ask us first", "amber", asks]
      : post(c)?.emoji ? ["none", "Working on it", "amber", last]
      : last ? ["none", "No yes yet", "red", last] : ["none", "No answer", "red", undefined]
    const proof = !isBack && mine.find((r) => r.files.length && !r.text.trim())
    out.push({ id: x.id, supplier: c.supplier, store: x.store, what: x.what, order: x.order, asked: x.asked, askedAt: c.opened_at, back: got, state, label: proof && state === "promised" ? "They sent a picture as proof" : label, tone, said: from ? plain(lineOf(from)) : "", url: c.channel && c.ts ? slackUrl(c.channel, c.ts) : null, group: c.kind === "credits" ? `Supplier credits, week ${c.key.split("-W")[1] || ""}` : "Cancelled orders" })
  }
  const inCredits = new Set<string>()
  for (const c of cases) if (c.kind === "credits") {
    const items = ((c.data?.items as Item[] | undefined) || []).filter((i) => i.paid)
    const orderOf = (i: Item) => { const o = i.order ? { store: i.order.split("|")[0], number: digits(i.order.split("|")[1]) } : ordersOf(i.text)[0]; return o?.store ? { store: o.store, number: o.number } : null }
    const facts = items.map((i) => { const o = orderOf(i), b = o ? billed(null, o.store, o.number) : null; const bill = bills.get(i.shopify_id || b?.id || ""); return { i, o, asked: i.amount ?? b?.usd ?? bill?.billed ?? null, own: /customer (is already )?refunded/i.test(i.text) ? Math.max(0, (bill?.back || 0) - (i.back || 0)) : 0 } })
    let pool = cents(Math.max(0, ((c.data?.credit_check as { seen?: number } | undefined)?.seen || 0) - facts.reduce((t, x) => t + Math.min(x.own, x.asked ?? 0), 0)))
    for (const x of facts) {
      const more = Math.min(pool, Math.max(0, (x.asked ?? 0) - x.own))
      pool = cents(pool - more)
      if (x.o && /COG refunded/.test(x.i.text)) inCredits.add(`${c.supplier}|${x.o.store}|${x.o.number}`)
      push(c, { id: `${c.id}|${x.i.key}`, what: plain(x.i.text), store: x.o?.store || null, order: x.o?.number || x.i.text.match(/^#(\d+)/)?.[1] || null, asked: x.asked, back: x.own + more })
    }
  }
  for (const c of cases) if (c.kind === "change" && c.data?.cog && c.store && c.order_number) {
    const n = digits(c.order_number)
    if (inCredits.has(`${c.supplier}|${c.store}|${n}`)) continue // the same COG stands on a credits message: counted once
    const b = billed(c, c.store, n), bill = bills.get(String(c.data.order_id || b.id || "")), cost = bill?.billed ?? b.usd
    if (cost == null && c.closed_at) continue // never billed: nothing to get back
    push(c, { id: `case${c.id}`, what: `#${n} (${brand(c.store)}): cancelled, customer refunded`, store: c.store, order: n, asked: cost, back: bill?.back || 0 })
  }
  // Paid back on their own bill without a money message: asked in the order's thread, or done by themselves
  const has = new Set(out.filter((l) => l.back > 0).map((l) => `${l.store}|${l.order}`))
  bills.forEach((b, id) => { if (b.back > 0.005 && !has.has(`${b.store}|${b.number}`)) out.push({ id: `bill${id}`, supplier: "shipgoods", store: b.store, what: `#${b.number} (${brand(b.store)}): paid back on their bill${b.billed - b.back > 0.5 ? `, ${money(b.back)} of ${money(b.billed)}` : ""}`, order: b.number, asked: null, askedAt: "", back: cents(b.back), state: "back", label: "Got it back", tone: "green", said: "", url: null, group: "Paid back on the order's bill" }) })
  const RANK = { back: 4, promised: 1, us: 0, refused: 2, none: 3 }
  return out.sort((a, b) => RANK[a.state] - RANK[b.state] || (b.asked ?? 0) - (a.asked ?? 0))
}
export const moneyTotals = (lines: MoneyLine[]) => {
  const of = (s: Supplier) => { const l = lines.filter((x) => x.supplier === s); return { asked: cents(l.reduce((t, x) => t + (x.asked ?? x.back), 0)), back: cents(l.reduce((t, x) => t + x.back, 0)), left: cents(l.filter((x) => x.state !== "back").reduce((t, x) => t + Math.max(0, (x.asked ?? 0) - x.back), 0)) } }
  return { usadrop: of("usadrop"), shipgoods: of("shipgoods") }
}
