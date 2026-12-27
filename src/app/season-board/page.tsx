"use client"
// Season Board — built to the Dashboard Guide §7:
// what customers search for per month and country (Google Ads Keyword Planner export),
// which keywords to list now, push budget on, or phase out, which stores still miss them,
// and what to list next per category. Dates come from the same calendar as the Calendar
// page and the to-do list (src/lib/calendar-hardcoded.ts + season schedule).
import { storeLabel } from "@/lib/constants"
import { completeSales, missingSalesText, type UsableSales } from "@/lib/sales-complete"
import { More } from "@/components/Section"
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { ResearchFlow } from "@/components/ResearchFlow"
import { useLiveReload } from "@/lib/live"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Button, Notice, Loading, SectionLabel, TH, TD, ROW_BORDER } from "@/components/ui"
import { HARDCODED_EVENTS } from "@/lib/calendar-hardcoded"
import { PeakAlerts, useSeasonVisits } from "@/components/SeasonVisits"
import {
  MONTHS, COUNTRIES, STATUS_LABEL, SEASON_COLOR, seasonOfMonth, timing, statusFor, indexTitles, coveredBy,
  decodeExport, parseKeywordPlanner, categoryOf, type Status, type Timing, type TitleIndex,
} from "@/lib/season-keywords"

type DbKeyword = { country: string; keyword: string; category: string | null; months: number[]; avg_monthly: number; uploaded_at: string; source?: string | null }
type Suggestion = { id: number; created_at: string; keyword: string; country: string; category: string | null; why: string | null; status: string; note: string | null; decided_at: string | null }
type CatalogProduct = { product_name: string; store: string; units_sold: number; sales_revenue: number; ad_spend: number | null; roas: number | null; be_roas: number | null; product_ids?: string[] }
type SeasonData = { hidden?: number; keywords: DbKeyword[]; suggestions: Suggestion[]; titles: { store: string; title: string }[]; stores: string[]; updatedAt: string }
type Tone = "red" | "green" | "amber" | "blue" | "grey" | "accent"

type Row = DbKeyword & { t: Timing; covered: { store: string; n: number }[]; status: Status; category: string }

const STATUS_TONE: Record<Status, Tone> = {
  list_now: "red",
  indexing: "blue",
  push_budget: "amber",
  at_peak: "green",
  phase_out: "accent",
  off_season: "grey",
  evergreen: "grey",
}
const EVENT_STORE: Record<string, string> = { WF: "Walsh & Farley", CC: "Carter & Collins", SA: "Susan & Allen", HD: "Helen Downey" }
const EVENT_DOT: Record<string, string> = { prep: "#0a84ff", sale: "#30d158", shipping: "#ff9f0a", deadline: "#ff453a", launch: "#64b5ff" }
const COUNTRY_OPTIONS = COUNTRIES.map((c) => ({ value: c.code, label: c.label }))
const k = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(Math.round(n)))
const field = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const PAGE = 25

// 12-month search trend. Hover a month for its exact search volume (Keyword Planner).
function Spark({ months, now }: { months: number[]; now: number }) {
  const [hi, setHi] = useState<number | null>(null)
  const W = 132
  const H = 34
  const max = Math.max(...months, 1)
  const x = (i: number) => 3 + (i / 11) * (W - 6)
  const y = (v: number) => H - 4 - (v / max) * (H - 10)
  const pts = months.map((v, i) => `${x(i)},${y(v)}`).join(" ")
  const peak = months.indexOf(Math.max(...months))
  return (
    <div className="relative inline-flex items-center gap-2" onMouseLeave={() => setHi(null)}>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={months.map((v, i) => `${MONTHS[i]} ${v.toLocaleString("en-GB")}`).join(", ")}>
        <line x1={x(now)} y1="0" x2={x(now)} y2={H} stroke="rgba(255,255,255,0.15)" strokeDasharray="2 2" />
        <polyline points={pts} fill="none" stroke="#64b5ff" strokeWidth="1.5" />
        {months.map((v, i) => (
          <g key={i}>
            <circle cx={x(i)} cy={y(v)} r={hi === i ? 3 : i === peak ? 2 : 0} fill={hi === i ? "#fff" : "#64b5ff"} />
            {/* hover zone per month */}
            <rect x={x(i) - (W - 6) / 22} y={0} width={(W - 6) / 11} height={H} fill="transparent" onMouseEnter={() => setHi(i)}>
              <title>{`${MONTHS[i]}: ${v.toLocaleString("en-GB")} searches`}</title>
            </rect>
          </g>
        ))}
      </svg>
      <span className="w-[74px] text-[11.5px] tabular-nums leading-tight" style={{ color: hi != null ? "var(--text)" : "var(--text-dim)" }}>
        {hi != null ? (
          <>
            <span style={{ color: "var(--text-dim)" }}>{MONTHS[hi]}</span> {months[hi].toLocaleString("en-GB")}
          </>
        ) : (
          <>
            {MONTHS[now]} {months[now].toLocaleString("en-GB")}
            <span className="block text-[10.5px]">move mouse here for other months</span>
          </>
        )}
      </span>
    </div>
  )
}

