import { NextRequest, NextResponse } from "next/server"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"
import { disputeId, evidenceSent, isBusyError, NOT_ACTIVE } from "@/lib/dispute-rules"
import { whopOpenDisputes } from "@/lib/whop-risk"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const API = "2026-10"

export type Dispute = {
  key: string // `${store}:${id}`
  store: string
  id: string
  type: "CHARGEBACK" | "INQUIRY" | string
  status: string // NEEDS_RESPONSE, UNDER_REVIEW, CHARGE_REFUNDED, ACCEPTED, WON, LOST
  reason: string | null
  network_reason_code: string | null
  amount: number | null
  currency: string | null
  initiated_at: string | null
  evidence_due_by: string | null
  evidence_sent_on: string | null
  finalized_on: string | null
  order_name: string | null
  order_id: string | null
  admin_url: string | null
  source: "payments" | "orders"
  // our case notes (dispute_cases)
  decision: string | null
  evidence: Record<string, boolean>
  note: string | null
  submitted_at: string | null
  evidence_sent?: boolean // nothing left to send (evidenceSent): the page, the to-do, Slack and Workflows all go by this one
}

type Gql = { data?: Record<string, unknown>; errors?: { message: string; extensions?: { code?: string } }[] }

// All stores together must answer within the 45 seconds the to-do list waits for this route
const STORE_MS = 40_000

// A busy or silent Shopify is asked once more, at most 10 seconds each time, so one 429 doesn't empty a store's disputes
// (audit, 22 Dec 2026). Never throws: no answer is an error text, like every other error here.
async function gql(domain: string, token: string, until: number, query: string, variables: Record<string, unknown> = {}): Promise<Gql> {
  for (let attempt = 0; ; attempt++) {
    const left = until - Date.now()
    if (left < 500) return { errors: [{ message: "Shopify didn't answer in time" }] }
    let out: Gql
    let busy = true
    try {
      const res = await fetch(`https://${domain}/admin/api/${API}/graphql.json`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
        cache: "no-store",
        signal: AbortSignal.timeout(Math.min(10_000, left)),
      })
      out = res.ok ? await res.json() : { errors: [{ message: `HTTP ${res.status}` }] }
      busy = res.ok ? !!out.errors?.some((e) => e.extensions?.code === "THROTTLED" || /throttled/i.test(e.message)) : res.status === 429 || res.status >= 500
    } catch {
      out = { errors: [{ message: "Shopify didn't answer" }] }
    }
    if (!busy || attempt >= 1) return out
    await new Promise((r) => setTimeout(r, 1500))
  }
}

const PAYMENTS_Q = `query($after: String) { shopifyPaymentsAccount { disputes(first: 100, after: $after) { nodes {
  id status type initiatedAt evidenceDueBy evidenceSentOn finalizedOn
  amount { amount currencyCode } reasonDetails { reason networkReasonCode }
  order { id name }
} pageInfo { hasNextPage endCursor } } } }`

const ORDERS_Q = `query($q: String!, $after: String) { orders(first: 250, query: $q, after: $after, sortKey: CREATED_AT, reverse: true) {
  nodes { id name createdAt disputes { id initiatedAs status } }
  pageInfo { hasNextPage endCursor }
} }`

