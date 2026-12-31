// Fully refunded orders the supplier wasn't told about (server only). The rules and the Slack words: refund-cancel-rules.ts.
// autoCancelRefunded = by itself, as soon as a refund is seen (live sync, about every 3 minutes, and the 15-minute case run).
// refundsToCancel = the to-do for what didn't go by itself (reads only), cancelRefunded = its button. All three read Shopify
// first and open one "Cancel" case per order, the same case as stopOrder (slack-lists.ts), so an order never gets two.
import { getServiceClient } from "@/lib/supabase"
import { shopifyGql } from "@/lib/gmc-health"
import { SHOPIFY_STORES, STOPPED_STORES } from "@/lib/constants"
import { loadUsadropSwitch, isUsadropOrderNo } from "@/lib/usadrop-switch"
import { loadSupplierCancels, cancelKey } from "@/lib/supplier-cancels"
import { carrierTracks } from "@/lib/seventeen-track"
import { selectAll } from "@/lib/opportunity-db"
import { openCase, openCases, patchCase, SUPPLIER_NAME, type Case, type Supplier } from "@/lib/slack-cases"
import { refundMadeBy, type OrderEvent } from "@/lib/report-lines"
import { fetchOrderCostItems, type OrderCostItem } from "@/lib/shipgoods"
import { AUTO_DAYS, askedToCancel, billOf, cancelFields, isDispute, paidBack, refundIsOld, refundState, refundsToCheck, type CogState, type RefundedOrder, type RefundIn, type RefundState } from "@/lib/refund-cancel-rules"

export type RefundToCancel = RefundState & { store: string; supplier: string; old: boolean } // old = too long ago to go by itself
type Ref = { store: string; order_id: string; order?: string }

const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
const brand = (s: string) => (s === "LUMEGLASSES" ? "Lumé" : s)
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

const Q = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Order {
    legacyResourceId name test createdAt displayFulfillmentStatus
    totalPriceSet { shopMoney { amount currencyCode } } totalRefundedSet { shopMoney { amount } }
    transactions(first: 30) { kind status createdAt amountSet { shopMoney { amount } } }
    refunds(first: 5) { createdAt note }
    lineItems(first: 20) { nodes { title variantTitle quantity currentQuantity } }
    fulfillments(first: 10) { status displayStatus deliveredAt trackingInfo(first: 5) { number } }
  } }
}`

const EVENTS_Q = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Order { legacyResourceId refunds(first: 5) { createdAt } events(first: 50, reverse: true) { nodes { createdAt message appTitle attributeToApp attributeToUser } } } }
}`
// A refund without a dispute note can still be Disputifier's: the order's own timeline says who made it. Not readable = the
// message just doesn't say "dispute risk"
async function madeByDisputeApp(store: string, order_id: string): Promise<boolean> {
  type N = { refunds: { createdAt: string }[]; events: { nodes: OrderEvent[] } } | null
  const n = (await shopifyGql<{ nodes: N[] }>(store, EVENTS_Q, { ids: [`gid://shopify/Order/${order_id}`] }).catch(() => null))?.nodes?.[0]
  return !!n?.events && n.refunds.some((r) => isDispute(refundMadeBy(r.createdAt, n.events.nodes)))
}

// The orders as Shopify has them now. unread = stores Shopify didn't answer for
export async function readOrders(refs: Ref[]): Promise<{ orders: { store: string; o: RefundedOrder }[]; unread: string[] }> {
  const byStore = new Map<string, Set<string>>()
  for (const r of refs) {
    if (!SHOPIFY_STORES[r.store] || STOPPED_STORES[r.store] || !/^\d+$/.test(String(r.order_id))) continue
    byStore.set(r.store, (byStore.get(r.store) || new Set<string>()).add(String(r.order_id)))
  }
  const unread: string[] = []
  const orders: { store: string; o: RefundedOrder }[] = []
  await Promise.all(Array.from(byStore).map(async ([store, set]) => {
    const ids = Array.from(set).map((id) => `gid://shopify/Order/${id}`)
    try {
      const got: RefundedOrder[] = []
      for (let i = 0; i < ids.length; i += 5) got.push(...(await shopifyGql<{ nodes: (RefundedOrder | null)[] }>(store, Q, { ids: ids.slice(i, i + 5) })).nodes.filter((n): n is RefundedOrder => !!n?.name))
      orders.push(...got.map((o) => ({ store, o })))
    } catch { unread.push(store) }
  }))
  return { orders, unread }
}

