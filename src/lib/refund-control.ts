// Refund control (server): approval rule, Shopify check of logged refunds, open disputes.
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"
import { openOnes, openOnesFor } from "@/lib/dispute-rules"
import { discountOnRefunded, onlyTheDiscount, type ShopRefund } from "@/lib/refund-rows"

// Status for a new or edited refund. No approval step (9 Dec 2026): CS logs, the Owner does every refund
// in Shopify himself. Only a threat is flagged, so the Owner refunds that one in full first.
// (amountEur is kept in the signature for the callers; old rows can still be "waiting"/"approved".)
export function approvalFor(_amountEur: number | null, threat: boolean, current?: string | null): string {
  if (current === "approved" || current === "rejected") return current
  return threat ? "flagged" : "not_needed"
}

const API = "2024-10"

async function tokenFor(store: string) {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) return null
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  return token ? { domain: cfg.domain, token } : null
}

// One Shopify GraphQL question; null = no (complete) answer
async function ask(store: string, query: string, variables: Record<string, unknown>) {
  const t = await tokenFor(store).catch(() => null)
  if (!t) return null
  const res = await fetch(`https://${t.domain}/admin/api/${API}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": t.token },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  }).catch(() => null)
  if (!res?.ok) return null
  const j = await res.json().catch(() => null)
  return j?.data && !j.errors?.length ? j.data : null
}

// Open bank disputes on an order. Open = still to be decided. null = could not check (no login, no answer, an error):
// that used to be an empty list, so a refund on a disputed order went through (audit, 22 Dec 2026).
export async function openDisputes(store: string, orderId: string): Promise<{ status: string; type: string }[] | null> {
  const d = await ask(store, `query($id: ID!) { order(id: $id) { disputes { status initiatedAs } } }`, { id: `gid://shopify/Order/${orderId}` })
  return Array.isArray(d?.order?.disputes) ? openOnes(d.order.disputes) : null
}

// The same for an order Shopify doesn't give us (older than 60 days): looked up by its number in the store's Shopify
// Payments disputes. A store without Shopify Payments has none there.
export async function openDisputesByNumber(store: string, orderDigits: string): Promise<{ status: string; type: string }[] | null> {
  const nodes: Parameters<typeof openOnesFor>[0] = []
  let after: string | null = null
  for (let page = 0; page < 10; page++) {
    const d: { shopifyPaymentsAccount?: { disputes?: { nodes: typeof nodes; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null } | null =
      await ask(store, `query($after: String) { shopifyPaymentsAccount { disputes(first: 100, after: $after) { nodes { status type order { name } } pageInfo { hasNextPage endCursor } } } }`, { after })
    if (d?.shopifyPaymentsAccount === null) return []
    const list = d?.shopifyPaymentsAccount?.disputes
    if (!list) return null
    nodes.push(...list.nodes)
    if (!list.pageInfo.hasNextPage) return openOnesFor(nodes, orderDigits)
    after = list.pageInfo.endCursor
  }
  return null
}

// What Shopify refunded on an order: the order's total refunded (the same number the Shopify admin and
// the refund import use, so it also counts refunds paid outside Shopify Payments: Whop sync, PayPal,
// manual), plus refunds that are still PENDING ("Refund pending" in the Shopify admin, e.g. a Whop
// refund that is still processing). Both in the shop currency and in the customer's currency, because
// CS sometimes logs the amount the customer saw (e.g. AUD on a USD shop).
type Money = { shopMoney: { amount: string }; presentmentMoney?: { amount: string } }
export type ShopifyRefundState = { total: number; totalCustomer: number; pending: number; pendingCustomer: number; lastAt: string | null; orderTotal: number | null; orderTotalCustomer: number | null }
export async function refundedInShopify(store: string, orderId: string): Promise<ShopifyRefundState | null> {
  const t = await tokenFor(store).catch(() => null) // a refused login is no answer, like everywhere here
  if (!t) return null
  const M = "{ shopMoney { amount } presentmentMoney { amount } }"
  const question = () => fetch(`https://${t.domain}/admin/api/${API}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": t.token },
    body: JSON.stringify({
      query: `query($id: ID!) { order(id: $id) { totalRefundedSet ${M} totalPriceSet ${M} refunds(first: 50) { createdAt totalRefundedSet { shopMoney { amount } } } transactions(first: 100) { kind status createdAt amountSet ${M} } } }`,
      variables: { id: `gid://shopify/Order/${orderId}` },
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  }).catch(() => null)
  let res = await question()
  let j = await res?.json().catch(() => null)
  // "Too many questions" isn't an answer: asked again, else a refund just done stays a to-do. The to-do list now checks
  // refunds while its other Shopify reads run (31 Dec 2026)
  const busy = () => res?.status === 429 || (Array.isArray(j?.errors) && j.errors.some((e: { extensions?: { code?: string } }) => e.extensions?.code === "THROTTLED"))
  for (let n = 0; n < 3 && busy(); n++) {
    await new Promise((r) => setTimeout(r, 1500))
    res = await question()
    j = await res?.json().catch(() => null)
  }
  if (!res?.ok) return null
  const o = j?.data?.order
  if (!o) return null
  const num = (m: Money | undefined, k: "shopMoney" | "presentmentMoney") => parseFloat(m?.[k]?.amount || "") || 0
  const r2 = (n: number) => Math.round(n * 100) / 100
  let lastAt: string | null = null
  for (const r of (o.refunds || []) as { createdAt: string; totalRefundedSet: Money }[]) {
    if (num(r.totalRefundedSet, "shopMoney") > 0 && (!lastAt || r.createdAt > lastAt)) lastAt = r.createdAt
  }
  let pending = 0, pendingCustomer = 0
  for (const tx of (o.transactions || []) as { kind: string; status: string; createdAt: string; amountSet: Money }[]) {
    if (tx.kind !== "REFUND" || tx.status !== "PENDING") continue
    pending += num(tx.amountSet, "shopMoney")
    pendingCustomer += num(tx.amountSet, "presentmentMoney")
    if (!lastAt || tx.createdAt > lastAt) lastAt = tx.createdAt
  }
  const orderTotal = num(o.totalPriceSet, "shopMoney")
  const orderTotalCustomer = num(o.totalPriceSet, "presentmentMoney")
  return {
    total: r2(num(o.totalRefundedSet, "shopMoney")), totalCustomer: r2(num(o.totalRefundedSet, "presentmentMoney")),
    pending: r2(pending), pendingCustomer: r2(pendingCustomer), lastAt,
    orderTotal: orderTotal > 0 ? orderTotal : null, orderTotalCustomer: orderTotalCustomer > 0 ? orderTotalCustomer : null,
  }
}

// The refunds of one order with their items (list price and price paid). null = no answer
async function refundItems(store: string, orderId: string): Promise<ShopRefund[] | null> {
  const t = await tokenFor(store).catch(() => null)
  if (!t) return null
  const res = await fetch(`https://${t.domain}/admin/api/${API}/orders/${orderId}/refunds.json?limit=250&fields=id,refund_line_items,transactions`, {
    headers: { "X-Shopify-Access-Token": t.token }, cache: "no-store", signal: AbortSignal.timeout(10000),
  }).catch(() => null)
  const j = res?.ok ? await res.json().catch(() => null) : null
  return Array.isArray(j?.refunds) ? j.refunds : null
}

const r2 = (n: number) => Math.round(n * 100) / 100

type RefundRow = {
  id: number
  store: string
  shopify_order_id: string | null
  amount: number
  approval_status: string
  shopify_status: string
  created_at: string
  refund_date: string
}

// Compare logged refunds with Shopify. All logged refunds on the same order are added up,
// so two partial refunds on one order are checked together.
// Shopify is the truth: when an order was refunded there (also by hand, also while the refund
// still waited for the Owner), the refund becomes "refunded" with Shopify's date and amount.
// A waiting refund with nothing refunded yet stays waiting (the money shouldn't have gone out).
// opts.ids: only these rows (the home to-dos recheck the refunds they would show, owner 17 Dec 2026: "this is already
// done... should be synced automatically to the full dashboard"); opts.olderThanMin: skip rows checked more recently.
export async function checkRefunds(limit = 40, opts: { ids?: number[]; olderThanMin?: number } = {}): Promise<{ checked: number; notRefunded: number; refunded: number; noAnswer: number }> {
  const db = getServiceClient()
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10)
  if (opts.ids && !opts.ids.length) return { checked: 0, notRefunded: 0, refunded: 0, noAnswer: 0 }
  let q = db
    .from("cs_refunds")
    .select("id,store,shopify_order_id,amount,approval_status,shopify_status,created_at,refund_date")
    .gte("refund_date", since)
    .neq("shopify_status", "refunded")
  if (opts.ids) q = q.in("id", opts.ids)
  if (opts.olderThanMin) q = q.or(`shopify_checked_at.is.null,shopify_checked_at.lt.${new Date(Date.now() - opts.olderThanMin * 60000).toISOString()}`)
  const { data, error: readError } = await q
    .order("shopify_checked_at", { ascending: true, nullsFirst: true }) // least recently checked first
    .limit(limit)
  // A failed read is an error for the caller, not "nothing to check" saved as a good run (audit, 22 Dec 2026)
  if (readError) throw new Error(`refund log: ${readError.message}`)
  const rows = (data || []) as RefundRow[]
  let notRefunded = 0
  let refunded = 0
  let noAnswer = 0
  const now = () => new Date().toISOString()
  const byOrder = new Map<string, RefundRow[]>()
  for (const r of rows) {
    if (!r.shopify_order_id) {
      await db.from("cs_refunds").update({ shopify_status: "no_order", shopify_checked_at: now() }).eq("id", r.id)
      continue
    }
    const k = `${r.store}::${r.shopify_order_id}`
    byOrder.set(k, [...(byOrder.get(k) || []), r])
  }
  const entries = Array.from(byOrder.entries())
  // 6 orders at a time keeps Shopify's rate limit happy and the page check under a minute
  for (let i = 0; i < entries.length; i += 6) {
    await Promise.all(entries.slice(i, i + 6).map(async ([k, list]) => {
      const [store, orderId] = k.split("::")
      const s = await refundedInShopify(store, orderId)
      if (!s) {
        // No answer (login refused, or an order Shopify no longer shows): the status stays, only the next rows get their
        // turn. One store without a login stopped the whole run, and these rows stayed first in line (31 Dec 2026)
        noAnswer += list.length
        await db.from("cs_refunds").update({ shopify_checked_at: now() }).in("id", list.map((r) => r.id))
        return
      }
      // everything logged on this order except rejected refunds
      const { data: all, error } = await db.from("cs_refunds").select("amount,approval_status").eq("store", store).eq("shopify_order_id", orderId)
      // Not read = 0 logged, so any small payment marked the refund as paid for good. Checked again next run (audit, 22 Dec 2026)
      if (error || !all?.length) return
      const logged = all
        .filter((x: { approval_status: string }) => x.approval_status !== "rejected")
        .reduce((a: number, x: { amount: number }) => a + (Number(x.amount) || 0), 0)
      // Never expect more back than the order was worth (e.g. the same refund logged twice).
      // Covered = enough refunded in the shop currency OR in the customer's currency (CS may log either).
      const covers = (got: number, orderTotal: number | null) => got > 0 && got >= (orderTotal ? Math.min(logged, orderTotal) : logged) - 0.01
      let done = covers(s.total, s.orderTotal) || covers(s.totalCustomer, s.orderTotalCustomer)
      let withPending = covers(s.total + s.pending, s.orderTotal) || covers(s.totalCustomer + s.pendingCustomer, s.orderTotalCustomer)
      // Less refunded than logged: only the order's discount on those items? Then the customer has everything back
      let discount = 0
      if (!done && !withPending && s.total + s.pending > 0) {
        const items = (await refundItems(store, orderId)) || []
        for (const [kind, got, sent] of [["shop_money", s.total, s.total + s.pending], ["presentment_money", s.totalCustomer, s.totalCustomer + s.pendingCustomer]] as const) {
          const off = discountOnRefunded(items, kind)
          if (!onlyTheDiscount(logged, sent, off)) continue
          withPending = true
          done = sent - got < 0.01
          discount = off
          break
        }
      }
      for (const r of list) {
        // pending: the refund is in Shopify but still processing; it stays in the check until it goes through
        const base = { shopify_refunded: done || !(s.pending > 0) ? s.total : r2(s.total + s.pending), shopify_refunded_at: s.lastAt, shopify_checked_at: now() }
        const waiting = r.approval_status === "rejected"
        let status: string
        if (done) status = "refunded"
        else if (s.pending > 0 && withPending) status = "pending"
        else if (s.total > 0 || s.pending > 0) status = "partial"
        else if (waiting) status = "checking" // rejected: not supposed to be refunded
        else status = Date.now() - Date.parse(r.created_at) < 2 * 3600000 ? "checking" : "not_refunded" // 2h grace
        const upd: Record<string, unknown> = { ...base, shopify_status: status }
        // Refunded in Shopify while still waiting for the Owner: the decision was made in Shopify.
        if (status === "refunded" && r.approval_status === "waiting") {
          upd.approval_status = "approved"
          upd.approved_by = "Refunded in Shopify"
          upd.approved_at = s.lastAt || now()
        }
        if (status === "refunded") refunded++
        if (status === "not_refunded") notRefunded++
        await db.from("cs_refunds").update(upd).eq("id", r.id)
        if (status === "refunded" && discount) {
          await db.from("cs_refund_history").insert({ refund_id: r.id, changed_by: "Shopify check", action: "verified", changes: { note: `Logged ${logged.toFixed(2)} is the price before the discount of ${discount.toFixed(2)}. The customer paid ${(logged - discount).toFixed(2)} and got all of it back.` } })
        }
        if (upd.approval_status) {
          await db.from("cs_refund_history").insert({ refund_id: r.id, changed_by: "Shopify check", action: "approved", changes: { approval_status: ["waiting", "approved"], note: "Refunded in Shopify" } })
        }
      }
    }))
  }
  const result = { checked: rows.length - noAnswer, notRefunded, refunded, noAnswer }
  await db.from("sync_status").upsert({ key: "refund-check", ran_at: now(), ok: true, result }, { onConflict: "key" })
  return result
}

// When the Shopify check last ran (null before the first run or without the table).
export async function lastRefundSync(): Promise<{ ran_at: string; result: Record<string, unknown> } | null> {
  const { data } = await getServiceClient().from("sync_status").select("ran_at,result").eq("key", "refund-check").maybeSingle()
  return (data as { ran_at: string; result: Record<string, unknown> } | null) || null
}
