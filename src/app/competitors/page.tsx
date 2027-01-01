"use client"
import Link from "next/link"
import { FINDER_MARKETS } from "@/lib/keyword-coverage"
import { googleAdsOf, GOOGLE_LABEL, type GoogleState } from "@/lib/competitor-google"
import { isFastGrower, FAST_MIN, FAST_FROM, VISIT_BRACKETS, NO_VISITS, bracketOf } from "@/lib/competitor-rules"
import { useEffect, useState, useCallback, useMemo } from "react"
import { safeHref } from "@/lib/safe-href"
import { useLiveReload } from "@/lib/live"
import { fetchLatestEurRates } from "@/lib/currency"
import { db } from "@/lib/db-client"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { PageShell } from "@/components/PageShell"
import { ResearchFlow } from "@/components/ResearchFlow"
import { VisitorLinesPanel, useSeasonVisits } from "@/components/SeasonVisits"
import { Panel, Button, Badge, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { FilterSelect, EMPTY_FILTER, passes, passesAny, type FilterValue } from "@/components/FilterSelect"

const supabase = db

interface Competitor {
  id?: number
  created_at?: string
  domain: string
  store_name: string
  store_url: string
  niche: string
  monthly_visits: number | null
  growth_30d: number | null
  markets: string[]
  active_ads: number | null
  products_count: number | null
  est_monthly_revenue: number | null
  est_units_sold: number | null
  tp_reviews: number | null
  tp_rating: number | null // Trustpilot TrustScore 1.0–5.0
  tp_checked: string | null
  status: "watching" | "scaling" | "dead" | "new"
  notes: string
  last_checked: string
  last_synced: string | null
  trendtrack_id: string | null
  last_full_month_visits: number | null
  prior_month_visits: number | null
  visits_month: string | null
  css_partners: string[] | null // CSS on their Shopping ads, as Google shows it ("By OAK", "Van MerchantFly")
}

// Stores whose CSS we haven't found yet show (and filter) as this
const CSS_UNKNOWN = "Not known"
const cssOf = (c: Competitor) => (Array.isArray(c.css_partners) && c.css_partners.length ? c.css_partners : [CSS_UNKNOWN])

interface CoverageSum { total: number; covered: number; partly: number }
interface CpProduct {
  id: number; competitor_domain: string; title: string; handle: string
  url: string; image: string | null; product_type: string | null
  price: number | null; currency: string | null; bestseller_rank: number | null
}
interface CoverageRow {
  id: number; competitor_product_id: number; own_product_id: number | null
  own_product_title: string | null; status: string; auto_matched: boolean
  verified: boolean; verified_at: string | null; notes: string | null
}

function fmt(n: number | null): string {
  if (n == null) return "—"
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`
  return n.toLocaleString()
}

function fmtRev(usd: number | null, usdPerEur: number): string {
  if (usd == null) return "—"
  const n = usd / usdPerEur
  if (n >= 1_000_000) return `€${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `€${(n / 1_000).toFixed(0)}K`
  return `€${n.toFixed(0)}`
}

function momPct(last: number | null, prior: number | null): number | null {
  if (last == null || prior == null || prior === 0) return null
  return ((last - prior) / prior) * 100
}

// "2026-11" → "Nov"; the month before → "Oct"
const shortMonth = (ym: string, back = 0) => { const d = new Date(`${ym}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - back); return d.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) }
const monthName = (ym: string) => new Date(`${ym}-01T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" })

type SyncInfo = { month: string; hasKey: boolean; last: { ran_at: string; ok: boolean; result: { refreshed?: number; remaining?: number; waiting?: number; rateLimited?: boolean; errors?: string[]; month?: string; historySkipped?: string } | null } | null; google?: { ran_at: string; result: { left?: number; stopped?: string } | null } | null }

const GOOGLE_STATES: GoogleState[] = ["running", "earlier", "none", "unknown"]
const GOOGLE_TONE = { running: "green", earlier: "amber", none: "red", unknown: "grey" } as const
const longDay = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })

export default function CompetitorsPage() {
  const [competitors, setCompetitors] = useState<Competitor[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({ domain: "", store_name: "", niche: "", status: "watching" as Competitor["status"] })
  const [saving, setSaving] = useState(false)
  const [statusFilter, setStatusFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [countryFilter, setCountryFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [nicheFilter, setNicheFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [cssFilter, setCssFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [googleFilter, setGoogleFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [search, setSearch] = useState("")
  const [refreshing, setRefreshing] = useState(false)
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null)
  const [syncInfo, setSyncInfo] = useState<SyncInfo | null>(null)
  const [fastOnly, setFastOnly] = useState(false)
  const [bracketFilter, setBracketFilter] = useState<FilterValue>(EMPTY_FILTER)
  const loadSyncInfo = () => fetch("/api/competitors/sync-status").then((r) => (r.ok ? r.json() : null)).then((j) => j && setSyncInfo(j)).catch(() => {})
  useEffect(() => { loadSyncInfo() }, [])
  const [sortBy, setSortBy] = useState<string>("last_full_month_visits")
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc")
  // 100 rows at a time: all ~5,900 at once built ~210,000 page elements, took ~9 s and slowed the whole computer
  // (dashboard check, 16 Dec 2026). Filters, search and sorting still cover every store.
  const [limit, setLimit] = useState(100)
  useEffect(() => { setLimit(100) }, [statusFilter, countryFilter, nicheFilter, cssFilter, googleFilter, search, fastOnly, bracketFilter, sortBy, sortDir])
  const [coverageSums, setCoverageSums] = useState<Record<string, CoverageSum>>({})
  const [expanded, setExpanded] = useState<string | null>(null)
  const [covProducts, setCovProducts] = useState<CpProduct[]>([])
  const [covRows, setCovRows] = useState<CoverageRow[]>([])
  const [covLoading, setCovLoading] = useState(false)
  const [autoMatchLoading, setAutoMatchLoading] = useState<string | null>(null)

  useEffect(() => { load() }, [])
  // deep link: ?show=scaling, ?show=watching, ?show=new or ?show=dead
  useEffect(() => {
    const show = new URLSearchParams(window.location.search).get("show")
    if (show && ["new", "watching", "scaling", "dead"].includes(show)) setStatusFilter({ mode: "include", values: [show] })
  }, [])
  const [usdPerEur, setUsdPerEur] = useState(1.11)
  useEffect(() => { fetchLatestEurRates().then((r) => setUsdPerEur(r.USD)) }, [])

  async function load(silent = false) {
    if (!silent) setLoading(true)
    // All competitors, in blocks of 1000 ids (the database returns at most 1000 rows per request, and ids are unique,
    // so a block never holds more). The blocks are read side by side, 6 at a time: one after another took ~5 s
    // (dashboard check, 16 Dec 2026). The table sorts them itself.
    const top = await supabase.from("competitors").select("id").order("id", { ascending: false }).limit(1)
    if (silent && top.error) return // live reload failed: keep the old list
    const maxId = Number(((top.data as { id: number }[] | null) || [])[0]?.id || 0)
    const starts = Array.from({ length: Math.floor(maxId / 1000) + 1 }, (_, i) => i * 1000)
    const blocks: Competitor[][] = new Array(starts.length).fill([])
    let failed = !!top.error
    let next = 0
    await Promise.all(Array.from({ length: Math.min(6, starts.length) }, async () => {
      while (next < starts.length) {
        const i = next++
        const { data, error } = await supabase.from("competitors").select("*")
          .gte("id", starts[i]).lte("id", starts[i] + 999).order("id", { ascending: true }).limit(1000)
        if (error) failed = true
        blocks[i] = (data as Competitor[]) || []
      }
    }))
    if (silent && failed) return
    const all = blocks.flat()
    setCompetitors(all)
    if (!silent) setLoading(false)
    await loadCoverageSummary()
  }
  useLiveReload(() => load(true))

  async function loadCoverageSummary() {
    try {
      const res = await fetch("/api/competitors/coverage")
      const json = await res.json()
      if (json.summary) setCoverageSums(json.summary)
    } catch { /* ignore */ }
  }

  const loadCoverageDetail = useCallback(async (domain: string) => {
    setCovLoading(true)
    setCovProducts([])
    setCovRows([])
    try {
      const res = await fetch(`/api/competitors/coverage?domain=${encodeURIComponent(domain)}`)
      const json = await res.json()
      setCovProducts(json.products || [])
      setCovRows(json.coverage || [])
    } catch { /* ignore */ }
    setCovLoading(false)
  }, [])

  function toggleExpand(domain: string) {
    if (expanded === domain) {
      setExpanded(null)
    } else {
      setExpanded(domain)
      loadCoverageDetail(domain)
    }
  }

  async function runAutoMatch(domain: string) {
    setAutoMatchLoading(domain); setRefreshMsg(null)
    try {
      const res = await fetch("/api/competitors/coverage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "auto_match", domain }),
      })
      if (!res.ok) setRefreshMsg(`Matches not updated: ${(await res.json().catch(() => null))?.error || `HTTP ${res.status}`}`) // 31 Dec 2026
      await loadCoverageDetail(domain)
      await loadCoverageSummary()
    } catch { /* ignore */ }
    setAutoMatchLoading(null)
  }

  async function verifyCoverage(cpId: number, verified: boolean) {
    await fetch("/api/competitors/coverage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "verify", competitor_product_id: cpId, verified }),
    })
    setCovRows((prev) => prev.map((r) =>
      r.competitor_product_id === cpId
        ? { ...r, verified, verified_at: verified ? new Date().toISOString() : null }
        : r,
    ))
    loadCoverageSummary()
  }

  async function setCoverageStatus(cpId: number, status: string) {
    await fetch("/api/competitors/coverage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "set_status", competitor_product_id: cpId, status }),
    })
    setCovRows((prev) => prev.map((r) =>
      r.competitor_product_id === cpId ? { ...r, status, verified: false, verified_at: null } : r,
    ))
    loadCoverageSummary()
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    await supabase.from("competitors").insert({
      domain: form.domain,
      store_name: form.store_name || form.domain,
      store_url: `https://${form.domain}`,
      niche: form.niche,
      status: form.status,
      last_checked: new Date().toISOString().split("T")[0],
    })
    setForm({ domain: "", store_name: "", niche: "", status: "watching" })
    setShowForm(false)
    setSaving(false)
    load()
  }

  async function updateStatus(id: number, status: Competitor["status"]) {
    await supabase.from("competitors").update({ status }).eq("id", id)
    setCompetitors((prev) => prev.map((c) => (c.id === id ? { ...c, status } : c)))
  }

  async function remove(id: number) {
    await supabase.from("competitors").delete().eq("id", id)
    setCompetitors((prev) => prev.filter((c) => c.id !== id))
  }

  const allCountries = Array.from(new Set(competitors.flatMap((c) => Array.isArray(c.markets) ? c.markets.map((m) => m.toUpperCase()) : []))).sort()
  // Find Competitors keywords each store sells (per market it's in; the market where it sells the most wins)
  const [kwByDomain, setKwByDomain] = useState<Record<string, { n: number; top: string[]; market: string }>>({})
  const finderMarkets = allCountries.map((m) => (m === "GB" ? "UK" : m)).filter((m) => FINDER_MARKETS.includes(m)).sort().join(",")
  useEffect(() => {
    if (!finderMarkets) return
    let live = true
    Promise.all(finderMarkets.split(",").map((mk) =>
      fetch(`/api/competitor-finder?market=${mk}&view=domains`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        .then((j) => ({ mk, byDomain: (j?.byDomain || {}) as Record<string, { n: number; top: string[] }> })),
    )).then((rows) => {
      if (!live) return
      const out: Record<string, { n: number; top: string[]; market: string }> = {}
      for (const { mk, byDomain } of rows) for (const [d, v] of Object.entries(byDomain)) if (!out[d] || v.n > out[d].n) out[d] = { ...v, market: mk }
      setKwByDomain(out)
    })
    return () => { live = false }
  }, [finderMarkets])
  const allNiches = Array.from(new Set(competitors.map((c) => c.niche).filter(Boolean))).sort()
  // CSS options with their store counts, most used first; "Not known" last
  const cssCounts = new Map<string, number>()
  competitors.forEach((c) => cssOf(c).forEach((x) => cssCounts.set(x, (cssCounts.get(x) || 0) + 1)))
  const allCss = Array.from(cssCounts.keys()).sort((a, b) => (a === CSS_UNKNOWN ? 1 : b === CSS_UNKNOWN ? -1 : (cssCounts.get(b) || 0) - (cssCounts.get(a) || 0)))

  // Google ads per store, from its notes (owner, 1 Jan 2027: "confirm all competitors are google advertisers")
  const googleCounts = useMemo(() => {
    const n: Record<GoogleState, number> = { running: 0, earlier: 0, none: 0, unknown: 0 }
    competitors.forEach((c) => { n[googleAdsOf(c.notes).state]++ })
    return n
  }, [competitors])
  const googleLeft = syncInfo?.google?.result

  const visitsOf = (c: Competitor) => c.last_full_month_visits ?? c.monthly_visits
  const preBracket = competitors
    .filter((c) => passes(statusFilter, c.status))
    .filter((c) => passesAny(countryFilter, Array.isArray(c.markets) ? c.markets.map((m) => m.toUpperCase()) : []))
    .filter((c) => passes(nicheFilter, c.niche))
    .filter((c) => passesAny(cssFilter, cssOf(c)))
    .filter((c) => !googleFilter.values.length || passes(googleFilter, googleAdsOf(c.notes).state))
    .filter((c) => !fastOnly || isFastGrower(c))
    .filter((c) => !search || c.domain.toLowerCase().includes(search.toLowerCase()) || (c.store_name || "").toLowerCase().includes(search.toLowerCase()) || (c.niche || "").toLowerCase().includes(search.toLowerCase()))
  const filtered = preBracket.filter((c) => passes(bracketFilter, bracketOf(visitsOf(c))))
  // Stores per visit bracket, with the other filters applied (shown in the Visits filter's options)
  const bracketCounts = new Map<string, number>()
  preBracket.forEach((c) => { const k = bracketOf(visitsOf(c)); bracketCounts.set(k, (bracketCounts.get(k) || 0) + 1) })

  const sorted = [...filtered].sort((a, b) => {
    let av: number, bv: number
    if (sortBy === "mom_pct") {
      av = momPct(a.last_full_month_visits, a.prior_month_visits) ?? -9999
      bv = momPct(b.last_full_month_visits, b.prior_month_visits) ?? -9999
    } else {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      av = (a as any)[sortBy] as number ?? -1
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      bv = (b as any)[sortBy] as number ?? -1
    }
    return sortDir === "desc" ? bv - av : av - bv
  })

  const scalingCount = competitors.filter((c) => c.status === "scaling").length
  const fastCount = competitors.filter(isFastGrower).length
  // TrendTrack status: how many stores already have the last full month's numbers
  const wantMonth = syncInfo?.month || null
  const upToDate = wantMonth ? competitors.filter((c) => c.visits_month === wantMonth).length : 0
  const lastRun = syncInfo?.last || null
  // Column names: the last full month and the one before (e.g. "Nov visits", "Oct visits")
  const lfmYm = wantMonth || new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 1)).toISOString().slice(0, 7)
  // Visits = newest full month; Last month visits = the month before. When the next month comes in
  // from TrendTrack, Visits moves over to Last month visits (snapshotCompetitorVisits does that).
  const curLabel = `Visits (${shortMonth(lfmYm)})`
  const prevLabel = `Last month visits (${shortMonth(lfmYm, 1)})`
  const lastErr = lastRun?.result?.errors?.find((e) => !/rate limit/i.test(e)) || (syncInfo && !syncInfo.hasKey ? "TRENDTRACK_API_KEY is not set in Vercel" : null)
  const watchingCount = competitors.filter((c) => c.status === "watching").length
  const lastSynced = competitors.reduce<string | null>((a, c) => (c.last_synced && (!a || c.last_synced > a) ? c.last_synced : a), null)

  // Check now the stores that are due (Owner). The same check also runs by itself every morning.
  const refreshNow = async () => {
    setRefreshing(true)
    setRefreshMsg(null)
    const r = await fetch("/api/season-visits?histories=0", { method: "POST" }).catch(() => null)
    const j = r ? await r.json().catch(() => null) : null
    setRefreshing(false)
    if (!r?.ok || !j) return setRefreshMsg(j?.error || "Couldn't reach TrendTrack")
    setRefreshMsg(j.errors?.length && !j.refreshed ? j.errors[0] : `${j.refreshed} competitors refreshed for ${j.month}${j.notFound?.length ? `, ${j.notFound.length} not found in TrendTrack` : ""}${j.remaining ? `, ${j.remaining} still to do: click again` : ""}`)
    load()
    loadSyncInfo()
  }

  const inputStyle = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }

  const covMapLocal = new Map(covRows.map((r) => [r.competitor_product_id, r]))

  return (
    <PageShell
      title="Competitors"
      breadcrumb="Front End → Competitors"
      description={`All Google dropshipping competitors. Visits, ads, products and Trustpilot reviews come from TrendTrack. CSS = the Shopping partner on their Google ads ("By OAK", "Van MerchantFly"). We find it on the CSS sites' store lists. Google ads = whether TrendTrack sees Google ads of the store now, before or never; every store is checked once by itself. Meta ads = their active Facebook and Instagram ads. "Not known" = not on any CSS site we checked. Revenue is a TrendTrack guess in USD, shown in EUR at today's rate.${lastSynced ? ` Last TrendTrack update: ${new Date(lastSynced).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}.` : ""} Updates by itself every morning: every store's active ads and monthly visits (free lookups; the new month comes in when TrendTrack's free number switches, usually days to weeks after the 1st). A store still on the old month from the 10th also gets TrendTrack's paid traffic data (1 credit, at most every 3 days) when credits are left. Visits = the last full month, Last month visits = the month before. When the next month comes in, Visits moves over to Last month visits (grey = the new month isn't in from TrendTrack yet for that store). MoM % = change between them.`}
      // Tiles are numbers only (owner, 17 Dec 2026): Status, Show (fast growers) and Sort are in the filter row
      stats={[
        { label: "Tracked", value: String(competitors.length) },
        { label: "Scaling", value: String(scalingCount), color: "var(--green)" },
        { label: "Watching", value: String(watchingCount), color: "var(--accent)" },
        { label: "Fast growers", value: String(fastCount), color: "var(--green)", sub: `${fmt(FAST_MIN)}+ visits, up from <${fmt(FAST_FROM)} or doubled` },
        { label: "Meta ads", value: fmt(competitors.reduce((s, c) => s + (c.active_ads || 0), 0)), color: "var(--orange)" },
      ]}
      // one place: Refresh and Add competitor sit right above the list; Find Competitors is in the step bar (owner, 17 Dec 2026)
      actions={<Button href="/opportunities?fast=1" title="Products the fast growers sell that we don't">Products from fast growers</Button>}
    >
      <ResearchFlow />
      {syncInfo && wantMonth && (
        <div className="mb-3 text-[12px] flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: upToDate >= competitors.length * 0.9 ? "var(--green)" : "var(--orange)" }} />
          <span className="font-medium" style={{ color: "var(--text)" }}>TrendTrack sync</span>
          <span style={{ color: "var(--text-muted)" }}>
            {monthName(wantMonth)} numbers in for <b style={{ color: "var(--text)" }}>{upToDate}</b> of {competitors.length} stores
          </span>
          <span style={{ color: "var(--text-dim)" }}>
            {lastRun ? `Last check ${new Date(lastRun.ran_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}${lastRun.result?.refreshed != null ? ` · ${lastRun.result.refreshed} refreshed` : ""}${lastRun.result?.remaining ? ` · ${lastRun.result.remaining} to go (continues by itself)` : ""}${lastRun.result?.waiting ? ` · ${lastRun.result.waiting} waiting for TrendTrack's new month` : ""}${lastRun.result?.historySkipped ? ` · TrendTrack credits used up: new-month visits go on by themselves when credits are back (${lastRun.result.historySkipped})` : ""}` : "No automatic check has run yet"}
          </span>
          {lastErr && <span style={{ color: "var(--red)" }}>Error: {lastErr}</span>}
        </div>
      )}
      {competitors.length > 0 && (
        <div className="mb-3 text-[12px] flex flex-wrap items-center gap-x-3 gap-y-1" title="Which stores run Google ads, from TrendTrack. Every store is checked once by itself, nothing is removed. Not now = had Google ads before, none live.">
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: googleLeft?.left === 0 ? "var(--green)" : "var(--orange)" }} />
          <span className="font-medium" style={{ color: "var(--text)" }}>Google ads</span>
          {GOOGLE_STATES.map((g) => (
            <button key={g} type="button" className="hover:underline" style={{ color: "var(--text-muted)" }} onClick={() => setGoogleFilter({ mode: "include", values: [g] })}>
              <b className="tabular-nums" style={{ color: "var(--text)" }}>{googleCounts[g].toLocaleString()}</b> {GOOGLE_LABEL[g].toLowerCase()}
            </button>
          ))}
          <span style={{ color: "var(--text-dim)" }}>
            {googleLeft?.stopped ? `Check stopped: ${googleLeft.stopped}` : googleLeft?.left ? `${googleLeft.left.toLocaleString()} still to check (goes on by itself)` : googleLeft ? "All checked" : "Check starts by itself"}
          </span>
        </div>
      )}
      <div id="competitor-list" />
      {/* one place (owner, 17 Dec 2026): the visit-bracket chips were a second Visits filter; their counts are in the
          Visits filter's options now. Refresh and Add competitor are the list's tools, on the right of this row. */}
      <FilterBar right={<>
        <span className="text-[11.5px] tabular-nums" style={{ color: "var(--text-dim)" }}>{filtered.length} of {competitors.length}</span>
        {refreshMsg && <span className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>{refreshMsg}</span>}
        <Button size="sm" onClick={refreshNow} disabled={refreshing}>{refreshing ? "Refreshing…" : "Refresh from TrendTrack"}</Button>
        <Button size="sm" variant="primary" onClick={() => setShowForm(!showForm)}>Add competitor</Button>
      </>}>
        <input type="text" placeholder="Search domain, name, niche…" value={search} onChange={(e) => setSearch(e.target.value)}
          className="px-2.5 py-1 rounded-lg text-[11.5px] w-48 outline-none" style={inputStyle} />
        <FilterSelect label="Status" options={["new", "watching", "scaling", "dead"]} value={statusFilter} onChange={setStatusFilter} />
        <PillSelect
          label="Show"
          value={fastOnly ? "fast" : "all"}
          // Same as the old Fast growers tile: only fast growers, biggest month-on-month growth first
          onChange={(v) => { if (v === "fast") { setFastOnly(true); setSortBy("mom_pct"); setSortDir("desc") } else setFastOnly(false) }}
          options={[{ value: "all", label: "All stores" }, { value: "fast", label: `Fast growers (${fastCount})` }]}
          title={`Fast grower = ${fmt(FAST_MIN)}+ visits, up from under ${fmt(FAST_FROM)} or doubled in a month`}
        />
        <FilterSelect label="Country" options={allCountries} value={countryFilter} onChange={setCountryFilter} />
        <FilterSelect label="Visits" options={[...VISIT_BRACKETS.map((b) => ({ value: b.key as string, label: `${b.label} (${bracketCounts.get(b.key) || 0})` })), { value: NO_VISITS, label: `No visits data (${bracketCounts.get(NO_VISITS) || 0})` }]} value={bracketFilter} onChange={setBracketFilter} />
        <FilterSelect label="Niche" options={allNiches.map((n) => String(n))} value={nicheFilter} onChange={setNicheFilter} />
        <FilterSelect label="CSS" options={allCss} value={cssFilter} onChange={setCssFilter} />
        <FilterSelect label="Google ads" options={GOOGLE_STATES.map((g) => ({ value: g as string, label: `${GOOGLE_LABEL[g]} (${googleCounts[g].toLocaleString()})` }))} value={googleFilter} onChange={setGoogleFilter} />
        <PillSelect
          label="Sort"
          value={`${sortBy}:${sortDir}`}
          onChange={(v) => { const [f, d] = v.split(":"); setSortBy(f); setSortDir(d as "asc" | "desc") }}
          options={[
            { value: "last_full_month_visits:desc", label: `${curLabel}: high → low` },
            { value: "last_full_month_visits:asc", label: `${curLabel}: low → high` },
            { value: "prior_month_visits:desc", label: `${prevLabel}: high → low` },
            { value: "prior_month_visits:asc", label: `${prevLabel}: low → high` },
            { value: "mom_pct:desc", label: "MoM %: high → low" },
            { value: "mom_pct:asc", label: "MoM %: low → high" },
            { value: "growth_30d:desc", label: "Growth: high → low" },
            { value: "growth_30d:asc", label: "Growth: low → high" },
            { value: "active_ads:desc", label: "Meta ads: most → least" },
            { value: "active_ads:asc", label: "Meta ads: least → most" },
            { value: "products_count:desc", label: "Products: most → least" },
            { value: "products_count:asc", label: "Products: least → most" },
            { value: "est_monthly_revenue:desc", label: "Revenue: high → low" },
            { value: "est_monthly_revenue:asc", label: "Revenue: low → high" },
            { value: "tp_reviews:desc", label: "TP reviews: most → least" },
            { value: "tp_reviews:asc", label: "TP reviews: least → most" },
            { value: "tp_rating:desc", label: "TP rating: high → low" },
            { value: "tp_rating:asc", label: "TP rating: low → high" },
          ]}
        />
        {(statusFilter.values.length > 0 || countryFilter.values.length > 0 || nicheFilter.values.length > 0 || cssFilter.values.length > 0 || googleFilter.values.length > 0 || search) && (
          <Button variant="ghost" size="sm" onClick={() => { setStatusFilter(EMPTY_FILTER); setCountryFilter(EMPTY_FILTER); setNicheFilter(EMPTY_FILTER); setCssFilter(EMPTY_FILTER); setGoogleFilter(EMPTY_FILTER); setSearch("") }}>
            Clear filters
          </Button>
        )}
      </FilterBar>

      {showForm && (
        <Panel title="Add competitor" className="mb-4">
          <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-4 gap-std">
            <input type="text" required placeholder="domain.com" value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })}
              className="px-3 py-1.5 rounded-lg text-[12.5px] outline-none" style={inputStyle} />
            <input type="text" placeholder="Store name (optional)" value={form.store_name} onChange={(e) => setForm({ ...form, store_name: e.target.value })}
              className="px-3 py-1.5 rounded-lg text-[12.5px] outline-none" style={inputStyle} />
            <input type="text" placeholder="Niche" value={form.niche} onChange={(e) => setForm({ ...form, niche: e.target.value })}
              className="px-3 py-1.5 rounded-lg text-[12.5px] outline-none" style={inputStyle} />
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? "Saving…" : "Add"}
            </Button>
          </form>
        </Panel>
      )}

      {loading ? (
        <Loading>Loading competitors…</Loading>
      ) : sorted.length === 0 ? (
        <EmptyState title={competitors.length === 0 ? "No competitors tracked yet" : "No competitors match these filters"}>
          {competitors.length === 0 ? "Click Add competitor, or ask Claude to get them from TrendTrack." : "Change or clear the filters to see more."}
        </EmptyState>
      ) : (
        <Panel pad={false}>
          <div className="overflow-x-auto">
          <table className="w-full table-tight">
            <thead>
              <tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Competitor</th>
                <ThSort label={curLabel} field="last_full_month_visits" sortBy={sortBy} setSortBy={setSortBy} sortDir={sortDir} setSortDir={setSortDir} />
                <ThSort label={prevLabel} field="prior_month_visits" sortBy={sortBy} setSortBy={setSortBy} sortDir={sortDir} setSortDir={setSortDir} />
                <ThSort label="MoM %" field="mom_pct" sortBy={sortBy} setSortBy={setSortBy} sortDir={sortDir} setSortDir={setSortDir} />
                <ThSort label="30d growth" field="growth_30d" sortBy={sortBy} setSortBy={setSortBy} sortDir={sortDir} setSortDir={setSortDir} />
                <th className={`${TH} text-center`}>Markets</th>
                <th className={`${TH} text-left`} title="Shopping partner on their Google ads (the name after 'By' or 'Van')">CSS</th>
                <th className={`${TH} text-left`} title="Do they run Google ads? From TrendTrack; hover a store for the date">Google ads</th>
                <ThSort label="Meta ads" field="active_ads" sortBy={sortBy} setSortBy={setSortBy} sortDir={sortDir} setSortDir={setSortDir} />
                <ThSort label="Products" field="products_count" sortBy={sortBy} setSortBy={setSortBy} sortDir={sortDir} setSortDir={setSortDir} />
                <th className={`${TH} text-right`} title="How many Find Competitors keywords (Seasons keywords + the top searches in its market) this store sells. More = a store worth studying. Hover for the biggest ones.">Keywords</th>
                <ThSort label="TP" field="tp_reviews" sortBy={sortBy} setSortBy={setSortBy} sortDir={sortDir} setSortDir={setSortDir} />
                <th className={`${TH} text-right`}>Revenue</th>
                <th className={`${TH} text-center`} title="How many of their best-sellers we also sell">Coverage</th>
                <th className={`${TH} text-center`}>Status</th>
              </tr>
            </thead>
            <tbody>
              {sorted.slice(0, limit).map((c) => {
                const mom = momPct(c.last_full_month_visits, c.prior_month_visits)
                const cov = coverageSums[c.domain]
                const isExpanded = expanded === c.domain
                return (
                  <CompetitorRow
                    lfmYm={lfmYm}
                    kw={kwByDomain[(c.domain || "").toLowerCase().replace(/^www\./, "")]}
                    key={c.id}
                    c={c}
                    mom={mom}
                    cov={cov}
                    isExpanded={isExpanded}
                    usdPerEur={usdPerEur}
                    onToggleExpand={() => toggleExpand(c.domain)}
                    onUpdateStatus={(status) => c.id && updateStatus(c.id, status)}
                    onRemove={() => c.id && window.confirm(`Remove ${c.domain} from the Competitors page? This can't be undone.`) && remove(c.id!)}
                    covProducts={isExpanded ? covProducts : []}
                    covMap={isExpanded ? covMapLocal : new Map()}
                    covLoading={isExpanded && covLoading}
                    autoMatchLoading={autoMatchLoading === c.domain}
                    onAutoMatch={() => runAutoMatch(c.domain)}
                    onVerify={verifyCoverage}
                    onSetStatus={setCoverageStatus}
                  />
                )
              })}
            </tbody>
          </table>
          </div>
          {sorted.length > limit && (
            <div className="flex items-center justify-center gap-3 py-3 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
              Showing {limit.toLocaleString()} of {sorted.length.toLocaleString()}
              <Button size="sm" variant="ghost" onClick={() => setLimit((l) => l + 100)}>Show 100 more</Button>
            </div>
          )}
        </Panel>
      )}
      <CompetitorVisitorTypes />
    </PageShell>
  )
}

