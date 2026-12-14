// e-Boekhouden.nl (bookkeeping), read-only (owner, 14 Dec 2026: "connect this to the P&L"). Real Results fills its
// bills from the month's ledger balances. REST API (https://api.e-boekhouden.nl, spec read via the generated
// eboekhouden 1.0.2 client docs): POST /v1/session { accessToken, source } → { token, expiresIn }; GET /v1/ledger
// (limit/offset → { items, count }); GET /v1/ledger/{id}/balance?from&to. Nothing is ever written to e-Boekhouden.
// The API-token comes from e-Boekhouden → Beheer → API-token and lives only in the EBOEKHOUDEN_API_TOKEN env var.
import { getServiceClient } from "@/lib/supabase"

const BASE = "https://api.e-boekhouden.nl"
const SOURCE = "PNLDASH" // identifies this integration to e-Boekhouden
export const EB_MAP_KEY = "eboekhouden-map"

export type EbLedger = { id: number; code: string; description: string; category: string; group: string }
export type EbLedgerMonth = EbLedger & { amount: number | null }

let cached: { token: string; until: number; scheme: "raw" | "bearer" } | null = null

export const ebConfigured = () => !!process.env.EBOEKHOUDEN_API_TOKEN

async function session(): Promise<{ token: string; scheme: "raw" | "bearer" }> {
  if (cached && cached.until > Date.now() + 30_000) return cached
  const accessToken = process.env.EBOEKHOUDEN_API_TOKEN
  if (!accessToken) throw new Error("EBOEKHOUDEN_API_TOKEN is not set in Vercel")
  const res = await fetch(`${BASE}/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ accessToken, source: SOURCE }),
    cache: "no-store",
  })
  const j = (await res.json().catch(() => ({}))) as { token?: string; expiresIn?: number; message?: string; code?: string }
  if (!res.ok || !j.token) throw new Error(`e-Boekhouden session failed (${res.status}): ${j.code || ""} ${j.message || ""}`.trim())
  cached = { token: j.token, until: Date.now() + Math.max(60, Number(j.expiresIn) || 300) * 1000, scheme: cached?.scheme || "raw" }
  return cached
}

// The docs say "add the token as the Authorization header" without saying whether "Bearer " goes in front:
// try the plain token first, and the Bearer form once if that is refused; the working form is remembered.
async function get<T>(path: string): Promise<T> {
  const s = await session()
  const call = (scheme: "raw" | "bearer") => fetch(`${BASE}${path}`, { headers: { Accept: "application/json", Authorization: scheme === "bearer" ? `Bearer ${s.token}` : s.token }, cache: "no-store" })
  let res = await call(s.scheme)
  if (res.status === 401) {
    const other = s.scheme === "raw" ? "bearer" : "raw"
    res = await call(other)
    if (res.ok && cached) cached.scheme = other
  }
  const j = await res.json().catch(() => null)
  if (!res.ok) throw new Error(`e-Boekhouden ${path.split("?")[0]} failed (${res.status}): ${JSON.stringify(j).slice(0, 200)}`)
  return j as T
}

export async function ebLedgers(): Promise<EbLedger[]> {
  const out: EbLedger[] = []
  for (let offset = 0; offset < 5000; offset += 500) {
    const j = await get<{ items?: Partial<EbLedger>[]; count?: number }>(`/v1/ledger?limit=500&offset=${offset}`)
    const items = j.items || []
    for (const l of items) out.push({ id: Number(l.id), code: String(l.code ?? ""), description: String(l.description ?? ""), category: String(l.category ?? ""), group: String(l.group ?? "") })
    if (items.length < 500) break
  }
  return out
}

// The balance response isn't documented on the pages read: a "balance" (or "amount") number is used; anything else
// is reported as unknown (null), never guessed.
export async function ebBalance(id: number, from: string, to: string): Promise<{ amount: number | null; raw: unknown }> {
  const raw = await get<Record<string, unknown>>(`/v1/ledger/${id}/balance?from=${from}&to=${to}`)
  const v = raw?.balance ?? raw?.amount
  return { amount: typeof v === "number" ? Math.round(v * 100) / 100 : null, raw }
}

// Every ledger with its total for the month (ledgers with nothing booked are left out)
export async function ebMonth(month: string): Promise<EbLedgerMonth[]> {
  const from = `${month}-01`
  const to = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)
  const ledgers = await ebLedgers()
  const out: EbLedgerMonth[] = []
  for (let i = 0; i < ledgers.length; i += 8) {
    const part = await Promise.all(ledgers.slice(i, i + 8).map(async (l) => ({ ...l, amount: (await ebBalance(l.id, from, to)).amount })))
    out.push(...part.filter((l) => l.amount === null || Math.abs(l.amount) >= 0.005))
  }
  return out
}

// Bank and cash accounts (category FIN: ING, Revolut, Kas) with their booked balance up to today, for the
// Cashflow page's liquid funds (owner, 14 Dec 2026: "use these for our liquid cash"). This is the balance as
// booked in e-Boekhouden, so bank lines not imported/booked yet are not in it.
export async function ebBanks(): Promise<{ banks: { code: string; description: string; amount: number | null }[]; lastBooked: string | null }> {
  const today = new Date().toISOString().slice(0, 10)
  const fin = (await ebLedgers()).filter((l) => l.category === "FIN")
  const banks = await Promise.all(fin.map(async (l) => ({ code: l.code, description: l.description, amount: (await ebBalance(l.id, "2000-01-01", today)).amount })))
  return { banks, lastBooked: await ebLastBankDay(new Set(fin.map((l) => l.id)), today) }
}

// Newest day (up to 14 days back) with a booking on a bank/cash ledger. The mutation list only filters on one exact
// date, so each day is asked for once; items are only counted when their own date is that day. null = none found.
async function ebLastBankDay(finIds: Set<number>, today: string): Promise<string | null> {
  for (let i = 0; i <= 14; i++) {
    const day = new Date(Date.parse(today + "T12:00:00Z") - i * 86400000).toISOString().slice(0, 10)
    const j = await get<{ items?: { date?: unknown; ledger_id?: number; ledgerId?: number }[] }>(`/v1/mutation?date=${day}&limit=500`)
    if ((j.items || []).some((m) => String(m.date ?? "").slice(0, 10) === day && finIds.has(Number(m.ledger_id ?? m.ledgerId)))) return day
  }
  return null
}

// Which ledger fills which Real Results bill (by bill label), set by the owner: { [ledgerCode]: billLabel }
export async function ebReadMap(): Promise<Record<string, string>> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", EB_MAP_KEY).maybeSingle()
  return ((data?.result as { map?: Record<string, string> } | null)?.map) || {}
}
export async function ebSaveMap(map: Record<string, string>): Promise<void> {
  const { error } = await getServiceClient().from("sync_status").upsert({ key: EB_MAP_KEY, ran_at: new Date().toISOString(), ok: true, result: { map } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
}
