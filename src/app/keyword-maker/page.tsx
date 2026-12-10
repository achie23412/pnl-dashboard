"use client"
// Front End → Competitor Finder. Step 1: pick a keyword where demand is high but few
// tracked competitors sell it. Step 2: search it (Google Shopping, Shopify stores,
// Meta / Google ads) in that market. Step 3: paste the stores you found, check them,
// add the good ones to the Competitor Tracker.
import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { PageShell } from "@/components/PageShell"
import { ResearchFlow } from "@/components/ResearchFlow"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passesAny, type FilterValue } from "@/components/FilterSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import type { FinderKeyword, StoreCheck } from "@/lib/competitor-finder"
import { KeywordResearchView } from "@/components/KeywordResearchView"
import { wanted, needsMore, ideasHref, researchScore } from "@/lib/keyword-coverage"

const MARKETS = [
  { code: "US", label: "United States", gl: "us", google: "www.google.com", ads: "US" },
  { code: "UK", label: "United Kingdom", gl: "uk", google: "www.google.co.uk", ads: "GB" },
  { code: "IE", label: "Ireland", gl: "ie", google: "www.google.ie", ads: "IE" },
  { code: "DE", label: "Germany", gl: "de", google: "www.google.de", ads: "DE" },
  { code: "NL", label: "Netherlands", gl: "nl", google: "www.google.nl", ads: "NL" },
  { code: "IT", label: "Italy", gl: "it", google: "www.google.it", ads: "IT" },
  { code: "AU", label: "Australia", gl: "au", google: "www.google.com.au", ads: "AU" },
]
const HL: Record<string, string> = { US: "en", UK: "en", IE: "en", DE: "de", NL: "nl", IT: "it", AU: "en" }
const SOURCE_LABEL: Record<string, string> = { planner: "Keyword Planner", competitors: "Competitor products", base: "Keyword list" }
const NICHES = ["mix clothing", "womens clothing", "mens clothing", "niche"]
const inputCls = "rounded-lg px-3 py-1.5 text-[12.5px] outline-none"
const inputStyle = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
// Clickable column header: ▼ high → low, ▲ low → high
function SortHead({ k, label, sort, dir, onSort }: { k: string; label: string; sort: string; dir: "asc" | "desc"; onSort: (k: string) => void }) {
  const on = sort === k
  return (
    <button type="button" onClick={() => onSort(k)} className="inline-flex items-center gap-1 hover:underline" style={{ color: on ? "var(--text)" : undefined }} title="Click to sort; click again to flip">
      {label}<span className="text-[9px]" style={{ opacity: on ? 1 : 0.35 }}>{on && dir === "asc" ? "▲" : "▼"}</span>
    </button>
  )
}

const fmtVol = (n: number | null) => (n == null ? "—" : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K` : String(n))

// Google location pin ("uule"): makes Google show results as if you search from a city in that market,
// like a VPN for Google search (a web page can't switch your real VPN on). Plus pws=0: no personal results.
const LOCATION: Record<string, string> = {
  US: "New York,New York,United States", UK: "London,England,United Kingdom", IE: "Dublin,County Dublin,Ireland",
  DE: "Berlin,Berlin,Germany", NL: "Amsterdam,North Holland,Netherlands", IT: "Milan,Lombardy,Italy", AU: "Sydney,New South Wales,Australia",
}
const UULE_KEY = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
const uule = (place: string) => `w+CAIQICI${UULE_KEY[place.length % 64]}${btoa(place)}`

function searchLinks(kw: string, code: string) {
  const m = MARKETS.find((x) => x.code === code) || MARKETS[0]
  const q = encodeURIComponent(kw)
  const loc = LOCATION[code] ? `&uule=${encodeURIComponent(uule(LOCATION[code]))}&pws=0` : ""
  return {
    shopping: `https://${m.google}/search?q=${q}&tbm=shop&gl=${m.gl}&hl=${HL[code] || "en"}${loc}`,
    shopify: `https://${m.google}/search?q=${encodeURIComponent(`${kw} inurl:/products/`)}&gl=${m.gl}&hl=${HL[code] || "en"}${loc}`,
    meta: `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=${m.ads}&q=${q}&search_type=keyword_unordered&media_type=all`,
    google: `https://adstransparency.google.com/?region=${m.ads}`,
  }
}

