// TrendTrack Public API (server only). Key: TRENDTRACK_API_KEY in Vercel
// (TrendTrack → Workspace settings → API). Docs: https://docs.trendtrack.io/docs/agent-guide.md
//   GET /v1/lookup?q=<domain>&type=shop  → shop id + current monthly visits (0 credits)
//   GET /v1/shops/{id}                   → traffic.monthlyVisits, growth30d, history[{period,value}] (metered)
//   POST /v1/google-ads/query            → Google ads whose advertiser or text has these words (1 credit per ad returned)
//   POST /v1/shops/query                 → one store by its exact address, with its Google ads (4 credits per store returned)
const BASE = "https://api.trendtrack.io"

export const hasTrendTrackKey = () => !!process.env.TRENDTRACK_API_KEY

export class TrendTrackError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

// body: a POST. spend: told what TrendTrack says this answer cost (x-usage-cost)
async function tt<T>(path: string, retry = true, body?: unknown, spend?: (credits: number) => void): Promise<T> {
  const key = process.env.TRENDTRACK_API_KEY
  if (!key) throw new TrendTrackError("TRENDTRACK_API_KEY not set in Vercel", 0)
  const res = await fetch(BASE + path, {
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  })
  if (res.status === 429 && retry) {
    const wait = Math.min(10, Number(res.headers.get("retry-after")) || 2)
    await new Promise((r) => setTimeout(r, wait * 1000))
    return tt<T>(path, false, body, spend)
  }
  if (!res.ok) {
    const j = await res.json().catch(() => null)
    throw new TrendTrackError(j?.error?.message || `TrendTrack HTTP ${res.status}`, res.status)
  }
  spend?.(Number(res.headers.get("x-usage-cost")) || 0)
  return res.json() as Promise<T>
}

const bare = (d: string) => d.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")

type LookupResp = { data?: { shop?: { id?: string; domain?: string } | null; signals?: { monthlyVisits?: number | null; activeAds?: number | null } | null; matchType?: string }[] }

// Shop id, monthly visits (TrendTrack's latest full month) and active ads for a domain;
// null when TrendTrack doesn't know the shop. Free (0 credits).
export async function lookupShop(domain: string): Promise<{ id: string; monthlyVisits: number | null; activeAds: number | null } | null> {
  const j = await tt<LookupResp>(`/v1/lookup?q=${encodeURIComponent(bare(domain))}&type=shop&limit=3`)
  const rows = (j.data || []).filter((r) => r.shop?.id)
  const hit = rows.find((r) => bare(r.shop?.domain || "") === bare(domain)) || rows.find((r) => r.matchType === "exact")
  if (!hit?.shop?.id) return null
  const v = hit.signals?.monthlyVisits
  const ads = hit.signals?.activeAds
  return { id: hit.shop.id, monthlyVisits: v != null && Number.isFinite(Number(v)) ? Number(v) : null, activeAds: ads != null && Number.isFinite(Number(ads)) ? Number(ads) : null }
}

type ShopResp = { data?: { traffic?: { monthlyVisits?: number | null; growth30d?: number | null; history?: { period: string; value: number }[] | null } | null } }

// Monthly traffic history of a shop (oldest → newest), plus its current visits and 30-day growth.
export async function shopTraffic(shopId: string): Promise<{ monthlyVisits: number | null; growth30d: number | null; history: { month: string; visits: number }[] }> {
  const j = await tt<ShopResp>(`/v1/shops/${encodeURIComponent(shopId)}`)
  const t = j.data?.traffic || {}
  const history = (t.history || [])
    .filter((h) => h && h.period && Number.isFinite(Number(h.value)))
    .map((h) => ({ month: `${String(h.period).slice(0, 7)}-01`, visits: Math.round(Number(h.value)) }))
    .sort((a, b) => a.month.localeCompare(b.month))
  return { monthlyVisits: t.monthlyVisits ?? null, growth30d: t.growth30d ?? null, history }
}

type LibraryResp = { data?: { advertiser?: { domain?: string | null; liveAds?: { google?: number | null } | null } | null }[]; pagination?: { total?: number } }

// The newest Google ad TrendTrack finds for these words: whose it is, and how many ads that store has live. null = no ad.
// The words are also found inside other stores' names and texts, so the caller compares the address.
export async function googleLibrary(words: string, status: "active" | "all", spend: (credits: number) => void): Promise<{ domain: string | null; active: number } | null> {
  const j = await tt<LibraryResp>("/v1/google-ads/query", true, { search: [words], status, sortBy: "newest", order: "desc", page: 1, limit: 1 }, spend)
  if (!Array.isArray(j.data)) throw new TrendTrackError("TrendTrack gave no list of Google ads", 200)
  const ad = j.data[0]
  return ad ? { domain: ad.advertiser?.domain || null, active: Number(ad.advertiser?.liveAds?.google) || Number(j.pagination?.total) || 1 } : null
}

type ShopAdsResp = { data?: { domain?: string; googleAds?: { status?: string; liveAds?: number | null; topCountries?: { ads?: number }[] | null; platformMix?: { ads?: number }[] | null } | null }[] }

// One store by its exact address: Google ads live now (null = TrendTrack has no Google numbers for it) and whether it
// ever had any. null = TrendTrack doesn't know the store.
export async function shopGoogleAds(domain: string, spend: (credits: number) => void): Promise<{ live: number | null; ever: boolean } | null> {
  const j = await tt<ShopAdsResp>("/v1/shops/query", true, { search: domain, searchType: "domain", limit: 1 }, spend)
  const shop = (j.data || []).find((s) => bare(s.domain || "") === bare(domain))
  if (!shop) return null
  const g = shop.googleAds
  const live = g?.status === "available" && g.liveAds != null && Number.isFinite(Number(g.liveAds)) ? Number(g.liveAds) : null
  return { live, ever: [...(g?.topCountries || []), ...(g?.platformMix || [])].some((x) => Number(x.ads) > 0) }
}