export default function SeasonBoardPage() {
  const nowMonth = new Date().getMonth()
  const [country, setCountry] = useState("US")
  const [month, setMonth] = useState(nowMonth)
  const [data, setData] = useState<SeasonData | null>(null)
  const [catalog, setCatalog] = useState<UsableSales<CatalogProduct> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const visits = useSeasonVisits()
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState("")
  const [filter, setFilter] = useState<"all" | Status>("all")
  const [page, setPage] = useState(0)
  const [minVol, setMinVol] = useState(1000)
  const [showSettings, setShowSettings] = useState(false)
  const [sug, setSug] = useState({ keyword: "", country: "US", category: "", why: "" })
  const [openCat, setOpenCat] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [showSug, setShowSug] = useState(false)
  const [allListNow, setAllListNow] = useState(false)

  useEffect(() => {
    try { const v = Number(localStorage.getItem("season-minvol")); if (v > 0) setMinVol(v) } catch {}
  }, [])
  // deep link: ?show=list_now, ?show=push_budget or ?show=phase_out
  useEffect(() => {
    const show = new URLSearchParams(window.location.search).get("show")
    if (show === "list_now" || show === "push_budget" || show === "phase_out") { setFilter(show); setShowAll(true) }
  }, [])

  const countryRef = useRef(country)
  countryRef.current = country
  const load = useCallback(async (silent = false) => {
    if (!silent) setError(null)
    try {
      const res = await fetch(`/api/season?country=${country}`, { cache: "no-store" })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`)
      if (silent && countryRef.current !== country) return // market switched meanwhile
      setData(d)
      if (silent) setError(null)
    } catch (e) { if (!silent) setError(e instanceof Error ? e.message : String(e)) }
  }, [country])
  useEffect(() => { setData(null); setPage(0); load() }, [load])
  const loadCatalog = useCallback((silent = false) =>
    fetch("/api/product-catalog?store=all").then((r) => r.json()).then((d) => {
      if (silent && d.error) return // keep the old numbers
      setCatalog(completeSales<CatalogProduct>(d))
    }).catch(() => { if (!silent) setCatalog(completeSales<CatalogProduct>(null)) }), [])
  useEffect(() => { loadCatalog() }, [loadCatalog])
  useLiveReload(() => Promise.all([load(true), loadCatalog(true)]))

  const stores = useMemo(() => data?.stores || [], [data])
  const titleIdx = useMemo(() => {
    const m: Record<string, TitleIndex> = {}
    for (const s of stores) m[s] = indexTitles((data?.titles || []).filter((t) => t.store === s).map((t) => t.title))
    return m
  }, [data, stores])

  const rows: Row[] = useMemo(() => (data?.keywords || [])
    .filter((kw) => kw.avg_monthly >= minVol)
    .map((kw) => {
      const t = timing(kw.months)
      const covered = stores.map((s) => ({ store: s, n: coveredBy(kw.keyword, titleIdx[s] || []) }))
      const allCovered = covered.length > 0 && covered.every((c) => c.n > 0)
      return { ...kw, t, covered, status: statusFor(t, month, allCovered), category: kw.category || categoryOf(kw.keyword) }
    })
    .sort((a, b) => b.avg_monthly - a.avg_monthly), [data, minVol, month, stores, titleIdx])

  const counts = useMemo(() => {
    const c: Record<string, number> = {}
    for (const r of rows) c[r.status] = (c[r.status] || 0) + 1
    return c
  }, [rows])
  const listNow = rows.filter((r) => r.status === "list_now" || r.status === "indexing").sort((a, b) => b.t.peakVol - a.t.peakVol)
  const filtered = rows.filter((r) => (filter === "all" || r.status === filter) && (!q || r.keyword.includes(q.toLowerCase())))
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE))

  // Calendar events (same source as the Calendar page and the to-do list) in the selected month
  const year = new Date().getFullYear() + (month < nowMonth ? 1 : 0)
  const monthKey = `${year}-${String(month + 1).padStart(2, "0")}`
  const monthEvents = HARDCODED_EVENTS.filter((e) => e.date.startsWith(monthKey) && e.type !== "season")
  const thisSeason = seasonOfMonth(month, country)
  const nextSeason = seasonOfMonth((month + 2) % 12, country)

  // What to list next: per category, keyword demand now → next + test-and-learn per store
  const nextList = useMemo(() => {
    const active = rows.filter((r) => r.status === "list_now" || r.status === "indexing" || r.status === "push_budget")
    const byCat = new Map<string, Row[]>()
    for (const r of active) byCat.set(r.category, [...(byCat.get(r.category) || []), r])
    const out: { category: string; keywords: Row[]; now: number; next: number; growth: number; peakM: number; peakV: number; status: Status; score: number; perStore: { store: string; live: number; tested: number; winners: number; add: number; why: string; wait: boolean }[] }[] = []
    byCat.forEach((list, category) => {
      if (category === "Other") return
      const sum = (m: number) => list.reduce((a, r) => a + r.months[m], 0)
      const now = sum(month)
      const next = sum((month + 1) % 12)
      let peakM = 0
      for (let i = 1; i < 12; i++) if (sum(i) > sum(peakM)) peakM = i
      const statusCount: Record<string, number> = {}
      for (const r of list) statusCount[r.status] = (statusCount[r.status] || 0) + 1
      const status = (Object.entries(statusCount).sort((a, b) => b[1] - a[1])[0]?.[0] || "push_budget") as Status
      const perStore = stores.map((s) => {
        const live = (data?.titles || []).filter((t) => t.store === s && categoryOf(t.title) === category).length
        const prods = (catalog?.products || []).filter((p) => p.store === s && categoryOf(p.product_name) === category && (p.ad_spend || 0) >= 10)
        const winners = prods.filter((p) => (p.roas || 0) >= (p.be_roas || 2.5) && p.units_sold >= 1).length
        const tested = prods.length
        // Test and learn (guide): small batch first, then the hit rate decides
        let add = 15
        let why = "test batch: fewer than 5 tested"
        // No advice on half the sales: winners would look like losers
        const wait = !catalog?.loaded || catalog.missing.includes(s)
        if (wait) { add = 0; why = "waiting for all Shopify sales" }
        else if (tested >= 5) {
          const hit = winners / tested
          if (hit >= 0.2) { add = 20; why = `scale: ${winners}/${tested} winners` }
          else if (hit >= 0.1) { add = 10; why = `mixed: ${winners}/${tested} winners, try other styles` }
          else { add = 0; why = `stop: ${winners}/${tested} winners, find better products` }
        }
        return { store: s, live, tested, winners, add, why, wait }
      })
      const growth = now > 0 ? (next - now) / now : 1
      out.push({ category, keywords: list, now, next, growth: now > 0 ? growth : 0, peakM, peakV: sum(peakM), status, score: next * (1 + Math.max(-0.5, Math.min(1, growth))), perStore })
    })
    const max = Math.max(1, ...out.map((o) => o.score))
    return out.map((o) => ({ ...o, priority: Math.round((o.score / max) * 100) })).sort((a, b) => b.priority - a.priority)
  }, [rows, month, stores, data, catalog])

  const onFile = async (file: File | null) => {
    if (!file) return
    setBusy(true); setMsg(null); setError(null)
    try {
      const text = decodeExport(await file.arrayBuffer())
      const parsed = parseKeywordPlanner(text)
      if (parsed.error) throw new Error(parsed.error)
      const replace = confirm(`${parsed.rows.length} keywords found for ${country}. Replace the current ${country} keywords?\n\nOK = replace · Cancel = add/update only`)
      const res = await fetch("/api/season", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload", country, rows: parsed.rows, replace, source: /trends/i.test(file.name) ? "keyword_planner+trends" : "keyword_planner" }) })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`)
      setMsg(`Saved ${d.saved} keywords for ${country}${d.skipped ? `; left out ${d.skipped} brand or non-clothing searches` : ""}.`)
      await load()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    setBusy(false)
  }

  const copyPlan = () => {
    const lines = listNow.map((r) => {
      const miss = r.covered.filter((c) => c.n === 0).map((c) => c.store)
      return `${r.keyword}: push budget from ${MONTHS[r.t.pushFrom]}, peak ${MONTHS[r.t.peak]} ${k(r.t.peakVol)}${miss.length ? `, missing in ${miss.join(", ")}` : ""}`
    })
    navigator.clipboard?.writeText(`List now, ${MONTHS[month]} · ${country}\n${lines.join("\n")}`)
    setMsg("List plan copied.")
  }

  const suggest = async () => {
    if (!sug.keyword.trim()) return
    const res = await fetch("/api/season", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "suggest", ...sug }) })
    if (res.ok) { setSug({ keyword: "", country, category: "", why: "" }); load() }
    else setError((await res.json()).error || "Could not save the suggestion")
  }
  const decide = async (id: number, status: string) => {
    const note = prompt("Note (optional)") || ""
    await fetch("/api/season", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, status, note }) })
    load()
  }


  const hasData = (data?.keywords.length || 0) > 0
  const fromTrends = (data?.keywords || []).some((kw) => kw.source === "keyword_planner+trends")
  const pendingSug = (data?.suggestions || []).filter((s) => s.status === "pending")
  const decidedSug = (data?.suggestions || []).filter((s) => s.status !== "pending").slice(0, 8)
  const countryName = COUNTRIES.find((c) => c.code === country)?.label.split("— ")[1] || country

  return (
    <PageShell
      title="Seasons"
      breadcrumb="Front End → Seasons"
      description="Plan our own stores by the season: what to add this month, when to spend more and when to spend less. (Looking for new competitor stores? That is Find Competitors.) Data: a Google Ads Keyword Planner file per country; dates match the Calendar and the to-do list."
      actions={
        <>
          <PillSelect label="Country" value={country} onChange={(v) => { setCountry(v); setSug((s) => ({ ...s, country: v })) }} options={COUNTRY_OPTIONS} align="right" />
          <label className="inline-flex items-center h-[34px] px-4 rounded-full text-[13px] font-medium cursor-pointer hover:opacity-90" style={{ background: "var(--accent)", color: "#fff", opacity: busy ? 0.5 : 1 }}>
            {busy ? "Uploading…" : "Upload Keyword Planner file"}
            <input type="file" accept=".csv,.tsv,.txt" className="hidden" disabled={busy} onChange={(e) => { onFile(e.target.files?.[0] || null); e.currentTarget.value = "" }} />
          </label>
          <Button onClick={() => setShowSettings(!showSettings)}>Settings</Button>
        </>
      }
      // Tiles are numbers only (owner, 17 Dec 2026): the Status filter is in All keywords' filter row
      stats={[
        { label: "List now", value: String(counts.list_now || 0), sub: "list now so Google knows them before searches go up" },
        { label: "Push budget", value: String(counts.push_budget || 0), sub: "searches are going up: should be live" },
        { label: "Phase out", value: String(counts.phase_out || 0), sub: "past the top: spend less" },
        { label: "Keywords", value: String(rows.length), sub: `${country}${data?.updatedAt ? ` · updated ${new Date(data.updatedAt).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}` : ""}` },
      ]}
    >
      <ResearchFlow />
      {showSettings && (
        <Panel className="mb-4" title="Settings" sub="Saved in this browser.">
          <label className="flex items-center gap-2 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
            Hide keywords under
            <input type="number" value={minVol} onChange={(e) => { const v = Math.max(0, Number(e.target.value) || 0); setMinVol(v); try { localStorage.setItem("season-minvol", String(v)) } catch {} }} className="w-24 px-2 py-1 rounded-md tabular-nums" style={field} />
            searches a month
          </label>
        </Panel>
      )}
      <PeakAlerts data={visits.data} market={country} />
      {msg && <Notice tone="success">{msg}</Notice>}
      {error && <Notice tone="error">Could not load Seasons: {error}.</Notice>}
      {catalog && (!catalog.loaded || stores.some((s) => catalog.missing.includes(s))) && <Notice tone="warning">{missingSalesText(catalog.missing.filter((s) => stores.includes(s)).map(storeLabel), "how many products to add is not shown for now")}</Notice>}

      {fromTrends && (
        <More label="The search numbers are estimates: how they're worked out" className="mb-4">
          <div>The timing per clothing type is reliable, the exact numbers are not.</div>
          <div>Keyword Planner only gives our Google Ads accounts rounded averages (50 / 500 / 5K / 50K / 500K). So we take each keyword&apos;s average and spread it over the year with the Google Trends line of its main clothing word (e.g. &quot;wool coat&quot;), last 12 months, per country. US: almost all US clothing searches had the same jump in April and May, so we used the UK line instead.{data?.hidden ? ` ${data.hidden} brand or non-clothing searches are hidden.` : ""}</div>
        </More>
      )}

      {/* Year strip */}
      <Panel className="mb-4" title="The year" sub={`Click a month to plan ahead. Store for ${country}: ${stores.join(", ") || "none"}. We check its live products for each keyword.`}>
        <div className="grid grid-cols-12 gap-1">
          {MONTHS.map((m, i) => (
            <button key={m} onClick={() => { setMonth(i); setPage(0) }} className="rounded-md py-1.5 text-[11.5px] font-medium" style={{
              borderTop: `3px solid ${SEASON_COLOR[seasonOfMonth(i, country)]}`,
              background: i === month ? "rgba(10,132,255,0.25)" : "rgba(255,255,255,0.03)",
              color: i === month ? "#fff" : "var(--text-muted)",
            }}>
              {m}{i === nowMonth && <div className="text-[9.5px] font-bold" style={{ color: "#64b5ff" }}>NOW</div>}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 mt-3 text-[12.5px]">
          <span style={{ color: SEASON_COLOR[thisSeason] }}>{thisSeason}</span>
          {nextSeason !== thisSeason && <><span style={{ color: "var(--text-dim)" }}>›</span><span style={{ color: SEASON_COLOR[nextSeason] }}>{nextSeason}</span></>}
          <More label={`What to do in ${MONTHS[month]}`}>
            1. List the &quot;List now&quot; keywords so Google picks them up. 2. Spend more when {nextSeason.toLowerCase()} searches go up.
          </More>
          {listNow.length > 0 && <span className="ml-auto"><Button size="sm" onClick={copyPlan}>Copy list plan</Button></span>}
        </div>
        <div className="mt-3 pt-3" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
          <SectionLabel>In the calendar for {MONTHS[month]}</SectionLabel>
          {monthEvents.length === 0 ? (
            <div className="text-[12.5px]" style={{ color: "var(--text-dim)" }}>Nothing planned this month.</div>
          ) : (
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {monthEvents.map((e, i) => (
                <span key={i} className="inline-flex items-baseline gap-2 text-[12.5px] w-full sm:w-[calc(50%-12px)] xl:w-[calc(33.333%-12px)]" title={e.note}>
                  <span className="w-1.5 h-1.5 rounded-full shrink-0 self-center" style={{ background: EVENT_DOT[e.type] || "#8e8e93" }} />
                  <span className="tabular-nums shrink-0 w-12" style={{ color: "var(--text-dim)" }}>{Number(e.date.slice(8))} {MONTHS[month]}</span>
                  <span className="truncate" style={{ color: "var(--text)" }}>{e.label}{e.store ? ` (${EVENT_STORE[e.store] || storeLabel(e.store)})` : ""}</span>
                </span>
              ))}
            </div>
          )}
          {/* one place: Calendar and To-do are in the sidebar (owner, 17 Dec 2026) */}
        </div>
      </Panel>

      {!data && !error && <Loading>Loading keywords…</Loading>}

      {data && !hasData && (
        <Panel className="mb-4" title={`No keyword data for ${country} yet`} sub="Upload a Keyword Planner file to fill this page.">
          <ol className="list-decimal pl-5 space-y-1 text-[12.5px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
            <li>Google Ads → Tools → <b>Keyword Planner</b> → <b>Discover new keywords</b>.</li>
            <li>Enter seed words for what you sell (e.g. coat, dress, boots, knitwear, jeans), up to 10 at a time.</li>
            <li>Set the location to <b>{countryName}</b> and the date range to the <b>last 12 months</b>.</li>
            <li><b>Download keyword ideas</b> as CSV. Then click <b>Upload Keyword Planner file</b> at the top (country = {country}).</li>
          </ol>
          <div className="mt-2 text-[12.5px]" style={{ color: "var(--text-dim)" }}>Do this for each country: US for Susan & Allen, UK for Carter & Collins, IE for Walsh & Farley, AU for Maeve & Shelby.</div>
        </Panel>
      )}

      {data && hasData && (
        <>
          {/* What to list next */}
          <Panel className="mb-4" pad={false} title={`What to add this month: ${MONTHS[month]} · ${country}`} sub="Start here: each clothing type whose searches are going up, and how many products each store should add. Click a row to see why.">
            {nextList.length === 0 ? <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No clothing type needs listing or more spend in {MONTHS[month]}.</div> : (
              <div className="overflow-x-auto">
                <table className="w-full whitespace-nowrap">
                  <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Clothing type</th><th className={`${TH} text-left`}>Priority</th><th className={`${TH} text-right`}>Searches now → next</th><th className={`${TH} text-right`}>Peak</th><th className={`${TH} text-left`}>Add per store</th></tr></thead>
                  <tbody>
                    {nextList.map((c) => (
                      <Fragment key={c.category}>
                        <tr style={ROW_BORDER} className="row-hover cursor-pointer hover:bg-white/[0.02]" onClick={() => setOpenCat(openCat === c.category ? null : c.category)}>
                          <td className={TD}><span className="font-medium" style={{ color: "var(--text)" }}>{openCat === c.category ? "▾" : "▸"} {c.category}</span> <Badge tone={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge><div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{c.keywords.length} {c.keywords.length === 1 ? "keyword" : "keywords"}</div></td>
                          <td className={`${TD} tabular-nums`}><span className="inline-block h-1.5 rounded-full mr-2 align-middle" style={{ width: `${Math.max(4, c.priority * 0.6)}px`, background: "#64b5ff" }} />{c.priority}</td>
                          <td className={`${TD} text-right tabular-nums`}>{k(c.now)} → <b>{k(c.next)}</b><div className="text-[10.5px]" style={{ color: c.growth >= 0 ? "var(--green)" : "#ff453a" }}>{c.growth >= 0 ? "+" : ""}{Math.round(c.growth * 100)}%</div></td>
                          <td className={`${TD} text-right tabular-nums`}>{MONTHS[c.peakM]} · {k(c.peakV)}</td>
                          <td className={TD}><span className="flex flex-wrap gap-1">{c.perStore.map((p) => <Badge key={p.store} tone={p.add === 0 ? "grey" : p.add >= 20 ? "green" : "amber"} title={`${p.why} · ${p.live} live`}>{storeLabel(p.store)}: {p.wait ? "…" : p.add ? `+${p.add}` : "stop"}</Badge>)}</span></td>
                        </tr>
                        {openCat === c.category && (
                          <tr><td colSpan={5} className="px-3 pb-3 text-[11.5px] whitespace-normal" style={{ color: "var(--text-muted)" }}>
                            {c.perStore.map((p) => <div key={p.store}>{storeLabel(p.store)}: {p.live} live{p.wait ? "" : ` · ${p.tested} tested (€10+ spend, last 30 days) · ${p.winners} winners`} → {p.why}</div>)}
                            <div className="mt-1">Keywords: {c.keywords.slice(0, 12).map((r) => r.keyword).join(", ")}{c.keywords.length > 12 ? "…" : ""}</div>
                            <div className="mt-2 flex flex-wrap gap-2">{c.perStore.filter((p) => p.add > 0).map((p) => <Button key={p.store} size="sm" variant="primary" href={`/opportunities?plan=${encodeURIComponent(p.store)}&category=${encodeURIComponent(c.category)}`}>Pick {c.category.toLowerCase()} for {p.store} on Product Ideas</Button>)}{/* one place: Product Importer is in the step bar (owner, 17 Dec 2026) */}</div>
                          </td></tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <More label="How it's worked out" className="px-4 py-3"><div>Add per store: +15 = test batch, +20 = it sells, add more like the winners, +10 = mixed, try other styles, stop = find better products first.</div><div>Priority = next month&apos;s searches × growth, on a scale of 0 to 100. Hit rate = products of this type with ROAS at or above breakeven and at least 1 sale ÷ products with €10+ ad spend (last 30 days, product catalog).</div></More>
          </Panel>

          {/* List now */}
          <Panel className="mb-4" pad={false} title={`Keywords to list now: ${MONTHS[month]} · ${country}`} sub="The exact searches that start going up next month, biggest first. Hover a red Missing badge for what to do.">
            {listNow.length === 0 ? <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No keyword starts going up next month.</div> : (<>
              <div className="overflow-x-auto">
                <table className="w-full whitespace-nowrap">
                  <thead><tr style={{ color: "var(--text-dim)" }}><th className={`${TH} text-left`}>Keyword</th><th className={`${TH} text-left`}>Spend more from</th><th className={`${TH} text-right`}>Peak</th><th className={`${TH} text-left`}>Live in stores</th></tr></thead>
                  <tbody>
                    {(allListNow ? listNow : listNow.slice(0, 15)).map((r) => (
                      <tr key={r.keyword} className="row-hover" style={ROW_BORDER}>
                        <td className={`${TD} font-medium`} style={{ color: "var(--text)" }}>{r.keyword}</td>
                        <td className={TD} style={{ color: "#fbbf24" }}>{MONTHS[r.t.pushFrom]}</td>
                        <td className={`${TD} text-right tabular-nums`}>{MONTHS[r.t.peak]} <span style={{ color: "var(--text-dim)" }}>{k(r.t.peakVol)}</span></td>
                        <td className={TD}><span className="flex flex-wrap gap-1">{r.covered.map((c) => <Badge key={c.store} tone={c.n ? "green" : "red"} title={c.n ? undefined : "That store has no product for it yet: add one before the season."}>{c.n ? `${c.store}: ${c.n} live` : `Missing: ${c.store}`}</Badge>)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {listNow.length > 15 && <div className="px-4 py-3"><Button size="sm" onClick={() => setAllListNow(!allListNow)}>{allListNow ? "Show the top 15 only" : `Show all ${listNow.length}`}</Button></div>}
            </>)}
          </Panel>

          {/* All keywords */}
          <div id="all-keywords" />
          {!showAll ? (
            <div className="mb-4"><Button onClick={() => setShowAll(true)}>Show all {rows.length} keywords (status and 12-month trend)</Button></div>
          ) : (
          <Panel className="mb-4" title="All keywords" right={<Button size="sm" variant="ghost" onClick={() => { setShowAll(false); setFilter("all") }}>Hide</Button>}
            sub={<More label="How the timing works">
              <div>Climb month = the first month searches are 15% of the way from the lowest month to the top month (Dashboard Guide §7 says 15% of the top; same result when the quiet months are near zero).</div>
              <div>List by = one month before the climb (Google picks it up, low spend). Push budget = spend more from the climb month. Evergreen = even the quietest month has 60%+ of the top.</div>
              <div>Phase out does not mean delete: just stop spending on it. Source: Dashboard Guide §7.</div>
            </More>}>
            <FilterBar>
              <input value={q} onChange={(e) => { setQ(e.target.value); setPage(0) }} placeholder="Search keywords…" className="px-3 py-1.5 rounded-lg text-[12.5px] w-[220px]" style={field} />
              {/* One Status pick instead of a row of 8 buttons (STYLE.md: single choices are a PillSelect) */}
              <PillSelect label="Status" value={filter} onChange={(v) => { setFilter(v as "all" | Status); setPage(0) }}
                options={(["all", "list_now", "indexing", "push_budget", "at_peak", "phase_out", "evergreen", "off_season"] as const).map((f) => ({ value: f, label: f === "all" ? "All" : `${STATUS_LABEL[f]} (${counts[f] || 0})` }))} />
            </FilterBar>
            <div className="overflow-x-auto -mx-4">
              <table className="w-full whitespace-nowrap">
                <thead><tr style={{ color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left`}>Keyword</th><th className={`${TH} text-left`}>12-month trend</th><th className={`${TH} text-right`}>Avg / month</th><th className={`${TH} text-right`}>Peak</th><th className={`${TH} text-left`} title="List by this month → spend more from this month">List → push</th><th className={`${TH} text-left`}>Status</th><th className={`${TH} text-left`} title="Stores with a live product for this keyword">Coverage</th>
                </tr></thead>
                <tbody>
                  {filtered.slice(page * PAGE, page * PAGE + PAGE).map((r) => {
                    const missing = r.covered.filter((c) => c.n === 0)
                    return (
                      <tr key={r.keyword} className="row-hover" style={ROW_BORDER}>
                        <td className={`${TD} font-medium`} style={{ color: "var(--text)" }}>{r.keyword}<div className="text-[10.5px] font-normal" style={{ color: "var(--text-dim)" }}>{r.category}</div></td>
                        <td className={TD}><Spark months={r.months} now={month} /></td>
                        <td className={`${TD} text-right tabular-nums`}>{k(r.avg_monthly)}</td>
                        <td className={`${TD} text-right tabular-nums`}>{MONTHS[r.t.peak]} <span style={{ color: "var(--text-dim)" }}>{k(r.t.peakVol)}</span></td>
                        <td className={TD}>{r.t.evergreen ? <span style={{ color: "var(--text-dim)" }}>year-round</span> : <>{MONTHS[r.t.listBy]} → <span style={{ color: "#fbbf24" }}>{MONTHS[r.t.pushFrom]}</span></>}</td>
                        <td className={TD}><Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge></td>
                        <td className={TD}><span className="tabular-nums">{r.covered.filter((c) => c.n > 0).length}/{r.covered.length}</span> {missing.length > 0 && <Badge tone="red">Missing: {missing.map((c) => c.store).join(", ")}</Badge>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-center gap-2 mt-3 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
              <Button size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
              Page {page + 1} of {pages}
              <Button size="sm" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          </Panel>
          )}
        </>
      )}

      {/* Keyword suggestions */}
      {data && !showSug && pendingSug.length === 0 && (
        <div className="mb-4"><Button variant="ghost" onClick={() => setShowSug(true)}>Suggest a new keyword</Button></div>
      )}
      {data && (showSug || pendingSug.length > 0) && (
        <Panel className="mb-4" title={<>Keyword suggestions {pendingSug.length > 0 && <Badge tone="amber">{pendingSug.length} to review</Badge>}</>} sub="New keywords the team suggests. When approved: add it as a start word in that country's next Keyword Planner download.">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <input value={sug.keyword} onChange={(e) => setSug({ ...sug, keyword: e.target.value })} placeholder="e.g. wool wrap coat" className="px-3 py-1.5 rounded-lg text-[12.5px] flex-1 min-w-[160px]" style={field} />
            <PillSelect label="Country" value={sug.country} onChange={(v) => setSug({ ...sug, country: v })} options={COUNTRIES.map((c) => c.code)} />
            <input value={sug.category} onChange={(e) => setSug({ ...sug, category: e.target.value })} placeholder="Category (optional)" className="px-3 py-1.5 rounded-lg text-[12.5px] w-[150px]" style={field} />
            <input value={sug.why} onChange={(e) => setSug({ ...sug, why: e.target.value })} placeholder="Where did you see it? Why could it sell?" className="px-3 py-1.5 rounded-lg text-[12.5px] flex-1 min-w-[200px]" style={field} />
            <Button variant="primary" onClick={suggest} disabled={!sug.keyword.trim()}>Suggest</Button>
          </div>
          {pendingSug.map((s) => (
            <div key={s.id} className="row-hover flex flex-wrap items-center gap-2 py-1.5 text-[12.5px]" style={ROW_BORDER}>
              <b style={{ color: "var(--text)" }}>{s.keyword}</b><span style={{ color: "var(--text-dim)" }}>{s.country} · {s.category || categoryOf(s.keyword)}</span>
              <span className="flex-1" style={{ color: "var(--text-muted)" }}>{s.why}</span>
              <Button size="sm" variant="primary" onClick={() => decide(s.id, "approved")}>Approve</Button>
              <Button size="sm" onClick={() => decide(s.id, "rejected")}>Reject</Button>
            </div>
          ))}
          {decidedSug.map((s) => (
            <div key={s.id} className="flex items-center gap-2 text-[11.5px] py-0.5" style={{ color: "var(--text-dim)" }}>
              <Badge tone={s.status === "approved" ? "green" : "red"}>{s.status === "approved" ? "Approved" : "Rejected"}</Badge>
              <b style={{ color: "var(--text-muted)" }}>{s.keyword}</b> · {s.country} · {s.category || categoryOf(s.keyword)}{s.note ? ` · "${s.note}"` : ""}
            </div>
          ))}
        </Panel>
      )}

    </PageShell>
  )
}
