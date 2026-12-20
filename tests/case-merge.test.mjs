// Writing a supplier case over the row as it is now (src/lib/case-merge.ts, used by patchCase in slack-cases.ts) and the
// best-seller check case onto its Quality Checks row (qcFromCase in src/lib/qc-constants.ts). Run: npm test
// Audit, 20 Dec 2026: a run's old copy of a case wrote its old fields back over a supplier's answer that came in through
// a Slack event a moment before; the Quality Checks page showed an answered check as "No reply after 48h".
import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeFields, nextStamp } from "../src/lib/case-merge.ts"
import { qcFromCase } from "../src/lib/qc-constants.ts"

const F = (o) => Object.entries(o).map(([k, v]) => ({ k, v }))

test("a field the caller didn't change keeps the newer value from the table (the supplier's tracking)", () => {
  const base = F({ Ordered: "10 Dec", Tracking: "-", "Days waiting": "3" })
  const mine = F({ Ordered: "10 Dec", Tracking: "-", "Days waiting": "4" })
  const now = F({ Ordered: "10 Dec", Tracking: "YT123", "Days waiting": "3" })
  assert.deepEqual(mergeFields(base, mine, now), F({ Ordered: "10 Dec", Tracking: "YT123", "Days waiting": "4" }))
})

test("what the caller changed wins, also over a newer value", () => {
  const base = F({ Price: "10" })
  assert.deepEqual(mergeFields(base, F({ Price: "12" }), F({ Price: "11" })), F({ Price: "12" }))
})

test("nothing changed meanwhile: the caller's list as it is", () => {
  const base = F({ A: "1", B: "2" })
  const mine = F({ A: "1", B: "3", C: "4" })
  assert.deepEqual(mergeFields(base, mine, base), mine)
})

test("a field someone else added stays, after the field it follows", () => {
  const base = F({ Product: "link", "Action required": "x" })
  const mine = F({ Product: "link", "Action required": "y" })
  const now = F({ Product: "link", "Product ID": "1234567", "Action required": "x" })
  assert.deepEqual(mergeFields(base, mine, now), F({ Product: "link", "Product ID": "1234567", "Action required": "y" }))
})

test("a field the caller left out on purpose stays out", () => {
  const base = F({ A: "1", Answer: "can do 15.90" })
  assert.deepEqual(mergeFields(base, F({ A: "1" }), base), F({ A: "1" }))
})

test("nextStamp is always later than the one read, also in the same millisecond", () => {
  const t = Date.parse("2026-12-20T10:00:00.000Z")
  assert.equal(nextStamp("2026-12-20T10:00:00.000Z", t), "2026-12-20T10:00:00.001Z")
  assert.equal(nextStamp("2026-12-20T10:00:00.123456+00:00", t), "2026-12-20T10:00:00.124Z")
  assert.equal(nextStamp("2026-12-20T09:00:00Z", t), "2026-12-20T10:00:00.000Z")
  assert.equal(nextStamp(null, t), "2026-12-20T10:00:00.000Z")
})

const qcCase = (o = {}) => ({
  status: "waiting_supplier", reminders: 0, last_reminder_at: null,
  fields: F({ Photos: "0", Video: "0", "True to size": "-", Material: "-", "Matches our image": "-" }),
  data: {}, history: [{ at: "2026-12-18T10:00:00.000Z", by: "bot", text: "opened" }], ...o,
})

test("QC: an answered check with photos and a video is on the row (not 'No reply')", () => {
  const c = qcCase({
    status: "waiting_keano",
    fields: F({ Photos: "3", Video: "1", "True to size": "yes", Material: "100% cotton", "Matches our image": "yes" }),
    data: { photos: 3, videos: 1, note: "all in: Scale / Hold / Drop on the dashboard" },
    history: [{ at: "2026-12-18T10:00:00.000Z", by: "bot", text: "opened" }, { at: "2026-12-19T08:00:00.000Z", by: "USAdrop", text: "USAdrop: True to size: yes" }, { at: "2026-12-19T08:05:00.000Z", by: "team", text: "team: thanks" }],
  })
  const m = qcFromCase(c, "requested", "USAdrop")
  assert.equal(m.status, "requested") // all in: Keano picks Scale / Hold / Drop
  assert.deepEqual({ ...m.data }, { photos: 3, videos: 1, answered: true, replies: 1, last_reply_at: "2026-12-19T08:00:00.000Z", reminders: 0, last_reminder_at: undefined })
})

test("QC: glasses answer with Fit instead of True to size", () => {
  const c = qcCase({ fields: F({ Fit: "normal", Material: "metal", "Matches our image": "yes" }) })
  assert.equal(qcFromCase(c, "requested", "ShipGoods").data.answered, true)
  assert.equal(qcFromCase(qcCase({ fields: F({ Fit: "normal", Material: "-", "Matches our image": "yes" }) }), "requested", "ShipGoods").data.answered, false)
})

test("QC: the case's status onto the row", () => {
  assert.equal(qcFromCase(qcCase({ status: "resolved" }), "requested", "USAdrop").status, "ok")
  assert.equal(qcFromCase(qcCase({ status: "cancelled" }), "requested", "USAdrop").status, "drafted")
  assert.equal(qcFromCase(qcCase({ status: "unverified" }), "requested", "USAdrop").status, "problem")
  assert.equal(qcFromCase(qcCase({ status: "waiting_keano", data: { note: "a problem: Scale / Hold / Drop on the dashboard" } }), "requested", "USAdrop").status, "problem")
  assert.equal(qcFromCase(qcCase({ status: "waiting_supplier" }), "problem", "USAdrop").status, "problem") // Hold: stays a problem until fixed
  assert.equal(qcFromCase(qcCase({ status: "waiting_supplier", reminders: 1, last_reminder_at: "2026-12-20T09:00:00.000Z" }), "requested", "USAdrop").data.reminders, 1)
})
