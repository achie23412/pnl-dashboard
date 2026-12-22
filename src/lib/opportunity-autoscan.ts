// Daily automatic competitor scan (server side). Works through tracked
// competitors oldest-scanned first within a time budget, so every store is
// refreshed every few days without anyone pressing a button. Also refreshes
// our own Google stores' catalogues (once a day) and rebuilds opportunities so
// season timing and scores move with the date.
// Per store: its real bestsellers (lib/best-selling.ts) and its 60 newest products. Strong competitors
// (lib/competitor-rules.ts) go first, every day: products are only picked from their bestsellers (owner, 22 Dec 2026).
import { SHOPIFY_STORES } from "@/lib/constants"
import { currencyForMarkets } from "@/lib/opportunity-engine"
import { recomputeOpportunities, selectAll, type Db } from "@/lib/opportunity-db"
import { readCatalogue, ownIsDue } from "@/lib/own-catalogue"
import { readBestsellers, REAL_ORDER_SINCE } from "@/lib/best-selling"
import { strongStores, type StoreVisits } from "@/lib/competitor-rules"
import { ingestScan, type ScanCompetitor, type OwnScan, type ScanProduct } from "@/lib/opportunity-ingest"

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
const NEWEST_LIMIT = 60
const CONCURRENCY = 6
const OWN_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]

interface FeedProduct {
  id: number
  handle: string
  title: string
  product_type?: string
  vendor?: string
  tags?: string[] | string
  published_at?: string
  images?: { src: string }[]
  variants?: { price?: string; compare_at_price?: string | null }[]
}

async function getJson<T>(url: string): Promise<{ data: T | null; status: number }> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(8000) })
    if (!res.ok) return { data: null, status: res.status }
    return { data: (await res.json()) as T, status: res.status }
  } catch {
    return { data: null, status: 0 }
  }
}

function toScanProduct(p: FeedProduct): ScanProduct {
  const prices = (p.variants || []).map((v) => Number(v.price)).filter((n) => n > 0)
  const cmps = (p.variants || []).map((v) => Number(v.compare_at_price)).filter((n) => n > 0)
  const tags = Array.isArray(p.tags) ? p.tags : (p.tags || "").split(",").map((t) => t.trim()).filter(Boolean)
  return {
    id: p.id,
    handle: p.handle,
    title: p.title,
    image: p.images?.[0]?.src || null,
    product_type: p.product_type || null,
    vendor: p.vendor || null,
    tags,
    price: prices.length ? Math.min(...prices) : null,
    compare_at_price: cmps.length ? Math.max(...cmps) : null,
    published_at: p.published_at || null,
    bestseller_rank: null,
  }
}

interface CompetitorRow extends StoreVisits {
  domain: string | null
  store_name: string | null
  store_url: string | null
  markets: string[] | null
  status: string | null
}

function hostOf(c: CompetitorRow): string | null {
  const raw = c.domain || c.store_url || ""
  try {
    return new URL(raw.startsWith("http") ? raw : `https://${raw}`).hostname.replace(/^www\./, "")
  } catch {
    return null
  }
}

export interface AutoScanResult {
  scanned: number
  products: number
  failed: { domain: string; status: number }[]
  strong: number // strong competitors read in this round
  ranked: number // of those: real bestsellers read
  blocked: number // failures with HTTP 429/403 (Shopify bot protection)
  remaining: number // competitors not scanned in the last 24h
  own: string[]
  recompute: { created: number; updated: number; resurfaced: number; removed: number; total: number; validated: number } | null
  error?: string
}