// Each order's state now, by "store|id" (an order that isn't refunded in full has none)
async function readStates(refs: Ref[]): Promise<{ states: Map<string, RefundState | "delivered">; unread: string[] }> {
  const { orders, unread } = await readOrders(refs)
  // What the carrier says (17TRACK, read only: no quota), for the parcels Shopify still shows as on the way. No answer =
  // Shopify's own status counts
  const numbers = orders.flatMap(({ o }) => { const s = refundState(o); return s && s !== "delivered" ? s.tracking : [] })
  const tracks = numbers.length ? (await carrierTracks(numbers, false).catch(() => null))?.tracks : null
  const states = new Map<string, RefundState | "delivered">()
  for (const { store, o } of orders) {
    const s = refundState(o, (n) => tracks?.get(n)?.status === "Delivered")
    if (s) states.set(`${store}|${o.legacyResourceId}`, s)
  }
  return { states, unread }
}

// The old supplier's bills by Shopify's own order id (their order numbers miss Lumé's first digit), from the day of the order.
// A day earlier: they date a bill in New York time, so #119958 (2 Nov 01:24 UTC) is on their bill of 1 Nov
export async function shipgoodsBills(from: string): Promise<Map<string, OrderCostItem[]>> {
  const m = new Map<string, OrderCostItem[]>()
  const start = new Date(Date.parse(from.slice(0, 10)) - 86400_000).toISOString().slice(0, 10)
  for (const r of await fetchOrderCostItems(start, new Date().toISOString().slice(0, 10))) if (r.order_id) m.set(String(r.order_id), [...(m.get(String(r.order_id)) || []), r])
  return m
}
// What the check of every refunded order's COG found (refund-cog.ts), by "store|Shopify order id"
export const COG_KEY = "refund-cog"
export async function loadCogStates(): Promise<Record<string, CogState>> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", COG_KEY).maybeSingle()
  if (error) throw new Error(error.message)
  return (data?.result as { orders?: Record<string, CogState> } | null)?.orders || {}
}

const AUTO_KEY = "auto-cancel-refunded"
type AutoState = { seen?: Record<string, string>; paid_back?: string[] }
async function autoState(): Promise<AutoState> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", AUTO_KEY).maybeSingle()
  if (error) throw new Error(error.message)
  return (data?.result as AutoState | null) || {}
}
// Orders the supplier was already asked to cancel, or said it cancelled, or whose whole COG was paid back or asked back on a
// credits message. Not readable = an error, never "nobody was asked"
async function handled(): Promise<Set<string>> {
  const db = getServiceClient()
  const [cases, { set }, cog, auto] = await Promise.all([
    selectAll<Case>(db, "slack_cases", "id,kind,store,order_number,fields,ts,data,closed_at", (q) => q.in("kind", ["change", "credits"]), "id"),
    loadSupplierCancels(), loadCogStates(), autoState(),
  ])
  const onCredits = cases.filter((c) => c.kind === "credits").flatMap((c) => ((c.data?.items as { key: string; order?: string }[] | undefined) || []).filter((i) => i.order && i.key.startsWith("cancel:")).map((i) => i.order!))
  const back = Object.entries(cog).filter(([, x]) => x.s === "back" && x.full).map(([k, x]) => cancelKey(k.split("|")[0], x.order))
  return new Set([...cases.filter(askedToCancel).map((c) => cancelKey(c.store || "", c.order_number || "")), ...Array.from(set), ...onCredits, ...back, ...(auto.paid_back || [])])
}

