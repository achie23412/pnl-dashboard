// Refund log rules (audit, 22 Dec 2026): import, edit, second refund and merge on the same rows. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { cleanNote, duplicateText, editedNote, EXTRA_MARK, GUESS_TEXT, guessToCheck, IMPORTED_BY, isExtra, isGuessed, mergePair, refundTag, refundsToImport, tooMuch, withExtra, withoutExtra, withoutReason } from "../src/lib/refund-rows.ts"

const NOTE = "Black blazer size M, seam ripped, photo in the ticket, agreed 20%"

// A small fake of the refund log for ONE order, using the same decisions as the real import, merge and save
function log() {
  const rows = []
  let n = 0
  return {
    rows,
    cs(at, amount, note = NOTE, extra = false) {
      const row = { id: ++n, created_at: at, logged_by: "Tester", amount, reason_note: extra ? withExtra(note) : note, approval_status: "not_needed", shopify_status: "checking", shopify_refunded_at: null }
      rows.push(row)
      return row
    },
    paid(row, at) { row.shopify_status = "refunded"; row.shopify_refunded_at = at },
    import(at, refunds) {
      const todo = refundsToImport(refunds, rows, false)
      for (const r of todo.refunds) rows.push({ id: ++n, created_at: at, logged_by: IMPORTED_BY, amount: r.amount, reason_note: `${GUESS_TEXT} ${refundTag(r.legacyResourceId)}${todo.extra ? ` ${EXTRA_MARK}` : ""}`, approval_status: "not_needed", shopify_status: "refunded", shopify_refunded_at: r.createdAt })
      return todo.refunds.length
    },
    edit(row, note) { row.reason_note = editedNote(row.reason_note, note, true) },
    merge() {
      const p = mergePair(rows)
      if (!p) return false
      Object.assign(p.cs, { amount: p.imp.amount, shopify_status: p.imp.shopify_status, shopify_refunded_at: p.imp.shopify_refunded_at, reason_note: `${p.cs.reason_note} ${p.imp.reason_note.match(/\[shopify-refund:[^\]]+\]/)[0]}` })
      rows.splice(rows.indexOf(p.imp), 1)
      return true
    },
  }
}
const A = { legacyResourceId: "901", createdAt: "2026-12-10T10:00:00Z", amount: 10 }
const B = { legacyResourceId: "902", createdAt: "2026-12-14T15:00:00Z", amount: 20 }
const C = { legacyResourceId: "903", createdAt: "2026-12-18T09:00:00Z", amount: 70 }
const amounts = (l) => l.rows.map((r) => r.amount)

test("whole path: import, CS fixes the reason, import again, second refund, merge, pay it, a later Shopify refund", () => {
  const l = log()
  assert.equal(l.import("2026-12-11T07:00:00Z", [A]), 1)
  assert.equal(isGuessed(l.rows[0]), true)

  // EXTRA CUSTOMER-1: the edited note keeps its mark, so the next import doesn't add the same refund again
  l.edit(l.rows[0], NOTE)
  assert.equal(isGuessed(l.rows[0]), false)
  assert.equal(cleanNote(l.rows[0].reason_note), NOTE)
  assert.equal(l.import("2026-12-12T07:00:00Z", [A]), 0)
  assert.deepEqual(amounts(l), [10])

  // CUSTOMER-1: a second refund logged after the import is not merged into the first one
  const second = l.cs("2026-12-13T09:00:00Z", 20, NOTE, true)
  assert.equal(l.merge(), false)
  assert.deepEqual(amounts(l), [10, 20])
  assert.equal(second.shopify_status, "checking")

  // Still owed: nothing is imported. Paid in Shopify: it's that row, not a new one
  assert.equal(l.import("2026-12-14T07:00:00Z", [A]), 0)
  l.paid(second, B.createdAt)
  assert.equal(l.import("2026-12-15T07:00:00Z", [A, B]), 0)

  // CUSTOMER-7: the rest is refunded in Shopify later: one extra row, once, and never merged
  assert.equal(l.import("2026-12-19T07:00:00Z", [A, B, C]), 1)
  assert.equal(isExtra(l.rows[2]) && isGuessed(l.rows[2]), true)
  assert.equal(l.merge(), false)
  assert.equal(l.import("2026-12-20T07:00:00Z", [A, B, C]), 0)
  l.edit(l.rows[2], "Coat sent back after 12 days, full refund of the rest as agreed")
  assert.equal(l.import("2026-12-21T07:00:00Z", [A, B, C]), 0)
  assert.deepEqual(amounts(l), [10, 20, 70])
})

