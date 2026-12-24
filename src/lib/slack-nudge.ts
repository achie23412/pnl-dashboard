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
