// Fully refunded orders the supplier still has to cancel (owner, 23 Dec 2026: "these then should be canceled also for
// supplier right?" and "also even if its shipped it should be sent in slack to cancel it"). Disputifier refunds an order by
// itself and nobody told the supplier. Same day, on the first text ("please stop the parcel"): "NO, it needs to be cancelled
// and we need COG refunded, it's a dispute risky order, customer is already refunded". Pure rules and the exact Slack words; refund-cancel.ts reads Shopify and opens the
// case. No imports by value (tests/refund-cancel.test.mjs).
import type { Case, Field, Patch } from "./slack-cases"

type Money = { shopMoney: { amount: string; currencyCode?: string } } | null | undefined
export type RefundedOrder = {
  legacyResourceId: string; name: string; test: boolean; displayFulfillmentStatus: string | null
  totalPriceSet: Money; totalRefundedSet: Money
  transactions: { kind: string; status: string; createdAt: string; amountSet: Money }[]
  refunds?: { createdAt: string; note: string | null }[]
  lineItems: { nodes: { title: string; variantTitle: string | null; quantity: number; currentQuantity: number }[] }
  fulfillments: { status: string; displayStatus: string | null; deliveredAt: string | null; trackingInfo: { number: string | null }[] }[]
}
export type RefundState = {
  order: string; order_id: string // "#1195" and Shopify's own id
  items: string
  amount: number; currency: string
  pending: boolean // the money is still on its way to the customer
  refunded_at: string | null
  to_ship: boolean // (part of) the order hasn't left yet
  on_the_way: boolean // a parcel left and isn't delivered
  tracking: string[] // the numbers of those parcels
  dispute: boolean // the refund came from a dispute alert (its note in Shopify, or the app that made it); never assumed
}
// "Ethoca Alert", "RDR", "Disputifier: Smart Chargebacks"
export const isDispute = (s: string | null | undefined) => /ethoca|verifi\b|\brdr\b|\bcdrn\b|disput|charge\s?back/i.test(s || "")

const amount = (m: Money) => Number(m?.shopMoney.amount) || 0
const NOT_A_PRODUCT = /insurance|protection|shipping|\btip\b/i
const GONE = /^(CANCELLED|ERROR|FAILURE)$/ // a shipment that was undone

// null = not refunded in full (nothing to cancel); "delivered" = refunded, but it's too late to stop anything. A refund that is still pending counts (the
// customer gets the money), a failed one doesn't. delivered = what the carrier says about a number (17TRACK).
export function refundState(o: RefundedOrder, delivered: (n: string) => boolean = () => false): RefundState | "delivered" | null {
  const products = o.lineItems.nodes.filter((l) => !NOT_A_PRODUCT.test(l.title))
  if (o.test || !products.length) return null
  const back = o.transactions.filter((t) => t.kind === "REFUND" && /^(SUCCESS|PENDING)$/.test(t.status))
  const pending = back.filter((t) => t.status === "PENDING").reduce((a, t) => a + amount(t.amountSet), 0)
  const done = amount(o.totalRefundedSet), total = amount(o.totalPriceSet)
  const got = Math.round((done + pending) * 100) / 100
  // In full: all the money, or every product on it (only shipping or an extra was kept)
  if (!(got > 0) || !((total > 0 && got >= total - 0.01) || products.every((l) => l.currentQuantity === 0))) return null
  const live = o.fulfillments.filter((f) => !GONE.test(f.status))
  const nums = (f: RefundedOrder["fulfillments"][number]) => f.trackingInfo.map((t) => String(t.number || "").trim()).filter(Boolean)
  const moving = live.filter((f) => !f.deliveredAt && f.displayStatus !== "DELIVERED" && !(nums(f).length > 0 && nums(f).every(delivered)))
  const to_ship = !live.length || o.displayFulfillmentStatus === "PARTIALLY_FULFILLED"
  if (!to_ship && !moving.length) return "delivered"
  return {
    order: o.name, order_id: String(o.legacyResourceId),
    items: products.map((l) => `${l.title}${l.variantTitle && l.variantTitle !== "Default Title" ? ` (${l.variantTitle})` : ""} ×${l.quantity}`).join("; "),
    amount: got, currency: o.totalPriceSet?.shopMoney.currencyCode || "", pending: pending > 0,
    refunded_at: back.map((t) => t.createdAt).sort().pop() || null,
    to_ship, on_the_way: moving.length > 0, tracking: Array.from(new Set(moving.flatMap(nums))),
    dispute: (o.refunds || []).some((r) => isDispute(r.note)),
  }
}

