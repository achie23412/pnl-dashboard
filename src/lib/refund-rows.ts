// Rules for the rows of the refund log (cs_refunds) that the import, the merge, the edit and the pages share
// (audit, 22 Dec 2026). No imports, so tests/refund-rows.test.mjs can load it.
//
// Marks in the note (never shown on a page, see cleanNote):
//   [shopify-refund:<id>]  this row is that Shopify refund: the import knows it by this mark and never adds it again
//   [refund-sheet:<id>]    the same for a row from the old refund sheet
//   [extra]                a second refund on top of one that is already in the log: the merge leaves such an order alone

export const IMPORTED_BY = "Shopify (auto-import)"
export const EXTRA_MARK = "[extra]"
export const refundTag = (id: string) => `[shopify-refund:${id}]`
export const GUESS_TEXT = "Imported from Shopify, reason guessed: check it."

const MARKS = /\[(?:shopify-refund|refund-sheet):[^\]]*\]|\[extra\]/g
const GUESS = /\s*Imported from Shopify, reason guessed: check it\.?/gi
const hasRefundTag = (note: string | null | undefined) => /\[shopify-refund:[^\]]*\]/.test(note || "")
const ms = (iso: string | null | undefined) => Date.parse(iso || "")

type Note = string | null | undefined
type LogRow = { logged_by?: string | null; reason_note?: Note }

// The note as people read it, without the marks
export const cleanNote = (note: Note): string => String(note || "").replace(/\s*(?:\[(?:shopify-refund|refund-sheet):[^\]]*\]|\[extra\])/g, "").trim()

// An imported refund whose reason is still the import's guess: nobody checked it yet
export const isGuessed = (r: LogRow): boolean => r.logged_by === IMPORTED_BY && /reason guessed/i.test(r.reason_note || "")

// Owner, 9 Dec 2026: refunds from before this moment don't need a reason, so an old guess is not on any list to check
export const REASON_REQUIRED_FROM = "2026-12-09T11:43:00Z"
export const guessToCheck = (r: LogRow & { created_at?: string | null }): boolean => isGuessed(r) && !(ms(r.created_at) < ms(REASON_REQUIRED_FROM))

export const isExtra = (r: LogRow): boolean => (r.reason_note || "").includes(EXTRA_MARK)
export const withExtra = (note: Note): string => (isExtra({ reason_note: note }) ? String(note) : `${note || ""} ${EXTRA_MARK}`.trim())
export const withoutExtra = (note: Note): string | null => String(note || "").replace(/\s*\[extra\]/g, "").trim() || null

// The note to save after an edit. The marks of the old note always stay: without its [shopify-refund] mark the next
// import added the same refund a second time. A new note or a new reason = someone checked it, so the "reason guessed"
// sentence goes. typed: what the edit box sent (undefined = the note wasn't sent). Nothing changed = the old note as it is.
export function editedNote(old: Note, typed: string | null | undefined, reasonChanged: boolean): string | null {
  const before = cleanNote(old)
  const text = typed === undefined ? before : cleanNote(typed)
  if (text === before && !reasonChanged) return old ?? null
  const marks = String(old || "").match(MARKS) || []
  return [text.replace(GUESS, "").trim(), ...marks].filter(Boolean).join(" ") || null
}

// The import's copy and the CS row of ONE refund, which become one row; null = leave this order alone.
// A CS row made after the import is a second refund (CS answered "extra refund" to the duplicate question), so merging
// it would turn the refund that is still owed into the one that is already paid.
export function mergePair<T extends LogRow & { created_at?: string | null }>(rows: T[]): { imp: T; cs: T } | null {
  if (rows.some(isExtra)) return null
  const imported = rows.filter((r) => r.logged_by === IMPORTED_BY)
  const byHand = rows.filter((r) => r.logged_by !== IMPORTED_BY)
  if (imported.length !== 1 || byHand.length !== 1) return null
  return ms(byHand[0].created_at) <= ms(imported[0].created_at) ? { imp: imported[0], cs: byHand[0] } : null
}

