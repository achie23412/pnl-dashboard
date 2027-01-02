// Shared types and lists for the CS refund / store-credit log.
// isGuessed = an imported refund whose reason nobody checked yet; cleanNote = the note without the import's marks
export { isGuessed, cleanNote } from "@/lib/refund-rows"

// Refund reasons: Ascend's exact list (coach Kevin, 9 Dec 2026), so every refund says EXACTLY what went
// wrong and the Refund Report can tie reasons to products. Old codes keep working: the ones that match a
// new reason were renamed; "size_fit" and "goodwill" are kept only for old rows (legacy: not in the picker).
// Goodwill is not a reason: it's how we paid (a partial refund on the ladder); the reason is the problem.
export const REFUND_REASONS = [
  { value: "not_as_described", label: "QUALITY: Not as described", group: "quality" },
  { value: "damaged", label: "QUALITY: Damaged", group: "quality" },
  { value: "quality_defect", label: "QUALITY: Bad quality", group: "quality" },
  { value: "size_too_small", label: "SIZING: Too small", group: "sizing" },
  { value: "size_too_big", label: "SIZING: Too big", group: "sizing" },
  { value: "shipping_returned", label: "SHIPPING: Returned order", group: "shipping" },
  { value: "late_delivery", label: "SHIPPING: Delay in delivery", group: "shipping" },
  { value: "wrong_item", label: "FULFILMENT: Wrong item", group: "fulfilment" },
  { value: "not_received", label: "FULFILMENT: Never received", group: "fulfilment" },
  { value: "extra_item", label: "FULFILMENT: Extra item", group: "fulfilment" },
  { value: "missing_item", label: "FULFILMENT: Missing item", group: "fulfilment" },
  { value: "out_of_stock", label: "FULFILMENT: OOS (out of stock)", group: "fulfilment" },
  { value: "cancel_before_dispatch", label: "Cancelled", group: "other" },
  { value: "refused_not_collected", label: "Refused / not collected", group: "shipping" },
  { value: "no_tracking", label: "No track and trace info", group: "shipping" },
  { value: "returned_to_sender", label: "Returned to the sender", group: "shipping" },
  { value: "wrong_size_received", label: "Wrong size received", group: "fulfilment" },
  { value: "return_to_china", label: "RTC: Return to China", group: "shipping" },
  { value: "escalation_lawyer", label: "Escalation: Lawyer / policy report", group: "escalation" },
  { value: "chargeback", label: "Escalation: Dispute / chargeback", group: "escalation" },
  { value: "store_credit", label: "Store credit", group: "other" },
  { value: "changed_mind", label: "Changed mind (30-day guarantee)", group: "other" },
  { value: "other", label: "Other (write what happened in the note)", group: "other" },
  // old rows only
  { value: "size_fit", label: "SIZING (old: too small or too big)", group: "sizing", legacy: true },
  { value: "goodwill", label: "Goodwill (old: no reason given)", group: "other", legacy: true },
] as const
export type RefundReason = (typeof REFUND_REASONS)[number]["value"]
// What the CS picker shows (old-only codes hidden)
export const PICK_REASONS = REFUND_REASONS.filter((r) => !("legacy" in r && r.legacy))
export const reasonLabel = (v: string) => REFUND_REASONS.find((r) => r.value === v)?.label || v
// For a number card: "Other (write what happened in the note)" shows as "Other"
export const reasonShort = (v: string) => reasonLabel(v).split(" (")[0]
// Problems that get the full remedy, never the goodwill ladder (CS playbook). "Not as described" is a
// legal remedy (goods not matching the description), so it is here too.
export const FULL_REMEDY_REASONS = ["quality_defect", "not_as_described", "damaged", "wrong_item", "not_received", "missing_item", "wrong_size_received", "no_tracking", "chargeback", "escalation_lawyer"]

// Goodwill ladder (CLAUDE.md): customer picks refund OR store credit per stage; move up only after a decline.
// Never for defects, wrong items, non-delivery, legal remedies or open disputes.
export const GOODWILL_LADDER = [
  { stage: 1, refundPct: 10, creditPct: 60 },
  { stage: 2, refundPct: 20, creditPct: 80 },
  { stage: 3, refundPct: 30, creditPct: 100 },
] as const

