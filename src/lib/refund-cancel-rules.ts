// Fully refunded orders the supplier still has to cancel (owner, 23 Dec 2026: "these then should be canceled also for
// supplier right?" and "also even if its shipped it should be sent in slack to cancel it"). Disputifier refunds an order by
// itself and nobody told the supplier. Same day, on the first text ("please stop the parcel"): "NO, it needs to be cancelled
// and we need COG refunded, it's a dispute risky order, customer is already refunded". Pure rules and the exact Slack words; refund-cancel.ts reads Shopify and opens the
// case. No imports by value (tests/refund-cancel.test.mjs).
import type { Case, Field, Patch } from "./slack-cases"

type Money = { shopMoney: { amount: string; currencyCode?: string } } | null | undefined
export type RefundedOrder = {
  legacyResourceId: string; name: string; test: boolean; createdAt?: string; displayFulfillmentStatus: string | null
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
  ordered_at?: string // when the order was placed: the supplier billed it after that
  dispute: boolean // the refund came from a dispute alert (its note in Shopify, or the app that made it); never assumed
}
// "Ethoca Alert", "RDR", "Disputifier: Smart Chargebacks"
export const isDispute = (s: string | null | undefined) => /ethoca|verifi\b|\brdr\b|\bcdrn\b|disput|charge\s?back/i.test(s || "")

const amount = (m: Money) => Number(m?.shopMoney.amount) || 0
const NOT_A_PRODUCT = /insurance|protection|shipping|\btip\b/i
const GONE = /^(CANCELLED|ERROR|FAILURE)$/ // a shipment that was undone

// What the customer got back so far, a refund that is still pending included
function moneyBack(o: RefundedOrder) {
  const products = o.lineItems.nodes.filter((l) => !NOT_A_PRODUCT.test(l.title))
  if (o.test || !products.length) return null
  const back = o.transactions.filter((t) => t.kind === "REFUND" && /^(SUCCESS|PENDING)$/.test(t.status))
  const pending = back.filter((t) => t.status === "PENDING").reduce((a, t) => a + amount(t.amountSet), 0)
  const total = amount(o.totalPriceSet)
  const got = Math.round((amount(o.totalRefundedSet) + pending) * 100) / 100
  if (!(got > 0)) return null
  // In full: all the money, or every product on it (only shipping or an extra was kept)
  return { products, back, pending, got, full: (total > 0 && got >= total - 0.01) || products.every((l) => l.currentQuantity === 0) }
}

// null = not refunded in full (nothing to cancel); "delivered" = refunded, but it's too late to stop anything. A refund that is still pending counts (the
// customer gets the money), a failed one doesn't. delivered = what the carrier says about a number (17TRACK).
export function refundState(o: RefundedOrder, delivered: (n: string) => boolean = () => false): RefundState | "delivered" | null {
  const m = moneyBack(o)
  if (!m?.full) return null
  const { products, back, pending, got } = m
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
    dispute: (o.refunds || []).some((r) => isDispute(r.note)), ...(o.createdAt ? { ordered_at: o.createdAt } : {}),
  }
}

