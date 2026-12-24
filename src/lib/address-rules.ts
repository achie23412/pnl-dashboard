// Address problems (owner, 24 Dec 2026: "these should tag angel and make angel contact customer and let supplier know
// before we ship it"): the texts and the decisions. No imports by value, so plain node can test them
// (tests/address-hold.test.mjs). What was wrong: Angel was never tagged, #51204 was checked 5.5 hours after the order and
// shipped 13 minutes after the message, and "shipped" closed the message as done while nobody had asked the customer.
//   on hold      from the first message until our team says in the thread: a new address, or "address is right"
//   released     then the supplier may ship (data.released_at)
//   shipped too early  it left while it was on hold: stays open for Angel (data.shipped_unchecked)
import type { Case, Patch } from "./slack-cases"

export const ANGEL = "U0CQCVDPWTW" // customer service in Slack
const AT_ANGEL = `<@${ANGEL}>`
const NAME = { usadrop: "USAdrop", shipgoods: "ShipGoods" } as const
type C = Pick<Case, "supplier" | "status" | "fields" | "data">
const field = (c: Pick<Case, "fields">, k: string) => { const v = c.fields.find((f) => f.k === k)?.v || ""; return v === "-" ? "" : v }
const contacted = (c: Pick<Case, "fields">) => field(c, "Customer contacted") === "Yes"
const day5 = (c: Pick<Case, "data">) => String(c.data.note || "").startsWith("day 5")
// Messages from before this rule keep their text and get no tags or lines for Angel
export const withAngel = (c: Pick<Case, "data">) => c.data.angel === true

const REPLY = 'reply here with the new address, or with "address is right"'
// Who does what, under the fields of the message. Worked out from the case as it is now, so it can't say "don't ship yet"
// above "ship now". In Slack the names become tags (slackText in slack-cases.ts).
export function addressLines(c: C): [who: string, text: string][] {
  if (!withAngel(c)) return []
  const S = NAME[c.supplier]
  if (c.data.shipped_unchecked) {
    if (field(c, "Correct address")) return [[S, "please ask the delivery company to change it to the correct address above."]]
    return [["Angel", contacted(c) ? `when the customer answers, ${REPLY}.` : `please email the customer today and ask if this address is right. Then ${REPLY}.`]]
  }
  if (c.data.released_at) return [[S, field(c, "Correct address") ? "ship this order now, to the correct address above." : "the address is right. Ship this order now."]]
  const hold: [string, string] = [S, "don't ship this order yet. Keep it on hold until we say here that you can ship."]
  if (day5(c)) return [hold] // the status says it: no answer, refund and cancel
  return [hold, ["Angel", c.data.replied_at ? `the customer answered by email. Please ${REPLY}.`
    : contacted(c) ? `when the customer answers, ${REPLY}.`
    : `please email the customer today and ask for the right address. Then ${REPLY}.`]]
}

// Lines in the thread. Each one is posted once; the supplier's people are added by themselves (slack-tags.ts)
export const REMIND_LINE = `${AT_ANGEL} this order is still on hold and the customer isn't emailed yet. Please email them today.`
export const ANSWERED_LINE = `${AT_ANGEL} the customer answered by email. Please ${REPLY}.`
export const shippedLine = (c: Pick<Case, "fields">, tracking: string) =>
  `${AT_ANGEL} this order shipped while it was on hold, before the address was checked (${tracking}). ${contacted(c) ? "When the customer answers" : "Please email the customer today and ask if the address is right. Then"}${contacted(c) ? "," : ""} ${REPLY}.`
const oldAddressLine = (address: string) => `this order already shipped to the old address. The right address is:\n${address}\nCan the delivery company still change it?`

// Our team gave the new address, or said the address is right (address = null): the supplier may ship
export function addressGo(c: C, address: string | null, at = new Date().toISOString()): Patch {
  const S = NAME[c.supplier]
  if (c.data.released_at && (!address || address === field(c, "Correct address"))) return {} // said before
  const old = (v: string): Record<string, string> => (withAngel(c) ? {} : { "Action required": v }) // an older message says "don't ship yet" there
  if (c.data.shipped_unchecked) return address
    ? { set: { "Correct address": address }, status: "waiting_supplier", note: null, line: oldAddressLine(address), data: { released_at: at } }
    : { status: "resolved", note: "shipped, the address is right", data: { released_at: at } }
  return address
    ? { set: { "Correct address": address, ...old(`${S}, ship it to the correct address`) }, status: "waiting_supplier", note: null, line: `new address, ship now:\n${address}`, data: { released_at: at } }
    : { set: old(`${S}, ship it: the address is right`), status: "waiting_supplier", note: null, line: "the address is right, you can ship this order now.", data: { released_at: at } }
}

// The customer is emailed: from now on we wait for the customer, not for customer service
export const addressEmailed = (c: C): Patch => ({
  set: { "Customer contacted": "Yes" },
  ...(withAngel(c) && c.status === "waiting_cs" && !c.data.shipped_unchecked && !day5(c) ? { status: "waiting_customer" as const } : {}),
})