// ownMs: how long our own catalogues may take after their first 1,000 products per store (default none: a 60-s call has
// no time to spare; the daily cron's 300-s scan round gives it 30 s)
export async function runAutoScan(db: Db, opts: { budgetMs?: number; recompute?: boolean; onPhase?: (phase: string) => Promise<void> | void; ownMs?: number } = {}): Promise<AutoScanResult> {
  const started = Date.now()
  const budget = opts.budgetMs ?? 38000
  const [comps, states] = await Promise.all([
    selectAll<CompetitorRow>(db, "competitors", "domain,store_name,store_url,markets,status,monthly_visits,last_full_month_visits,prior_month_visits", undefined, "id"),
    selectAll<{ domain: string; last_scanned: string | null }>(db, "competitor_scan_state", "domain,last_scanned", undefined, "domain"),
  ])
  const lastScan = new Map(states.map((s) => [s.domain, s.last_scanned || ""]))
  const strong = strongStores(comps)
  // Strong competitors not read in the last 20 hours go first (20, so a daily run at the same time always counts them)
  const dayBack = new Date(Date.now() - 20 * 3600 * 1000).toISOString()
  const strongDue = dayBack > REAL_ORDER_SINCE ? dayBack : REAL_ORDER_SINCE
  const first = (host: string) => strong.has(host) && (lastScan.get(host) || "") < strongDue
  const queue = Array.from(
    new Map(comps.filter((c) => c.status !== "dead").map((c) => [hostOf(c), c])).entries(),
  )
    .filter(([h]) => !!h)
    .map(([h, c]) => ({ host: h as string, c }))
    .sort((a, b) => Number(first(b.host)) - Number(first(a.host)) || (lastScan.get(a.host) || "").localeCompare(lastScan.get(b.host) || ""))

  const results: ScanCompetitor[] = []
  const failed: { domain: string; status: number }[] = []
  let next = 0
  let strongRead = 0, rankedRead = 0
  // Saved as they come in (8 stores at a time), so the "Scan all competitors now" progress moves during a round
  // (owner, 16 Dec 2026: "show that it's doing something")
  const pending: ScanCompetitor[] = []
  const pendingFailed: { domain: string; status: number }[] = []
  const flush = async () => {
    const batch = pending.splice(0, pending.length)
    if (batch.length) await ingestScan(db, { competitors: batch })
    const bad = pendingFailed.splice(0, pendingFailed.length)
    if (bad.length) {
      const now = new Date().toISOString()
      await db.from("competitor_scan_state").upsert(
        bad.map((f) => ({ domain: f.domain, last_scanned: now, last_ok: false, last_error: f.status ? `HTTP ${f.status}` : "timeout / network", products_read: 0 })),
        { onConflict: "domain" },
      )
    }
  }
  const worker = async () => {
    while (next < queue.length && Date.now() - started < budget) {
      const { host, c } = queue[next++]
      // Two separate requests: a store that refuses one often still answers the other
      const [feed, best] = await Promise.all([getJson<{ products: FeedProduct[] }>(`https://${host}/products.json?limit=${NEWEST_LIMIT}`), readBestsellers(host)])
      if (strong.has(host)) { strongRead++; if (best) rankedRead++ }
      if (!feed.data && !best) {
        failed.push({ domain: host, status: feed.status })
        pendingFailed.push({ domain: host, status: feed.status })
        if (pendingFailed.length >= 8) await flush()
        continue
      }
      const markets = (c.markets || []).map((m) => m.toUpperCase())
      const sc: ScanCompetitor = {
        domain: host,
        name: c.store_name || host,
        markets,
        currency: currencyForMarkets(markets),
        currency_assumed: true,
        ranked: !!best || (lastScan.get(host) || "") < REAL_ORDER_SINCE, // places from before that aren't its real order
        products: [...(best || []), ...(feed.data?.products || []).map(toScanProduct)],
      }
      results.push(sc)
      pending.push(sc)
      if (pending.length >= 8) await flush()
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  await flush() // the last few stores

  // Own catalogues once a day, checked per store (audit, 22 Dec 2026: one fresh store kept a failed one waiting a day)
  const own: string[] = []
  if (Date.now() - started < budget + 5000) {
    const scans: OwnScan[] = []
    // Every product, not only the first 1,000 per store (audit, 20 Dec 2026: products after #1,000 never counted as
    // "already in the store", so they came back as ideas). The first 4 pages always, as before; more while time allows.
    const ownUntil = Date.now() + (opts.ownMs ?? 0)
    for (const store of OWN_STORES) {
      const cfg = SHOPIFY_STORES[store]
      if (!cfg) continue
      const { data: last, error } = await db.from("own_products").select("scanned_at").eq("store", store).order("scanned_at", { ascending: true }).limit(1) // the oldest row: a save that stopped halfway is read again
      if (error) { own.push(`${store}: not read (${error.message})`); continue }
      if (!ownIsDue(last?.[0]?.scanned_at, Date.now())) continue
      const { products, complete } = await readCatalogue<OwnScan["products"][number]>(async (page) => {
        const r = await getJson<{ products: FeedProduct[] }>(`https://${cfg.domain}/products.json?limit=250&page=${page}`)
        return Array.isArray(r.data?.products) ? r.data.products.map((p) => ({ id: p.id, handle: p.handle, title: p.title, product_type: p.product_type || null })) : null
      }, (page) => page <= 4 || Date.now() <= ownUntil)
      // A half list never replaces the full one: the old list stays and the next round tries again
      if (complete) scans.push({ store, products })
      own.push(complete ? `${store}: ${products.length}` : `${store}: only ${products.length} read, the list from before stays`)
    }
    if (scans.length) await ingestScan(db, { own: scans })
  }

  const recompute = opts.recompute === false ? null : await recomputeOpportunities(db, opts.onPhase)

  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const scannedNow = new Set([...results.map((r) => r.domain), ...failed.map((f) => f.domain)])
  const remaining = queue.filter((q) => !scannedNow.has(q.host) && ((lastScan.get(q.host) || "") < dayAgo || first(q.host))).length
  return {
    scanned: results.length,
    products: results.reduce((a, r) => a + r.products.length, 0),
    failed,
    strong: strongRead,
    ranked: rankedRead,
    blocked: failed.filter((f) => f.status === 429 || f.status === 403).length,
    remaining,
    own,
    recompute,
  }
}