export async function refundsToCancel(refunds: Ref[]): Promise<{ orders: RefundToCancel[]; unread: string[] }> {
  if (!refunds.length) return { orders: [], unread: [] }
  const [{ states, unread }, done, sw] = await Promise.all([readStates(refunds), handled(), loadUsadropSwitch()])
  const orders = Array.from(states).flatMap(([k, s]) => (s === "delivered" ? [] : [{ ...s, store: k.split("|")[0] }]))
    .filter((s) => !done.has(cancelKey(s.store, s.order)))
    .map((s) => ({ ...s, supplier: SUPPLIER_NAME[supplierOf(sw, s)], old: refundIsOld(s.refunded_at) }))
    // not shipped first: those can still be stopped for free
    .sort((a, b) => Number(b.to_ship) - Number(a.to_ship) || String(b.refunded_at).localeCompare(String(a.refunded_at)))
  return { orders, unread }
}
const supplierOf = (sw: Awaited<ReturnType<typeof loadUsadropSwitch>>, s: { store: string; order: string }): Supplier => (isUsadropOrderNo(sw, s.store, s.order) ? "usadrop" : "shipgoods")

// again = not decided (Shopify or the database didn't answer): the next run tries it again
export type CancelResult = { store: string; order: string; supplier?: string; case_id?: number; error?: string; again?: boolean; paid_back?: boolean }
// Every order is read in Shopify again: only a full refund that isn't delivered goes to the supplier
export async function cancelRefunded(refs: Ref[], by: string): Promise<CancelResult[]> {
  const list = (Array.isArray(refs) ? refs : []).filter((r) => r?.store && r?.order_id).slice(0, 50)
  if (!list.length) throw new Error("No order given")
  const [{ states, unread }, done, sw] = await Promise.all([readStates(list), handled(), loadUsadropSwitch()])
  const out: CancelResult[] = []
  // The old supplier's own bills first: it had paid #1095 back two days before we asked for it (24 Dec 2026)
  const theirs = Array.from(states.values()).flatMap((s) => (s === "delivered" ? [] : [s])).map((s) => ({ s, store: list.find((r) => String(r.order_id) === s.order_id)?.store || "" }))
    .filter(({ s, store }) => supplierOf(sw, { store, order: s.order }) === "shipgoods" && !done.has(cancelKey(store, s.order)))
  const from = theirs.map(({ s }) => s.ordered_at || new Date(Date.now() - 60 * 86400_000).toISOString()).sort()[0]
  const bills = from ? await shipgoodsBills(from).catch(() => null) : null
  for (const r of list) {
    const s = states.get(`${r.store}|${r.order_id}`)
    if (!s || s === "delivered") {
      out.push({ store: r.store, order: r.order || String(r.order_id), again: unread.includes(r.store), error: unread.includes(r.store) ? "Shopify didn't answer, try again" : s ? "already delivered, nothing to stop" : "Shopify doesn't show it as fully refunded" })
      continue
    }
    const sup = supplierOf(sw, { store: r.store, order: s.order })
    const base = { store: r.store, order: s.order, supplier: SUPPLIER_NAME[sup] }
    if (done.has(cancelKey(r.store, s.order))) { out.push({ ...base, error: `${SUPPLIER_NAME[sup]} was already asked` }); continue }
    if (sup === "shipgoods") {
      if (bills && paidBack(billOf(bills.get(s.order_id)))) { out.push({ ...base, paid_back: true, error: "the COG is already paid back" }); continue }
      // A parcel that left can wait a few minutes for their bills; one that can still be stopped can't
      if (!bills && s.on_the_way) { out.push({ ...base, again: true, error: "the supplier's bills can't be read, tried again" }); continue }
    }
    try {
      const n = digits(s.order)
      const cfg = SHOPIFY_STORES[r.store]
      const dispute = s.dispute || await madeByDisputeApp(r.store, s.order_id)
      const { case: c } = await openCase({
        kind: "change", key: `${r.store}|${n}|stop`, supplier: sup, store: r.store, order_number: n,
        title: `Order #${n} (${brand(r.store)}) — Cancel`, fields: cancelFields({ ...s, dispute }, SUPPLIER_NAME[sup]), by,
        data: { refunded: true, cog: true, on_the_way: s.on_the_way, order_id: s.order_id, links: { shopify: `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/orders/${s.order_id}` } },
      })
      out.push(c.closed_at ? { ...base, error: "its cancel case was already closed (Supplier chats)" } : { ...base, case_id: c.id })
      if (!s.on_the_way) await stopAsking(r.store, n).catch(() => null) // not done = the 2-hourly run closes them
    } catch (e) { out.push({ ...base, error: errText(e), again: true }) }
  }
  return out
}
// The order's other open questions ("please ship today", its quote, its address) stop at once: they'd contradict the cancel
async function stopAsking(store: string, n: string) {
  for (const c of await openCases(["not_shipped", "order_quote", "address"]))
    if (c.store === store && digits(c.order_number) === n) await patchCase(c, { status: "refunded", note: "refunded in Shopify" })
}