test("CS logged 10% and it was paid; the rest refunded in Shopify later becomes its own row, not one row of 90", () => {
  const l = log()
  const first = l.cs("2026-12-10T08:00:00Z", 10)
  assert.equal(l.import("2026-12-10T09:00:00Z", [A]), 0) // not checked in Shopify yet: left alone, as before
  l.paid(first, A.createdAt)
  assert.equal(l.import("2026-12-11T07:00:00Z", [A]), 0)
  assert.equal(l.import("2026-12-15T07:00:00Z", [A, B]), 1)
  assert.equal(l.merge(), false)
  assert.deepEqual(amounts(l), [10, 20])
})

test("a CS row from before the import (linked later) is the same refund: still merged, once", () => {
  const l = log()
  l.import("2026-12-11T07:00:00Z", [A])
  l.rows.unshift({ id: 99, created_at: "2026-12-10T12:00:00+00:00", logged_by: "Tester", amount: 10, reason_note: NOTE, approval_status: "not_needed", shopify_status: "checking", shopify_refunded_at: null })
  assert.equal(l.merge(), true)
  assert.equal(l.rows.length, 1)
  assert.equal(l.rows[0].id, 99)
  assert.equal(l.import("2026-12-12T07:00:00Z", [A]), 0)
})

test("a CS row after the import without the mark (logged before this fix) is not merged either; no date = left alone", () => {
  const imp = { created_at: "2026-12-11T07:00:00Z", logged_by: IMPORTED_BY, reason_note: `${GUESS_TEXT} ${refundTag("901")}` }
  assert.equal(mergePair([imp, { created_at: "2026-12-11T09:00:00Z", logged_by: "Tester", reason_note: NOTE }]), null)
  assert.equal(mergePair([imp, { logged_by: "Tester", reason_note: NOTE }]), null)
  assert.equal(mergePair([imp]), null)
})

test("import on an order CS logged: only when every row is paid with a known date, never for a row that isn't linked yet", () => {
  const cs = (x) => ({ logged_by: "Tester", reason_note: NOTE, approval_status: "not_needed", shopify_status: "refunded", shopify_refunded_at: "2026-12-10T10:00:00+00:00", ...x })
  const ids = (logged, loose = false) => refundsToImport([A, B], logged, loose).refunds.map((r) => r.legacyResourceId)
  assert.deepEqual(ids([]), ["901", "902"])
  assert.deepEqual(ids([], true), [])
  assert.deepEqual(ids([cs({})]), ["902"])
  assert.deepEqual(ids([cs({}), cs({ shopify_status: "partial", shopify_refunded_at: null })]), [])
  assert.deepEqual(ids([cs({ shopify_refunded_at: null })]), [])
  assert.deepEqual(ids([cs({ approval_status: "rejected" })]), [])
  assert.deepEqual(ids([cs({}), cs({ approval_status: "rejected", shopify_status: "checking" })]), ["902"])
  assert.equal(refundsToImport([A], [], false).extra, false)
})

test("an edit: nothing changed keeps the note, an amount-only edit keeps 'reason guessed', a new reason drops it", () => {
  const old = `Shopify note: too small. ${GUESS_TEXT} ${refundTag("901")}`
  assert.equal(editedNote(old, cleanNote(old), false), old) // the page sends every field back on each save
  assert.equal(editedNote(old, undefined, false), old)
  assert.equal(editedNote(old, cleanNote(old), true), `Shopify note: too small. ${refundTag("901")}`)
  assert.equal(editedNote(old, undefined, true), `Shopify note: too small. ${refundTag("901")}`)
  assert.equal(editedNote(old, `${NOTE} ${refundTag("901")}`, false), `${NOTE} ${refundTag("901")}`) // an open page that still shows the mark
  assert.equal(editedNote(`old text [refund-sheet:7] ${EXTRA_MARK}`, NOTE, false), `${NOTE} [refund-sheet:7] ${EXTRA_MARK}`)
  assert.equal(editedNote(null, NOTE, false), NOTE)
  assert.equal(editedNote(null, undefined, false), null)
  assert.equal(cleanNote(`a\nb ${refundTag("1")} ${EXTRA_MARK}`), "a\nb")
  assert.equal(withoutExtra(withExtra(NOTE)), NOTE)
  assert.equal(withExtra(withExtra(NOTE)), withExtra(NOTE))
})

