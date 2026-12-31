// The COG of refunded orders, asked back from the supplier (server only). Owner, 24 Dec 2026: "this should be COG need to be
// recovered. Add all refunds, sent a message in Slack about it that we need COG refunded also".
// A full refund whose parcel can still be stopped gets its own message at once (refund-cancel.ts). Every other refund, and
// one they can't stop, goes on that week's "Supplier credits" message (case-sources.ts syncCreditCases, every 2 hours) for
// exactly what they billed: ShipGoods' live bills, matched on Shopify's own order id, or USAdrop's invoice. Already paid
// back or never billed = nothing is asked. The rules and the words: refund-cancel-rules.ts.
// Shopify only shows orders of the last 60 days. An older one is checked with Shopify's refunds as we saved them (savedPart).
import { getServiceClient } from "@/lib/supabase"
import { SHOPIFY_STORES, STOPPED_STORES } from "@/lib/constants"
import { selectAll } from "@/lib/opportunity-db"
import { readInvoiceOrders } from "@/lib/usadrop-invoices"
import { IMPORTED_BY } from "@/lib/refund-rows"
import { patchCase, type Case, type Supplier } from "@/lib/slack-cases"
import { cancelKey } from "@/lib/supplier-cancels"
import { loadCogStates, readOrders, shipgoodsBills, COG_KEY } from "@/lib/refund-cancel"
import { billOf, billedLines, cogAnswer, cogClaim, cogInfo, justAgreed, refundIsOld, refundPart, refundState, refundsToCheck, savedPart, type CogBill, type CogInfo, type CogState, type RefundedOrder, type RefundIn, type RefundPart, type SavedLog } from "@/lib/refund-cancel-rules"

const SINCE = "2026-10-01" // the first refund in the log is of 3 Oct 2026
const DAY = 86400_000
// "Not billed" from before this day was read from the order's UTC day, a day too late for a bill of the evening before
// (#119958): looked at once more
const BILL_DAY_FIXED = "2026-12-25"
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export type CogClaim = { supplier: Supplier; store: string; order: string; shopify_id: string; part: RefundPart; bill: CogBill; amount: number | null; on: string; from: string; bill_ids: string[]; own: Case | null }
type LogRow = SavedLog & { id: number; store: string; shopify_order_id: string; refund_date: string; approval_status: string | null }

const ownCases = async (db: ReturnType<typeof getServiceClient>) => {
  const rows = await selectAll<Case>(db, "slack_cases", "*", (q) => q.eq("kind", "change"), "id")
  return new Map(rows.filter((c) => c.data?.cog && c.store && c.order_number).map((c) => [cancelKey(c.store!, c.order_number!), c]))
}

