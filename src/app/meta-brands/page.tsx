"use client"
// Meta Brands (15 Dec 2026): branded dropship stores that run Meta ads, kept as inspiration for our own
// stores (creatives, offers, product pages, branding). Separate from the Competitors page, which holds the
// Google Shopping stores. Table: meta_brands (supabase/meta-brands.sql).
import { useEffect, useState } from "react"
import { db } from "@/lib/db-client"
import { safeHref } from "@/lib/safe-href"
import { useLiveReload } from "@/lib/live"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { PageShell } from "@/components/PageShell"
import { Panel, Button, Badge, Loading, EmptyState, Notice, TH, TD, ROW_BORDER } from "@/components/ui"
import { FilterSelect, EMPTY_FILTER, passes, passesAny, type FilterValue } from "@/components/FilterSelect"

// A niche like "fashion dropship: Activewear, Men's Fashion" becomes the tags
// "fashion dropship", "Activewear", "Men's Fashion", so the Niche filter lists short single tags
function nicheTags(niche: string | null | undefined): string[] {
  if (!niche) return []
  return niche.split(/[:,]/).map((t) => t.trim()).filter(Boolean)
}

type Status = "watching" | "scaling" | "dead"
interface Brand {
  id?: number
  created_at?: string
  domain: string
  store_name: string
  niche: string
  markets: string[]
  for_store: string
  inspo: string[]
  active_ads: number | null
  ads_checked: string | null
  monthly_visits: number | null
  tp_reviews: number | null
  tp_rating: number | null
  tp_checked: string | null
  status: Status
  notes: string
}

const STATUSES: Status[] = ["watching", "scaling", "dead"]
// What we take from a brand; free text is allowed too
const INSPO = ["Creatives", "Offer", "Product page", "Branding", "Pricing", "Emails", "Packaging"]
const OUR_STORES = ["Lumé", "EB", "GF", "Any"]

const inputStyle = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const cleanDomain = (s: string) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean)
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

function fmt(n: number | null): string {
  if (n == null) return "—"
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toLocaleString()
}

// Meta Ad Library search for the domain (all countries, active ads)
const adLibrary = (domain: string) =>
  `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=ALL&q=${encodeURIComponent(domain)}&search_type=keyword_unordered&media_type=all`

const EMPTY_FORM = { domain: "", store_name: "", niche: "", markets: "", for_store: "", inspo: [] as string[], notes: "" }