// Competitor visitors per clothing type (moved here from Seasons): when a type goes up, its season is starting.
function CompetitorVisitorTypes() {
  const visits = useSeasonVisits()
  const [market, setMarket] = useState("US")
  return (
    <div className="mt-4">
      <div className="flex justify-end mb-2">
        <PillSelect label="Market" value={market} onChange={setMarket} options={["US", "UK", "IE", "AU"]} align="right" />
      </div>
      <VisitorLinesPanel data={visits.data} error={visits.error} market={market} onReload={visits.reload} />
    </div>
  )
}

function GoogleCell({ c }: { c: Competitor }) {
  const g = googleAdsOf(c.notes)
  if (g.state === "unknown") return <span style={{ color: "var(--text-muted)" }} title={g.checked ? `TrendTrack has no Google numbers for this store (checked ${longDay(g.checked)})` : "Not checked yet, goes by itself"}>—</span>
  const when = g.checked ? `checked ${longDay(g.checked)}` : c.created_at ? `seen when the store was added, ${longDay(c.created_at)}` : "seen when the store was added"
  const what = g.state === "running" ? (g.active ? `${g.active.toLocaleString()} Google ads live` : "Runs Google ads") : g.state === "earlier" ? "Had Google ads before, none live" : "TrendTrack never saw a Google ad of this store"
  return <Badge tone={GOOGLE_TONE[g.state]} title={`${what} (TrendTrack, ${when})`}>{g.state === "running" && g.active ? `${fmt(g.active)} live` : GOOGLE_LABEL[g.state]}</Badge>
}