// listed = orders ("store|number") whose COG is on a credits message already
export async function cogClaims(listed: Set<string>): Promise<{ claims: CogClaim[]; asked: Set<string>; none: Set<string>; unread: Set<string>; errors: string[] }> {
  const db = getServiceClient()
  const errors: string[] = []
  const [shopRows, logRows, before, own] = await Promise.all([
    selectAll<RefundIn & { reason: string | null }>(db, "refunds", "id,store,order_id,amount,date,reason", (q) => q.eq("source", "shopify").gte("date", SINCE), "id"),
    selectAll<LogRow>(db, "cs_refunds", "id,store,shopify_order_id,amount,refund_date,approval_status,order_number,order_total,shopify_refunded,shopify_status,reason_note,logged_by,items", (q) => q.not("shopify_order_id", "is", null).gte("refund_date", SINCE), "id"),
    loadCogStates(), ownCases(db),
  ])
  // Shopify's refunds are saved since 26 Oct 2026; an older one is only in the refund log. Both are read in Shopify below
  const known = new Set(shopRows.map((r) => `${r.store}|${r.order_id}`))
  const rows = [...shopRows, ...logRows.filter((r) => r.approval_status !== "rejected" && !known.has(`${r.store}|${r.shopify_order_id}`))
    .map((r) => ({ store: r.store, order_id: String(r.shopify_order_id), amount: r.amount, date: r.refund_date }))].filter((r) => !STOPPED_STORES[r.store])
  const dates = new Map<string, string>() // the newest refund of each order
  for (const r of rows) { const k = `${r.store}|${r.order_id}`; if (r.date > (dates.get(k) || "")) dates.set(k, r.date) }
  // Settled = not read again, unless another refund was added. Not billed 30 days after the refund = it never will be
  const settled = (k: string, x: CogState) => x.s === "kept" || x.s === "back" || x.s === "refused" || x.s === "old" || listed.has(cancelKey(k.split("|")[0], x.order))
    || (x.s === "unbilled" && !!x.billed) || (x.s === "unbilled" && x.at >= BILL_DAY_FIXED && Date.now() - Date.parse(dates.get(k) || x.at) > 30 * DAY)
  const todo = refundsToCheck(rows, Object.fromEntries(Object.entries(before).filter(([k, x]) => settled(k, x)).map(([k, x]) => [k, x.sig])))
  const next: Record<string, CogState> = Object.fromEntries(Object.entries(before).filter(([k]) => dates.has(k)))
  const claims: CogClaim[] = []
  // Every order that waits for an answer on its own message, also when Shopify can't be read below
  const asked = new Set(Array.from(own.entries()).filter(([, c]) => cogAnswer(c) === "waiting").map(([k]) => k))
  const unread = new Set<string>() // stores whose refunds couldn't be checked this run
  if (todo.length) {
    const shop = await readOrders(todo)
    for (const s of shop.unread) { unread.add(s); errors.push(`${s}: Shopify didn't answer, its refunds are checked next run`) }
    // Asked, but not in the answer = Shopify doesn't show it anymore. A refund of the last days is never one of those
    const shown = new Set(shop.orders.map(({ store, o }) => `${store}|${o.legacyResourceId}`))
    const gone = todo.filter((t) => !shown.has(t.key) && !shop.unread.includes(t.store) && SHOPIFY_STORES[t.store] && /^\d+$/.test(t.order_id) && (before[t.key] || refundIsOld(dates.get(t.key)!)))
    const logOf = (k: string) => logRows.filter((r) => r.approval_status !== "rejected" && `${r.store}|${r.shopify_order_id}` === k)
    const parts: { store: string; id: string; name: string; o?: RefundedOrder; part?: RefundPart | null }[] = [
      ...shop.orders.map(({ store, o }) => ({ store, id: String(o.legacyResourceId), name: o.name, o, part: refundPart(o) })),
      ...gone.map((t) => ({ store: t.store, id: t.order_id, name: before[t.key]?.order || logOf(t.key).find((r) => r.order_number)?.order_number || "" })),
    ]
    // When an old order was placed isn't known anymore: its bill is from the 60 days before the refund
    const first = [...parts.filter((x) => x.o && x.part).map((x) => x.o!.createdAt || SINCE), ...gone.map((t) => new Date(Date.parse(dates.get(t.key)!) - 60 * DAY).toISOString())].sort()[0]
    // A list that can't be read = no answer this run, never "not billed"
    const [bills, invoices] = !first ? [null, null] : await Promise.all([
      shipgoodsBills(first).catch((e) => { errors.push(`ShipGoods bills of refunded orders: ${errText(e)}`); return null }),
      readInvoiceOrders().then((r) => r.orders).catch((e) => { errors.push(`USAdrop invoices of refunded orders: ${errText(e)}`); return null }),
    ])
    const sigs = new Map(todo.map((t) => [t.key, t.sig]))
    for (const { store, id: shopifyId, name, o, part: read } of parts) {
      const k = `${store}|${shopifyId}`, id = cancelKey(store, name), was = o ? undefined : before[k]
      let part = read
      const save = (s: CogState["s"], x: Partial<CogState> = {}) => { next[k] = { sig: sigs.get(k)!, order: name, s, ...(part ? { full: part.full } : {}), ...x, at: new Date().toISOString() } }
      if (o && !part) { save("kept"); continue }
      if (!bills || !invoices) { unread.add(store); continue }
      // Whoever billed it is asked: an order from the days of the switch can be on the old supplier's bill
      const sg = bills.get(shopifyId)
      const inv = sg ? undefined : invoices.find((x) => cancelKey(x.store, x.order_key) === id && x.billed_usd > 0)
      const bill = sg ? billOf(sg) : inv ? { billed: inv.billed_usd, back: 0, lines: (inv.lines || []).map((l) => ({ title: l.title, qty: l.qty, cost: l.unit_usd * l.qty })) } : null
      const numbers = bill ? { billed: bill.billed, back: bill.back } : {}
      if (!o) {
        // What Shopify said when it still showed the order counts first, then our copy of its refunds
        const saved = was?.full ? { full: true, lines: billedLines(bill) } : was?.full === false ? "unknown" : savedPart(logOf(k), shopRows.filter((r) => `${r.store}|${r.order_id}` === k), bill, IMPORTED_BY)
        if (saved === "unknown" || !saved || !name) {
          // Their bill can still show the money. Nothing new = what the last check found stays
          if (saved && bill && bill.back > 0.005) save("back", { ...numbers, left: 0 })
          else if (was) next[k] = { ...was, sig: sigs.get(k)! }
          else save(saved ? "old" : "kept", numbers)
          continue
        }
        part = saved
      }
      if (!part) continue
      const step = cogClaim(part, bill), c = own.get(id)
      if (step.state === "paid_back") {
        save("back", { ...numbers, left: 0 })
        // Their bill shows the money: the open question is answered (only its status changes, no new line in Slack)
        if (c && !c.closed_at) await patchCase(c, { status: "resolved", note: `COG refunded: $${bill!.back.toFixed(2)}, seen on the bill` }).catch((e) => errors.push(`${c.title}: ${errText(e)}`))
        continue
      }
      const said = cogAnswer(c)
      if (step.state === "not_billed") { save(said === "refused" ? "refused" : "unbilled", { ...numbers, left: 0 }); continue }
      const left = { ...numbers, left: step.amount }
      if (said !== "open") { save(said === "waiting" ? "asked" : "refused", left); continue }
      if (sg && justAgreed(c)) { save("asked", left); continue }
      // Refunded just now and still on its way: its own message goes by itself (refund-cancel.ts, within minutes)
      const at = o?.transactions.filter((t) => t.kind === "REFUND").map((t) => t.createdAt).sort().pop() || null
      if (o && !c && part.full && !refundIsOld(at) && refundState(o) !== "delivered") continue
      save("claim", left)
      claims.push({ supplier: sg ? "shipgoods" : "usadrop", store, order: name, shopify_id: shopifyId, part, bill: bill!, amount: step.amount, own: c || null,
        on: inv?.file || "", from: sg?.map((r) => r.bill_date).sort()[0] || "", bill_ids: (sg || []).map((r) => String(r.id)) })
    }
  }
  const { error } = await db.from("sync_status").upsert({ key: COG_KEY, ran_at: new Date().toISOString(), ok: !errors.length, result: { orders: next } }, { onConflict: "key" })
  if (error) errors.push(`${COG_KEY}: ${error.message}`)
  // none = nothing to ask: paid back, not billed, or they said no
  return { claims, asked, unread, none: new Set(Object.entries(next).filter(([, x]) => x.s === "back" || x.s === "unbilled" || x.s === "refused").map(([k, x]) => cancelKey(k.split("|")[0], x.order))), errors }
}

// For the Refunds page: what happens with the COG of each refunded order, by "store|Shopify order id". Orders that weren't
// checked yet are looked up by their number (own message). Not readable = an error, the page then keeps its old numbers
export async function cogLookup(): Promise<(store: string, shopify_id: string | null, order: string) => { state: CogState | undefined; info: CogInfo }> {
  const db = getServiceClient()
  const [states, own, credits] = await Promise.all([loadCogStates(), ownCases(db), selectAll<Case>(db, "slack_cases", "id,key,data,closed_at", (q) => q.eq("kind", "credits"), "id")])
  const on = new Map<string, { week: string; closed: boolean }>()
  for (const c of credits) for (const i of (c.data?.items as { key: string; order?: string }[] | undefined) || [])
    if (i.order && /^(cancel|cogpart|refund):/.test(i.key)) on.set(i.order, { week: c.key.split("-W")[1] || "", closed: !!c.closed_at })
  return (store, shopify_id, order) => {
    const state = shopify_id ? states[`${store}|${shopify_id}`] : undefined, id = cancelKey(store, order)
    return { state, info: cogInfo(state, own.get(id), on.get(id)) }
  }
}