// Opens the cancel cases of new full refunds; the caller posts them (case-run.ts sendRefundCancels). Anything that can't be
// read is an error and is tried again next run, never "nothing to cancel"
export async function autoCancelRefunded(): Promise<{ checked: number; case_ids: number[]; errors: string[] }> {
  const db = getServiceClient()
  const since = new Date(Date.now() - AUTO_DAYS * 86400_000).toISOString().slice(0, 10)
  const [rows, state] = await Promise.all([
    selectAll<RefundIn>(db, "refunds", "id,store,order_id,amount,date", (q) => q.eq("source", "shopify").gte("date", since), "id"),
    autoState(),
  ])
  const seen = state.seen || {}
  const fresh = refundsToCheck(rows, seen).slice(0, 50)
  if (!fresh.length) return { checked: 0, case_ids: [], errors: [] }
  const done = await cancelRefunded(fresh, "bot")
  const now = new Set(rows.map((r) => `${r.store}|${r.order_id}`))
  const next = Object.fromEntries([...Object.entries(seen).filter(([k]) => now.has(k)), ...fresh.filter((_, i) => !done[i].again).map((f) => [f.key, f.sig])])
  const { error } = await db.from("sync_status").upsert({ key: AUTO_KEY, ran_at: new Date().toISOString(), ok: true, result: { seen: next, paid_back: [...done.filter((d) => d.paid_back).map((d) => cancelKey(d.store, d.order)), ...(state.paid_back || [])].slice(0, 200) } }, { onConflict: "key" })
  return {
    checked: fresh.length, case_ids: done.flatMap((d) => (d.case_id ? [d.case_id] : [])),
    errors: [...done.filter((d) => d.again).map((d) => `${d.order} (${brand(d.store)}): ${d.error}`), ...(error ? [error.message] : [])],
  }
}

// A parcel we asked to stop that was delivered anyway: it can't be cancelled any more and the COG is still open, so it goes
// to Keano (2-hourly run)
export async function deliveredCancels(): Promise<{ delivered: number; errors: string[] }> {
  const open = (await openCases(["change"])).filter((c) => c.data.cog && c.data.on_the_way && c.status !== "waiting_keano" && c.store && c.data.order_id)
  const errors: string[] = []
  let delivered = 0
  if (!open.length) return { delivered, errors }
  const { states, unread } = await readStates(open.map((c) => ({ store: c.store!, order_id: String(c.data.order_id) })))
  for (const c of open) {
    if (unread.includes(c.store!)) { errors.push(`${c.title}: Shopify didn't answer`); continue }
    if (states.get(`${c.store}|${c.data.order_id}`) !== "delivered") continue
    try { await patchCase(c, { set: { "Supplier confirmed": "No: delivered" }, status: "waiting_keano", note: "delivered, COG refund still open" }); delivered++ } catch (e) { errors.push(`${c.title}: ${errText(e)}`) }
  }
  return { delivered, errors }
}