type AddForm = { visits: string; tp: string; niche: string; busy: boolean; done: string | null }

const amsDay = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Amsterdam" })

const SHOWS = [
  { value: "research", label: "Research first (most needed today)" },
  { value: "gaps", label: "Gaps (2 or fewer tracked sellers)" },
  { value: "none", label: "No tracked seller yet" },
  { value: "covered", label: "Already covered (1+ tracked sellers)" },
  { value: "improve", label: "Covered, but needs more stores" },
  { value: "rising", label: "Rising now (season starting / trend up)" },
  { value: "notours", label: "Competitors sell it, we don't" },
  { value: "new", label: "Not searched yet" },
  { value: "searched", label: "Already searched" },
  { value: "brand", label: "Brand searches" },
  { value: "all", label: "All" },
]

function CompetitorFinderView({ switcher }: { switcher: React.ReactNode }) {
  const [market, setMarket] = useState("US")
  const [data, setData] = useState<{ keywords: FinderKeyword[]; competitorsInMarket: number; plannerCount: number; ourStores?: string[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState("")
  const [show, setShow] = useState("research")
  const [sort, setSort] = useState("research")
  const [dir, setDir] = useState<"desc" | "asc">("desc") // for the column sorts
  // Click a column header: sort by it high → low, click again for low → high
  const sortBy = (key: string) => { if (sort === key) setDir(dir === "desc" ? "asc" : "desc"); else { setSort(key); setDir(key === "keyword" ? "asc" : "desc") } }
  const [sources, setSources] = useState<FilterValue>(EMPTY_FILTER)
  const [limit, setLimit] = useState(60)
  const [activeKw, setActiveKw] = useState("")
  const [openKw, setOpenKw] = useState<string | null>(null) // keyword whose tracked sellers are shown
  const [searched, setSearched] = useState<Set<string>>(new Set())
  // Deep links from other pages (Keyword Research, Seasons, To-do): ?market=UK&q=wool coat&show=gaps|none|covered|improve|rising|notours|new|searched|brand|all
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const v = sp.get("show")
    if (v && SHOWS.some((x) => x.value === v)) setShow(v)
    const mk = (sp.get("market") || "").toUpperCase()
    if (MARKETS.some((x) => x.code === mk)) setMarket(mk)
    const kw = sp.get("q")
    if (kw) setQ(kw)
  }, [])

  const [paste, setPaste] = useState("")
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [stores, setStores] = useState<StoreCheck[]>([])
  const [forms, setForms] = useState<Record<string, AddForm>>({})

  useEffect(() => {
    setLoading(true)
    setError(null)
    fetch(`/api/competitor-finder?market=${market}`)
      .then(async (r) => {
        const j = await r.json()
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
        setData(j)
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false))
    try {
      setSearched(new Set(JSON.parse(localStorage.getItem(`finder:searched:${market}`) || "[]")))
    } catch {
      setSearched(new Set())
    }
  }, [market])

  const markSearched = (kw: string) => {
    setActiveKw(kw)
    // Logged on the server too: the daily to-do "Search 5 keywords that need more stores" ticks itself off
    fetch("/api/todos", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ auto_key: `finder-search:${amsDay()}:${market}:${kw}`.slice(0, 200), label: `Searched "${kw}" on Find Competitors (${market})`, done: true }) }).catch(() => {})
    setSearched((s) => {
      const n = new Set(s).add(kw)
      try {
        localStorage.setItem(`finder:searched:${market}`, JSON.stringify(Array.from(n).slice(-500)))
      } catch {
        // optional
      }
      return n
    })
  }

  const list = useMemo(() => {
    if (!data) return []
    const query = q.toLowerCase().trim()
    let l = data.keywords.filter((k) => (!query || k.keyword.includes(query)) && passesAny(sources, k.sources))
    if (show === "research") l = l.filter((k) => researchScore(k) > 0)
    if (show === "gaps") l = l.filter((k) => k.sellers <= 2 && !k.brand)
    if (show === "none") l = l.filter((k) => k.sellers === 0 && !k.brand)
    if (show === "brand") l = l.filter((k) => k.brand)
    if (show === "covered") l = l.filter((k) => k.sellers > 0 && !k.brand)
    if (show === "improve") l = l.filter((k) => k.sellers > 0 && needsMore(k))
    if (show === "rising") l = l.filter((k) => !!k.rising)
    if (show === "notours") l = l.filter((k) => k.sellers > 0 && !k.brand && k.ours === 0)
    if (show === "new") l = l.filter((k) => !searched.has(k.keyword))
    if (show === "searched") l = l.filter((k) => searched.has(k.keyword))
    // Research first: highest need on top; keywords you already searched move below the rest
    if (sort === "research") l = [...l].sort((a, b) => Number(searched.has(a.keyword)) - Number(searched.has(b.keyword)) || researchScore(b) - researchScore(a) || (b.volume || 0) - (a.volume || 0))
    // Column sorts (high → low or low → high); ties by searches
    const val: Record<string, (k: FinderKeyword) => number | string> = {
      keyword: (k) => k.keyword,
      volume: (k) => k.volume ?? -1,
      now: (k) => k.now ?? -1,
      sellers: (k) => k.sellers,
      need: (k) => (k.brand ? -1 : wanted(k.volume) - k.sellers), // stores still missing
      ours: (k) => k.ours ?? -1,
    }
    const f = val[sort]
    if (f) {
      const m = dir === "desc" ? -1 : 1
      l = [...l].sort((a, b) => {
        const x = f(a), y = f(b)
        const c = typeof x === "string" ? x.localeCompare(String(y)) : (x as number) - (y as number)
        return c * m || (b.volume || 0) - (a.volume || 0)
      })
    }
    return l
  }, [data, q, show, sort, dir, sources, searched])

  const check = async () => {
    setCheckError(null)
    const domains = paste.split(/[\s,;]+/).filter(Boolean)
    if (!domains.length) return setCheckError("Paste one or more store links or domains.")
    setChecking(true)
    try {
      const r = await fetch("/api/competitor-finder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "check", domains }) })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      setStores(j.stores)
      setForms(Object.fromEntries((j.stores as StoreCheck[]).map((s) => [s.domain, { visits: "", tp: "", niche: "mix clothing", busy: false, done: null }])))
    } catch (e: unknown) {
      setCheckError(e instanceof Error ? e.message : String(e))
    } finally {
      setChecking(false)
    }
  }

  const add = async (s: StoreCheck) => {
    const f = forms[s.domain]
    setForms((x) => ({ ...x, [s.domain]: { ...f, busy: true } }))
    const r = await fetch("/api/competitor-finder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add", domain: s.domain, name: s.name, market, niche: f.niche, keyword: activeKw, monthly_visits: f.visits, tp_reviews: f.tp, products: s.products }),
    })
    const j = await r.json()
    setForms((x) => ({ ...x, [s.domain]: { ...f, busy: false, done: r.ok ? "Added to the tracker" : `Couldn't add: ${j.error}` } }))
    if (r.ok) setStores((x) => x.map((y) => (y.domain === s.domain ? { ...y, tracked: true, trackedStatus: "new" } : y)))
  }

  const gaps = data ? data.keywords.filter((k) => k.sellers === 0 && !k.brand).length : 0
  const covered = data ? data.keywords.filter((k) => k.sellers > 0 && !k.brand).length : 0
  // Today's picks: the 2 highest research needs in this market you haven't searched yet. The daily
  // to-do takes the 5 best over US / UK / IE / AU, max 2 per market.
  const todayTop = useMemo(() => {
    if (!data) return new Map<string, number>()
    const top = data.keywords.filter((k) => researchScore(k) > 0 && !searched.has(k.keyword)).sort((a, b) => researchScore(b) - researchScore(a)).slice(0, 2)
    return new Map(top.map((k, i) => [k.keyword, i + 1]))
  }, [data, searched])
  const researchN = data ? data.keywords.filter((k) => researchScore(k) > 0).length : 0
  const risingN = data ? data.keywords.filter((k) => !!k.rising).length : 0
  const notOurs = data ? data.keywords.filter((k) => k.sellers > 0 && !k.brand && k.ours === 0).length : 0
  const improve = data ? data.keywords.filter((k) => k.sellers > 0 && needsMore(k)).length : 0
  const searchedN = data ? data.keywords.filter((k) => searched.has(k.keyword)).length : searched.size
  const m = MARKETS.find((x) => x.code === market)!

  // Click a tile → the keyword list shows exactly those (click again = all). Clears the text and source filters so the count matches.
  const pick = (v: string) => {
    setQ("")
    setSources(EMPTY_FILTER)
    setLimit(60)
    if (show === v && v !== "all") setShow("all")
    else {
      setShow(v)
      setTimeout(() => document.getElementById("keyword-list")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
    }
  }
  const noExtra = !q && !sources.values.length
  const tile = (v: string, sub: string) => {
    const on = show === v && noExtra
    return { sub: `${sub} · ${on ? "Showing only these · click again for all" : "Click to see only these"}`, active: on, onClick: () => pick(v) }
  }

  return (
    <PageShell
      title="Find Competitors"
      breadcrumb="Front End → Find Competitors → Find stores"
      description="Find stores we don't track yet. 1. Pick a keyword with many searches but few tracked competitors. 2. Search it. 3. Paste the stores you find, check them and add them."
      stats={[
        { label: "Keywords", value: data ? String(data.keywords.length) : "—", sub: show === "all" && noExtra ? m.label : `${m.label} · Click to see all`, active: show === "all" && noExtra, onClick: () => pick("all") },
        { label: "Research first", value: data ? String(researchN) : "—", ...tile("research", "keywords that need more competitors, most needed on top") },
        { label: "Not covered yet", value: data ? String(gaps) : "—", ...tile("none", "no tracked competitor sells it") },
        { label: "Tracked competitors", value: data ? String(data.competitorsInMarket) : "—", ...tile("covered", `in ${market} · they sell ${covered} of ${data ? data.keywords.length : "—"} keywords · ${improve} need more stores`) },
        { label: "Rising now", value: data ? String(risingN) : "—", ...tile("rising", "season starting or searches trending up") },
        { label: "We don't sell yet", value: data ? String(notOurs) : "—", ...tile("notours", `competitors sell it, ${(data?.ourStores || []).join(", ") || "our store"} doesn't`) },
        { label: "Searched", value: String(searchedN), ...tile("searched", "keywords you already opened") },
      ]}
      actions={<>{switcher}<PillSelect label="Market" value={market} onChange={(v) => { setMarket(v); setLimit(60) }} options={MARKETS.map((x) => ({ value: x.code, label: x.label }))} align="right" /></>}
    >
      <ResearchFlow />
      {error && <Notice tone="error">Could not load keywords: {error}</Notice>}
      {data && data.plannerCount === 0 && (
        <Notice tone="info">
          No Keyword Planner data for {market} yet. The search numbers now come from the general keyword list. For real {market} numbers, upload a Keyword Planner file on the{" "}
          <Link href="/season-board" className="underline">Seasons</Link>.
        </Notice>
      )}

      <div id="keyword-list" />
      <Panel title="1. Pick a keyword and search it" sub="Research first = proven in our niche first: our competitors already sell it (or something like it) but fewer stores than we want, then many searches, rising now, and we don't sell it yet. Keywords no tracked competitor sells anything like are left out (marked 'not our niche?' under All). Today #1–2 = the best 2 to search today in this market (the To-do list takes the best 5 over all 4 markets). Keywords you already searched move down." pad={false} className="mb-4">
        <div className="px-4 pb-3">
          <FilterBar right={<span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{list.length} keywords</span>}>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter keywords, e.g. coat" className={`${inputCls} w-[200px]`} style={inputStyle} />
            <PillSelect label="Show" value={show} onChange={setShow} options={SHOWS} />
            <PillSelect label="Sort" value={sort} onChange={(v) => { setSort(v); setDir(v === "keyword" ? "asc" : "desc") }} options={[{ value: "research", label: "Research first" }, { value: "score", label: "Gap score" }, { value: "volume", label: "Searches (year avg)" }, { value: "now", label: "Searches this month" }, { value: "sellers", label: "Tracked sellers" }, { value: "need", label: "Stores missing" }, { value: "ours", label: "Our products" }, { value: "keyword", label: "Keyword A–Z" }]} />
            <FilterSelect label="Source" options={Object.entries(SOURCE_LABEL).map(([value, label]) => ({ value, label }))} value={sources} onChange={setSources} />
          </FilterBar>
        </div>
        {loading && !data ? (
          <div className="px-4 pb-4"><Loading>Loading keywords for {m.label}…</Loading></div>
        ) : list.length === 0 ? (
          <div className="px-4 pb-4"><EmptyState title="No keywords match">
            {q.trim() ? (
              <>
                &quot;{q.trim()}&quot; isn&apos;t in the keyword list for {m.label} (or the filters hide it). You can still search it:{" "}
                <span className="inline-flex gap-1 align-middle">
                  <a href={searchLinks(q.trim(), market).shopping} target="_blank" rel="noreferrer" onClick={() => markSearched(q.trim())}><Button size="sm" variant="primary">Shopping</Button></a>
                  <a href={searchLinks(q.trim(), market).shopify} target="_blank" rel="noreferrer" onClick={() => markSearched(q.trim())}><Button size="sm">Shopify stores</Button></a>
                  <a href={searchLinks(q.trim(), market).meta} target="_blank" rel="noreferrer" onClick={() => markSearched(q.trim())}><Button size="sm">Meta ads</Button></a>
                </span>
              </>
            ) : "Change the filters or pick another market."}
          </EmptyState></div>
        ) : (
          <table className="w-full">
            <thead>
              <tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}><SortHead k="keyword" label="Keyword" sort={sort} dir={dir} onSort={sortBy} /></th>
                <th className={`${TH} text-right`} title="Average searches per month over the last 12 months (Keyword Planner)."><SortHead k="volume" label="Searches / month (avg)" sort={sort} dir={dir} onSort={sortBy} /></th>
                <th className={`${TH} text-right`} title={`Searches in ${new Date().toLocaleDateString("en-GB", { month: "long" })} (same month in the Keyword Planner data). — = no month data for this keyword.`}><SortHead k="now" label="This month" sort={sort} dir={dir} onSort={sortBy} /></th>
                <th className={`${TH} text-right`} title="Tracked competitors with a product that has every word of this search (exact product). Click to see the stores, and stores that sell the same product type."><SortHead k="sellers" label="Tracked sellers" sort={sort} dir={dir} onSort={sortBy} /></th>
                <th className={`${TH} text-right`} title="Do we need to find more competitors for this? Yes when fewer tracked stores sell it than we want: 5 for 50K+ searches, 3 for 5K+, 2 below that. Brand searches: no."><SortHead k="need" label="Need more stores?" sort={sort} dir={dir} onSort={sortBy} /></th>
                <th className={`${TH} text-right`} title={`Live products in our store in ${market} (${(data?.ourStores || []).join(", ") || "none"}) whose title has every word of the keyword. No = a product to add: open Product Ideas.`}><SortHead k="ours" label="Our store sells it?" sort={sort} dir={dir} onSort={sortBy} /></th>
                <th className={`${TH} text-left`}>Source</th>
                <th className={`${TH} text-right`}>Search in {market}</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, limit).map((k) => {
                const l = searchLinks(k.keyword, market)
                const done = searched.has(k.keyword)
                return (
                  <tr key={k.keyword} style={{ ...ROW_BORDER, background: activeKw === k.keyword ? "rgba(10,132,255,0.08)" : undefined }}>
                    <td className={TD}>
                      <span style={{ color: done ? "var(--text-muted)" : "var(--text)" }}>{k.keyword}</span>
                      {done && <span className="ml-2 text-[10.5px]" style={{ color: "var(--text-dim)" }}>searched</span>}
                      {k.bestsellerHits > 0 && <span className="ml-2"><Badge tone="green">best-seller ×{k.bestsellerHits}</Badge></span>}
                      {todayTop.has(k.keyword) && <span className="ml-2" title="Today's pick for this market (highest need: many searches, too few tracked stores, rising, we don't sell it). The To-do list has the 5 best over all 4 markets, max 2 per market."><Badge tone="amber">Today #{todayTop.get(k.keyword)}</Badge></span>}
                      {!k.brand && k.sellers === 0 && k.near === 0 && <span className="ml-2" title="None of our tracked competitors sell anything like this, so it's probably not our niche. Left out of Research first and the daily to-do."><Badge tone="grey">not our niche?</Badge></span>}
                      {k.rising && <span className="ml-2" title={`${k.rising}. Moved up the list: find its sellers before the demand peaks.`}><Badge tone="blue">rising</Badge></span>}
                      {k.brand && <span className="ml-2" title="A word in this search isn't used by any tracked store: most likely a brand name. Dropshippers can't sell other brands, so it's moved down."><Badge tone="grey">brand search</Badge></span>}
                      {openKw === k.keyword && (
                        <div className="mt-2 text-[11.5px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
                          {k.sellers > 0 && (
                            <div><span style={{ color: "var(--text-dim)" }}>Sell this: </span>
                              {k.sellerDomains.map((d, i) => <span key={d}>{i > 0 && ", "}<a href={`https://${d}`} target="_blank" rel="noreferrer" className="underline">{d}</a></span>)}
                              {k.sellers > k.sellerDomains.length && <span> +{k.sellers - k.sellerDomains.length} more</span>}
                            </div>
                          )}
                          {k.typeSellers > 0 && (
                            <div><span style={{ color: "var(--text-dim)" }}>{k.sellers === 0 ? `Nobody sells this exact product. Stores with other ${k.typeNoun} (check them first, they may add it): ` : `Also sell other ${k.typeNoun}: `}</span>
                              {k.typeSellerDomains.map((d, i) => <span key={d}>{i > 0 && ", "}<a href={`https://${d}`} target="_blank" rel="noreferrer" className="underline">{d}</a></span>)}
                              {k.typeSellers > k.typeSellerDomains.length && <span> +{k.typeSellers - k.typeSellerDomains.length} more</span>}
                            </div>
                          )}
                          {k.sellers === 0 && k.typeSellers === 0 && <div>No tracked store in {market} sells {k.typeNoun} yet (only stores whose products we've read count).</div>}
                        </div>
                      )}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{fmtVol(k.volume)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: k.now != null && k.volume ? (k.now > k.volume * 1.1 ? "var(--green)" : k.now < k.volume * 0.9 ? "var(--text-dim)" : "var(--text-muted)") : "var(--text-dim)" }} title={k.now != null && k.volume ? `${Math.round((k.now / k.volume - 1) * 100)}% vs the yearly average` : undefined}>{fmtVol(k.now)}</td>
                    <td className={`${TD} text-right whitespace-nowrap`}>
                      <button type="button" onClick={() => setOpenKw(openKw === k.keyword ? null : k.keyword)} title="Click to see which tracked stores sell this"
                        className="inline-flex items-center gap-1.5">
                        <Badge tone={k.sellers === 0 ? "green" : k.sellers <= 2 ? "amber" : "grey"}>{k.sellers === 0 ? "none" : k.sellers}</Badge>
                      </button>
                    </td>
                    <td className={`${TD} text-right whitespace-nowrap`} title={k.brand ? "Brand search: we can't sell this brand" : `${k.sellers} of ${wanted(k.volume)} wanted tracked stores sell this`}>
                      {k.brand ? <span className="text-[11px]" style={{ color: "var(--text-dim)" }}>—</span> : (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="text-[10.5px] tabular-nums" style={{ color: "var(--text-dim)" }}>{k.sellers}/{wanted(k.volume)}</span>
                          <Badge tone={needsMore(k) ? "amber" : "grey"}>{needsMore(k) ? "Yes" : "No"}</Badge>
                        </span>
                      )}
                    </td>
                    <td className={`${TD} text-right whitespace-nowrap`}>
                      {k.ours == null || k.brand ? <span className="text-[11px]" style={{ color: "var(--text-dim)" }}>—</span>
                        : k.ours > 0 ? <span title={`${k.ours} live product${k.ours === 1 ? "" : "s"} match`}><Badge tone="grey">Yes · {k.ours}</Badge></span>
                        : (
                          <span className="inline-flex items-center gap-1.5">
                            {k.sellers > 0 && <Link href={ideasHref(k.keyword)} className="text-[10.5px] underline" style={{ color: "var(--text-dim)" }} title="Competitor products for this keyword on Product Ideas">Product ideas</Link>}
                            <Badge tone={k.sellers > 0 ? "amber" : "grey"}>No</Badge>
                          </span>
                        )}
                    </td>
                    <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-dim)" }}>{k.sources.map((s) => SOURCE_LABEL[s]).join(", ")}</td>
                    <td className={`${TD} text-right whitespace-nowrap`}>
                      <span className="inline-flex gap-1">
                        <a href={l.shopping} target="_blank" rel="noreferrer" onClick={() => markSearched(k.keyword)}><Button size="sm" variant="primary">Shopping</Button></a>
                        <a href={l.shopify} target="_blank" rel="noreferrer" onClick={() => markSearched(k.keyword)} title="Google results that are product pages (mostly Shopify stores)"><Button size="sm">Shopify stores</Button></a>
                        <a href={l.meta} target="_blank" rel="noreferrer" onClick={() => markSearched(k.keyword)} title="Meta Ad Library: who runs ads for this"><Button size="sm">Meta ads</Button></a>
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
        {list.length > limit && (
          <div className="row-hover px-4 py-2" style={ROW_BORDER}>
            <Button variant="ghost" size="sm" onClick={() => setLimit((n) => n + 60)}>Show {Math.min(60, list.length - limit)} more</Button>
          </div>
        )}
      </Panel>

      <Panel
        title="2. Paste the stores you found"
        sub={`Store links or domains. One per line, or with spaces between them. ${activeKw ? `We save that you found them with "${activeKw}".` : ""}`}
        className="mb-4"
      >
        <textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={4} className={`${inputCls} w-full mb-2`} style={inputStyle} placeholder={"storename.com\nhttps://another-store.co.uk/products/wool-coat"} />
        <div className="flex items-center gap-2">
          <Button variant="primary" onClick={check} disabled={checking}>{checking ? "Checking…" : "Check stores"}</Button>
          <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>We check: already tracked? Shopify? Country, currency and number of products. Max 30 at a time.</span>
        </div>
        {checkError && <div className="mt-2"><Notice tone="warning">{checkError}</Notice></div>}
      </Panel>

      {stores.length > 0 && (
        <Panel
          title="3. Check and add"
          sub="Add every Shopify fashion store for this market. There is no minimum for visits or reviews. Leave out big marketplaces, affiliate brands (like Miinto), eBay sellers and non-fashion stores. 1. Fill in the visits and Trustpilot reviews you find. 2. Click Add to tracker."
          pad={false}
        >
          <table className="w-full">
            <thead>
              <tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Store</th>
                <th className={`${TH} text-left`}>Shopify</th>
                <th className={`${TH} text-left`}>Country · currency</th>
                <th className={`${TH} text-right`}>Products</th>
                <th className={`${TH} text-left`}>Visits / Trustpilot reviews</th>
                <th className={`${TH} text-left`}>Niche</th>
                <th className={`${TH} text-right`}></th>
              </tr>
            </thead>
            <tbody>
              {stores.map((s) => {
                const f = forms[s.domain]
                const visits = Number(f?.visits) || 0
                const tp = Number(f?.tp) || 0
                const passes = visits >= 20000 || tp >= 50
                return (
                  <tr key={s.domain} className="row-hover" style={ROW_BORDER}>
                    <td className={`${TD} max-w-[260px]`}>
                      <a href={`https://${s.domain}`} target="_blank" rel="noreferrer" className="underline" style={{ color: "var(--text)" }}>{s.name || s.domain}</a>
                      <div className="text-[10.5px] truncate" style={{ color: "var(--text-dim)" }}>{s.domain}{s.sampleTitles.length ? ` · ${s.sampleTitles.slice(0, 2).join(" · ")}` : ""}</div>
                      {s.error && <div className="text-[10.5px]" style={{ color: "var(--orange)" }}>{s.error}</div>}
                    </td>
                    <td className={TD}>{s.shopify ? <Badge tone="green">Shopify</Badge> : <Badge tone="grey">no</Badge>}</td>
                    <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{[s.country, s.currency].filter(Boolean).join(" · ") || "—"}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{s.products ?? "—"}</td>
                    <td className={TD}>
                      {s.tracked ? (
                        <Badge tone="blue">already tracked ({s.trackedStatus})</Badge>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <input value={f?.visits || ""} onChange={(e) => setForms((x) => ({ ...x, [s.domain]: { ...f, visits: e.target.value } }))} placeholder="visits/month" className={`${inputCls} w-[80px]`} style={inputStyle} inputMode="numeric" />
                          <input value={f?.tp || ""} onChange={(e) => setForms((x) => ({ ...x, [s.domain]: { ...f, tp: e.target.value } }))} placeholder="Trustpilot reviews" className={`${inputCls} w-[80px]`} style={inputStyle} inputMode="numeric" />
                          <a href={`https://www.trustpilot.com/review/${s.domain}`} target="_blank" rel="noreferrer" className="text-[10.5px] underline" style={{ color: "var(--text-dim)" }}>Trustpilot</a>
                          {(visits > 0 || tp > 0) && <span title="Information only: every fashion store is added. 20K+ visits or 50+ reviews is the old bar for a big store."><Badge tone={passes ? "green" : "grey"}>{passes ? "big store" : "smaller store"}</Badge></span>}
                        </div>
                      )}
                    </td>
                    <td className={TD}>
                      {!s.tracked && f && <PillSelect value={f.niche} onChange={(v) => setForms((x) => ({ ...x, [s.domain]: { ...f, niche: v } }))} options={NICHES} />}
                    </td>
                    <td className={`${TD} text-right whitespace-nowrap`}>
                      {f?.done ? (
                        <span className="text-[11.5px]" style={{ color: f.done.startsWith("Couldn") ? "var(--red)" : "var(--green)" }}>{f.done}</span>
                      ) : !s.tracked ? (
                        <Button size="sm" variant="primary" disabled={f?.busy || !s.shopify} onClick={() => add(s)}>Add to tracker</Button>
                      ) : (
                        <Link href="/competitors" className="text-[11.5px] underline" style={{ color: "var(--accent)" }}>Open tracker</Link>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Panel>
      )}
    </PageShell>
  )
}

// Find Competitors: "Find stores" (keywords that need more tracked competitors) and
// "All keywords" (the old Keyword Research list, ?tab=keywords). One page since 10 Dec 2026.
type Tab = "find" | "keywords"
function TabSwitch({ tab, onChange }: { tab: Tab; onChange: (t: Tab) => void }) {
  return (
    <span className="inline-flex gap-1">
      <Button size="sm" variant={tab === "find" ? "primary" : "secondary"} onClick={() => onChange("find")}>Find stores</Button>
      <Button size="sm" variant={tab === "keywords" ? "primary" : "secondary"} onClick={() => onChange("keywords")}>All keywords</Button>
    </span>
  )
}

export default function KeywordsAndCompetitorsPage() {
  const [tab, setTab] = useState<Tab>("find")
  useEffect(() => { if (new URLSearchParams(window.location.search).get("tab") === "keywords") setTab("keywords") }, [])
  const change = (t: Tab) => {
    setTab(t)
    const u = new URL(window.location.href)
    if (t === "keywords") u.searchParams.set("tab", "keywords")
    else u.searchParams.delete("tab")
    window.history.replaceState(null, "", u.toString())
  }
  const switcher = <TabSwitch tab={tab} onChange={change} />
  return tab === "keywords" ? <KeywordResearchView switcher={switcher} /> : <CompetitorFinderView switcher={switcher} />
}
