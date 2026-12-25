// What the data refresh and the live sync may save and delete (audit, 22 Dec 2026). The refresh used to delete 30 days of
// revenue and refunds first and save the new rows after: a save that failed, or a run cut off in between, left €0. Now
// the new rows are saved first, then only what is left over goes, and only for stores that were really read in this run.
// Pure, no imports: tests/refresh-save.test.mjs loads this file directly.

export type RevDay = { date: string; store: string; revenue: number; orders: number }
export type SavedRevDay = { date: string; store: string; orders: number }

const day = (d: string) => String(d).slice(0, 10)
const dayKey = (r: { date: string; store: string }) => `${day(r.date)}|${r.store}`

// fresh  = the rows of the stores that were read
// read   = stores read completely in this run: only their left-over days may go
// backup = Windsor's rows for the stores that could NOT be read. Used only for a day without a saved row, or where Windsor
//          has more orders than the saved row (a day saved half way must not freeze in a long outage). Windsor counts the
//          order total, not what the customer paid, so it never replaces a day that is already complete.
// saved  = the window's saved rows, read before the stores were; null = that read failed (then nothing goes, no backup)
export function revenueSavePlan(i: { fresh: RevDay[]; read: string[]; backup: RevDay[]; saved: SavedRevDay[] | null }): { save: RevDay[]; remove: { store: string; dates: string[] }[] } {
  const had = new Map((i.saved || []).map((r) => [dayKey(r), Number(r.orders) || 0]))
  const read = new Set(i.read)
  const backup = i.saved ? i.backup.filter((r) => !read.has(r.store) && (!had.has(dayKey(r)) || r.orders > (had.get(dayKey(r)) || 0))) : []
  const now = new Set(i.fresh.map(dayKey))
  const gone = new Map<string, string[]>()
  for (const r of i.saved || []) {
    if (!read.has(r.store) || now.has(dayKey(r))) continue
    gone.set(r.store, [...(gone.get(r.store) || []), day(r.date)])
  }
  return { save: [...i.fresh, ...backup], remove: Array.from(gone, ([store, dates]) => ({ store, dates })) }
}

export type RefundIn = { date: string; store: string; order_id: string; refund_id: string; amount: number; pending?: boolean }
export type RefundOut = { date: string; store: string; order_id: string; amount: number; reason: string; source: "shopify"; status: "pending" | "refunded" }
export type SavedRefund = { id: number; date: string; store: string; order_id: string | null; amount: number | string; reason: string | null; status: string | null }

export const refundRow = (r: RefundIn): RefundOut => ({
  date: day(r.date), store: r.store, order_id: String(r.order_id), amount: r.amount,
  reason: `Shopify refund ${String(r.refund_id).split("/").pop()}`, source: "shopify", status: r.pending ? "pending" : "refunded",
})

const refundKey = (r: { date: string; store: string; order_id: string | null; amount: number | string; reason: string | null; status: string | null }) =>
  [day(r.date), r.store, String(r.order_id || ""), (Number(r.amount) || 0).toFixed(2), r.reason || "", r.status || ""].join("|")

// The refunds table has no unique key. A refund that is already saved exactly like this stays as it is, only new or changed
// ones are added, and the old versions (and doubles from an earlier run) go afterwards.
// shown = per store the ids of every order Shopify gave in this read. Shopify only shows orders of the last 60 days, so the
// refund of an older order isn't in the answer although it is still true: it stays (25 Dec 2026: three Lumé refunds, $115.63,
// were removed from the P&L that way). A newer order id means a newer order: an order that isn't in the answer but is newer
// than the oldest one in it was deleted in Shopify, and its refund goes, like its revenue.
export function refundsSavePlan(fresh: RefundIn[], saved: SavedRefund[], shown: Record<string, string[]> = {}): { insert: RefundOut[]; remove: number[] } {
  const want = new Map(fresh.map(refundRow).map((r) => [refundKey(r), r]))
  const oldest = new Map(Object.entries(shown).map(([store, ids]) => [store, ids.reduce((a, id) => Math.min(a, Number(id) || Infinity), Infinity)]))
  const answered = new Set(fresh.map((r) => `${r.store}|${r.order_id}`))
  for (const [store, ids] of Object.entries(shown)) for (const id of ids) answered.add(`${store}|${id}`)
  const tooOld = (s: SavedRefund) => !answered.has(`${s.store}|${s.order_id}`) && !(Number(s.order_id) > (oldest.get(s.store) ?? Infinity))
  const remove: number[] = []
  const kept = new Set<string>()
  for (const s of saved) {
    const k = refundKey(s)
    if ((want.has(k) || tooOld(s)) && !kept.has(k)) kept.add(k)
    else remove.push(s.id)
  }
  return { insert: Array.from(want).filter(([k]) => !kept.has(k)).map(([, r]) => r), remove }
}
