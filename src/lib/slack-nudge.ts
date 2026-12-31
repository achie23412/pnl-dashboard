// When the bot may nudge a supplier (no imports, so tests load it with plain node). Owner, 24 Dec 2026, about "Please
// answer: the order may ship soon." in the middle of Keano's own chat with Celine: "why did this message get sent in
// here … see yourself more as an assistant and don't spam your messages, keep it clean and lean".
// 12 days read back: 233 messages + 112 reminders. 4 of the 6 reminders in our own people's threads were wrong or not
// needed, 46 were the same best-seller line (up to 12 in one minute), 10 price reminders got 0 answers, and 8 went out
// at 02:31 in China.
const HOUR = 3_600_000
const CHINA = 8 * HOUR
const DAY_FROM = 9, DAY_TO = 20 // the suppliers' day, China time

export const inChinaDay = (at: number): boolean => { const h = new Date(at + CHINA).getUTCHours(); return h >= DAY_FROM && h < DAY_TO }

// Hours between two moments, only the ones in the suppliers' day: "2 hours without an answer" never runs while they sleep
export function chinaDayHours(from: number, to: number): number {
  let h = 0
  const step = HOUR / 4
  for (let t = from; t < to;) {
    const end = Math.min(to, (Math.floor(t / step) + 1) * step) // quarters of the clock, so 09:00 and 20:00 are exact
    if (inChinaDay(t)) h += (end - t) / HOUR
    t = end
  }
  return h
}

// They wrote after we asked: no nudge, a person reads the answer. Times as ISO text; no answer = null
export const answeredSince = (asked: string, said: string | null | undefined): boolean => !!said && Date.parse(said) > Date.parse(asked)

// A teammate's own request in Slack: only a cancel, a new address or a size/colour change of an order that hasn't left
// yet is worth one line in their thread. A parcel that was received, returned or needs a reship isn't "may ship soon".
const LEFT = /\b(?:customer|client|she|he|they)\s+(?:has\s+|have\s+|already\s+)*received\b|\b(?:delivered|rts|returned|return\s+to\s+sender|re-?ship(?:ped|ment)?|re-?send)\b/i
export const mayStillShip = (asked: string): boolean => !LEFT.test(asked)

// The one line, as a person would ask it, with the order in it (it can land in the middle of a chat)
export const askAgain = (request: string, order: string | null): string => {
  const n = String(order || "").replace(/\D/g, "")
  const which = n ? `order ${n}` : "this order"
  return /^cancel/i.test(request) ? `Can you still cancel ${which}?` : /^address/i.test(request) ? `Can you still change the address of ${which}?` : `Can you still change ${which}?`
}

// Product topics (not one order): one nudge per supplier per topic per day, the next one a day later
export const ONE_A_DAY = 20 * HOUR

// ---- When a new message goes out (owner, 31 Dec 2026: "ask before 12:00 and tag a name", "go fix also") ----
// 30 days read back: ShipGoods answered in 26 hours what was posted between 08:00 and 12:00 our time and in 61 hours what
// was posted at 16:00 or later, when their day is over. So a new message waits for their working day (09:00-19:00 in China
// = 02:00-12:00 here in winter, 03:00-13:00 in summer) and is on top when they start. A cancel, a change and an address
// problem never wait: the parcel can leave. Questions about products (prices, quality, sizes, credits) also skip their weekend.
const AT_ONCE = ["change", "address", "overflow", "announcement"]
export const chinaDay = (at: number): number => new Date(at + CHINA).getUTCDay() || 7 // 1 = Monday, 7 = Sunday
export const chinaWorkday = (at: number): boolean => chinaDay(at) <= 5
export function mayPost(kind: string, isOrder: boolean, at: number): boolean {
  if (AT_ONCE.includes(kind)) return true
  const h = new Date(at + CHINA).getUTCHours()
  return h >= DAY_FROM && h < 19 && (isOrder || chinaWorkday(at))
}

// ---- A promise that isn't done (owner, 31 Dec 2026: "Chase promises", "go fix also") ----
// "I will resend it", "let me check": 3 working days later still open = one line in the thread with their own words, once
// per case. Not when one of us wrote something new after it: then a person is on it. "Ok thank you", "update me when done"
// or only a photo is nothing new: the promise still stands (found on the real threads of December).
export const PROMISE_HOURS = 72
const SMALL = /^(?:ok(?:ay)?|k|thanks?|thank\s?you|thx|great|perfect|good|nice|noted|got it|alright|sure|please|pls|hi|hello|friend|dear|team|(?:update|tell) (?:me|us)|let (?:me|us) know|any (?:news|updates?)|(?:when|once|if) (?:it'?s |it is |you'?re |you are )?done|\W)*$/i
type Line = { at: string; by: string; text: string }
const own = (t: string) => t.replace(/^[^:]{1,40}:\s*/, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
export function openPromise(history: Line[], supplier: string, promised: (t: string) => boolean, asksUs: (t: string) => string | null): { at: string; said: string; quiet: string } | null {
  // The bot's own notes and an emoji say nothing new; anybody of ours who wrote or clicked after it is on it
  const all = history.filter((h) => h.by !== "bot" && h.by !== "Slack tick" && !/ on it: working on it$/.test(h.text))
  const talk = all.filter((h) => !SMALL.test(own(h.text)))
  const last = talk[talk.length - 1]
  if (!last || last.by !== supplier || !promised(own(last.text)) || asksUs(own(last.text))) return null // a question to us: we answer first
  return { at: last.at, said: own(last.text), quiet: all[all.length - 1].at } // quiet = nobody wrote since
}
// They promised money, not a parcel. #1095 was asked for "the tracking number" of a refund (31 Dec 2026)
export const moneyBack = (said: string): boolean => /\b(?:refund|credit|deduct)/i.test(said) && !/\b(?:re-?send|re-?ship|ship|send)/i.test(said)
const DAYS = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
export function chaseLine(p: { at: string; said: string }, kind: string): string {
  const said = p.said.length > 90 ? `${p.said.slice(0, 88).replace(/\s+\S*$/, "")}…` : p.said
  const proof = kind === "credits" || (kind !== "qc" && moneyBack(p.said)) ? "Please tell us on which invoice it is." : kind === "qc" ? "Please send the photos and the answers here." : "Please send the tracking number, or the day it will be done."
  // "Let me check" promised an answer, the rest something to be done
  return `On ${DAYS(p.at)} you wrote: "${said}" ${/\bcheck\b/i.test(p.said) && !/\b(resend|refund|ship|credit)/i.test(p.said) ? "What is the answer?" : `Is it done? ${proof}`}`
}