export default function MetaBrandsPage() {
  const [brands, setBrands] = useState<Brand[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [nicheFilter, setNicheFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [storeFilter, setStoreFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [inspoFilter, setInspoFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [marketFilter, setMarketFilter] = useState<FilterValue>(EMPTY_FILTER)
  const [sort, setSort] = useState("active_ads:desc")
  // 100 rows at a time: all ~2,300 at once built ~80,000 page elements (dashboard check, 16 Dec 2026).
  // Filters, search and sorting still cover every brand.
  const [limit, setLimit] = useState(100)
  useEffect(() => { setLimit(100) }, [search, statusFilter, nicheFilter, storeFilter, inspoFilter, marketFilter, sort])
  const [editing, setEditing] = useState<number | null>(null)
  const [noteDraft, setNoteDraft] = useState("")

  async function load(silent = false) {
    if (!silent) setLoading(true)
    const { data, error } = await db.from("meta_brands").select("*").order("id", { ascending: true }).limit(5000)
    if (error) {
      if (!silent) setError(error.message || "Could not read the Meta Brands list")
    } else {
      setError(null)
      setBrands(((data as Brand[]) || []).map((b) => ({ ...b, markets: arr(b.markets), inspo: arr(b.inspo) })))
    }
    if (!silent) setLoading(false)
  }
  useEffect(() => { load() }, [])
  useLiveReload(() => load(true))

  async function add(e: React.FormEvent) {
    e.preventDefault()
    const domain = cleanDomain(form.domain)
    if (!domain) return
    if (brands.some((b) => b.domain === domain)) { setError(`${domain} is already on the list`); return }
    setSaving(true)
    const { error } = await db.from("meta_brands").insert({
      domain,
      store_name: form.store_name.trim() || domain,
      niche: form.niche.trim(),
      markets: list(form.markets).map((m) => m.toUpperCase()),
      for_store: form.for_store,
      inspo: form.inspo,
      notes: form.notes.trim(),
      status: "watching",
    })
    setSaving(false)
    if (error) { setError(error.message || "Could not add the brand"); return }
    setForm(EMPTY_FORM)
    setShowForm(false)
    load(true)
  }

  async function patch(id: number, values: Partial<Brand>) {
    const { error } = await db.from("meta_brands").update(values).eq("id", id)
    if (error) { setError(error.message || "Could not save"); return }
    setBrands((prev) => prev.map((b) => (b.id === id ? { ...b, ...values } : b)))
  }

  async function remove(b: Brand) {
    if (!b.id || !window.confirm(`Remove ${b.domain} from Meta Brands? This can't be undone.`)) return
    const { error } = await db.from("meta_brands").delete().eq("id", b.id)
    if (error) { setError(error.message || "Could not remove"); return }
    setBrands((prev) => prev.filter((x) => x.id !== b.id))
  }

  const niches = Array.from(new Set(brands.flatMap((b) => nicheTags(b.niche)))).sort((a, b) => a.localeCompare(b))
  const markets = Array.from(new Set(brands.flatMap((b) => b.markets))).sort()
  const inspoOptions = Array.from(new Set([...INSPO, ...brands.flatMap((b) => b.inspo)]))
  const storeOptions = Array.from(new Set([...OUR_STORES, ...brands.map((b) => b.for_store).filter(Boolean)]))

  const q = search.trim().toLowerCase()
  const filtered = brands.filter((b) =>
    (!q || `${b.domain} ${b.store_name} ${b.niche} ${b.notes}`.toLowerCase().includes(q)) &&
    passes(statusFilter, b.status) && passesAny(nicheFilter, nicheTags(b.niche)) && passes(storeFilter, b.for_store) &&
    passesAny(inspoFilter, b.inspo) && passesAny(marketFilter, b.markets))
  const [sortKey, sortDir] = sort.split(":") as [keyof Brand, "asc" | "desc"]
  const sorted = [...filtered].sort((a, b) => {
    const av = a[sortKey], bv = b[sortKey]
    if (av == null && bv == null) return 0
    if (av == null) return 1 // missing numbers always last
    if (bv == null) return -1
    const r = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv))
    return sortDir === "desc" ? -r : r
  })
  const anyFilter = q || [statusFilter, nicheFilter, storeFilter, inspoFilter, marketFilter].some((f) => f.values.length > 0)
  const count = (s: Status) => brands.filter((b) => b.status === s).length
  const statusOn = (s: Status) => statusFilter.mode === "include" && statusFilter.values.length === 1 && statusFilter.values[0] === s
  const tile = (s: Status) => ({
    active: statusOn(s),
    sub: statusOn(s) ? "Showing only these · click again for all" : "Click to see only these",
    onClick: () => setStatusFilter(statusOn(s) ? EMPTY_FILTER : { mode: "include", values: [s] }),
  })

  return (
    <PageShell
      title="Meta Brands"
      breadcrumb="Front End"
      description="Branded dropship stores running Meta ads that we take ideas from for our own stores: creatives, offers, product pages and branding. The Google Shopping stores are on the Competitors page."
      stats={[
        { label: "Brands", value: String(brands.length), sub: "On this list" },
        { label: "Scaling", value: String(count("scaling")), color: "var(--green)", ...tile("scaling") },
        { label: "Watching", value: String(count("watching")), ...tile("watching") },
        { label: "Dead", value: String(count("dead")), ...tile("dead") },
      ]}
      actions={<Button variant="primary" onClick={() => setShowForm((v) => !v)}>{showForm ? "Close" : "Add brand"}</Button>}
    >
      {error && <div className="mb-3"><Notice tone="error">{error}</Notice></div>}

      {showForm && (
        <Panel title="Add brand" className="mb-4">
          <form onSubmit={add} className="grid grid-cols-1 sm:grid-cols-3 gap-std">
            <input type="text" required placeholder="brand.com" value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })}
              className="px-3 py-1.5 rounded-lg text-[12.5px] outline-none" style={inputStyle} />
            <input type="text" placeholder="Brand name (optional)" value={form.store_name} onChange={(e) => setForm({ ...form, store_name: e.target.value })}
              className="px-3 py-1.5 rounded-lg text-[12.5px] outline-none" style={inputStyle} />
            <input type="text" placeholder="Niche (e.g. eyewear)" value={form.niche} onChange={(e) => setForm({ ...form, niche: e.target.value })}
              className="px-3 py-1.5 rounded-lg text-[12.5px] outline-none" style={inputStyle} />
            <input type="text" placeholder="Markets (e.g. US, UK)" value={form.markets} onChange={(e) => setForm({ ...form, markets: e.target.value })}
              className="px-3 py-1.5 rounded-lg text-[12.5px] outline-none" style={inputStyle} />
            <PillSelect label="For" value={form.for_store} onChange={(v) => setForm({ ...form, for_store: v })} options={OUR_STORES} placeholder="which store" />
            <input type="text" placeholder="Notes: what stands out" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className="px-3 py-1.5 rounded-lg text-[12.5px] outline-none" style={inputStyle} />
            <div className="sm:col-span-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[11.5px] mr-1" style={{ color: "var(--text-dim)" }}>Take from it:</span>
              {INSPO.map((t) => {
                const on = form.inspo.includes(t)
                return (
                  <button key={t} type="button" onClick={() => setForm({ ...form, inspo: on ? form.inspo.filter((x) => x !== t) : [...form.inspo, t] })}
                    className="text-[11.5px] px-2 py-0.5 rounded-full"
                    style={{ border: "1px solid rgba(255,255,255,0.12)", background: on ? "rgba(96,165,250,0.18)" : "transparent", color: on ? "var(--text)" : "var(--text-dim)" }}>
                    {t}
                  </button>
                )
              })}
            </div>
            <Button type="submit" variant="primary" disabled={saving}>{saving ? "Saving…" : "Add"}</Button>
          </form>
        </Panel>
      )}

      <FilterBar right={<span className="text-[11.5px] tabular-nums" style={{ color: "var(--text-dim)" }}>{filtered.length} of {brands.length}</span>}>
        <input type="text" placeholder="Search domain, name, notes…" value={search} onChange={(e) => setSearch(e.target.value)}
          className="px-2.5 py-1 rounded-lg text-[11.5px] w-48 outline-none" style={inputStyle} />
        <FilterSelect label="Status" options={STATUSES} value={statusFilter} onChange={setStatusFilter} />
        <FilterSelect label="For" options={storeOptions} value={storeFilter} onChange={setStoreFilter} />
        <FilterSelect label="Take from it" options={inspoOptions} value={inspoFilter} onChange={setInspoFilter} />
        <FilterSelect label="Niche" options={niches} value={nicheFilter} onChange={setNicheFilter} />
        <FilterSelect label="Market" options={markets} value={marketFilter} onChange={setMarketFilter} />
        <PillSelect label="Sort" value={sort} onChange={setSort} options={[
          { value: "active_ads:desc", label: "Active ads: most → least" },
          { value: "active_ads:asc", label: "Active ads: least → most" },
          { value: "monthly_visits:desc", label: "Visits: high → low" },
          { value: "tp_reviews:desc", label: "TP reviews: most → least" },
          { value: "created_at:desc", label: "Newest first" },
          { value: "domain:asc", label: "Domain A → Z" },
        ]} />
        {anyFilter && (
          <Button variant="ghost" size="sm" onClick={() => { setSearch(""); [setStatusFilter, setNicheFilter, setStoreFilter, setInspoFilter, setMarketFilter].forEach((f) => f(EMPTY_FILTER)) }}>
            Clear filters
          </Button>
        )}
      </FilterBar>

      {loading ? (
        <Loading>Loading Meta brands…</Loading>
      ) : sorted.length === 0 ? (
        <EmptyState title={brands.length === 0 ? "No Meta brands yet" : "No brands match these filters"}>
          {brands.length === 0 ? "Click Add brand, or send Claude a list of brand stores to add." : "Change or clear the filters to see more."}
        </EmptyState>
      ) : (
        <Panel pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr style={{ color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left`}>Brand</th>
                  <th className={`${TH} text-left`}>For</th>
                  <th className={`${TH} text-left`}>Take from it</th>
                  <th className={`${TH} text-right`} title="Active ads in the Meta Ad Library, on the date checked. Click the number to open the Ad Library.">Active ads</th>
                  <th className={`${TH} text-right`}>Visits / mo</th>
                  <th className={`${TH} text-right`}>TP</th>
                  <th className={`${TH} text-center`}>Markets</th>
                  <th className={`${TH} text-left`}>Notes</th>
                  <th className={`${TH} text-center`}>Status</th>
                </tr>
              </thead>
              <tbody>
                {sorted.slice(0, limit).map((b) => (
                  <tr key={b.id} className="group" style={ROW_BORDER}>
                    <td className={TD}>
                      <a href={safeHref(`https://${b.domain}`)} target="_blank" rel="noreferrer" className="font-medium hover:underline">{b.store_name || b.domain}</a>
                      <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{b.domain}{b.niche ? ` · ${b.niche}` : ""}</div>
                    </td>
                    <td className={TD}>
                      <PillSelect value={b.for_store} onChange={(v) => b.id && patch(b.id, { for_store: v })} options={storeOptions} placeholder="—" />
                    </td>
                    <td className={TD}>
                      <div className="flex flex-wrap gap-1 max-w-[220px]">
                        {b.inspo.length ? b.inspo.map((t) => <Badge key={t} tone="blue">{t}</Badge>) : <span style={{ color: "var(--text-dim)" }}>—</span>}
                      </div>
                    </td>
                    <td className={`${TD} text-right`}>
                      <a href={adLibrary(b.domain)} target="_blank" rel="noreferrer" className="hover:underline"
                        title={b.ads_checked ? `Counted ${b.ads_checked} · open the Meta Ad Library` : "Open the Meta Ad Library"}>
                        {b.active_ads != null ? b.active_ads.toLocaleString() : "Ad Library ↗"}
                      </a>
                    </td>
                    <td className={`${TD} text-right`}>{fmt(b.monthly_visits)}</td>
                    <td className={`${TD} text-right whitespace-nowrap`}>
                      <a href={`https://www.trustpilot.com/review/${b.domain}`} target="_blank" rel="noreferrer" className="hover:underline"
                        title={b.tp_checked ? `Trustpilot checked ${b.tp_checked}` : "Trustpilot"}>
                        {b.tp_reviews != null ? `${fmt(b.tp_reviews)}${b.tp_rating != null ? ` (${b.tp_rating})` : ""}` : "—"}
                      </a>
                    </td>
                    <td className={`${TD} text-center text-[11.5px]`}>{b.markets.length ? b.markets.join(", ") : "—"}</td>
                    <td className={`${TD} text-[12px]`} style={{ maxWidth: 280 }}>
                      {editing === b.id ? (
                        <form onSubmit={(e) => { e.preventDefault(); if (b.id) patch(b.id, { notes: noteDraft.trim() }); setEditing(null) }}>
                          <input autoFocus value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} onBlur={() => setEditing(null)}
                            onKeyDown={(e) => { if (e.key === "Escape") setEditing(null) }}
                            className="w-full px-2 py-1 rounded text-[12px] outline-none" style={inputStyle} />
                        </form>
                      ) : (
                        <button type="button" className="text-left w-full hover:underline" title="Click to edit"
                          style={{ color: b.notes ? "var(--text)" : "var(--text-dim)" }}
                          onClick={() => { setEditing(b.id ?? null); setNoteDraft(b.notes) }}>
                          {b.notes || "Add a note"}
                        </button>
                      )}
                    </td>
                    <td className={`${TD} text-center`}>
                      <div className="inline-flex items-center gap-1.5">
                        <PillSelect value={b.status} onChange={(v) => b.id && patch(b.id, { status: v as Status })} options={STATUSES} />
                        <button type="button" title={`Remove ${b.domain}`} aria-label={`Remove ${b.domain}`}
                          className="opacity-0 group-hover:opacity-60 hover:!opacity-100 p-1 rounded transition-opacity"
                          style={{ color: "var(--red)" }} onClick={() => remove(b)}>
                          <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                          </svg>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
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
    </PageShell>
  )
}