async function storeDisputes(store: string, since: string) {
  const cfg = SHOPIFY_STORES[store]
  const until = Date.now() + STORE_MS
  const token = await getShopifyToken(cfg.domain, cfg.envKey).catch(() => null)
  if (!token) return { store, disputes: [] as Dispute[], orders90d: null as number | null, source: null, error: "no Shopify token" }
  const admin = cfg.domain.replace(".myshopify.com", "")
  const adminUrl = (orderGid?: string | null) => (orderGid ? `https://admin.shopify.com/store/${admin}/orders/${orderGid.split("/").pop()}` : null)

  type Acct = { disputes?: { nodes: Record<string, unknown>[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null | undefined
  const [count, p] = await Promise.all([
    gql(cfg.domain, token, until, `query($q: String!) { ordersCount(query: $q, limit: null) { count } }`, { q: `created_at:>=${since}` }),
    gql(cfg.domain, token, until, PAYMENTS_Q, { after: null }),
  ])
  const orders90d = (count.data?.ordersCount as { count?: number } | undefined)?.count ?? null

  // 1) Shopify Payments disputes (needs read_shopify_payments_disputes)
  const acct = p.data?.shopifyPaymentsAccount as Acct
  if (!p.errors?.length && acct?.disputes) {
    const nodes = [...acct.disputes.nodes]
    // The next pages of 100 (it stopped at the first 100). A page that fails = the list isn't complete, and says so.
    let next = acct.disputes.pageInfo, cut: string | null = null
    for (let page = 1; next.hasNextPage && !cut; page++) {
      const more = page < 20 ? await gql(cfg.domain, token, until, PAYMENTS_Q, { after: next.endCursor }) : null
      const d = (more?.data?.shopifyPaymentsAccount as Acct)?.disputes
      if (!d || more?.errors?.length) { cut = `only the first ${nodes.length} disputes were read: ${more?.errors?.[0]?.message || "no answer"}`; break }
      nodes.push(...d.nodes)
      next = d.pageInfo
    }
    const disputes: Dispute[] = nodes.map((d) => {
      const order = d.order as { id: string; name: string } | null
      const amount = d.amount as { amount: string; currencyCode: string } | null
      const reason = d.reasonDetails as { reason: string; networkReasonCode: string | null } | null
      return {
        key: `${store}:${d.id}`, store, id: String(d.id), type: String(d.type), status: String(d.status),
        reason: reason?.reason || null, network_reason_code: reason?.networkReasonCode || null,
        amount: amount ? Number(amount.amount) : null, currency: amount?.currencyCode || null,
        initiated_at: (d.initiatedAt as string) || null, evidence_due_by: (d.evidenceDueBy as string) || null,
        evidence_sent_on: (d.evidenceSentOn as string) || null, finalized_on: (d.finalizedOn as string) || null,
        order_name: order?.name || null, order_id: order?.id || null, admin_url: adminUrl(order?.id),
        source: "payments", decision: null, evidence: {}, note: null, submitted_at: null,
      }
    })
    return { store, disputes, orders90d, source: "payments" as const, error: cut }
  }
  // Store without Shopify Payments: the account is null and there is nothing to list
  if (!p.errors?.length && acct === null) return { store, disputes: [], orders90d, source: "payments" as const, error: NOT_ACTIVE }

  // 2) Fallback: dispute status on each order of the last 90 days (read_orders)
  const disputes: Dispute[] = []
  let after: string | null = null
  for (let page = 0; page < 8; page++) {
    const r = await gql(cfg.domain, token, until, ORDERS_Q, { q: `created_at:>=${since}`, after })
    if (r.errors?.length) return { store, disputes, orders90d, source: "orders" as const, error: r.errors[0].message }
    const o = r.data?.orders as { nodes: { id: string; name: string; createdAt: string; disputes: { id: string; initiatedAs: string; status: string }[] }[]; pageInfo: { hasNextPage: boolean; endCursor: string } }
    for (const n of o.nodes) for (const d of n.disputes || []) {
      // The same id as Shopify Payments gives, so our saved decision and "Evidence sent" are found here too (audit, 22 Dec 2026)
      const id = disputeId(d.id)
      disputes.push({
        key: `${store}:${id}`, store, id, type: d.initiatedAs, status: d.status,
        reason: null, network_reason_code: null, amount: null, currency: null, initiated_at: n.createdAt,
        evidence_due_by: null, evidence_sent_on: null, finalized_on: null, order_name: n.name, order_id: n.id,
        admin_url: adminUrl(n.id), source: "orders", decision: null, evidence: {}, note: null, submitted_at: null,
      })
    }
    if (!o.pageInfo.hasNextPage) break
    after = o.pageInfo.endCursor
  }
  let detailError = ""
  // Details per dispute by id (needs only read_shopify_payments_disputes, not the payments account scope)
  for (const d of disputes) {
    const r = await gql(cfg.domain, token, until, `query($id: ID!) { dispute(id: $id) {
      id status type initiatedAt evidenceDueBy evidenceSentOn finalizedOn
      amount { amount currencyCode } reasonDetails { reason networkReasonCode }
    } }`, { id: d.id })
    const x = r.data?.dispute as Record<string, unknown> | null | undefined
    if (!x) { if (r.errors?.length) detailError = r.errors[0].message; continue }
    const amount = x.amount as { amount: string; currencyCode: string } | null
    const reason = x.reasonDetails as { reason: string; networkReasonCode: string | null } | null
    d.status = String(x.status || d.status)
    d.type = String(x.type || d.type)
    d.reason = reason?.reason || null
    d.network_reason_code = reason?.networkReasonCode || null
    d.amount = amount ? Number(amount.amount) : null
    d.currency = amount?.currencyCode || null
    d.initiated_at = (x.initiatedAt as string) || d.initiated_at
    d.evidence_due_by = (x.evidenceDueBy as string) || null
    d.evidence_sent_on = (x.evidenceSentOn as string) || null
    d.finalized_on = (x.finalizedOn as string) || null
  }
  // Shopify Payments was only busy: the orders of 90 days miss an older order's dispute, so say it (audit, 22 Dec 2026)
  const busy = p.errors?.[0]?.message
  if (isBusyError(busy)) return { store, disputes, orders90d, source: "orders" as const, error: `only orders of the last 90 days were read: ${busy}` }
  if (disputes.some((d) => d.amount != null) || !disputes.length) return { store, disputes, orders90d, source: "orders" as const, error: null }
  const why = detailError || p.errors?.[0]?.message || ""
  return { store, disputes, orders90d, source: "orders" as const, error: why ? `dispute details unavailable: ${why.slice(0, 220)}` : null }
}

export async function GET() {
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10)
  const [results, whop] = await Promise.all([
    Promise.all(Object.keys(SHOPIFY_STORES).map((s) => storeDisputes(s, since).catch((e) => ({ store: s, disputes: [] as Dispute[], orders90d: null, source: null, error: e instanceof Error ? e.message : String(e) })))),
    whopOpenDisputes(),
  ])
  // Without our saved cases every answered dispute would look unanswered again, so a failed read is an error (audit, 22 Dec 2026)
  const { data: cases, error: casesError } = await getServiceClient().from("dispute_cases").select("*").order("updated_at", { ascending: false })
  if (casesError) return NextResponse.json({ error: `our saved dispute decisions could not be read (${casesError.message})` }, { status: 500 })
  // Cases saved under the order's id of the dispute count too; the newest one wins
  const cmap = new Map((cases || []).reverse().map((c: { store: string; dispute_id: string }) => [`${c.store}:${disputeId(c.dispute_id)}`, c]))
  const disputes = results.flatMap((r) => r.disputes).map((d) => {
    const c = cmap.get(d.key) as { decision: string | null; evidence: Record<string, boolean>; note: string | null; submitted_at: string | null } | undefined
    const x = c ? { ...d, decision: c.decision, evidence: c.evidence || {}, note: c.note, submitted_at: c.submitted_at } : d
    return { ...x, evidence_sent: evidenceSent(x) }
  })
  disputes.sort((a, b) => (a.evidence_due_by || "9999").localeCompare(b.evidence_due_by || "9999") || (b.initiated_at || "").localeCompare(a.initiated_at || ""))
  return NextResponse.json({
    disputes,
    stores: results.map((r) => ({ store: r.store, source: r.source, orders90d: r.orders90d, disputes90d: r.disputes.filter((d) => (d.initiated_at || "") >= since).length, error: r.error })),
    whop, // open disputes per Whop account: Shopify doesn't have these
    fetchedAt: new Date().toISOString(),
  })
}

// PATCH { store, dispute_id, order_number?, decision?, evidence?, note?, submitted? }
export async function PATCH(req: NextRequest) {
  const b = await req.json()
  if (!b.store || !b.dispute_id) return NextResponse.json({ error: "store and dispute_id required" }, { status: 400 })
  const row: Record<string, unknown> = {
    store: String(b.store),
    dispute_id: disputeId(String(b.dispute_id)),
    order_number: b.order_number || null,
    decision: ["fight", "accept", "refund_inquiry"].includes(b.decision) ? b.decision : null,
    evidence: b.evidence && typeof b.evidence === "object" ? b.evidence : {},
    note: typeof b.note === "string" ? b.note.slice(0, 2000) : null,
    updated_at: new Date().toISOString(),
  }
  if (b.submitted === true) row.submitted_at = new Date().toISOString()
  if (b.submitted === false) row.submitted_at = null
  const { data, error } = await getServiceClient().from("dispute_cases").upsert(row, { onConflict: "store,dispute_id" }).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}
