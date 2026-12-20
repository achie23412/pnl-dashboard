const BASE = "https://api.whop.com/api/v1"
const API_KEY = process.env.WHOP_API_KEY ?? ""
const ACCOUNT_ID = process.env.WHOP_ACCOUNT_ID ?? ""

// Whop accounts (one per Whop company; the store companies are sub-accounts of "Whale").
// The first one is WHOP_API_KEY / WHOP_ACCOUNT_ID (Susan & Allen, biz_PmK6HnMrmDitKH), named by
// WHOP_ACCOUNT_LABEL. Other stores: their company id below (not secret), or WHOP_ACCOUNT_ID_<STORE>,
// and WHOP_API_KEY_<STORE> when that company needs its own key (else the main key is used).
const STORE_ACCOUNT_IDS: Record<string, string> = {
  CARTER_COLLINS: "biz_3P2Gsrmd3LCuMv", // Carter & Collins
}
export interface WhopAccount { label: string; key: string; accountId: string }
const EXTRA_STORES: Record<string, string> = { CARTER_COLLINS: "Carter & Collins", SUSAN_ALLEN: "Susan & Allen", WALSH_FARLEY: "Walsh & Farley", HELEN_DOWNEY: "Helen Downey", LUMEGLASSES: "LUMEGLASSES", BLINKY: "Blinky" }
export function whopAccounts(): WhopAccount[] {
  const out: WhopAccount[] = []
  if (API_KEY) out.push({ label: process.env.WHOP_ACCOUNT_LABEL || "Susan & Allen", key: API_KEY, accountId: ACCOUNT_ID })
  for (const [suffix, store] of Object.entries(EXTRA_STORES)) {
    const id = process.env[`WHOP_ACCOUNT_ID_${suffix}`] || STORE_ACCOUNT_IDS[suffix] || ""
    if (id && id === ACCOUNT_ID) continue // that's the main account
    const key = process.env[`WHOP_API_KEY_${suffix}`] || ""
    if (!id && !key) continue
    out.push({ label: store, key: key || API_KEY, accountId: id })
  }
  return out.filter((a) => a.key)
}

export async function whopFetch<T>(path: string, params?: Record<string, string>, key = API_KEY): Promise<T> {
  const url = new URL(`${BASE}${path}`)
  if (params) for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  const res = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${key}`,
      "Api-Version-Date": "2026-07-18",
      Accept: "application/json",
    },
    cache: "no-store", // disputes, reserve and balance must be live, never Next's saved copy (audit, 20 Dec 2026)
  })
  if (!res.ok) {
    const body = await res.text().catch(() => "")
    throw new Error(`Whop ${res.status}: ${body.slice(0, 200)}`)
  }
  return res.json() as Promise<T>
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyJson = Record<string, any>

// GET /payouts (Current API): money sent from the Whop balance to a bank account (needs the
// payout:withdrawal:read permission on the key)
interface Payout {
  id: string
  amount: string // payout currency, whole units
  currency: string
  net_amount?: string
  destination_amount?: string | null
  destination_currency?: string | null
  status: string // requested, in_review, processing, completed, reversed, canceled, failed, denied
  created_at: string | number
  estimated_arrival?: string | null
  source?: string | null
}

export interface WhopPayout {
  id: string
  amount: number // in `currency`
  currency: string
  status: string
  date: string // YYYY-MM-DD it was sent
  arrives: string | null // YYYY-MM-DD expected in the bank
  source: string | null // automatic / dashboard / api
  account?: string // which Whop account (set when accounts are added up)
}

interface PagedResponse<T> {
  data: T[]
  page_info?: { end_cursor?: string; has_next_page?: boolean }
}

export interface WhopCurrencyBalance {
  currency: string // usd, gbp, eur… (usdt counted as usd)
  available: number // withdrawable now
  pending: number // sales not yet settled
  reserve: number // held back by Whop
}

export interface WhopBalance {
  available: boolean
  balances: WhopCurrencyBalance[] // per currency, from the account's ledger
  balance_usd: number // USD (and USDT) total only, kept for older screens
  pending_usd: number
  withdrawn_usd: number
  income_usd: number
  recent_payouts: WhopPayout[] // last 60 days, newest first
  payouts_error?: string | null // e.g. the key misses payout:withdrawal:read
}

export function whopConfigured(): boolean {
  return whopAccounts().length > 0
}

const num = (v: unknown) => (typeof v === "number" ? v : parseFloat(String(v ?? "")) || 0)

// Each Whop company keeps one balance per currency (a UK store sells in GBP): the ledger account has
// them all. balance_summary only answers for one currency at a time (USD by default), which is why a
// GBP balance used to show as $0.
export async function fetchWhopBalance(account?: WhopAccount): Promise<WhopBalance> {
  const a = account || whopAccounts()[0]
  if (!a) return { available: false, balances: [], balance_usd: 0, pending_usd: 0, withdrawn_usd: 0, income_usd: 0, recent_payouts: [], payouts_error: null }

  const acct: Record<string, string> = a.accountId ? { account_id: a.accountId } : {}
  const [ledger, payoutsRes] = await Promise.all([
    a.accountId ? whopFetch<AnyJson>(`/ledger_accounts/${a.accountId}`, {}, a.key) : Promise.reject(new Error("no Whop account id (WHOP_ACCOUNT_ID)")),
    whopFetch<PagedResponse<Payout>>("/payouts", { first: "50", created_after: new Date(Date.now() - 60 * 86400000).toISOString(), ...acct }, a.key).catch((e) => {
      const msg = e instanceof Error ? e.message : String(e)
      console.warn("[whop] payouts fetch failed (non-blocking):", msg)
      return { data: [], error: msg } as PagedResponse<Payout> & { error?: string }
    }),
  ])

  const merged = new Map<string, WhopCurrencyBalance>()
  for (const b of (ledger.balances as AnyJson[]) || []) {
    const cur = String(b.currency || "usd").toLowerCase() === "usdt" ? "usd" : String(b.currency || "usd").toLowerCase()
    const m = merged.get(cur) || { currency: cur, available: 0, pending: 0, reserve: 0 }
    m.available += num(b.balance)
    m.pending += num(b.pending_balance)
    m.reserve += num(b.reserve_balance)
    merged.set(cur, m)
  }
  const balances = Array.from(merged.values()).filter((b) => b.available || b.pending || b.reserve)
  const usd = merged.get("usd")

  return {
    available: true,
    balances,
    balance_usd: usd ? usd.available + usd.pending + usd.reserve : 0,
    pending_usd: 0,
    withdrawn_usd: 0,
    income_usd: 0,
    recent_payouts: (payoutsRes.data || []).map((p) => {
      const t = typeof p.created_at === "number" ? new Date(p.created_at * 1000) : new Date(p.created_at)
      const arr = p.estimated_arrival ? new Date(p.estimated_arrival) : null
      return {
        id: p.id,
        amount: num(p.amount),
        currency: String(p.currency || "usd").toLowerCase() === "usdt" ? "usd" : String(p.currency || "usd").toLowerCase(),
        status: p.status,
        date: isNaN(t.getTime()) ? "" : t.toISOString().slice(0, 10),
        arrives: arr && !isNaN(arr.getTime()) ? arr.toISOString().slice(0, 10) : null,
        source: p.source ?? null,
      }
    }),
    payouts_error: (payoutsRes as { error?: string }).error || null,
  }
}