// One reminder, a day after the message, when the customer still isn't emailed (the SOP says: email the same day)
export const REMIND_AFTER_H = 24
export const remindAngel = (c: C & Pick<Case, "opened_at">, now = Date.now()) =>
  withAngel(c) && !contacted(c) && !c.data.angel_reminded && !c.data.released_at && !c.data.shipped_unchecked && now - Date.parse(c.opened_at) >= REMIND_AFTER_H * 3_600_000

// "No answer from the customer in 5 days" counts from the email: a customer nobody asked can't have answered
export const askedSince = (c: Pick<Case, "data" | "opened_at">) => (withAngel(c) && typeof c.data.emailed_at === "string" ? c.data.emailed_at : c.opened_at)

// Shopify has a tracking number. done = it shipped after we said so; early = it left while it was on hold; old = it left
// before the new address was there. ShipGoods can't ship an order its own system marks as an address error, so there a
// shipped order means the address was fixed.
export function addressShipped(c: C, shippedAt: string | null): "done" | "early" | "old" {
  const go = typeof c.data.released_at === "string" ? c.data.released_at : null
  if (go) return field(c, "Correct address") && shippedAt && Date.parse(shippedAt) < Date.parse(go) ? "old" : "done"
  if (field(c, "Correct address") || c.supplier === "shipgoods") return "done"
  return "early"
}
export const oldAddressPatch = (c: C, tracking: string, at = new Date().toISOString()): Patch =>
  ({ status: "waiting_supplier", note: null, set: { Tracking: tracking }, line: oldAddressLine(field(c, "Correct address")), data: { shipped_unchecked: at } })
export const earlyPatch = (c: C, tracking: string, at = new Date().toISOString()): Patch =>
  ({ status: "waiting_cs", note: "shipped before the address was checked", set: { Tracking: tracking }, ...(withAngel(c) ? { line: shippedLine(c, tracking) } : {}), data: { shipped_unchecked: at } })

// ---- NOT SHIPPED (owner, 24 Dec 2026: "all these message tag angel in them that she needs to email the customer do this
// directly when sending the message"): the message itself tags Angel, once, no reminder. Only what is a fact: no reason and
// no date. Gone once the customer is emailed, the tracking is there, or it waits for something else (stock, address). On day 7
// ("refund the customer") it stays: an order that waited long for its quote is first posted then.
const EMAIL_LATE = 'please email the customer today that the order hasn\'t shipped yet. Reply "emailed" here when it\'s done.'
export const EMAIL_LATE_LINE = `${AT_ANGEL} ${EMAIL_LATE}`
export const lateLine = (c: C): string | null =>
  withAngel(c) && !contacted(c) && !field(c, "Tracking") && (c.status === "waiting_supplier" || c.status === "checking" || String(c.data.note || "").startsWith("day 7")) ? EMAIL_LATE : null
// Angel's answer to it. "Done" only counts from Angel, as the whole message
const DONE_WORDS = /^(?:(?:ok(?:ay)?|yes|all)[\s,]+)*(?:done|sent|(?:e-?mail|message)\s+(?:is\s+)?sent)(?:\s+(?:it|now|today|already))*$/i
export const saysDone = (text: string): boolean => !text.includes("?") && DONE_WORDS.test(text.replace(/<[@!#][^>]*>|:[a-z0-9_+-]+:/gi, " ").replace(/[^A-Za-z\s,-]/g, " ").replace(/\s+/g, " ").trim())
// "Emailed, and they want to cancel": there is more in it than "emailed", so a person reads it too
export const saysMore = (text: string): boolean => /\b(?:cancel|refund|want|repl[yi]|answer|sa(?:id|ys)|ask|address|instead|change)/i.test(text)
// Somebody of our team already asked Angel in that thread
export const angelAsked = (c: Pick<Case, "history">): boolean => (c.history || []).some((h) => h.by === "team" && h.text.includes(AT_ANGEL))

// Orders on hold for their address ("<store>|<order number>"): no NOT SHIPPED message and no "Please ship today" for them
// (5 Lumé orders got both, 13–24 Dec 2026), until 3 days after we said they can ship: the normal time to ship.
export const orderKey = (store: string | null, order: string | null) => `${store}|${String(order || "").replace(/\D/g, "")}`
const SHIP_TIME = 72 * 3_600_000
export function ordersOnHold(cases: Pick<Case, "kind" | "store" | "order_number" | "closed_at" | "fields" | "data">[], now = Date.now()): Set<string> {
  const out = new Set<string>()
  for (const c of cases) {
    if (c.kind !== "address" || c.closed_at || c.data.shipped_unchecked) continue
    const go = typeof c.data.released_at === "string" ? Date.parse(c.data.released_at) : null
    if (go ? now - go < SHIP_TIME : !field(c, "Correct address")) out.add(orderKey(c.store, c.order_number))
  }
  return out
}