// Which Shopify refunds of one order still go into the log. An order CS logged: only a refund made AFTER everything in
// the log was paid (later than the newest refund date), added as an extra row. No amounts are compared, because CS
// sometimes types the customer's currency.
// looseRow: a CS row with this order number that isn't linked to the Shopify order yet
type Logged = LogRow & { approval_status?: string | null; shopify_status?: string | null; shopify_refunded_at?: string | null }
export function refundsToImport<T extends { legacyResourceId: string; createdAt: string }>(refunds: T[], logged: Logged[], looseRow: boolean): { refunds: T[]; extra: boolean } {
  const fresh = refunds.filter((r) => !logged.some((l) => (l.reason_note || "").includes(refundTag(r.legacyResourceId))))
  if (looseRow) return { refunds: [], extra: true }
  if (!logged.some((l) => l.logged_by !== IMPORTED_BY)) return { refunds: fresh, extra: false }
  const counted = logged.filter((l) => l.approval_status !== "rejected")
  const paid = counted.map((l) => (l.shopify_status === "refunded" ? ms(l.shopify_refunded_at) : NaN))
  if (!paid.length || paid.some(isNaN)) return { refunds: [], extra: true }
  const last = Math.max(...paid)
  return { refunds: fresh.filter((r) => ms(r.createdAt) > last), extra: true }
}

// Shopify refunds nobody gave a reason yet: not in the log, or in it with only the import's guess. `row` = the row that
// is already there, to open instead of logging the refund a second time. An old row (REASON_REQUIRED_FROM) counts as checked.
// shop.reason is "Shopify refund <id>" (the P&L refunds), so a refund finds its own row by its mark.
const digits = (s: string | null | undefined) => String(s || "").match(/(\d+)\D*$/)?.[1] || ""
export function withoutReason<S extends { order_id: string | null; reason?: string | null }, L extends LogRow & { shopify_order_id: string | null; created_at?: string | null }>(shop: S[], log: L[]): { refund: S; row: L | null }[] {
  const byOrder = new Map<string, L[]>()
  for (const l of log) {
    const k = digits(l.shopify_order_id)
    if (k) byOrder.set(k, [...(byOrder.get(k) || []), l])
  }
  const out: { refund: S; row: L | null }[] = []
  for (const refund of shop) {
    if (!digits(refund.order_id)) continue
    const rows = byOrder.get(digits(refund.order_id)) || []
    const id = String(refund.reason || "").match(/^Shopify refund (\d+)$/)?.[1]
    const own = id ? rows.find((l) => (l.reason_note || "").includes(refundTag(id))) : undefined
    if (own) {
      if (guessToCheck(own)) out.push({ refund, row: own })
      continue
    }
    // Not tied to one row: any checked row on the order counts, except a row that is another Shopify refund
    if (rows.some((l) => !guessToCheck(l) && !(id && hasRefundTag(l.reason_note)))) continue
    out.push({ refund, row: id ? null : rows.find(guessToCheck) || null })
  }
  return out
}

// ---- The checks every logged refund gets, new or edited ----
type OrderRow = { refund_date: string; amount: number; currency: string; logged_by: string | null }
// Never more than the order was worth, all its logged refunds together. null = fine (or the order total isn't known)
export function tooMuch(amount: number, others: { amount: number }[], total: number | null | undefined, currency: string): string | null {
  const before = others.reduce((a, p) => a + (Number(p.amount) || 0), 0)
  if (!total || before + amount <= total + 0.01) return null
  return `Too much: the order total is ${currency} ${total.toFixed(2)}${before > 0 ? ` and ${currency} ${before.toFixed(2)} is already logged` : ""}. You can log at most ${currency} ${Math.max(0, total - before).toFixed(2)}.`
}
export const duplicateText = (order: string, prev: OrderRow[]): string =>
  `Order ${order} already has ${prev.length === 1 ? "a refund" : `${prev.length} refunds`} logged: ${prev.map((p) => `${p.refund_date} ${p.currency} ${Number(p.amount).toFixed(2)} (${p.logged_by || "?"})`).join(", ")}.`
