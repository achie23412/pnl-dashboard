// Which supplier answers are applied by themselves (no imports by value: tests load it with plain node). Owner, 24 Dec
// 2026, about "sorry,it shipped" (#51083) and "Yes ，updated" (#121016): "make this read automatic". Both were read right
// at once, but waited for a Right / Wrong click on Supplier chats: 44 readings in 10 days, not one was ever clicked.
import type { Case, HistoryItem, Patch } from "./slack-cases"

export type Said = "answer" | "promise" | "thanks" | "question" | "unclear"
// apply = the case changes by itself; read = nothing to change, the case keeps waiting for them; ask = a person reads it
export type Decision = "apply" | "read" | "ask"

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "")
// A tracking number, price or date has to be in the message itself: Claude never adds one
export function factsInMessage(words: Record<string, string>, msg: string): boolean {
  const all = plain(msg), numbers = (msg.replace(/,/g, ".").match(/\d+(?:\.\d+)?/g) || []).map(Number)
  if (words.tracking && (plain(words.tracking).length < 6 || !all.includes(plain(words.tracking)))) return false
  if (words.ship_date && !all.includes(plain(words.ship_date))) return false
  for (const k of ["fee", "new_price", "price"]) if (words[k]) {
    const n = Number((words[k].replace(/,/g, ".").match(/\d+(?:\.\d+)?/) || ["NaN"])[0])
    if (!numbers.includes(n)) return false
  }
  return true
}

const TEAM = /^(?:team|keano|angel|owner)\b/i
// Our team wrote after this answer: a person is on it
export const teamSince = (history: Pick<HistoryItem, "at" | "by">[], last: Pick<HistoryItem, "at">): boolean =>
  history.some((h) => TEAM.test(h.by) && Date.parse(h.at) > Date.parse(last.at))

// "1306 is cancelled, 1305 I check" under order 1305: another order's number in the message = a person reads it. The old
// supplier calls Susan & Allen's 51021 also 1021
export function otherOrder(msg: string, order: string | null | undefined): boolean {
  const own = String(order || "").replace(/\D/g, "")
  if (!own) return false
  return (msg.replace(/[$€£]\s*\d[\d.,]*/g, " ").match(/(?:^|[^\w.,-])#?\d{4,6}(?![\w-]|[.,]\d)/g) || []).map((m) => m.replace(/\D/g, ""))
    .some((n) => n !== own && !(own.length === 5 && n.length === 4 && own.endsWith(n)) && !/^20[23]\d$/.test(n))
}

export function decide(x: { said: Said; words: Record<string, string>; patch: Patch | null; msg: string; c: Pick<Case, "status" | "history" | "closed_at" | "order_number">; last: Pick<HistoryItem, "at">; known?: boolean }): Decision {
  const { said, words, patch, c } = x
  if (c.closed_at || otherOrder(x.msg, c.order_number)) return "ask"
  // Nothing new: the address case already has it (known), or the case is already where this answer would put it
  if (x.known || (patch && c.status !== "waiting_supplier" && patch.status === c.status)) return "read"
  const changes = !!patch && !patch.line && (!!patch.status || Object.keys(patch.set || {}).length > 0)
  // "Got it", "we will provide it in the next two days": they still have to do it, so the case goes on waiting for them
  if (said === "thanks" || said === "promise") return words.problem || words.need_photo || words.address_wrong ? "ask" : "read"
  if (!changes || !factsInMessage(words, x.msg)) return "ask"
  if (c.status !== "waiting_supplier" || teamSince(c.history || [], x.last)) return "ask"
  // They ask us something: only when it says what they need from us (a photo, the right address)
  if (said === "question") return words.need_photo || words.address_wrong ? "apply" : "ask"
  return said === "answer" ? "apply" : "ask"
}
