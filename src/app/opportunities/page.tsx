"use client"
import { storeLabel } from "@/lib/constants"
import { FoldPanel, SelectionBar } from "@/components/Section"
import { useCallback, useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { safeHref } from "@/lib/safe-href"
import { growthText, isFastGrower, pickLine, pickSource, shortVisits, VALIDATED, weakSource } from "@/lib/competitor-rules"
import { useLiveReload } from "@/lib/live"
import { runCompetitorScan, type ScanProgress } from "@/lib/competitor-scan"
import { ADAPT_CHECKS, TARGET_STORES, daysBetween, todayIn, missingChecks, type OppStatus } from "@/lib/opportunity-engine"
import { ImportJobActions, type ImportJob } from "@/components/ImportJobActions"
import { FilterSelect, EMPTY_FILTER, passes, passesAny, type FilterValue } from "@/components/FilterSelect"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { PageShell } from "@/components/PageShell"
import { ResearchFlow } from "@/components/ResearchFlow"
import { STATUS_LABEL as SEASON_LABEL, type CategorySeason } from "@/lib/season-keywords"
import { Panel, Badge, Button, Notice, Loading, EmptyState } from "@/components/ui"
import { FixBanner } from "@/components/FixBanner"
import { UploadPlanner } from "@/components/UploadPlanner"
import { SlidingTabs, PickBox } from "@/components/motion"
import { tidyDay } from "@/lib/tidy-number"

interface Evidence {
  key: string
  competitor_domain: string
  competitor_name: string | null
  url: string
  title: string
  image: string | null
  price: number | null
  currency: string | null
  currency_assumed: boolean
  first_seen: string
  last_seen: string
  published_at: string | null
  bestseller_rank: number | null
  visits?: number
  visits_before?: number | null
}

interface Opportunity {
  id: number
  title: string
  category: string | null
  gender: string | null
  image: string | null
  status: OppStatus
  priority: "high" | "medium" | "low" | null
  priority_reason: string | null
  evidence_score: number | null
  commercial_score: number | null
  evidence?: Evidence[] // only in the detail response (loaded when a card opens)
  competitor_domains?: string[]
  first_source_url?: string | null
  competitor_count: number
  observations?: string[]
  inferences?: string[]
  data_gaps?: string[]
  season: string | null
  event_label: string | null
  event_date: string | null
  launch_by: string | null
  timing_source: "calendar" | "assumed" | null
  timing_note: string | null
  markets: string[]
  target_store: string | null
  source_url: string | null
  catalogue_match: string | null
  notes: string
  adapt_checks: Record<string, boolean>
  last_import_job_id: number | null
  first_observed: string | null
  last_observed: string | null
  updated_at: string
}

interface HistoryRow {
  id: number
  at: string
  from_status: string | null
  to_status: string | null
  note: string
}

const STATUS_LABEL: Record<OppStatus, string> = {
  new: "New",
  under_review: "Under review",
  approved: "Approved",
  queued: "Queued for import",
  importing: "Importing",
  imported: "Imported",
  adapting: "Adapting",
  ready_for_review: "Ready for final review",
  ready_to_publish: "Ready to publish",
  saved: "Saved for later",
  rejected: "Rejected",
  failed: "Import failed",
}

const TABS: { key: string; label: string; statuses: OppStatus[] }[] = [
  { key: "review", label: "To review", statuses: ["new", "under_review"] },
  { key: "approved", label: "Approved", statuses: ["approved"] },
  { key: "import", label: "Importing", statuses: ["queued", "importing", "failed"] },
  { key: "adapt", label: "Adapting", statuses: ["imported", "adapting"] },
  { key: "ready", label: "Ready", statuses: ["ready_for_review", "ready_to_publish"] },
  { key: "saved", label: "Saved", statuses: ["saved"] },
  { key: "rejected", label: "Rejected", statuses: ["rejected"] },
]

const PRIORITY_TONE = { high: "green", medium: "amber", low: "grey" } as const
const PRIORITY_LABEL = { high: "High priority", medium: "Medium priority", low: "Low priority" }
const STORE_TZ: Record<string, string> = Object.fromEntries(TARGET_STORES.map((s) => [s.name, s.timezone]))
// Google stores only: Product Ideas are products from Google Shopping competitors (Lumé is a Meta store)
const STORE_NAMES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const STORE_MARKET: Record<string, string> = { "Walsh & Farley": "IE", "Carter & Collins": "UK", "Susan & Allen": "US", "Helen Downey": "AU" }

const border = { borderColor: "rgba(255,255,255,0.1)", color: "var(--text)" }

function money(price: number | null, cur: string | null, assumed: boolean) {
  if (price == null) return "—"
  return `${cur || "?"} ${price.toFixed(2)}${assumed ? "*" : ""}`
}

export default function OpportunitiesPage() {
  const router = useRouter()
  const [opps, setOpps] = useState<Opportunity[]>([])
  const [jobs, setJobs] = useState<ImportJob[]>([])
  const [patterns, setPatterns] = useState<{ label: string; detail: string }[]>([])
  const [scanInfo, setScanInfo] = useState<{ products_in_window: number; competitors_in_window: number; last_scan: string | null } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [setupNeeded, setSetupNeeded] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [scan, setScan] = useState<ScanProgress | null>(null)
  const [scanning, setScanning] = useState(false)

  const [tab, setTab] = useState("review")
  const [fStore, setFStoreF] = useState<FilterValue>(EMPTY_FILTER)
  const [fMarket, setFMarket] = useState<FilterValue>(EMPTY_FILTER)
  const [fCompetitor, setFCompetitor] = useState<FilterValue>(EMPTY_FILTER)
  const [fCategory, setFCategory] = useState<FilterValue>(EMPTY_FILTER)
  const [fSeason, setFSeasonF] = useState<FilterValue>(EMPTY_FILTER)
  const [fPriority, setFPriority] = useState<FilterValue>(EMPTY_FILTER)
  // Keyword filter (deep link ?q= from Find Competitors / Keyword Research): every word must be in the title
  const [kwq, setKwq] = useState("")
  const [hidden, setHidden] = useState<Record<string, number>>({})
  // Draw 50 cards at a time: drawing every idea (with its photo) froze the browser once there were thousands
  const [limit, setLimit] = useState(50)
  // Fast growers (Competitors page rule): only products from stores that shot up last month (coach Kevin, 10 Dec)
  const [fastOnly, setFastOnly] = useState(false)
  const [inSeasonOnly, setInSeasonOnly] = useState(false)
  const [planStore, setPlanStore] = useState<string | null>(null)
  const [focusCat, setFocusCat] = useState<string | null>(null)
  // Season per clothing type and market, this month (same rule as the Seasons page)
  const [seasons, setSeasons] = useState<Record<string, Map<string, CategorySeason>>>({})
  // Product Importer stage per idea (and the status sync), from /api/opportunities/to-importer
  const [importer, setImporter] = useState<Record<number, { jobId: number; status: string; label: string; live?: boolean }>>({})
  const [importerRead, setImporterRead] = useState<"loading" | "ok" | "failed">("loading")
  const [fastDomains, setFastDomains] = useState<Set<string> | null>(null)
  useEffect(() => {
    if (!fastOnly || fastDomains) return
    const all: { domain: string; last_full_month_visits: number | null; prior_month_visits: number | null }[] = []
    ;(async () => {
      for (let from = 0; ; ) {
        const r = await fetch("/api/db", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ table: "competitors", op: "select", columns: "id,domain,last_full_month_visits,prior_month_visits", filters: [["gte", "id", from]], order: [{ column: "id", ascending: true }], limit: 1000 }) }).then((x) => x.json()).catch(() => null)
        const rows = (r?.data || []) as (typeof all[number] & { id: number })[]
        all.push(...rows)
        if (rows.length < 1000) break
        from = rows[rows.length - 1].id + 1
      }
      setFastDomains(new Set(all.filter(isFastGrower).map((c) => c.domain.toLowerCase().replace(/^www\./, ""))))
    })()
  }, [fastOnly, fastDomains])
  // Keywords competitors sell but our store doesn't, per market (Find Competitors data)
  const [gapKws, setGapKws] = useState<{ market: string; stores: string[]; list: { keyword: string; volume: number | null; sellers: number }[] }[]>([])
  // Deep links (?store=, ?season=) set a single included value.
  const setFStore = (v: string) => setFStoreF({ mode: "include", values: [v] })
  const setFSeason = (v: string) => setFSeasonF({ mode: "include", values: [v] })
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [open, setOpen] = useState<number | null>(null)
  const [bulkStore, setBulkStore] = useState("")
  // Batch from the upload planner: when set, the list shows only these
  const [batch, setBatch] = useState<{ ids: Set<number>; store: string } | null>(null)

  const CACHE_KEY = "opportunities:v4" // v4 (22 Dec 2026): v3 still held ideas that aren't a strong competitor's bestseller
  const applyData = (json: { opportunities?: Opportunity[]; jobs?: ImportJob[]; patterns?: { label: string; detail: string }[]; scan?: typeof scanInfo; tab_counts?: Record<string, number | null>; review_cap?: number }) => {
    const list = json.opportunities || []
    setOpps(list)
    // Ideas per tab that the server has but didn't send (it sends the top review_cap to review); shown in the tab counts
    const hid: Record<string, number> = {}
    for (const t of TABS) {
      const server = json.tab_counts?.[t.key]
      if (server != null) hid[t.key] = Math.max(0, server - list.filter((o) => t.statuses.includes(o.status)).length)
    }
    setHidden(hid)
    setJobs(json.jobs || [])
    setPatterns(json.patterns || [])
    setScanInfo(json.scan || null)
  }
  // Show the last loaded list right away (this browser only), then refresh.
  useEffect(() => {
    try {
      localStorage.removeItem("opportunities:v3")
      const raw = localStorage.getItem(CACHE_KEY)
      if (raw) {
        applyData(JSON.parse(raw))
        setLoading(false)
      }
    } catch {
      // storage unavailable: load normally
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const load = useCallback(async (silent = false) => {
    try {
      // While the full competitor scan writes, the database is busy and a load can run past the server's time limit.
      // Vercel then answers with a plain-text error page, which made Safari say "The string did not match the expected
      // pattern" (owner, 16 Dec 2026). Read the answer as text, and try up to 3 times (5 s, 15 s apart) before showing
      // an error; the list from the last good load stays on screen meanwhile.
      let json: Record<string, unknown> & { error?: string; setup_needed?: boolean } = {}
      let res: Response | null = null
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, attempt === 1 ? 5000 : 15000))
        res = await fetch("/api/opportunities", { cache: "no-store" }).catch(() => null)
        const text = res ? await res.text().catch(() => "") : ""
        try {
          json = text ? JSON.parse(text) : {}
        } catch {
          json = { error: res && (res.status === 504 || /timeout|timed out/i.test(text)) ? "the product list took too long to load (the database is busy, e.g. while all competitors are scanned)" : `the server answered with an error page (HTTP ${res?.status ?? "no answer"})` }
        }
        // A 200 without the list (cut-off answer) counts as a failure: never swap the list for an empty one
        // (owner's screenshot, 16 Dec 2026: "To review 0 · No products yet" in the middle of the scan)
        if (res?.ok && !json.error && !Array.isArray((json as { opportunities?: unknown }).opportunities)) json = { error: "the product list came back incomplete" }
        if (res?.ok && !json.error) break
        if (json.setup_needed) break
      }
      if (!res?.ok || json.error) {
        if (!silent) setSetupNeeded(!!json.setup_needed)
        throw new Error(String(json.error || `HTTP ${res?.status ?? "no answer"}`) + ". The list below is from the last good load; it refreshes by itself.")
      }
      applyData(json as Parameters<typeof applyData>[0])
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(json))
      } catch {
        // quota exceeded: caching is optional
      }
      setError(null)
    } catch (e: unknown) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])
  useEffect(() => {
    fetch("/api/opportunities/to-importer", { cache: "no-store" }).then((r) => r.json()).then((j) => {
      if (j?.links) setImporter(j.links)
      setImporterRead(j?.links ? "ok" : "failed")
      if (j?.synced?.length) load(true)
    }).catch(() => setImporterRead("failed"))
  }, [load])
  useLiveReload(() => load(true))

  // Deep links from the calendar to-do list: ?season=, ?store=, ?tab=
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const season = sp.get("season")
    const st = sp.get("store")
    const t = sp.get("tab")
    const kq = sp.get("q")
    if (kq) setKwq(kq)
    if (sp.get("fast") === "1") setFastOnly(true)
    const cat = sp.get("category")
    if (cat) { setFCategory({ mode: "include", values: [cat] }); setFocusCat(cat) }
    const plan = sp.get("plan")
    if (plan) setPlanStore(plan)
    if (sp.get("inseason") === "1") setInSeasonOnly(true)
    if (season) setFSeason(season)
    if (st) setFStore(st)
    if (t && TABS.some((x) => x.key === t)) setTab(t)
  }, [])

  useEffect(() => {
    let live = true
    Promise.all(["US", "UK", "IE", "AU"].map((mk) =>
      fetch(`/api/season?country=${mk}&view=categories`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        .then((j) => [mk, new Map(((j?.categories || []) as CategorySeason[]).map((c) => [c.category, c]))] as const),
    )).then((rows) => { if (live) setSeasons(Object.fromEntries(rows)) })
    return () => { live = false }
  }, [])

  useEffect(() => {
    let live = true
    Promise.all(["US", "UK", "IE", "AU"].map((mk) =>
      fetch(`/api/competitor-finder?market=${mk}&view=notours&limit=10`).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => {
        if (!j?.list) return null
        return { market: mk, stores: (j.ourStores || []) as string[], list: j.list as { keyword: string; volume: number | null; sellers: number }[] }
      }),
    )).then((rows) => { if (live) setGapKws(rows.filter((r): r is NonNullable<typeof r> => !!r && r.list.length > 0)) })
    return () => { live = false }
  }, [])

  const kwWords = useMemo(() => {
    const OPT = new Set(["women", "womens", "men", "mens", "for", "the", "and", "with", "ladies"])
    return kwq.toLowerCase().replace(/[^a-z\u00C0-\u024F ]+/g, " ").split(/\s+/).filter((w) => w && !OPT.has(w)).map((w) => w.replace(/(ies)$/, "y").replace(/(es|s)$/, ""))
  }, [kwq])
  const kwMatch = useCallback((title: string) => {
    if (!kwWords.length) return true
    const words = title.toLowerCase().replace(/[^a-z\u00C0-\u024F ]+/g, " ").split(/\s+/)
    return kwWords.every((w) => words.some((t) => t.startsWith(w)))
  }, [kwWords])

  const flash = (m: string) => {
    if (!m) return
    setToast(m)
    setTimeout(() => setToast(null), 4000)
  }

  // "Scan all competitors now" (owner, 16 Dec 2026): starts the full server scan (same as 06:30) and shows its
  // progress. The page can be closed; it keeps running.
  const [full, setFull] = useState<{ running: boolean; round?: number; remaining?: number | null; finished?: boolean; error?: string; ran_at?: string | null; run_started?: string; finished_at?: string | null; read?: number | null; read_ok?: number | null; tracked?: number | null; queue_total?: number | null; rebuilding?: boolean; waiting?: boolean; recompute?: { validated?: number } | null } | null>(null)
  const [tick, setTick] = useState(0)
  const pollFull = useCallback(async () => {
    const j = await fetch("/api/opportunities/scan-all", { cache: "no-store" }).then((r) => r.json()).catch(() => null)
    // A count that didn't answer in time (busy database) comes back empty: keep the last numbers instead of dropping
    // to 0, and within one scan never let "stores read" or the round go backwards (owner, 16 Dec 2026: "make this
    // more smooth")
    if (j) setFull((prev) => {
      const same = prev && prev.run_started && prev.run_started === j.run_started
      const keep = (a: number | null | undefined, b: number | null | undefined) => (a == null ? b ?? null : same && b != null ? Math.max(a, b) : a)
      return { ...j, read: keep(j.read, prev?.read), read_ok: keep(j.read_ok, prev?.read_ok), queue_total: keep(j.queue_total, same ? prev?.queue_total : null), round: same ? Math.max(j.round || 1, prev?.round || 1) : j.round }
    })
    return j as { running: boolean } | null
  }, [])
  useEffect(() => {
    pollFull()
    // Every 5 s while it runs (live counts), every 30 s otherwise
    const t = setInterval(async () => { const j = await pollFull(); if (j && !j.running && full?.running) load() }, full?.running ? 5000 : 30000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full?.running])
  const startFullScan = async () => {
    const r = await fetch("/api/opportunities/scan-all", { method: "POST" })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { flash(j.error || `Could not start (HTTP ${r.status})`); return }
    setFull({ running: true, round: 1, read: 0, run_started: new Date().toISOString() })
    flash("Full scan started on the server: every competitor, in ~4-minute rounds. You can close this page.")
    setTimeout(pollFull, 3000)
  }

  // Old page-driven scan (8 short rounds from this page): replaced on the button by the full server scan above
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const startScan = async () => {
    setScanning(true)
    setError(null)
    try {
      // 1) Server scan in rounds (same as the daily automatic scan).
      let scanned = 0
      let blocked = 0
      let failedCount = 0
      for (let round = 1; round <= 8; round++) {
        setScan({ done: scanned, total: scanned + 1, current: `server scan, round ${round}`, products: 0, failed: [] })
        const res = await fetch("/api/opportunities/auto-scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recompute: false }) })
        const j = await res.json()
        if (!res.ok) throw new Error(j.error || `Scan failed (HTTP ${res.status})`)
        scanned += j.scanned
        blocked += j.blocked
        failedCount += j.failed.length
        if (j.remaining === 0 || j.scanned + j.failed.length === 0) break
      }
      // 2) If the stores block the server, read them from this browser instead.
      if (blocked > 0 && blocked >= scanned) {
        const r = await runCompetitorScan((p) => setScan(p))
        flash(`Scan done (browser): ${r.created} new, ${r.updated} updated${r.failed?.length ? ` · ${r.failed.length} stores unreadable` : ""}.`)
      } else {
        const rc = await fetch("/api/opportunities", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "recompute" }) })
        const rj = await rc.json()
        if (!rc.ok) throw new Error(rj.error || "Rebuilding opportunities failed")
        flash(`Scan done: ${scanned} stores read, ${rj.created} new, ${rj.updated} updated${rj.resurfaced ? `, ${rj.resurfaced} resurfaced` : ""}${failedCount ? ` · ${failedCount} stores unreadable` : ""}.`)
      }
      await load()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setScanning(false)
      setScan(null)
    }
  }

  const patch = async (id: number, body: Record<string, unknown>) => {
    const res = await fetch(`/api/opportunities/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    const json = await res.json()
    if (!res.ok) {
      flash(json.error || "Update failed")
      return false
    }
    setOpps((list) => list.map((o) => (o.id === id ? { ...o, ...json.opportunity } : o)))
    return true
  }

  const bulk = async (to: OppStatus) => {
    const ids = Array.from(selected)
    const res = await fetch("/api/opportunities/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, to, target_store: bulkStore || undefined }) })
    const json = await res.json()
    const failed = (json.results || []).filter((r: { ok: boolean }) => !r.ok)
    flash(`${ids.length - failed.length} updated${failed.length ? `, ${failed.length} skipped (${failed[0].error})` : ""}.`)
    setSelected(new Set())
    load()
  }

  // One click from the batch: approve the selected ideas (with the store), then send them to the Product Importer
  const [sending, setSending] = useState(false)
  const approveAndSend = async () => {
    const ids = Array.from(selected)
    if (!ids.length) return
    setSending(true)
    const res = await fetch("/api/opportunities/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, to: "approved", target_store: bulkStore || undefined }) })
    const json = await res.json().catch(() => ({}))
    const ok = ((json.results || []) as { id: number; ok: boolean }[]).filter((r) => r.ok).map((r) => r.id)
    const failed = ((json.results || []) as { ok: boolean; error?: string }[]).filter((r) => !r.ok)
    if (!ok.length) {
      setSending(false)
      flash(`Nothing approved${failed.length ? `: ${failed[0].error}` : ""}.`)
      return
    }
    if (failed.length) alert(`${failed.length} not approved: ${failed[0].error}. The other ${ok.length} go to the Product Importer.`)
    setBatch(null)
    await queue(ok)
    setSending(false)
  }

  // Approved ideas → Product Importer (New listings): it writes the listing, checks GMC, makes the Shopify draft
  // and publishes (max 10 a day). The importer shows the sent ideas per store and loads them into its box.
  const queue = async (ids: number[]) => {
    const res = await fetch("/api/opportunities/to-importer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) })
    const json = await res.json().catch(() => ({}))
    const failed = (json.results || []).filter((r: { ok: boolean }) => !r.ok)
    const sent = Object.values((json.byStore || {}) as Record<string, unknown[]>).reduce((n, x) => n + x.length, 0)
    setSelected(new Set())
    if (!sent) {
      flash(`Nothing sent${failed.length ? `: ${failed[0].error}` : ""}.`)
      load()
      return
    }
    if (failed.length) alert(`${failed.length} not sent: ${failed[0].error}`)
    router.push("/product-importer?from=ideas")
  }

  // ---------- filters
  const options = useMemo(() => {
    const uniq = (xs: (string | null | undefined)[]) => Array.from(new Set(xs.filter(Boolean) as string[])).sort()
    return {
      markets: uniq(opps.flatMap((o) => o.markets)),
      competitors: uniq(opps.flatMap((o) => o.competitor_domains || [])),
      categories: uniq(opps.map((o) => o.category)),
      seasons: uniq([...opps.map((o) => o.event_label || o.season), ...opps.map((o) => o.season), ...fSeason.values]),
    }
  }, [opps, fSeason])

  const seasonFor = useCallback((o: Opportunity) => {
    const mks = o.target_store ? [STORE_MARKET[o.target_store]].filter(Boolean) : Array.from(new Set(o.markets.map((m) => (m === "GB" ? "UK" : m))))
    return mks.map((market) => ({ market, s: o.category ? seasons[market]?.get(o.category) : undefined })).filter((x): x is { market: string; s: CategorySeason } => !!x.s)
  }, [seasons])
  // A store's all-time bestsellers hold summer sandals in December too: types nobody searches for now go last in To review
  const offNow = useCallback((o: Opportunity) => { const l = seasonFor(o); return l.length > 0 && l.every((x) => ["off_season", "phase_out"].includes(x.s.status)) }, [seasonFor])
  // Ready = drafts that wait for Put live. Live now or before is done, though the idea keeps its status (owner, 2 Jan 2027)
  const inTab = useCallback((o: Opportunity, t: (typeof TABS)[number]) => t.statuses.includes(o.status) && !(t.key === "ready" && importer[o.id]?.live), [importer])
  const tabNow = TABS.find((t) => t.key === tab)!
  const visible = useMemo(
    () => {
      const list = opps.filter(
        (o) =>
          inTab(o, tabNow) &&
          (!batch || batch.ids.has(o.id)) &&
          passes(fStore, o.target_store || "none") &&
          passesAny(fMarket, o.markets) &&
          passesAny(fCompetitor, o.competitor_domains || []) &&
          passes(fCategory, o.category) &&
          passesAny(fSeason, [o.event_label || o.season, o.season]) &&
          passes(fPriority, o.priority) &&
          kwMatch(o.title) &&
          (!fastOnly || !fastDomains || (o.competitor_domains || []).some((d) => fastDomains.has(d.toLowerCase().replace(/^www\./, "")))) &&
          (!inSeasonOnly || seasonFor(o).some((x) => x.s.inSeason)),
      )
      return tab === "review" ? [...list.filter((o) => !offNow(o)), ...list.filter(offNow)] : list
    },
    [opps, tab, tabNow, inTab, batch, fStore, fMarket, fCompetitor, fCategory, fSeason, fPriority, kwMatch, fastOnly, fastDomains, inSeasonOnly, seasonFor, offNow],
  )
  const counts = useMemo(() => Object.fromEntries(TABS.map((t) => [t.key, opps.filter((o) => inTab(o, t)).length + (hidden[t.key] || 0)])), [opps, hidden, inTab])
  const doneLive = opps.filter((o) => (o.status === "ready_for_review" || o.status === "ready_to_publish") && importer[o.id]?.live).length
  useEffect(() => setLimit(50), [tab, batch, kwq, fastOnly, inSeasonOnly, fStore, fMarket, fCompetitor, fCategory, fSeason, fPriority])
  // A keyword also searches every idea to review on the server (the page holds only the top ones), and adds the matches
  useEffect(() => {
    if (!kwWords.length) return
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/opportunities?q=${encodeURIComponent(kwWords.join(" "))}`, { cache: "no-store" })
        const json = (await res.json()) as { opportunities?: Opportunity[] }
        if (!res.ok || !Array.isArray(json.opportunities)) return
        const found = json.opportunities
        setOpps((list) => {
          const have = new Set(list.map((o) => o.id))
          const add = found.filter((o) => !have.has(o.id))
          if (!add.length) return list
          setHidden((h) => ({ ...h, review: Math.max(0, (h.review || 0) - add.filter((o) => ["new", "under_review"].includes(o.status)).length) }))
          return [...list, ...add]
        })
      } catch {
        // the keyword still filters the ideas on the page
      }
    }, 400)
    return () => clearTimeout(t)
  }, [kwWords])
  const jobById = useMemo(() => new Map(jobs.map((j) => [j.id, j])), [jobs])

  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  return (
    <PageShell
      title="Product Ideas"
      breadcrumb="Front End → Product Ideas"
      description="Exactly what to list: the bestsellers of validated competitors that we don't sell, with the season of each clothing type (from Seasons). Steps: 1. Plan the next upload (it puts in-season types first). 2. Review. 3. Import as draft. 4. Fix the listing in the Product Importer. 5. Final check. Nothing goes live from this page."
      actions={
        <Button variant="primary" onClick={startFullScan} disabled={!!full?.running || setupNeeded}>
          {full?.running ? `Scanning all competitors… batch ${full.round || 1}` : "Scan all competitors now"}
        </Button>
      }
    >
      <div className="text-[11.5px] -mt-2 mb-4" style={{ color: "var(--text-dim)" }} title="Every competitor is scanned by itself each day from 06:30 (in rounds of ~4 minutes until all are read). Season dates move to next year by themselves.">
        {scanInfo?.last_scan
          ? `Last scan ${tidyDay(scanInfo.last_scan)} · ${full?.recompute?.validated ? `bestsellers of ${full.recompute.validated.toLocaleString()} validated competitors` : "only bestsellers of validated competitors"} (${VALIDATED}) out of ${scanInfo.competitors_in_window.toLocaleString()} we track · scans by itself every morning`
          : "No scan yet."}
        {full?.running && ` · Full scan running on the server: batch ${full.round || 1} (the list updates when it's done)`}
        {full && !full.running && full.error && ` · Last full scan stopped: ${full.error}`}
      </div>

      {full?.running && <FullScanPanel full={full} tick={tick} onTick={() => setTick((x) => x + 1)} />}
      <ResearchFlow />
      <FixBanner />

      {scan && (
        <div className="glass rounded-2xl px-4 py-2.5 mb-4 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          Scanning {scan.done}/{scan.total} · {scan.current} · {scan.products.toLocaleString()} products read
          {scan.failed.length > 0 && ` · ${scan.failed.length} unreadable`}
          <div className="h-1 mt-2 rounded-full overflow-hidden" style={{ background: "rgba(255,255,255,0.06)" }}>
            <div className="h-full" style={{ width: `${(scan.done / Math.max(scan.total, 1)) * 100}%`, background: "var(--accent)" }} />
          </div>
        </div>
      )}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 rounded-lg px-4 py-2 text-[12.5px]" style={{ background: "#2c2c2e", color: "#fff", border: "1px solid rgba(255,255,255,0.1)" }}>
          {toast}
        </div>
      )}
      {error && (
        <Notice tone="error">
          Could not load or scan products: {error}
          {setupNeeded && <div className="mt-1" style={{ color: "var(--text-muted)" }}>Do this once: 1. Open the Supabase SQL editor. 2. Paste <code>supabase/opportunities.sql</code>. 3. Click Run.</div>}
        </Notice>
      )}

      {patterns.length > 0 && (
        <FoldPanel title="What many competitors sell" sub="How many stores list it. Not sales numbers.">
          <div className="space-y-1">
            {patterns.map((p) => (
              <div key={p.label} className="text-[11.5px]">
                <span style={{ color: "var(--text-muted)" }}>{p.label}: </span>
                <span style={{ color: "var(--text)" }}>{p.detail}</span>
              </div>
            ))}
          </div>
        </FoldPanel>
      )}

      {gapKws.length > 0 && (
        <FoldPanel title="Searched a lot, competitors sell it, we don't" sub="Click a keyword to see its product ideas below.">
          <div className="space-y-1.5">
            {gapKws.map((g) => (
              <div key={g.market} className="text-[11.5px] leading-relaxed">
                <span style={{ color: "var(--text-muted)" }}>{g.market}{g.stores.length ? ` (${g.stores.join(", ")})` : ""}: </span>
                {g.list.map((k, i) => (
                  <span key={k.keyword}>{i > 0 && " · "}
                    <button type="button" onClick={() => { setKwq(k.keyword); setFMarket({ mode: "include", values: g.market === "UK" ? ["UK", "GB"] : [g.market] }) }} className="underline" style={{ color: kwq === k.keyword ? "var(--accent)" : "var(--text)" }} title={`${k.sellers} tracked competitor${k.sellers === 1 ? "" : "s"} sell it`}>{k.keyword}</button>
                  </span>
                ))}
                <Link href={`/keyword-maker?market=${g.market}&show=notours`} className="ml-2 underline" style={{ color: "var(--text-dim)" }}>all</Link>
              </div>
            ))}
          </div>
        </FoldPanel>
      )}

      <UploadPlanner
        opps={opps}
        initialStore={planStore}
        focusCategory={focusCat}
        onApply={(ids, store, picks) => {
          // Picks from the store's own ideas beyond the top list this page holds (audit, 20 Dec 2026): added to the list,
          // so the batch below shows every pick (as a keyword search adds its finds)
          const have = new Set(opps.map((o) => o.id))
          const add = (picks || []).filter((p) => !have.has(p.id)) as unknown as Opportunity[]
          if (add.length) {
            setOpps((list) => [...list, ...add.filter((o) => !list.some((x) => x.id === o.id))])
            setHidden((h) => ({ ...h, review: Math.max(0, (h.review || 0) - add.filter((o) => ["new", "under_review"].includes(o.status)).length) }))
          }
          setTab("review")
          setFStoreF(EMPTY_FILTER); setFMarket(EMPTY_FILTER); setFCompetitor(EMPTY_FILTER)
          setFCategory(EMPTY_FILTER); setFSeasonF(EMPTY_FILTER); setFPriority(EMPTY_FILTER)
          setBatch({ ids: new Set(ids), store })
          setSelected(new Set(ids))
          setBulkStore(store)
        }}
      />

      {batch && (
        <Notice tone="success">
          <div className="flex flex-wrap items-center gap-2">
            <span title="Untick any you don't want, then use the bar below">Showing only the planned batch: {batch.ids.size} products for <b>{storeLabel(batch.store)}</b>.</span>
            <span className="ml-auto"><Button variant="ghost" size="sm" onClick={() => { setBatch(null); setSelected(new Set()) }}>Show all again</Button></span>
          </div>
        </Notice>
      )}

      {/* Tabs */}
      <div className="mb-4">
        <SlidingTabs label="Product ideas" value={tab} onChange={(t) => { setTab(t); setSelected(new Set()) }} tabs={TABS.map((t) => ({ value: t.key, label: t.label, count: t.key === "ready" && importerRead === "loading" ? undefined : counts[t.key] || 0 }))} />
      </div>
      {tab === "ready" && (importerRead === "failed" || doneLive > 0) && (
        <div className="text-[11px] -mt-1 mb-3" style={{ color: "var(--text-muted)" }}>
          {importerRead === "failed" ? "The Product Importer's list didn't load, so products that are live already are counted here too." : `${doneLive.toLocaleString()} more ${doneLive === 1 ? "is" : "are"} live already, or ${doneLive === 1 ? "was" : "were"} live before, so ${doneLive === 1 ? "it isn't" : "they aren't"} in this list.`}
        </div>
      )}
      {(hidden[tab] || 0) > 0 && (
        <div className="text-[11px] -mt-1 mb-3" style={{ color: "var(--text-muted)" }}>
          This list holds the top {(counts[tab] - (hidden[tab] || 0)).toLocaleString()} of {(counts[tab] || 0).toLocaleString()} (in season first, then high priority, then the stores with the most visits and growth). A keyword searches all of them.
        </div>
      )}

      {/* Filters */}
      <FilterBar>
        <input value={kwq} onChange={(e) => setKwq(e.target.value)} placeholder="Keyword, e.g. barn jacket" className="px-2.5 py-1 rounded-lg text-[11.5px] outline-none w-[180px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }} />
        {kwq && <Button size="sm" variant="ghost" onClick={() => { setKwq(""); setFMarket(EMPTY_FILTER) }}>Clear keyword</Button>}
        <Button size="sm" variant={fastOnly ? "primary" : "secondary"} onClick={() => setFastOnly(!fastOnly)}
          title="Only products sold by fast growers: stores with 30K+ visits last month, up from under 10K or doubled (Competitors page)">
          {fastOnly ? `From fast growers${fastDomains ? ` (${fastDomains.size} stores)` : "…"}` : "From fast growers"}
        </Button>
        <Button size="sm" variant={inSeasonOnly ? "primary" : "secondary"} onClick={() => setInSeasonOnly(!inSeasonOnly)}
          title="Only clothing types that are in season this month in their market (List now or Push budget on Seasons)">
          {inSeasonOnly ? "In season now ✓" : "In season now"}
        </Button>
        <FilterSelect label="Store" options={[...STORE_NAMES.map((s) => ({ value: s })), { value: "none", label: "No store chosen" }]} value={fStore} onChange={setFStoreF} />
        <FilterSelect label="Market" options={options.markets} value={fMarket} onChange={setFMarket} />
        <FilterSelect label="Competitor" options={options.competitors} value={fCompetitor} onChange={setFCompetitor} />
        <FilterSelect label="Category" options={options.categories} value={fCategory} onChange={setFCategory} />
        <FilterSelect label="Season/event" options={options.seasons} value={fSeason} onChange={setFSeasonF} />
        <FilterSelect label="Priority" options={[{ value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }]} value={fPriority} onChange={setFPriority} />
      </FilterBar>

      {/* Bulk bar */}
      {selected.size > 0 && (
        <SelectionBar count={selected.size} className="mb-4"
          left={<>
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Clear</Button>
            {tab !== "approved" && (
              <PillSelect
                value={bulkStore}
                onChange={setBulkStore}
                options={[{ value: "", label: "Store for products without a store…" }, ...STORE_NAMES.map((s) => ({ value: s }))]}
              />
            )}
          </>}>
          {tab === "approved" ? (
            <Button variant="primary" size="sm" onClick={() => queue(Array.from(selected))}>Send to Product Importer</Button>
          ) : (
            <>
              <Button variant="primary" size="sm" onClick={approveAndSend} disabled={sending}>{sending ? "Approving…" : "Approve and open Product Importer"}</Button>
              <Button size="sm" onClick={() => bulk("approved")}>Approve only</Button>
              <Button size="sm" onClick={() => bulk("saved")}>Save for later</Button>
              <Button variant="danger" size="sm" onClick={() => bulk("rejected")}>Reject</Button>
            </>
          )}
        </SelectionBar>
      )}

      {loading ? (
        <Loading>Loading products…</Loading>
      ) : visible.length === 0 ? (
        opps.length === 0 ? (
          <EmptyState title="No products yet">Click &ldquo;Scan all competitors now&rdquo;. It reads the bestsellers of the competitors we track.</EmptyState>
        ) : tab === "review" && !counts.review ? (
          <EmptyState title="No bestsellers to review">{full?.running ? "The bestsellers of the validated competitors are being read. They show up here when the scan is done." : full?.error ? <>The last scan stopped: {full.error}</> : <>Only bestsellers of validated competitors show here: {VALIDATED}. Click &ldquo;Scan all competitors now&rdquo; to read them.</>}</EmptyState>
        ) : (
          <EmptyState title="Nothing here with these filters">{kwq ? <>No product idea in this tab has every word of &ldquo;{kwq}&rdquo;. Try another tab, or clear the keyword.</> : "Try another tab or clear a filter."}</EmptyState>
        )
      ) : (
        <div className="space-y-2">
          {visible.slice(0, limit).map((o) => (
            <OpportunityCard
              key={o.id}
              o={o}
              job={o.last_import_job_id ? jobById.get(o.last_import_job_id) || null : null}
              selected={selected.has(o.id)}
              onSelect={() => toggle(o.id)}
              expanded={open === o.id}
              onExpand={() => setOpen(open === o.id ? null : o.id)}
              patch={patch}
              queue={queue}
              reload={load}
              flash={flash}
              season={seasonFor(o)}
              importer={importer[o.id]}
            />
          ))}
          {visible.length > limit && (
            <div className="flex items-center justify-center gap-3 py-3 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
              Showing {limit.toLocaleString()} of {visible.length.toLocaleString()}
              <Button size="sm" variant="ghost" onClick={() => setLimit((l) => l + 50)}>Show 50 more</Button>
            </div>
          )}
        </div>
      )}
      <div className="text-[10.5px] mt-4" style={{ color: "var(--text-dim)" }}>
        * = currency is a guess, based on the competitor&apos;s country. Evidence = what the scan found. Potential = our guess from timing, missing products in our store and market fit. A rejected product only comes back if 2 or more extra competitors start selling it.
      </div>
    </PageShell>
  )
}