// ---- The COG of every refund (owner, 24 Dec 2026: "all refunds sent a message in slack about it that we need COG refunded
// also") ----
// A refund in full = the whole COG. Products taken off the order in Shopify = the COG of those products. Only money (a
// discount afterwards, 30% back) = the customer keeps the goods, so there is no COG to ask back: null.
export type RefundPart = { full: boolean; lines: { title: string; variant: string | null; qty: number }[] }
export function refundPart(o: RefundedOrder): RefundPart | null {
  const m = moneyBack(o)
  if (!m) return null
  const lines = m.products.map((l) => ({ title: l.title, variant: l.variantTitle, qty: m.full ? l.quantity : l.quantity - l.currentQuantity })).filter((l) => l.qty > 0)
  return m.full || lines.length ? { full: m.full, lines } : null
}
// What the supplier billed for one order and gave back, from their own bills or invoice
export type CogBill = { billed: number; back: number; lines: { title: string; variant?: string | null; qty: number; cost: number }[] }
type BillRow = { amount: number; items?: { title?: string; variant_title?: string; quantity?: number; unit_cost?: number; product_cost?: number }[] | null }
const num = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : 0)
const cents = (n: number) => Math.round(n * 100) / 100
// ShipGoods: charges are negative rows, money back positive ones
export function billOf(rows: BillRow[] | undefined): CogBill | null {
  if (!rows?.length) return null
  const charges = rows.filter((r) => num(r.amount) < 0)
  return {
    billed: cents(charges.reduce((s, r) => s - num(r.amount), 0)), back: cents(rows.reduce((s, r) => s + Math.max(0, num(r.amount)), 0)),
    lines: charges.flatMap((r) => (r.items || []).map((i) => ({ title: i.title || "", variant: i.variant_title || null, qty: num(i.quantity) || 1, cost: num(i.product_cost) || num(i.unit_cost) * (num(i.quantity) || 1) }))),
  }
}
export const paidBack = (b: CogBill | null) => !!b && b.billed > 0.005 && b.billed - b.back <= 0.5
export type CogStep = { state: "not_billed" } | { state: "paid_back" } | { state: "claim"; amount: number | null } // null = billed, but not readable for how much per product
export function cogClaim(part: RefundPart, bill: CogBill | null): CogStep {
  if (!bill || !(bill.billed > 0.005)) return { state: bill && bill.back > 0.005 ? "paid_back" : "not_billed" } // paid back, but the bill itself isn't in our list
  if (part.full) return paidBack(bill) ? { state: "paid_back" } : { state: "claim", amount: cents(bill.billed - bill.back) }
  // One product: they pay it back as one amount (#1031: 23.23 of 48.46), so any money back on the order is that product
  if (bill.back > 0.005) return { state: "paid_back" }
  const same = (t: string) => t.trim().toLowerCase()
  // An order with more items is billed with a discount per extra item ($2 at ShipGoods). Without this product the bill would
  // have been that much less discounted, and that is what they pay back (#1031: 25.23 - 2.00)
  const priced = bill.lines.filter((l) => l.cost > 0), pieces = priced.reduce((n, l) => n + l.qty, 0)
  const off = pieces > 1 ? Math.max(0, priced.reduce((n, l) => n + l.cost, 0) - bill.billed) / (pieces - 1) : 0
  let cost = 0
  for (const l of part.lines) {
    const b = bill.lines.find((x) => same(x.title) === same(l.title))
    if (!b || !(b.qty > 0)) return { state: "claim", amount: null }
    if (b.cost > 0) cost += (b.cost / b.qty - off) * l.qty
  }
  return cost > 0.5 ? { state: "claim", amount: cents(Math.min(cost, bill.billed)) } : { state: "not_billed" } // $0 for it (#1071)
}
// ---- An order Shopify doesn't show anymore (it only gives the last 60 days; 25 Dec 2026: four Lumé refunds of October were
// never asked) ----
// What was refunded then comes from Shopify's refunds as we saved them: the refund log (log) and the P&L's refunds (shop).
// In full = one refund of the whole order, refunds that add up to exactly the order total, or every product on their bill.
// Products count only from a row the import took over from Shopify: a row typed by CS can name a product that only got
// money back. null = only money back. "unknown" = our rows don't prove it, so nothing is asked
export type SavedLog = { order_number: string | null; amount: number; order_total: number | null; shopify_refunded: number | null; shopify_status: string | null; reason_note: string | null; logged_by: string | null; items: { title?: string; variant?: string | null; qty?: number }[] | null }
const refundId = (s: string | null | undefined) => String(s || "").match(/shopify[- ]refund:? ?(\d+)/i)?.[1] || ""
const sameTitle = (a: string | undefined, b: string | undefined) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase()
export const billedLines = (bill: CogBill | null): RefundPart["lines"] => (bill?.lines || []).filter((l) => l.cost > 0).map((l) => ({ title: l.title, variant: l.variant || null, qty: l.qty }))
export function savedPart(log: SavedLog[], shop: { amount: number; reason?: string | null }[], bill: CogBill | null, importedBy: string): RefundPart | null | "unknown" {
  if (!log.length) return "unknown"
  const total = Math.max(0, ...log.map((r) => num(r.order_total))), paid = log.filter((r) => r.shopify_status === "refunded")
  const refunds = new Map<string, number>() // each refund once: the P&L can hold the same one twice
  shop.forEach((r, i) => refunds.set(refundId(r.reason) || `row ${i}`, num(r.amount)))
  const inShop = cents(Array.from(refunds.values()).reduce((a, n) => a + n, 0))
  paid.forEach((r, i) => {
    const id = refundId(r.reason_note), a = num(r.amount), known = Array.from(refunds.values()).some((n) => Math.abs(n - a) < 0.005)
    // The same refund, or the total of the ones above
    if ((known && (!id || refunds.has(id))) || Math.abs(a - inShop) < 0.005) return
    refunds.set(id && !refunds.has(id) ? id : `log ${i}`, a)
  })
  const got = Array.from(refunds.values()).reduce((a, n) => a + n, 0)
  if (total > 0 && (paid.some((r) => num(r.shopify_refunded) >= total - 0.01) || Math.abs(got - total) <= 0.01)) return { full: true, lines: billedLines(bill) }
  const products = (r: SavedLog) => (r.items || []).filter((l) => l.title && !NOT_A_PRODUCT.test(l.title))
  const lines = paid.filter((r) => r.logged_by === importedBy).flatMap(products).map((l) => ({ title: l.title!, variant: l.variant || null, qty: num(l.qty) || 1 }))
  if (lines.length) {
    const qty = (ls: { title: string; qty: number }[], t: string) => ls.filter((l) => sameTitle(l.title, t)).reduce((n, l) => n + l.qty, 0)
    const billed = billedLines(bill)
    return billed.length > 0 && billed.every((b) => qty(lines, b.title) >= qty(billed, b.title)) ? { full: true, lines: billed } : { full: false, lines }
  }
  // Every row is tied to a Shopify refund and none has a product: only money back
  return paid.length === log.length && log.every((r) => refundId(r.reason_note) && !products(r).length) ? null : "unknown"
}
// The line on the week's "Supplier credits" message. what = the products as the supplier knows them, on = where they billed it
export function cogLine(x: { order: string; store: string; what: string; full: boolean; amount: number | null; on: string }): string {
  const head = `${x.order} (${x.store})${x.what && `, ${x.what}`}`
  return `${head}: the customer is already refunded${x.full ? "" : " for this"}, we need the COG refunded: ${x.amount == null ? "what you billed for it" : `$${x.amount.toFixed(2)}`}${x.on && ` (${x.on})`}`
}
// Their answer on the order's own message. "waiting" = asked there and no answer yet: not asked twice
type OwnCase = Pick<Case, "kind" | "status" | "fields" | "data"> & { closed_at?: string | null }
export const cogAnswer = (c: OwnCase | undefined): "waiting" | "refused" | "open" =>
  !c?.data.cog ? "open" : /^no cog/i.test(confirmed(c)) ? "refused" : !c.closed_at && c.status !== "waiting_keano" ? "waiting" : "open"