// ---- By itself (owner, 23 Dec 2026: "it should be done automatically direct when you see it's refunded or refunded via
// Disputifier") ----
// Only refunds of the last days: an older one stays on the To-do with its button
export const AUTO_DAYS = 3
export type RefundIn = { store: string; order_id: string; amount: number; date: string }
// The orders whose refunds weren't looked at yet. seen = "store|order" → what its refunds were then, so an order is read in
// Shopify once, and again only when another refund was added (a part first, the rest later)
export function refundsToCheck(rows: RefundIn[], seen: Record<string, string>): { store: string; order_id: string; key: string; sig: string }[] {
  const by = new Map<string, RefundIn[]>()
  for (const r of rows) if (r.store && r.order_id) by.set(`${r.store}|${r.order_id}`, [...(by.get(`${r.store}|${r.order_id}`) || []), r])
  return Array.from(by).map(([key, rs]) => ({ store: rs[0].store, order_id: String(rs[0].order_id), key, sig: `${rs.length}:${rs.reduce((a, r) => a + Number(r.amount || 0), 0).toFixed(2)}` }))
    .filter((x) => seen[x.key] !== x.sig)
}
// On the To-do only when it didn't go by itself: an older refund, or one that is still not sent after half an hour
const LATE_MS = 30 * 60_000
export const refundIsOld = (at: string | null, now = Date.now()) => !!at && now - Date.parse(at) > AUTO_DAYS * 86400_000
export const needsYou = (at: string | null, now = Date.now()) => !at || now - Date.parse(at) > LATE_MS

// Was the supplier already asked to cancel this order? Our own message, or a teammate's in Slack. A case that only lives on
// the dashboard (the refund log) told nobody.
export const askedToCancel = (c: Pick<Case, "kind" | "fields" | "ts" | "data"> & { closed_at?: string | null }): boolean =>
  c.kind === "change" && c.fields.some((f) => f.k === "Request" && /^Cancel\b/.test(f.v))
  && !!(c.ts || c.data?.thread || c.data?.overflow_of || (!c.data?.dashboard_only && !c.closed_at))

// ---- The Slack message (fields of the "CHANGE" case) ----
export function cancelFields(s: RefundState, supplier: string): Field[] {
  const what = !s.on_the_way ? "this order needs to be cancelled: don't ship it. If we already paid it, we need the COG refunded. Confirm here that it's cancelled"
    : `this order needs to be cancelled and we need the COG refunded. ${s.to_ship
      ? "Don't ship the rest, and stop the parcel that is already on its way or get it back"
      : "It's already on its way, so stop the parcel or get it back"}. Confirm both here: order cancelled and COG refunded`
  return [
    { k: "Request", v: "Cancel this order and refund the COG" }, { k: "Current order", v: s.items || "-" },
    { k: "Reason", v: s.dispute ? "dispute risk order, the customer is already refunded" : "the customer is already refunded" },
    ...(s.on_the_way && s.tracking.length ? [{ k: "Tracking", v: s.tracking.join(", ") }] : []),
    { k: "Supplier confirmed", v: "-" }, { k: "Action required", v: `${supplier}, ${what}` },
  ]
}
// The one reminder: "the order may ship soon" is wrong for a parcel that left
export const PARCEL_REMINDER = "Please answer: this order needs to be cancelled and we need the COG refunded."

