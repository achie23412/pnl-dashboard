// Whop reserve risk per Whop account (server only). Whop's new risk engine (from 1 Dec 2026, guide updated 4 Dec 2026,
// shared by coach Kevin 10 Dec 2026) re-checks the reserve every 6 hours from dispute and fraud signals relative to
// sales: chargebacks, dispute alerts (Visa RDR / Ethoca / CDRN, auto-refunded; NOT in the dispute rate but they DO
// count toward the reserve) and fraud reports (the VAMP ratio). Also refund rate, withdrawal speed, delivery times,
// sales swings. Whop's guide uses a dispute rate under 0.7% (90 days) as the clean-history line.
// Read only: counts come straight from the Whop API (payments, disputes, dispute_alerts).
import { whopAccounts, whopFetch, fetchWhopBalance, type WhopAccount } from "@/lib/whop"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = Record<string, any>
export type WhopWindow = {
  days: number
  paid: number | null // payments paid in the window (orders)
  refunded: number | null // payments refunded in the window
  disputes: number | null // chargebacks (not inquiries / warnings)
  inquiries: number | null // dispute warnings / inquiries
  alerts: number | null // dispute alerts auto-refunded (RDR / Ethoca / CDRN)
  fraud: number | null // early fraud warnings (TC40 / SAFE): VAMP
  dispute_rate: number | null // disputes ÷ paid
  signal_rate: number | null // (disputes + alerts + fraud) ÷ paid: what the reserve engine looks at
  refund_rate: number | null
}
export type WhopRisk = {
  account: string
  reserve: { currency: string; amount: number }[]
  open_disputes: number | null
  payouts_30d: number | null
  w30: WhopWindow
  w90: WhopWindow
  errors: string[]
}

const since = (days: number) => new Date(Date.now() - days * 86400000).toISOString()

async function total(a: WhopAccount, params: Record<string, string>): Promise<number> {
  const j = await whopFetch<J>("/payments", { account_id: a.accountId, first: "1", include_total_count: "true", ...params }, a.key)
  const n = j.page_info?.total_count
  if (typeof n !== "number") throw new Error("Whop gave no total count for payments")
  return n
}

async function all(a: WhopAccount, path: string, params: Record<string, string>): Promise<J[]> {
  const out: J[] = []
  let after: string | undefined
  for (let i = 0; i < 10; i++) {
    const j = await whopFetch<J>(path, { account_id: a.accountId, first: "100", ...params, ...(after ? { after } : {}) }, a.key)
    out.push(...((j.data as J[]) || []))
    if (!j.page_info?.has_next_page || !j.page_info?.end_cursor) break
    after = j.page_info.end_cursor
  }
  return out
}

const rate = (n: number | null, d: number | null) => (n != null && d ? Math.round((n / d) * 10000) / 100 : null) // in %

export async function whopRiskFor(a: WhopAccount): Promise<WhopRisk> {
  const errors: string[] = []
  const safe = async <T,>(what: string, p: Promise<T>): Promise<T | null> => p.catch((e) => { errors.push(`${what}: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`); return null })
  const [paid30, paid90, ref30, ref90, disputes, alerts, bal] = await Promise.all([
    safe("payments", total(a, { status: "paid", created_after: since(30) })),
    safe("payments", total(a, { status: "paid", created_after: since(90) })),
    safe("refunds", total(a, { refunded_after: since(30) })),
    safe("refunds", total(a, { refunded_after: since(90) })),
    safe("disputes", all(a, "/disputes", { created_after: since(90) })),
    safe("dispute alerts", all(a, "/dispute_alerts", { created_after: since(90) })),
    safe("balance", fetchWhopBalance(a)),
  ])
  const win = (days: number, paid: number | null, refunded: number | null): WhopWindow => {
    const from = since(days)
    const d = disputes?.filter((x) => String(x.created_at) >= from) ?? null
    const al = alerts?.filter((x) => String(x.created_at || x.reported_at) >= from) ?? null
    const chargebacks = d ? d.filter((x) => !x.inquiry && !String(x.status || "").startsWith("warning")).length : null
    const inquiries = d ? d.length - chargebacks! : null
    const fraud = al ? al.filter((x) => x.type === "early_fraud_warning").length : null
    const alertN = al ? al.length - fraud! : null
    return {
      days, paid, refunded, disputes: chargebacks, inquiries, alerts: alertN, fraud,
      dispute_rate: rate(chargebacks, paid),
      signal_rate: chargebacks != null && alertN != null && fraud != null ? rate(chargebacks + alertN + fraud, paid) : null,
      refund_rate: rate(refunded, paid),
    }
  }
  const cut30 = since(30).slice(0, 10)
  return {
    account: a.label,
    reserve: (bal?.balances || []).filter((b) => b.reserve).map((b) => ({ currency: b.currency, amount: Math.round(b.reserve * 100) / 100 })),
    open_disputes: disputes ? disputes.filter((x) => ["needs_response", "warning_needs_response", "under_review", "warning_under_review"].includes(String(x.status))).length : null,
    payouts_30d: bal ? bal.recent_payouts.filter((p) => p.date >= cut30).length : null,
    w30: win(30, paid30, ref30),
    w90: win(90, paid90, ref90),
    errors,
  }
}

export async function whopRiskAll(): Promise<WhopRisk[]> {
  return Promise.all(whopAccounts().filter((a) => a.accountId).map(whopRiskFor))
}