test("a guess counts as no reason, also after the import; the row to open comes with it (CUSTOMER-6, EXTRA CUSTOMER-2)", () => {
  const shop = (order_id, id) => ({ order_id, reason: id ? `Shopify refund ${id}` : null })
  const row = (order, note, by = IMPORTED_BY) => ({ shopify_order_id: order, logged_by: by, reason_note: note })
  const guess = row("11", `${GUESS_TEXT} ${refundTag("901")}`)
  const open = (s, l) => withoutReason(s, l).map((x) => [x.refund.order_id, x.row])
  assert.deepEqual(open([shop("11", "901")], []), [["11", null]])
  assert.deepEqual(open([shop("11", "901")], [guess]), [["11", guess]])
  assert.deepEqual(open([shop("11", "901")], [row("11", `${NOTE} ${refundTag("901")}`)]), [])
  assert.deepEqual(open([shop("11", "901")], [row("11", NOTE, "Tester")]), [])
  // CS logged the first refund; the later one is only a guess: that one is listed, the first isn't
  const later = row("11", `${GUESS_TEXT} ${refundTag("902")} ${EXTRA_MARK}`)
  assert.deepEqual(open([shop("11", "901"), shop("11", "902")], [row("11", NOTE, "Tester"), later]), [["11", later]])
  // A second refund today, only the first one is in the log: not logged yet
  assert.deepEqual(open([shop("11", "902")], [row("11", `${NOTE} ${refundTag("901")}`)]), [["11", null]])
  // No refund id: the order decides
  assert.deepEqual(open([shop("11")], [guess]), [["11", guess]])
  assert.deepEqual(open([shop("11")], [row("11", NOTE, "Tester")]), [])
  assert.deepEqual(open([shop(null)], []), [])
  assert.equal(isGuessed({ logged_by: "Tester", reason_note: GUESS_TEXT }), false)
})

test("too much: all refunds of the order together against the order total; unknown total = no answer", () => {
  assert.match(tooMuch(549, [], 54.9, "EUR"), /order total is EUR 54\.90\. You can log at most EUR 54\.90/)
  assert.match(tooMuch(20, [{ amount: 40 }], 54.9, "GBP"), /GBP 40\.00 is already logged\. You can log at most GBP 14\.90/)
  assert.equal(tooMuch(14.9, [{ amount: 40 }], 54.9, "GBP"), null)
  assert.equal(tooMuch(549, [], null, "EUR"), null)
  assert.equal(duplicateText("#1042", [{ refund_date: "2026-12-10", currency: "EUR", amount: 10, logged_by: null }]), "Order #1042 already has a refund logged: 2026-12-10 EUR 10.00 (?).")
})

test("a guess from before 9 Dec 2026 needs no reason any more (owner's start date)", () => {
  const row = (created_at) => ({ shopify_order_id: "11", logged_by: IMPORTED_BY, reason_note: `${GUESS_TEXT} ${refundTag("901")}`, created_at })
  const old = row("2026-12-01T07:00:00+00:00"), fresh = row("2026-12-10T07:00:00+00:00")
  assert.deepEqual([guessToCheck(old), guessToCheck(fresh), guessToCheck(row(undefined))], [false, true, true])
  for (const reason of ["Shopify refund 901", null]) {
    assert.deepEqual(withoutReason([{ order_id: "11", reason }], [old]), [])
    assert.equal(withoutReason([{ order_id: "11", reason }], [fresh])[0].row, fresh)
  }
})