// ---- The answer. The customer already has the money, so nobody is asked to refund again ----
// data.cog = we asked the COG back (refund-cancel.ts). Agreed = the order goes on the weekly credits message once it's on an
// invoice (case-sources.ts), and that is checked against the next invoice. Not agreed = Keano decides, it never just closes.
const CANT = /\b(can'?t|can\s?not|couldn'?t|could not|unable to|not able to|impossible to|too late to)\s+(be\s+|still\s+)?(stop|intercept|cancel|recall|return|(get|call)\s+(it|them|this|the\s+(parcel|package|order))?\s*back)|\bnot possible\b|\btoo late\b/i
const NO_COG = /\b(can'?t|can\s?not|couldn'?t|could not|unable to|not able to|won'?t|will not)\s+(\w+\s+){0,3}(refund|credit)|\bno\s+(cogs?\s+|cost\s+)?(refund|credit)\b/i
const NEVER_CHARGED = /\b(?:did\s*n[o']t|didn'?t|never|not|was\s?n'?t)\s+(?:been\s+|be\s+)?(?:charged?|billed?)\b/i
const confirmed = (c: Pick<Case, "fields">) => c.fields.find((f) => f.k === "Supplier confirmed")?.v || ""
// A tick in Slack counts as "done" too, unless they said no
export const cogAgreed = (c: Pick<Case, "kind" | "data" | "fields">) => c.kind === "change" && !!c.data.cog && !/^no\b/i.test(confirmed(c))
export function refundedReply(c: Pick<Case, "kind" | "data" | "fields">, r: Record<string, string>, fromSupplier: boolean, by: string): Patch | null | undefined {
  // Not one of these, or our own words ("can't they stop it?"): the normal rules
  // The reason on an older cancel says it too ("refunded, not shipped in time", #121169)
  const refunded = !!c.data.refunded || /^refunded\b|\balready (?:been )?refunded\b/i.test(c.fields.find((f) => f.k === "Reason")?.v || "")
  if (c.kind !== "change" || !refunded || !fromSupplier) return undefined
  const raw = String(r.raw || "").replace(/[\u2018\u2019]/g, "'"), cog = !!c.data.cog
  if (cog && NO_COG.test(raw)) return { set: { "Supplier confirmed": "No COG refund" }, status: "waiting_keano", note: "COG not refunded", by }
  if (CANT.test(raw)) return { set: { "Supplier confirmed": "No: can't be stopped" }, ...(cog ? { status: "waiting_keano", note: "can't be stopped, COG refund still open" } : { status: "resolved", note: "can't be stopped, the customer is already refunded" }), by }
  const said = r.supplier_confirmed || ""
  // They say it was never charged, or refunded already. What they billed is still checked (case-sources.ts credits)
  const paid = NEVER_CHARGED.test(raw) ? "never charged, says the supplier" : /\brefund(?:ed)?\b/i.test(raw) && !/\b(?:will|going to|later|next)\b/i.test(raw) ? "COG refunded, says the supplier" : ""
  if (/^yes/i.test(said)) return { set: { "Supplier confirmed": "Yes" }, status: "resolved", note: !cog ? "cancelled, the customer is already refunded" : paid ? `cancelled, ${paid}` : c.data.on_the_way ? "cancelled, COG to be taken off the next invoice" : "cancelled, COG to be taken off the next invoice if it was billed", ...(cog ? { data: { credit: true } } : {}), by }
  if (/^no/i.test(said)) {
    // We said ourselves that it left: "already shipped" is no answer, a person reads it
    if (c.data.on_the_way) return null
    return { set: { "Supplier confirmed": `No: ${said.replace(/^no[,:\s-]*/i, "")}` }, ...(cog ? { status: "waiting_keano", note: "already shipped, COG refund still open" } : { status: "waiting_cs", note: "already shipped, the customer is refunded: ask if the parcel can be stopped" }), by }
  }
  return undefined
}