// The old supplier's bills show money back a day or more after they say yes: not asked again in those days
export const justAgreed = (c: OwnCase | undefined, now = Date.now()) => !!c?.closed_at && cogAgreed(c) && now - Date.parse(c.closed_at) < AUTO_DAYS * 86400_000

// What the last check found. kept = only money back, the customer keeps the goods · back = the supplier paid it back ·
// unbilled = nothing billed (yet) · asked = on its own message, no answer yet · refused = they said no · claim = asked on the
// credits message · old = Shopify doesn't show the order anymore and our own rows don't prove what was refunded.
// billed/back/left = from their own bills, in USD
export type CogState = { sig: string; order: string; s: "kept" | "back" | "unbilled" | "asked" | "refused" | "claim" | "old"; full?: boolean; billed?: number; back?: number; left?: number | null; at: string }
// The words on the Refunds page, behind "COG €… needs to be recovered". recover = false: there is nothing (left) to get back
export type CogInfo = { recover: boolean; text: string }
const d = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" }) : "")
export function cogInfo(st: CogState | undefined, own: (OwnCase & { opened_at?: string }) | undefined, credits: { week: string; closed: boolean } | undefined): CogInfo {
  if (st?.s === "kept") return { recover: false, text: credits ? `the customer keeps the item, credit asked in Slack (Supplier credits week ${credits.week})` : "the customer keeps the item, no COG to recover" }
  if (st?.s === "back") return { recover: false, text: `COG paid back${st.back ? ` ($${st.back.toFixed(2)})` : ""}` }
  if (credits) return credits.closed ? { recover: false, text: `COG credited, Supplier credits week ${credits.week}` } : { recover: true, text: `asked in Slack, Supplier credits week ${credits.week}` }
  const said = cogAnswer(own)
  if (said === "refused") return { recover: true, text: "the supplier said no: your decision, on Supplier chats" }
  if (said === "waiting") return { recover: true, text: `asked in Slack${own?.opened_at ? ` on ${d(own.opened_at)}` : ""}, no answer yet` }
  if (st?.s === "unbilled" && st.billed) return { recover: false, text: "they billed $0 for it, no COG to recover" }
  if (st?.s === "unbilled") return own?.closed_at && cogAgreed(own) ? { recover: false, text: "cancelled, never billed" } : { recover: true, text: "not billed yet, asked in Slack as soon as it is" }
  if (own?.closed_at && cogAgreed(own)) return { recover: true, text: "the supplier agreed, not on their bill yet" }
  if (st?.s === "old") return { recover: false, text: "older than 60 days, Shopify doesn't show anymore what was refunded: not asked" }
  return { recover: true, text: "asked in Slack by itself at the next check" }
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
