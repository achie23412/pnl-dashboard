// Whop reserve risk per Whop account (server only). Whop's new risk engine (from 1 Dec 2026, guide updated 4 Dec 2026,
// shared by coach Kevin 10 Dec 2026) re-checks the reserve every 6 hours from dispute and fraud signals relative to
// sales: chargebacks, dispute alerts (Visa RDR / Ethoca / CDRN, auto-refunded; NOT in the dispute rate but they DO
// count toward the reserve) and fraud reports (the VAMP ratio). Also refund rate, withdrawal speed, delivery times,
// sales swings. Whop's guide uses a dispute rate under 0.7% (90 days) as the clean-history line.
// Read only: counts come straight from the Whop API (payments, disputes, dispute_alerts).
import { whopAccounts, whopFetch, fetchWhopBalance, type WhopAccount } from "@/lib/whop"
import { whopOpenOf } from "@/lib/dispute-rules"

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
  needs_response: number | null // of those: the ones that wait for our answer (the rest is under review)
  payouts_30d: number | null
  w30: WhopWindow
  w90: WhopWindow
  errors: string[]
}

// Whop dates come as ISO text or as unix seconds, depending on the object
const iso = (v: unknown) => (typeof v === "number" ? new Date(v * 1000).toISOString() : String(v ?? ""))
const since = (days: number) => new Date(Date.now() - days * 86400000).toISOString()

async function all(a: WhopAccount, path: string, params: Record<string, string>, maxPages = 10): Promise<J[]> {
  const out: J[] = []
  let after: string | undefined
  for (let i = 0; i < maxPages; i++) {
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
  // Whop gives no total count here, so the payments of the last 90 days are read page by page and counted
  const [payments, disputes, alerts, bal] = await Promise.all([
    safe("payments", all(a, "/payments", { created_after: since(90) }, 40)),
    safe("disputes", all(a, "/disputes", { created_after: since(90) })),
    safe("dispute alerts", all(a, "/dispute_alerts", { created_after: since(90) })),
    safe("balance", fetchWhopBalance(a)),
  ])
  const isPaid = (p: J) => !!p.paid_at || p.status === "paid"
  const isRefunded = (p: J) => !!p.refunded_at || ["refunded", "partially_refunded", "auto_refunded"].includes(String(p.substatus))
  const count = (days: number, f: (p: J) => boolean) => (payments ? payments.filter((p) => iso(p.created_at) >= since(days) && f(p)).length : null)
  const paid30 = count(30, isPaid), paid90 = count(90, isPaid)
  const ref30 = count(30, (p) => isPaid(p) && isRefunded(p)), ref90 = count(90, (p) => isPaid(p) && isRefunded(p))
  const win = (days: number, paid: number | null, refunded: number | null): WhopWindow => {
    const from = since(days)
    const d = disputes?.filter((x) => iso(x.created_at) >= from) ?? null
    const al = alerts?.filter((x) => iso(x.created_at || x.reported_at) >= from) ?? null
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
    open_disputes: disputes ? whopOpenOf(disputes).open : null,
    needs_response: disputes ? whopOpenOf(disputes).needs_answer.length : null,
    payouts_30d: bal ? bal.recent_payouts.filter((p) => p.date >= cut30).length : null,
    w30: win(30, paid30, ref30),
    w90: win(90, paid90, ref90),
    errors,
  }
}

// Only the open disputes per Whop account, for the Disputes page and the to-do list (audit, 22 Dec 2026: a Whop chargeback
// gave no to-do). One small read per account, not the 90 days of payments above. error = not read, never "none".
export type WhopOpenDisputes = { account: string; needs_answer: string[]; open: number | null; error: string | null }
export async function whopOpenDisputes(): Promise<WhopOpenDisputes[]> {
  return Promise.all(whopAccounts().filter((a) => a.accountId).map(async (a) => {
    try {
      const late = new Promise<never>((_, no) => setTimeout(() => no(new Error("Whop didn't answer in 15 seconds")), 15_000))
      return { account: a.label, ...whopOpenOf(await Promise.race([all(a, "/disputes", { created_after: since(90) }), late])), error: null }
    } catch (e) {
      return { account: a.label, needs_answer: [], open: null, error: e instanceof Error ? e.message.slice(0, 160) : String(e) }
    }
  }))
}

export async function whopRiskAll(): Promise<WhopRisk[]> {
  return Promise.all(whopAccounts().filter((a) => a.accountId).map(whopRiskFor))
}