function CompetitorRow({
  lfmYm, kw, c, mom, cov, isExpanded, usdPerEur, onToggleExpand, onUpdateStatus, onRemove,
  covProducts, covMap, covLoading, autoMatchLoading, onAutoMatch, onVerify, onSetStatus,
}: {
  lfmYm: string; kw: { n: number; top: string[]; market: string } | undefined; c: Competitor; mom: number | null; cov: CoverageSum | undefined
  isExpanded: boolean; usdPerEur: number
  onToggleExpand: () => void; onUpdateStatus: (s: Competitor["status"]) => void; onRemove: () => void
  covProducts: CpProduct[]; covMap: Map<number, CoverageRow>; covLoading: boolean
  autoMatchLoading: boolean; onAutoMatch: () => void
  onVerify: (cpId: number, verified: boolean) => void
  onSetStatus: (cpId: number, status: string) => void
}) {
  return (
    <>
      <tr className="group row-hover" style={ROW_BORDER}>
        <td className={TD}>
          <a href={safeHref(c.store_url || `https://${c.domain}`)} target="_blank" rel="noopener noreferrer"
            className="hover:underline font-medium" style={{ color: "var(--accent)" }}>
            {c.domain || c.store_name}
          </a>
          {isFastGrower(c) && (
            <span className="ml-1.5 text-[10.5px] px-1.5 py-[1px] rounded-full align-middle whitespace-nowrap inline-block" title={`${fmt(c.prior_month_visits)} → ${fmt(c.last_full_month_visits)} visits in a month`}
              style={{ background: "rgba(48,209,88,0.14)", color: "var(--green)" }}>Fast grower</span>
          )}
          {c.niche && <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>{c.niche}</div>}
        </td>
        <td className={`${TD} text-right tabular-nums`}>
          {c.last_full_month_visits != null || c.monthly_visits != null ? (
            // grey = the newest month isn't in yet for this store (older numbers shown)
            <span title={c.visits_month && c.visits_month !== lfmYm ? `Still ${c.visits_month}: the new month isn't in from TrendTrack yet` : c.visits_month ? `Visits in ${c.visits_month}` : undefined}
              style={{ color: c.visits_month && c.visits_month !== lfmYm ? "var(--text-dim)" : undefined }}>
              {fmt(c.last_full_month_visits ?? c.monthly_visits)}
            </span>
          ) : <span style={{ color: "var(--text-muted)" }}>—</span>}
        </td>
        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
          {c.prior_month_visits != null ? fmt(c.prior_month_visits) : "—"}
        </td>
        <td className={`${TD} text-right tabular-nums`}>
          {mom != null ? (
            <span style={{ color: mom > 0 ? "var(--green)" : mom < 0 ? "var(--red)" : "var(--text-muted)" }}>
              {mom > 0 ? "▲" : mom < 0 ? "▼" : ""} {mom > 0 ? "+" : ""}{mom.toFixed(1)}%
            </span>
          ) : <span style={{ color: "var(--text-muted)" }}>—</span>}
        </td>
        <td className={`${TD} text-right tabular-nums`}>
          {c.growth_30d != null ? (
            <span style={{ color: c.growth_30d > 0 ? "var(--green)" : c.growth_30d < 0 ? "var(--red)" : "var(--text-muted)" }}>
              {c.growth_30d > 0 ? "▲" : c.growth_30d < 0 ? "▼" : ""} {c.growth_30d > 0 ? "+" : ""}{c.growth_30d.toFixed(1)}%
            </span>
          ) : "—"}
        </td>
        <td className={`${TD} text-center`} style={{ color: "var(--text-muted)" }}>
          {Array.isArray(c.markets) && c.markets.length > 0
            ? c.markets.slice(0, 4).map((m) => m.toUpperCase()).join(" ")
            : "—"}
        </td>
        <td className={`${TD} whitespace-nowrap`} style={{ color: c.css_partners?.length ? "var(--text)" : "var(--text-muted)" }}>
          {c.css_partners?.length ? c.css_partners.join(", ") : "—"}
        </td>
        <td className={TD}><GoogleCell c={c} /></td>
        <td className={`${TD} text-right tabular-nums`}>{c.active_ads != null ? fmt(c.active_ads) : "—"}</td>
        <td className={`${TD} text-right tabular-nums`}>{fmt(c.products_count)}</td>
        <td className={`${TD} text-right tabular-nums`}>
          {kw ? (
            <Link href={`/keyword-maker?market=${kw.market}&show=covered`} className="hover:underline" title={`Sells ${kw.n} of the top keywords in ${kw.market}: ${kw.top.join(", ")}`}>{kw.n}</Link>
          ) : <span style={{ color: "var(--text-muted)" }}>—</span>}
        </td>
        <td className={`${TD} text-right tabular-nums`}>
          {c.tp_reviews != null || c.tp_rating != null ? (
            <a href={`https://www.trustpilot.com/review/${c.domain}`} target="_blank" rel="noopener noreferrer"
              className="hover:underline whitespace-nowrap" title={c.tp_checked ? `Trustpilot checked ${c.tp_checked}` : "Trustpilot"}>
              {c.tp_rating != null && (
                <span style={{ color: c.tp_rating >= 4 ? "var(--green)" : c.tp_rating >= 3 ? "var(--amber, #fbbf24)" : "var(--red)" }}>
                  {Number(c.tp_rating).toFixed(1)}★
                </span>
              )}
              {c.tp_rating != null && c.tp_reviews != null && <span style={{ color: "var(--text-dim)" }}> · </span>}
              {c.tp_reviews != null && <span style={{ color: "var(--text-muted)" }}>{fmt(c.tp_reviews)}</span>}
            </a>
          ) : "—"}
        </td>
        <td className={`${TD} text-right tabular-nums`}>{fmtRev(c.est_monthly_revenue, usdPerEur)}</td>
        <td className={`${TD} text-center`}>
          <button
            type="button"
            onClick={onToggleExpand}
            className="chip"
          >
            {cov && cov.total > 0 ? `${cov.covered}/${cov.total}` : "—"}
            <svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
              style={{ transform: isExpanded ? "rotate(180deg)" : undefined, transition: "transform 0.15s" }}>
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
        </td>
        <td className={`${TD} text-center`}>
          <div className="inline-flex items-center gap-1.5">
            <PillSelect
              value={c.status}
              onChange={(v) => onUpdateStatus(v as Competitor["status"])}
              options={["new", "watching", "scaling", "dead"]}
            />
            <button type="button" title={`Remove ${c.domain}`} aria-label={`Remove ${c.domain}`}
              className="opacity-0 group-hover:opacity-60 hover:!opacity-100 p-1 rounded transition-opacity"
              style={{ color: "var(--red)" }} onClick={onRemove}>
              <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
              </svg>
            </button>
          </div>
        </td>
      </tr>
      {isExpanded && (
        <tr>
          <td colSpan={15} style={{ padding: 0, background: "rgba(255,255,255,0.02)" }}>
            <CoverageDetail
              domain={c.domain}
              products={covProducts}
              covMap={covMap}
              loading={covLoading}
              autoMatchLoading={autoMatchLoading}
              onAutoMatch={onAutoMatch}
              onVerify={onVerify}
              onSetStatus={onSetStatus}
            />
          </td>
        </tr>
      )}
    </>
  )
}