function OpportunityCard(props: {
  o: Opportunity
  job: ImportJob | null
  selected: boolean
  onSelect: () => void
  expanded: boolean
  onExpand: () => void
  patch: (id: number, body: Record<string, unknown>) => Promise<boolean>
  queue: (ids: number[]) => Promise<void>
  reload: () => Promise<void>
  flash: (m: string) => void
  season: { market: string; s: CategorySeason }[]
  importer?: { jobId: number; status: string; label: string }
}) {
  const { o, job, patch } = props
  const router = useRouter()
  const [notes, setNotes] = useState(o.notes || "")
  const [history, setHistory] = useState<HistoryRow[] | null>(null)
  const [detail, setDetail] = useState<Opportunity | null>(null)
  useEffect(() => setNotes(o.notes || ""), [o.notes])
  useEffect(() => {
    if (!props.expanded) return
    fetch(`/api/opportunities/${o.id}`).then((r) => r.json()).then((j) => {
      setHistory(j.history || [])
      if (j.opportunity) setDetail(j.opportunity)
    })
  }, [props.expanded, o.id, o.status])

  const tz = (o.target_store && STORE_TZ[o.target_store]) || "UTC"
  const daysLeft = o.launch_by ? daysBetween(todayIn(tz), o.launch_by) : null
  const go = (status: OppStatus, extra: Record<string, unknown> = {}) => patch(o.id, { status, ...extra })
  const missing = missingChecks(o.adapt_checks)
  const evidence = detail?.evidence || o.evidence || []
  const d = detail || o // long texts (observations, gaps…) come with the detail request
  const sourceUrl = o.source_url || o.first_source_url || evidence[0]?.url
  const from = pickSource(o.priority_reason)
  const weak = !!weakSource(o.priority_reason)
  const lockedStore = ["queued", "importing", "imported", "adapting", "ready_for_review", "ready_to_publish"].includes(o.status)

  return (
    <div className="glass rounded-2xl p-3">
      <div className="flex flex-wrap sm:flex-nowrap gap-3 items-start">
        <PickBox on={props.selected} onChange={() => props.onSelect()} className="mt-1" label={`Select ${o.title || "product"}`} disabled={!["new", "under_review", "saved", "approved"].includes(o.status)} />
        {o.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={o.image} alt="" className="w-14 h-14 rounded-lg object-cover flex-shrink-0" style={{ background: "rgba(255,255,255,0.04)" }} />
        ) : (
          <div className="w-14 h-14 rounded-lg flex-shrink-0" style={{ background: "rgba(255,255,255,0.04)" }} />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={props.onExpand} className="text-[13.5px] font-semibold text-left truncate max-w-[520px]" style={{ color: "var(--text)" }}>{o.title}</button>
            {(o.source_url || o.first_source_url) && (
              <a href={safeHref(o.source_url || o.first_source_url)} target="_blank" rel="noreferrer" title="Open the competitor's product page" className="text-[11.5px] opacity-60 hover:opacity-100" style={{ color: "var(--accent)" }}>↗</a>
            )}
            {o.priority && (
              <Badge tone={PRIORITY_TONE[o.priority]}>{PRIORITY_LABEL[o.priority]}</Badge>
            )}
            {o.status !== "new" && <Badge tone={o.status === "failed" ? "red" : "grey"}>{STATUS_LABEL[o.status]}</Badge>}
          </div>
          {/* Where it comes from (owner, 22 Dec 2026: "say where did you get the products from: competitor 300K monthly visits, their 3rd bestseller") */}
          {from && (
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] mt-1" style={{ color: "var(--text-muted)" }} title={pickLine(o.priority_reason)}>
              <Badge tone={weak ? "red" : "green"} title={`Validated: ${VALIDATED}`}>{weak ? "Weak competitor" : "Validated competitor"}</Badge>
              <b className="font-semibold" style={{ color: "var(--text)" }}>{from.domain}</b>
              <span>· this is their <b className="font-semibold" style={{ color: "var(--green)" }}>#{from.rank} bestseller</b></span>
              <span>· <b className="font-semibold" style={{ color: "var(--text)" }}>{from.visits}</b> visits a month</span>
              {from.growth && <span>· <span style={from.up ? { color: "var(--green)" } : undefined}>{from.growth}</span></span>}
              {from.others > 0 && <span>· also a bestseller at {from.others} other validated competitor{from.others === 1 ? "" : "s"}</span>}
            </div>
          )}
          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-muted)" }} title={`Sold by ${o.competitor_count} tracked store${o.competitor_count === 1 ? "" : "s"} · Evidence ${o.evidence_score ?? "—"}/100 · Potential ${o.commercial_score ?? "—"}/100`}>
            {[o.gender, o.category].filter(Boolean).join(" · ") || "No category"}{!from && <> · {o.competitor_count} competitor{o.competitor_count === 1 ? "" : "s"} · not a validated competitor&apos;s bestseller</>}
          </div>
          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>
            {o.event_label || o.season || "No season"}
            {o.event_date ? ` (${tidyDay(o.event_date)})` : ""}
            {o.launch_by ? ` · launch by ${tidyDay(o.launch_by)}${daysLeft != null ? ` (${Math.abs(daysLeft)} day${Math.abs(daysLeft) === 1 ? "" : "s"} ${daysLeft >= 0 ? "left" : "late"})` : ""}` : ""}
            {o.timing_source === "assumed" ? " · timing is a guess" : ""}
          </div>
          {props.season.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1">
              {props.season.map(({ market, s }) => (
                <Badge key={market} tone={s.inSeason ? "green" : s.status === "evergreen" ? "blue" : "grey"} title={`${o.category} in ${market}: searches ${Math.round(s.now / 1000)}K now → ${Math.round(s.next / 1000)}K next month (Seasons page)`}>
                  {market}: {SEASON_LABEL[s.status]}
                </Badge>
              ))}
            </div>
          )}
          {o.catalogue_match && <div className="text-[11.5px] mt-0.5" style={{ color: "var(--orange)" }}>Possible duplicate: {o.catalogue_match}</div>}
        </div>
        <div className="flex flex-row-reverse sm:flex-col w-full sm:w-auto justify-between items-center sm:items-end gap-1.5">
          <PillSelect
            value={o.target_store || ""}
            disabled={lockedStore}
            align="right"
            onChange={(v) => patch(o.id, { target_store: v || null })}
            options={[{ value: "", label: "Choose store…" }, ...STORE_NAMES.map((s) => ({ value: s }))]}
          />
          <div className="flex flex-wrap justify-end gap-1">
            {["new", "under_review", "saved"].includes(o.status) && (
              <>
                <Button variant="primary" size="sm" onClick={() => go("approved")}>Approve</Button>
                {o.status !== "saved" && <Button size="sm" onClick={() => go("saved")}>Later</Button>}
                <Button variant="danger" size="sm" onClick={() => go("rejected")}>Reject</Button>
              </>
            )}
            {o.status === "approved" && (
              <Button variant="primary" size="sm" onClick={() => props.queue([o.id])}>Send to Product Importer</Button>
            )}
            {o.status === "imported" && (
              <Button variant="primary" size="sm" onClick={async () => { if (await go("adapting")) router.push(`/product-importer?opportunity=${o.id}`) }}>Adapt listing</Button>
            )}
            {o.status === "adapting" && (
              <Button size="sm" href={`/product-importer?opportunity=${o.id}`}>Open AI listing tool</Button>
            )}
            {o.status === "rejected" && (
              <Button size="sm" onClick={() => go("under_review")}>Reconsider</Button>
            )}
          </div>
        </div>
      </div>

      {/* Product Importer stage (ideas sent to New listings) */}
      {props.importer && !job && (
        <div className="mt-3 pl-[88px] flex flex-wrap items-center gap-2 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
          <span>Product Importer:</span>
          <Badge tone={props.importer.status === "published" ? "green" : props.importer.status === "error" || props.importer.status === "rejected" ? "red" : props.importer.status === "in_shopify" ? "blue" : "amber"}>{props.importer.label}</Badge>
          <Button size="sm" variant="ghost" href="/product-importer?tab=listings">Open Product Importer</Button>
        </div>
      )}
      {!props.importer && !job && o.status === "queued" && (
        <div className="mt-3 pl-[88px] text-[11.5px]" style={{ color: "var(--text-muted)" }}>
          Sent to the Product Importer. Open it and click <b>Write listings</b> if you haven&apos;t yet. <Button size="sm" variant="ghost" href="/product-importer?tab=listings">Open Product Importer</Button>
        </div>
      )}

      {/* Import step (older ideas that went through the quick import) */}
      {["queued", "importing", "failed"].includes(o.status) && job && (
        <div className="mt-3 pl-[88px]">
          <div className="text-[11.5px] mb-1.5" style={{ color: "var(--text-muted)" }}>
            Import into <b>{storeLabel(job.store)}</b> from{" "}
            <a href={safeHref(job.source_url)} target="_blank" rel="noreferrer" className="underline">{job.source_url}</a>
          </div>
          <ImportJobActions job={job} onDone={(m) => { props.flash(m); props.reload() }} />
        </div>
      )}

      {/* Adaptation checklist */}
      {["adapting", "ready_for_review", "ready_to_publish"].includes(o.status) && (
        <div className="mt-3 pl-[88px]">
          {job?.admin_url && (
            <div className="text-[11.5px] mb-1.5" style={{ color: "var(--text-muted)" }}>
              Draft in Shopify: <a href={job.admin_url} target="_blank" rel="noreferrer" className="underline">open product</a>
            </div>
          )}
          <div className="grid sm:grid-cols-2 gap-x-4 gap-y-1">
            {ADAPT_CHECKS.map((c) => (
              <label key={c.key} className="flex items-center gap-2 text-[11.5px]" style={{ color: "var(--text)" }}>
                <PickBox on={!!o.adapt_checks?.[c.key]} disabled={o.status === "ready_to_publish"} label={c.label}
                  onChange={(v) => patch(o.id, { adapt_checks: { [c.key]: v } })} />
                {c.label} <span style={{ color: "var(--text-dim)" }}>({c.via})</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2 mt-2">
            {o.status === "adapting" && (
              <Button
                variant="primary"
                size="sm"
                disabled={missing.length > 0}
                onClick={() => go("ready_for_review")}
                title={missing.length ? `Still to do: ${missing.join("; ")}` : ""}
              >
                Ready for final review {missing.length ? `(${missing.length} still to do)` : ""}
              </Button>
            )}
            {o.status === "ready_for_review" && (
              <>
                <Button variant="primary" size="sm" onClick={() => go("ready_to_publish", { note: "Final review approved. Publish manually in Shopify." })}>Approve: ready to publish</Button>
                <Button size="sm" onClick={() => go("adapting")}>Back to adapting</Button>
              </>
            )}
            {o.status === "ready_to_publish" && (
              <span className="text-[11.5px]" style={{ color: "var(--green)" }}>Ready. The product stays a draft until you publish it yourself in Shopify.</span>
            )}
          </div>
        </div>
      )}

      {props.expanded && (
        <div className="mt-3 pl-[88px] space-y-3">
          <div className="overflow-x-auto">
            <table className="w-full text-[11.5px]">
              <thead>
                <tr style={{ color: "var(--text-dim)" }}>
                  <th className="text-left py-1 pr-2" title="Pick which competitor version to import">Use</th>
                  <th className="text-left py-1 pr-2">Competitor product</th>
                  <th className="text-right py-1 pr-2">Price</th>
                  <th className="text-right py-1 pr-2">Best-seller #</th>
                  <th className="text-right py-1 pr-2">Published</th>
                  <th className="text-right py-1">First / last seen</th>
                </tr>
              </thead>
              <tbody>
                {evidence.length === 0 && (
                  <tr><td colSpan={6} className="py-2" style={{ color: "var(--text-dim)" }}>Loading sources…</td></tr>
                )}
                {evidence.map((e) => (
                  <tr key={e.key} style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                    <td className="py-1 pr-2">
                      <input
                        type="radio"
                        name={`src-${o.id}`}
                        checked={sourceUrl === e.url}
                        disabled={lockedStore}
                        onChange={() => patch(o.id, { source_url: e.url })}
                        title="Import this competitor's version"
                      />
                    </td>
                    <td className="py-1 pr-2">
                      <a href={safeHref(e.url)} target="_blank" rel="noreferrer" className="underline" style={{ color: "var(--text)" }}>{e.title}</a>
                      <span style={{ color: "var(--text-dim)" }}> · {e.competitor_name || e.competitor_domain}{e.visits != null ? ` · ${shortVisits(e.visits)} visits a month · ${growthText(e.visits, e.visits_before)}` : ""}</span>
                    </td>
                    <td className="py-1 pr-2 text-right tabular-nums" style={{ color: "var(--text)" }}>{money(e.price, e.currency, e.currency_assumed)}</td>
                    <td className="py-1 pr-2 text-right" style={{ color: "var(--text-muted)" }}>{e.bestseller_rank ?? "—"}</td>
                    <td className="py-1 pr-2 text-right" style={{ color: "var(--text-muted)" }}>{e.published_at ? e.published_at.slice(0, 10) : "—"}</td>
                    <td className="py-1 text-right" style={{ color: "var(--text-muted)" }}>{e.first_seen} / {e.last_seen}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid md:grid-cols-2 gap-3 text-[11.5px]">
            <div>
              <div className="font-semibold mb-1" style={{ color: "var(--text)" }}>What we saw</div>
              {(d.observations || []).map((x, i) => <div key={i} style={{ color: "var(--text-muted)" }}>• {x}</div>)}
            </div>
            <div>
              <div className="font-semibold mb-1" style={{ color: "var(--text)" }}>Our guess (not proven)</div>
              {(d.inferences || []).map((x, i) => <div key={i} style={{ color: "var(--text-muted)" }}>• {x}</div>)}
              {d.timing_note && <div style={{ color: "var(--text-muted)" }}>• {d.timing_note}</div>}
            </div>
            <div>
              <div className="font-semibold mb-1" style={{ color: "var(--text)" }}>Priority</div>
              <div style={{ color: "var(--text-muted)" }}>{d.priority_reason || "Loading priority…"}</div>
            </div>
            <div>
              <div className="font-semibold mb-1" style={{ color: "var(--orange)" }}>Missing data and risks</div>
              {(d.data_gaps || []).map((x, i) => <div key={i} style={{ color: "var(--text-muted)" }}>• {x}</div>)}
            </div>
          </div>
          <div>
            <div className="text-[11.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>Notes</div>
            <textarea className="w-full bg-transparent border rounded-lg px-2 py-1.5 text-[11.5px]" style={border} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            {notes !== (o.notes || "") && (
              <div className="mt-1.5"><Button size="sm" onClick={() => patch(o.id, { notes })}>Save notes</Button></div>
            )}
          </div>
          <div>
            <div className="text-[11.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>History</div>
            {(history || []).map((h) => (
              <div key={h.id} className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                {new Date(h.at).toLocaleString()} — {h.from_status || h.to_status ? `${h.from_status ? STATUS_LABEL[h.from_status as OppStatus] || h.from_status : "—"} → ${h.to_status ? STATUS_LABEL[h.to_status as OppStatus] || h.to_status : "—"} · ` : ""}{h.note}
              </div>
            ))}
            {history === null && <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>Loading history…</div>}
          </div>
          {["new", "saved", "approved"].includes(o.status) && (
            <Button size="sm" onClick={() => go("under_review")}>Mark under review</Button>
          )}
        </div>
      )}
    </div>
  )
}

// Live progress of "Scan all competitors now" (owner, 16 Dec 2026: "SHOW THAT IT'S DOING SOMETHING")
function FullScanPanel({ full, onTick }: { full: { round?: number; error?: string | null; remaining?: number | null; run_started?: string; read?: number | null; read_ok?: number | null; tracked?: number | null; queue_total?: number | null }; tick: number; onTick: () => void }) {
  useEffect(() => { const t = setInterval(onTick, 1000); return () => clearInterval(t) }, [onTick])
  const read = full.read ?? 0
  // queue_total = every store this scan has to read (fixed once round 1 has ended); "still to read" counts down live
  const total = full.queue_total ? Math.max(full.queue_total, read) : null
  const left = total != null ? Math.max(0, total - read) : full.remaining ?? null
  const pct = total ? Math.min(100, Math.round((read / total) * 100)) : null
  const secs = full.run_started ? Math.max(0, Math.round((Date.now() - Date.parse(full.run_started)) / 1000)) : 0
  const el = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`
  return (
    <div className="glass rounded-2xl p-4 mb-4">
      <style>{`@keyframes scanslide{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}@keyframes scanpulse{0%,100%{opacity:1}50%{opacity:.35}}`}</style>
      <div className="flex items-center gap-2 text-[13.5px] font-semibold" style={{ color: "var(--text)" }}>
        <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: "#0a84ff", animation: "scanpulse 1s ease-in-out infinite" }} />
        {(full as { rebuilding?: boolean }).rebuilding ? <>All stores read · now adding the new product ideas to To review{(full as { phase?: string }).phase ? ` · ${(full as { phase?: string }).phase}` : ""} · running {el}</> : full.error ? <>{left === 0 ? "All stores read · building the list didn't work" : "This batch stopped"} · it tries again by itself · running {el}</> : (full as { waiting?: boolean }).waiting ? <>Scanning all competitors · starting the next batch · running {el}</> : <>Scanning all competitors · batch {full.round || 1} · running {el}</>}
      </div>
      <div className="mt-3 h-1.5 rounded-full overflow-hidden relative" style={{ background: "rgba(255,255,255,0.08)" }}>
        {pct != null && <div className="h-full rounded-full" style={{ width: `${pct}%`, background: "#0a84ff", transition: "width .8s" }} />}
        <div className="absolute inset-y-0 w-1/3" style={{ background: "linear-gradient(90deg,transparent,rgba(255,255,255,0.35),transparent)", animation: "scanslide 1.4s linear infinite" }} />
      </div>
      <div className="mt-2 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
        <b style={{ color: "var(--text)" }}>{read.toLocaleString()}</b> stores read so far{total ? ` of ${total.toLocaleString()}` : " (the total shows after the first batch)"}{pct != null ? ` (${pct}%)` : ""}
        {full.read_ok != null && read > 0 ? ` · ${full.read_ok.toLocaleString()} with products, ${(read - full.read_ok).toLocaleString()} blocked or offline` : ""}
        {left != null ? ` · ${left.toLocaleString()} still to read` : ""}
      </div>
      {full.error && <div className="mt-1 text-[12px]" style={{ color: "#ff9f0a" }}>{full.error}</div>}
      <div className="mt-1 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
        Runs on the server in batches of ~3 minutes, one after the other; the numbers update every 5 seconds. You can close this page. The product list refreshes by itself when it&apos;s done.
      </div>
    </div>
  )
}