export interface OrderItem {
  title: string
  variant: string | null
  qty: number
  price: number // per unit, what the customer paid (after line discounts), store currency
  product_id: string | null
  line_item_id?: string | null // Shopify line item the refund is for (owner, 17 Dec 2026: pick the actual product)
}

export interface OrderLookup {
  store: string
  order_number: string
  shopify_order_id: string
  created_at: string
  customer_email: string | null
  currency: string
  total: number
  refunded: number
  financial_status: string
  items: OrderItem[]
  admin_url: string
  open_disputes: { status: string; type: string }[] | null // null = could not check
  whop_store?: boolean // the store also takes payments through Whop, whose disputes aren't in open_disputes
  // What the customer paid in (Shopify's refund screen shows this currency) and whether it shipped
  customer_currency?: string
  customer_total?: number
  pending_refund?: number
  fulfillment_status?: string | null
}

export interface CsRefund {
  id: number
  created_at: string
  store: string
  refund_date: string
  order_number: string
  shopify_order_id: string | null
  customer_email: string | null
  conversation_url: string | null
  refund_type: "full" | "partial" | "full_after_return"
  reason: string
  reason_note: string | null
  percentage: number | null
  amount: number
  currency: string
  order_total: number | null
  items: OrderItem[]
  logged_by: string | null
  amount_eur: number | null
  threat: boolean
  approval_status: "not_needed" | "waiting" | "flagged" | "approved" | "rejected"
  approved_by: string | null
  approved_at: string | null
  shopify_status: "checking" | "refunded" | "pending" | "partial" | "not_refunded" | "no_order"
  shopify_refunded: number | null
  shopify_refunded_at: string | null
  shopify_checked_at: string | null
  // "I refunded it": who confirmed by hand that the money went back, and when (proof when Shopify can't be checked)
  refund_confirmed_by?: string | null
  refund_confirmed_at?: string | null
  attachments: { path: string; name: string; type: string; size: number; uploaded_at: string; by: string | null }[]
}

export interface RefundHistory {
  id: number
  changed_at: string
  changed_by: string | null
  action: string
  changes: Record<string, unknown>
}

export const REFUND_TYPES = [
  { value: "partial", label: "Partial refund" },
  { value: "full", label: "Full refund" },
  { value: "full_after_return", label: "Full refund after return" },
] as const

// A code the dashboard made itself in Shopify (store-credit.ts). No 0/O or 1/I/L, so a customer can't mistype it. Any other
// code (a gift card, a code made by hand) is only written down here and never touched in Shopify.
export const CODE_LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
export const isOurCode = (code: string | null | undefined): boolean => new RegExp(`^CREDIT-[${CODE_LETTERS}]{4}-[${CODE_LETTERS}]{4}$`).test(code || "")

export interface CsStoreCredit {
  id: number
  created_at: string
  store: string
  issue_date: string
  order_number: string | null
  customer_email: string | null
  conversation_url: string | null
  amount: number
  currency: string
  percentage: number | null
  reason: string
  reason_note: string | null
  code: string | null
  status: "issued" | "used" | "expired"
  logged_by: string | null
}

export const CURRENCY_SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
// A refund's saved euro amount. null = not known yet: the exchange rates couldn't be read when it was saved, the next refund
// import fills it in. Show that in words, never as €0 (owner, 2 Jan 2027: "go fix all")
export const refundEur = (r: { amount: number; currency: string; amount_eur: number | null }): number | null =>
  r.amount_eur != null ? Number(r.amount_eur) : r.currency === "EUR" ? Number(r.amount) || 0 : null
export const EUR_OPEN = "not known in € yet"
export const EUR_OPEN_WHY = "The exchange rates couldn't be read when this refund was saved. The daily refund check (08:00) fills in the euro amount."

export const money = (n: number | null | undefined, cur = "EUR") =>
  n == null ? "—" : `${CURRENCY_SIGN[cur] || cur + " "}${n.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