function CoverageDetail({
  domain, products, covMap, loading, autoMatchLoading, onAutoMatch, onVerify, onSetStatus,
}: {
  domain: string; products: CpProduct[]; covMap: Map<number, CoverageRow>; loading: boolean
  autoMatchLoading: boolean; onAutoMatch: () => void
  onVerify: (cpId: number, verified: boolean) => void
  onSetStatus: (cpId: number, status: string) => void
}) {
  if (loading) return <div className="p-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>Loading best-sellers…</div>

  if (products.length === 0) {
    return (
      <div className="p-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>
        No best-sellers saved for {domain} yet. First scan this competitor on the Product Ideas page.
      </div>
    )
  }

  return (
    <div className="p-3">
      <div className="flex items-center justify-between mb-3">
        <span className="text-[12.5px] font-medium" style={{ color: "var(--text)" }}>
          Best-sellers of {domain}
        </span>
        <Button size="sm" onClick={onAutoMatch} disabled={autoMatchLoading}>
          {autoMatchLoading ? "Matching…" : "Find matches in my products"}
        </Button>
      </div>
      <div className="grid gap-2">
        {products.map((p) => {
          const cov = covMap.get(p.id)
          return (
            <div key={p.id} className="flex items-center gap-3 px-3 py-2 rounded-lg" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }}>
              {p.image && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.image} alt="" className="w-10 h-10 rounded object-cover shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />
              )}
              <div className="flex-1 min-w-0">
                <a href={safeHref(p.url)} target="_blank" rel="noopener noreferrer"
                  className="text-[12.5px] font-medium hover:underline truncate block" style={{ color: "var(--text)" }}>
                  {p.title}
                </a>
                <div className="flex items-center gap-2 mt-0.5">
                  {p.price != null && (
                    <span className="text-[11.5px] tabular-nums" style={{ color: "var(--text-dim)" }}>
                      {p.currency || ""}{p.price.toFixed(2)}
                    </span>
                  )}
                  {p.bestseller_rank != null && (
                    <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>#{p.bestseller_rank}</span>
                  )}
                  {p.product_type && (
                    <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{p.product_type}</span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {cov?.own_product_title && (
                  <span className="text-[11.5px] max-w-[200px] truncate" style={{ color: "var(--text-dim)" }} title={cov.own_product_title}>
                    ↔ {cov.own_product_title}
                  </span>
                )}
                <CoverageStatusPill status={cov?.status || "not_covered"} onSetStatus={(s) => onSetStatus(p.id, s)} />
                {cov && cov.status !== "not_covered" && (
                  <button
                    type="button"
                    onClick={() => onVerify(p.id, !cov.verified)}
                    className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[11.5px] transition-colors"
                    style={{
                      background: cov.verified ? "rgba(48,209,88,0.15)" : "rgba(255,255,255,0.05)",
                      color: cov.verified ? "var(--green)" : "var(--text-muted)",
                    }}
                    title={cov.verified ? "Checked. Click to undo." : "Click when you have checked this match is right"}
                  >
                    <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                    {cov.verified ? "Checked" : "Check"}
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function CoverageStatusPill({ status, onSetStatus }: { status: string; onSetStatus: (s: string) => void }) {
  const tones: Record<string, "green" | "amber" | "grey"> = {
    covered: "green",
    partly_covered: "amber",
    not_covered: "grey",
  }
  const labels: Record<string, string> = {
    covered: "Covered",
    partly_covered: "Partly",
    not_covered: "Not covered",
  }
  const next: Record<string, string> = {
    not_covered: "partly_covered",
    partly_covered: "covered",
    covered: "not_covered",
  }
  return (
    <button type="button" onClick={() => onSetStatus(next[status] || "not_covered")}>
      <Badge tone={tones[status] || "grey"}>{labels[status] || status}</Badge>
    </button>
  )
}

function ThSort({ label, field, sortBy, setSortBy, sortDir, setSortDir }: {
  label: string; field: string
  sortBy: string; setSortBy: (f: string) => void
  sortDir: "desc" | "asc"; setSortDir: (d: "desc" | "asc") => void
}) {
  const active = sortBy === field
  return (
    <th className={`${TH} text-right cursor-pointer select-none`}
      style={{ color: active ? "var(--text)" : "var(--text-dim)" }}
      onClick={() => { if (active) { setSortDir(sortDir === "desc" ? "asc" : "desc") } else { setSortBy(field); setSortDir("desc") } }}>
      {label}{active ? (sortDir === "desc" ? " ▼" : " ▲") : ""}
    </th>
  )
}
