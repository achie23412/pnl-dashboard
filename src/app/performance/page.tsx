"use client"
// Product Performance: our own version of Adgain's Dashboard page (owner, 22 Dec 2026: "make our own adgain page same exact
// functions and all per store and add our ber in"). One Google store at a time. The counting is in lib/performance.ts.
// Draft and Take offline go through Product Actions' own step (/api/product-actions/apply): feed limit, then read back
// from Shopify. Excluding in Google Ads is on Google Ads Scaling (25 Dec 2026).
import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { FloatingMenu } from "@/components/FloatingMenu"
import { DatePicker } from "@/components/DatePicker"
import { SelectionBar } from "@/components/Section"
import { ConfirmLine } from "@/components/ConfirmLine"
import { Chevron, PickBox, PickLine, SlidingTabs } from "@/components/motion"
import { ProductLink } from "@/components/ProductLink"
import { ZoomThumb } from "@/components/PhotoZoom"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { breakEvenRoas, storeLabel } from "@/lib/constants"
import { STORE_CURRENCY } from "@/lib/currency"
import { getDateRange } from "@/lib/date-range"
import { LIFE_FROM } from "@/lib/product-alerts"
import { useLiveReload } from "@/lib/live"
import {
  COLS, COL, FILTER_COLS, NO_FILTERS, passes, readyPresets, roas, roasTone, shift, sorted, toCsv, totals,
  type CogsShare, type Col, type Filters, type PerfRow, type PerfVariant, type Preset, type Rule, type Tone,
} from "@/lib/performance"

const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
const COUNTRY: Record<string, string> = { GB: "UK" }
const country = (c: string) => COUNTRY[c] || c
const PAGE = 25
const MAX_DRAFTS = 50 // Drafting SOP: at most 50 drafts per store per day
const COLS_KEY = "performance:columns"
const TINT: Record<Tone, { background: string; color: string }> = {
  green: { background: "rgba(48,209,88,0.14)", color: "var(--green)" }, amber: { background: "rgba(255,159,10,0.14)", color: "var(--orange)" },
  red: { background: "rgba(255,69,58,0.14)", color: "var(--red)" }, grey: { background: "rgba(118,118,128,0.16)", color: "var(--text-muted)" },
}
const STATUS: Record<string, { label: string; tone: "green" | "amber" | "grey" }> = {
  active: { label: "Active", tone: "green" }, draft: { label: "Draft", tone: "grey" }, archived: { label: "Archived", tone: "grey" },
  unlisted: { label: "Unlisted", tone: "grey" }, deleted: { label: "Not in Shopify", tone: "grey" },
}
const statusOf = (s: string) => STATUS[s] || { label: s, tone: "grey" as const }

type Data = { store: string; currency: string; rows: PerfRow[]; cogs: CogsShare | null; fees: { txn: number; mb: number } | null; threshold: number; errors: string[]; read_at: string }
type Outcome = { id: string; ok: boolean; status: "applied" | "queued" | "failed"; msg: string }
type Sizes = PerfVariant[] | "loading" | { error: string }

const yesterday = () => shift(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()), -1)
const dash = <span style={{ color: "var(--text-dim)" }}>–</span>

async function answer<T>(res: Response): Promise<T> {
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`)
  return j as T
}

export default function PerformancePage() {
  const [store, setStore] = useState(STORES[0])
  // Adgain's own start: 30 whole days up to yesterday
  const [range, setRange] = useState(() => ({ preset: "custom", from: shift(yesterday(), -29), to: yesterday() }))
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState("")
  const [f, setF] = useState<Filters>(NO_FILTERS)
  const [saved, setSaved] = useState<Preset[] | null>(null) // null = not read: saving stays off, so no list is ever overwritten blind
  const [sort, setSort] = useState<{ col: string; desc: boolean }>({ col: "cost", desc: true })
  const [hidden, setHidden] = useState<string[]>(() => COLS.filter((c) => c.off).map((c) => c.key))
  const [page, setPage] = useState(0)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<string | null>(null)
  const [sizes, setSizes] = useState<Record<string, Sizes>>({})
  const [ask, setAsk] = useState<{ at: string; text: string; yes: string; go: () => Promise<void> } | null>(null) // at = "bar" or the open product
  const [working, setWorking] = useState<string | null>(null)
  const [done, setDone] = useState<{ tone: "success" | "warning" | "error"; text: string } | null>(null)

  const asked = useRef("") // the store and period on screen: an answer for another one is dropped
  const url = (extra = "") => `/api/performance?store=${encodeURIComponent(store)}&from=${range.from}&to=${range.to}${extra}`
  const load = async (how: "open" | "silent" | "fresh") => {
    const mine = `${store}|${range.from}|${range.to}`
    asked.current = mine
    if (how === "open") { setData(null); setError(null); setOpen(null); setSizes({}); setPicked(new Set()); setAsk(null); setDone(null) }
    if (how === "fresh") setBusy(true)
    try {
      const j = await answer<Data>(await fetch(url(how === "fresh" ? "&fresh=1" : "")))
      if (asked.current !== mine) return
      // A half read that comes in by itself doesn't replace complete numbers on screen
      setData((old) => (how === "silent" && old && !old.errors.length && j.errors.length ? old : j))
      setError(null)
      if (how === "fresh") setSizes({})
    } catch (e) {
      if (how !== "silent" && asked.current === mine) setError(e instanceof Error ? e.message : String(e))
    } finally { if (how === "fresh") setBusy(false) }
  }
  useEffect(() => { load("open") }, [store, range.from, range.to]) // eslint-disable-line react-hooks/exhaustive-deps
  useLiveReload((reason) => (reason === "tick" ? undefined : load("silent")))
  useEffect(() => {
    fetch("/api/performance?view=presets").then((r) => answer<{ presets: Preset[] }>(r)).then((j) => setSaved(j.presets)).catch(() => setSaved(null))
    try { const c = JSON.parse(localStorage.getItem(COLS_KEY) || "null"); if (Array.isArray(c)) setHidden(c.filter((k) => COL[k])) } catch { /* the usual columns */ }
  }, [])
  const hide = (list: string[]) => { setHidden(list); try { localStorage.setItem(COLS_KEY, JSON.stringify(list)) } catch { /* not remembered */ } }

  const sign = SIGN[data?.currency || STORE_CURRENCY[store] || "EUR"] || ""
  const money = (n: number, d = 2) => `${sign}${n.toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d })}`
  const be = (ratio: number) => { if (!data?.fees) return null; const b = breakEvenRoas(ratio, data.fees.txn, data.fees.mb); return Number.isFinite(b) ? b : null }
  const rows = useMemo(() => data?.rows || [], [data])
  const shown = useMemo(() => sorted(rows.filter((r) => passes(r, f, q)), sort.col, sort.desc), [rows, f, q, sort])
  useEffect(() => { setPage(0) }, [f, q, sort, store])
  const pages = Math.max(1, Math.ceil(shown.length / PAGE)), at = Math.min(page, pages - 1)
  const onPage = shown.slice(at * PAGE, at * PAGE + PAGE)
  const cols = COLS.filter((c) => c.key !== "title" && !hidden.includes(c.key))
  const t = totals(shown, be)
  const ticked = shown.filter((r) => picked.has(r.key)), toDraft = ticked.filter((r) => r.status === "active" && r.id)
  const statuses = Array.from(new Set(rows.map((r) => r.status))), countries = Array.from(new Set(rows.flatMap((r) => r.countries))).sort()
  const presets = readyPresets(data?.threshold ?? 30)
  const same = (a: Filters, b: Filters) => JSON.stringify(a) === JSON.stringify(b)
  const preset = [...presets, ...(saved || [])].find((p) => same(p.filters, f))
  const pick = (keys: string[], on: boolean) => { setAsk(null); setPicked((old) => { const n = new Set(old); keys.forEach((k) => (on ? n.add(k) : n.delete(k))); return n }) }

  const openSizes = async (r: PerfRow) => {
    if (open === r.key) return setOpen(null)
    setOpen(r.key); setAsk(null)
    if (Array.isArray(sizes[r.key]) || !r.id) return
    const mine = asked.current
    setSizes((s) => ({ ...s, [r.key]: "loading" }))
    const got: Sizes = await fetch(url(`&view=variants&product=${r.id}`)).then((x) => answer<{ variants: PerfVariant[] }>(x)).then((j) => j.variants).catch((e: Error) => ({ error: e.message }))
    if (asked.current === mine) setSizes((s) => ({ ...s, [r.key]: got }))
  }
  // Five at a time through Product Actions, so the page can say how far it is; every change is read back from Shopify there
  const apply = async (items: { id: string; [k: string]: unknown }[], what: string) => {
    setAsk(null); setDone(null)
    const out: Outcome[] = []
    for (let i = 0; i < items.length; i += 5) {
      setWorking(items.length > 1 ? `${what} ${Math.min(i + 5, items.length)} of ${items.length}…` : `${what}…`)
      const part = items.slice(i, i + 5)
      try { out.push(...(await answer<{ results: Outcome[] }>(await fetch("/api/product-actions/apply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: part }) }))).results) }
      catch (e) { out.push(...part.map((x) => ({ id: x.id, ok: false, status: "failed" as const, msg: e instanceof Error ? e.message : String(e) }))) }
    }
    setWorking(null)
    return out
  }
  const draft = async () => {
    const list = toDraft.slice(0, MAX_DRAFTS)
    const out = await apply(list.map((r) => ({ id: r.key, kind: "draft", store, product: r.title, product_ids: [r.id], rule: "drafted by hand on Product Performance" })), "Drafting")
    const ok = out.filter((x) => x.status === "applied"), wait = out.filter((x) => x.status === "queued"), bad = out.filter((x) => x.status === "failed")
    setData((d) => d && { ...d, rows: d.rows.map((r) => (ok.some((x) => x.id === r.key) ? { ...r, status: "draft" } : r)) })
    pick([...ok, ...wait].map((x) => x.id), false)
    setDone({ tone: bad.length ? (ok.length ? "warning" : "error") : "success", text: [ok.length && `${ok.length} drafted in Shopify.`, wait.length && `${wait.length} waiting: today's feed changes are used up, they go when there is room.`, bad.length && `${bad.length} not drafted: ${bad[0].msg}`].filter(Boolean).join(" ") })
  }
  const offline = async (r: PerfRow, v: PerfVariant) => {
    const [x] = await apply([{ id: v.id, kind: "stock_offline", store, product: r.title, product_ids: [r.id], stock: { scope: "variant", option: null, value: v.title, all: false, variant_ids: [v.id], reason: `Taken offline by hand on Product Performance: ${v.title}` } }], "Taking offline")
    setDone({ tone: x.ok ? "success" : "error", text: x.msg })
    if (x.ok) setSizes((s) => ({ ...s, [r.key]: Array.isArray(s[r.key]) ? (s[r.key] as PerfVariant[]).map((y) => (y.id === v.id ? { ...y, available: false } : y)) : s[r.key] }))
  }
  const savePreset = async (body: object) => {
    try { setSaved((await answer<{ presets: Preset[] }>(await fetch("/api/performance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }))).presets) }
    catch (e) { setDone({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
  }
  const csv = () => {
    const list = ticked.length ? ticked : shown
    const a = document.createElement("a")
    a.href = URL.createObjectURL(new Blob([toCsv(list, [COL.title, ...cols], data?.currency || "")], { type: "text/csv;charset=utf-8" }))
    a.download = `${store.toLowerCase().replace(/[^a-z]+/g, "-")}-${range.from}-to-${range.to}.csv`
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  }

  // Header: the columns of one window sit together under "7 days", "14 days" and "30 days"
  const groupOf = (c: Col) => ({ d7: "Last 7 days", d14: "Last 14 days", d30: "Last 30 days" })[c.key.split("_")[1] as "d7"] || ""
  const groups = cols.reduce<{ name: string; n: number }[]>((g, c) => { const name = groupOf(c), last = g[g.length - 1]; if (last && last.name === name) last.n++; else g.push({ name, n: 1 }); return g }, [])
  const first = (i: number) => i > 0 && groupOf(cols[i]) !== groupOf(cols[i - 1]) ? { borderLeft: "1px solid rgba(255,255,255,0.08)" } : undefined
  const sortBy = (col: string) => setSort((s) => (s.col === col ? { col, desc: !s.desc } : { col, desc: col !== "title" && col !== "status" }))
  const head = (c: Col, cls: string, style?: React.CSSProperties) => (
    <th key={c.key} className={`${TH} ${cls}`} style={style} aria-sort={sort.col === c.key ? (sort.desc ? "descending" : "ascending") : undefined}>
      <button type="button" onClick={() => sortBy(c.key)} title={c.title} className="inline-flex items-center gap-1 hover:underline" style={{ color: sort.col === c.key ? "var(--text)" : undefined }}>
        {groupOf(c) ? c.label.replace(/ \d+D$/, "") : c.label}<span aria-hidden className="text-[9px]" style={{ opacity: sort.col === c.key ? 1 : 0.35 }}>{sort.col === c.key ? (sort.desc ? "▼" : "▲") : "▼"}</span>
      </button>
    </th>
  )
  const cell = (c: Col, r: PerfRow) => {
    const v = c.get(r)
    if (c.key === "status") return <Badge tone={statusOf(r.status).tone}>{statusOf(r.status).label}</Badge>
    if (c.key === "trend") return <Trend r={r} />
    if (c.key === "tags") return <span className="block max-w-[180px] truncate" title={String(v)}>{v || dash}</span>
    if (c.key === "variants") return r.id && (r.variants || r.p.cost || r.p.units) ? (
      <button type="button" onClick={() => openSizes(r)} aria-expanded={open === r.key} title="See every size and colour" className="inline-flex items-center gap-1 hover:underline" style={{ color: "#64b5ff" }}>{r.variants || "See"}<Chevron open={open === r.key} size={12} /></button>
    ) : dash
    if (c.key === "ber") return v == null
      ? <span style={{ color: "var(--text-dim)" }} title={r.cogs == null ? "USAdrop has no price for this product yet, so there is no BER" : "No price or sales to count the BER from"}>{r.cogs == null ? "No quote" : "–"}</span>
      : <span className="font-medium" title={`USAdrop ${money(r.cogs!)} per item on ${r.ber_from === "sales" ? `${money(r.p.sales / r.p.units)}, what customers paid per item in this period` : `its price now, ${money(r.price || 0)} (no sale in this period)`}`}>{(v as number).toFixed(2)}</span>
    if (v == null || v === "") return dash
    if (typeof v === "string") return v
    if (c.kind === "roas") return <Roas v={v} ber={r.ber} />
    if (!v && c.kind !== "int") return dash
    if (c.key === "refunds") return <span style={{ color: "var(--red)" }}>{money(v)}</span>
    return c.kind === "money" ? money(v) : c.kind === "pct" ? `${v.toFixed(2)}%` : c.kind === "int" ? v.toLocaleString("en-GB") : v.toFixed(2)
  }
  const stick = { position: "sticky" as const, left: 0, zIndex: 2, background: "#131315" /* the card's own colour, solid: rows slide under it */ }

  const stickHead = { ...stick, background: "#1a1a1c" }

  return (
    <PageShell
      title="Product Performance"
      breadcrumb="Front End → Product Performance"
      stats={[
        { label: "Products", value: data ? String(t.products) : "—", sub: data && t.products !== rows.length ? `of ${rows.length}` : undefined },
        { label: "Total cost", value: data ? money(t.cost) : "—", sub: "Google Ads" },
        { label: "Items sold", value: data ? t.units.toLocaleString("en-GB") : "—", sub: "Shopify" },
        { label: "Conversion value", value: data ? money(t.sales) : "—", sub: "Sales before refunds" },
        { label: "Refunds", value: data ? money(t.refunds) : "—", color: t.refunds ? "var(--red)" : undefined, sub: "By order day, not taken off ROAS" },
        { label: "Average CPA", value: data && t.cpa != null ? money(t.cpa) : "—", sub: "Cost per item sold" },
        { label: "ROAS", value: data && t.roas != null ? t.roas.toFixed(2) : "—", sub: "Sales ÷ cost", color: data && t.roas != null ? TINT[roasTone(t.roas, t.ber)].color : undefined },
        { label: "BER", value: data && t.ber != null ? t.ber.toFixed(2) : "—", sub: t.ber_missing ? `${t.ber_missing} sold without a USAdrop price` : "Break-even ROAS" },
        // Always the whole store: a filter on ROAS or status would make it a number about that filter
        { label: "COGS on paid", value: !data ? "—" : data.cogs ? `${data.cogs.paid.toFixed(1)}%` : "not known", sub: data?.cogs ? `${data.cogs.shop.toFixed(1)}% of shop price · ${data.cogs.orders} order${data.cogs.orders === 1 ? "" : "s"}` : "Whole store",
          hint: data && !data.cogs ? "No sale in these dates with a USAdrop price and the amount paid both known" : `USAdrop's price of the items sold in these dates, as a % of what customers paid for them after discounts. Under it: the same as a % of the shop price at that moment, which the 28-32% rule looks at.${data?.cogs ? ` From the ${data.cogs.orders} of ${data.cogs.of} orders with a USAdrop price.` : ""} Whole store, whatever you filter` },
      ]}
    >
      <div className="mb-4"><SlidingTabs label="Store" value={store} onChange={(s) => { setF((x) => ({ ...x, country: "all" })); setStore(s) }} tabs={STORES.map((s) => ({ value: s, label: storeLabel(s) }))} /></div>
      <FilterBar right={<>
        <Button size="sm" onClick={() => load("fresh")} disabled={busy || (!data && !error)}>{busy ? "Reading…" : "Refresh"}</Button>
        <Button size="sm" onClick={csv} disabled={!shown.length} title={ticked.length ? "The ticked products" : "Every product in the list, also on the other pages"}>Export CSV</Button>
      </>}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, product ID or tag…" aria-label="Search products" className="h-8 px-3 rounded-lg text-[12.5px] bg-transparent w-full sm:w-[180px]" style={{ border: "1px solid rgba(255,255,255,0.12)", color: "var(--text)" }} />
        <DatePicker preset={range.preset} customFrom={range.from} customTo={range.to} onChange={(p, from, to) => {
          const [a, b] = getDateRange(p, from, to)
          setRange({ preset: "custom", from: a < LIFE_FROM ? LIFE_FROM : a, to: b < LIFE_FROM ? LIFE_FROM : b })
        }} />
        <PillSelect label="Status" value={f.status} onChange={(v) => setF({ ...f, status: v })} options={[{ value: "all", label: "All" }, ...statuses.map((s) => ({ value: s, label: statusOf(s).label, count: rows.filter((r) => r.status === s).length }))]} />
        <PillSelect label="Country" value={f.country} onChange={(v) => setF({ ...f, country: v })} options={[{ value: "all", label: "All" }, ...countries.map((c) => ({ value: c, label: country(c) }))]} />
        <PillSelect label="BER" value={f.ber} onChange={(v) => setF({ ...f, ber: v as Filters["ber"] })} options={[{ value: "all", label: "All" }, { value: "above", label: "ROAS above BER" }, { value: "under", label: "ROAS under BER" }, { value: "none", label: "No BER yet" }]} />
        <Menu label={`Filters${f.rules.length ? ` (${f.rules.length})` : ""}`}>{() => <RuleList rules={f.rules} sign={sign} onChange={(rules) => setF({ ...f, rules })} />}</Menu>
        <Menu label={preset ? `Preset: ${preset.name}` : "Presets"}>{(close) => <PresetList ready={presets} saved={saved} now={f} on={preset?.name} pick={(p) => { setF(p.filters); close() }} save={(name) => savePreset({ action: "save_preset", preset: { name, filters: f } })} remove={(name) => savePreset({ action: "delete_preset", name })} />}</Menu>
        <Menu label="Columns">{() => (
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12.5px]">
            {COLS.filter((c) => c.key !== "title").map((c) => <PickLine key={c.key} on={!hidden.includes(c.key)} title={c.title} onChange={(on) => hide(on ? hidden.filter((k) => k !== c.key) : [...hidden, c.key])}>{c.label}</PickLine>)}
            <div className="col-span-2 pt-1"><Button size="sm" onClick={() => hide(COLS.filter((c) => c.off).map((c) => c.key))}>Usual columns</Button></div>
          </div>
        )}</Menu>
        {(!same(f, NO_FILTERS) || q) && <Button size="sm" variant="ghost" onClick={() => { setF(NO_FILTERS); setQ("") }}>Clear filters</Button>}
      </FilterBar>

      {error && <Notice tone="error">{data ? `Not refreshed, so these are the numbers of ${new Date(data.read_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}. ` : "The numbers couldn't be read just now. Click Refresh in a minute. "}<span style={{ color: "var(--text-dim)" }}>{error}</span></Notice>}
      {data?.errors.map((e) => <Notice key={e} tone="warning">{e}</Notice>)}
      {done && <Notice tone={done.tone}>{done.text}</Notice>}
      {!data && !error && <Loading>Reading {storeLabel(store)} from Google and Shopify…</Loading>}
      {data && !shown.length && <EmptyState title="No products" action={rows.length ? <Button onClick={() => { setF(NO_FILTERS); setQ("") }}>Clear filters</Button> : undefined}>{rows.length ? "No product fits these filters." : "This store has no products yet."}</EmptyState>}
      {data && shown.length > 0 && (
        <Panel title="Products" sub={`${at * PAGE + 1}–${at * PAGE + onPage.length} of ${shown.length} · read ${new Date(data.read_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} · green = above BER, orange = 1 to BER, red = under 1`} pad={false} icon={false}
          right={pages > 1 ? <Pager at={at} pages={pages} go={setPage} /> : undefined}>
          <div style={{ padding: "0 var(--space-card)" }}>
            <SelectionBar count={ticked.length} left={<>
              <Button size="sm" onClick={() => pick(shown.map((r) => r.key), true)}>Select all {shown.length}</Button>
              {ticked.length > 0 && <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>}
            </>}>
              {working ? <span style={{ color: "#cfe6ff" }}>{working}</span> : (
                <Button size="sm" variant="danger" disabled={!toDraft.length || toDraft.length > MAX_DRAFTS}
                  title={toDraft.length > MAX_DRAFTS ? `At most ${MAX_DRAFTS} drafts per store per day (Drafting SOP)` : "Only products that are live"}
                  onClick={() => setAsk({ at: "bar", text: `Set ${toDraft.length} product${toDraft.length === 1 ? "" : "s"} of ${storeLabel(store)} to draft in Shopify? They go offline and stay a draft. Each one is a feed change.`, yes: `Yes, draft ${toDraft.length}`, go: draft })}>Draft {toDraft.length}</Button>
              )}
            </SelectionBar>
            {ask?.at === "bar" && <ConfirmLine {...ask} no={() => setAsk(null)} />}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] table-tight whitespace-nowrap">
              <thead>
                {groups.some((g) => g.name) && (
                  <tr>
                    <th className="th-soft" style={stickHead} />
                    {groups.map((g, i) => <th key={i} colSpan={g.n} className="th-soft pt-2 text-[11px] font-medium text-center" style={g.name && i ? { borderLeft: "1px solid rgba(255,255,255,0.08)" } : undefined}>{g.name}</th>)}
                  </tr>
                )}
                <tr>
                  <th className={`${TH} text-left`} style={stickHead} aria-sort={sort.col === "title" ? (sort.desc ? "descending" : "ascending") : undefined}>
                    <span className="inline-flex items-center gap-2.5">
                      <PickBox label="Tick every product on this page" on={onPage.every((r) => picked.has(r.key))} mixed={onPage.some((r) => picked.has(r.key))} onChange={(on) => pick(onPage.map((r) => r.key), on)} />
                      <button type="button" onClick={() => sortBy("title")} className="hover:underline">Product</button>
                    </span>
                  </th>
                  {cols.map((c, i) => head(c, c.key === "status" ? "text-left" : c.key === "trend" ? "text-center" : "text-right", first(i)))}
                </tr>
              </thead>
              <tbody>
                {onPage.map((r) => (
                  <Fragment key={r.key}>
                    <tr style={ROW_BORDER}>
                      <td className={TD} style={stick}>
                        <div className="flex items-center gap-2.5">
                          <PickBox label={`Tick ${r.title}`} on={picked.has(r.key)} onChange={(on) => pick([r.key], on)} />
                          <span className="hidden sm:block"><ZoomThumb images={r.image ? [r.image] : null} title={r.title} /></span>
                          <div className="w-[118px] sm:w-[210px] min-w-0">
                            <div className="flex min-w-0"><ProductLink store={store} name={r.title} productId={r.id} maxWidth={210} /></div>
                            <div className="text-[11px] truncate" style={{ color: "var(--text-dim)" }} title={r.tags.length ? `Tags: ${r.tags.join(", ")}` : undefined}>{[r.id, ...r.countries.map(country), r.tags.join(", ")].filter(Boolean).join(" · ")}</div>
                          </div>
                        </div>
                      </td>
                      {cols.map((c, i) => <td key={c.key} className={`${TD} ${c.key === "status" ? "" : c.key === "trend" ? "text-center" : "text-right"}`} style={first(i)}>{cell(c, r)}</td>)}
                    </tr>
                    {open === r.key && (
                      <tr style={ROW_BORDER}>
                        <td colSpan={cols.length + 1} style={{ background: "rgba(255,255,255,0.025)", padding: "10px 16px 14px" }}>
                          <SizeTable got={sizes[r.key]} row={r} money={money} off={!!working} ask={ask?.at === r.key && <ConfirmLine {...ask} no={() => setAsk(null)} />}
                            take={(v) => setAsk({ at: r.key, text: `Take ${v.title} of ${r.title} offline in Shopify? It shows as sold out. When nothing else is on sale, the whole product goes to draft. It is one feed change.`, yes: "Yes, take it offline", go: () => offline(r, v) })} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && <div className="flex justify-end" style={{ padding: "12px var(--space-card)" }}><Pager at={at} pages={pages} go={setPage} /></div>}
        </Panel>
      )}
    </PageShell>
  )
}

function Roas({ v, ber }: { v: number; ber: number | null }) {
  const tone = roasTone(v, ber)
  return <span className="inline-block min-w-[44px] px-1.5 py-[3px] rounded-md text-center font-medium" style={TINT[tone]} title={ber == null ? "No BER for this product" : `BER ${ber.toFixed(2)}`}>{v.toFixed(2)}</span>
}

// ROAS over 30, 14 and 7 days as a small line; the dashed line is our BER
function Trend({ r }: { r: PerfRow }) {
  const v = [roas(r.d30), roas(r.d14), roas(r.d7)]
  const pts = v.map((y, i) => (y == null ? null : ([4 + i * 24, y] as const))).filter((x): x is readonly [number, number] => !!x)
  if (pts.length < 2) return dash
  const top = Math.max(...pts.map((x) => x[1]), r.ber || 0) || 1
  const y = (n: number) => 19 - (n / top) * 16
  const first = pts[0][1], last = pts[pts.length - 1][1]
  const color = last > first ? "var(--green)" : last < first ? "var(--red)" : "var(--text-muted)"
  const say = ["30 days", "14 days", "7 days"].map((n, i) => `${n} ${v[i] == null ? "no spend" : v[i]!.toFixed(2)}`).join(", ")
  return (
    <svg width="56" height="22" viewBox="0 0 56 22" role="img" aria-label={`ROAS ${say}`} className="inline-block">
      <title>{`ROAS ${say}${r.ber != null ? `. Dashed line: BER ${r.ber.toFixed(2)}` : ""}`}</title>
      {r.ber != null && <line x1="2" x2="54" y1={y(r.ber)} y2={y(r.ber)} stroke="rgba(255,255,255,0.28)" strokeDasharray="2 3" />}
      <polyline points={pts.map(([x, n]) => `${x},${y(n)}`).join(" ")} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={pts[pts.length - 1][0]} cy={y(last)} r="2.4" fill={color} />
    </svg>
  )
}

function Pager({ at, pages, go }: { at: number; pages: number; go: (n: number) => void }) {
  return (
    <div className="flex items-center gap-2 text-[12px]" style={{ color: "var(--text-muted)" }}>
      <Button size="sm" onClick={() => go(at - 1)} disabled={!at}>Previous</Button>
      <span className="tabular-nums">{at + 1} / {pages}</span>
      <Button size="sm" onClick={() => go(at + 1)} disabled={at >= pages - 1}>Next</Button>
    </div>
  )
}

// A button that opens a small panel (Filters, Presets, Columns)
function Menu({ label, children }: { label: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null), menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !menuRef.current?.contains(e.target as Node) && !(e.target as Element).closest?.("[role=listbox]")) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false) }
    document.addEventListener("mousedown", out); document.addEventListener("keydown", esc)
    return () => { document.removeEventListener("mousedown", out); document.removeEventListener("keydown", esc) }
  }, [open])
  return (
    <div ref={ref}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] whitespace-nowrap max-w-[260px]" style={{ background: "rgba(255,255,255,0.04)", border: `1px solid rgba(255,255,255,${open ? 0.18 : 0.1})`, color: "var(--text)" }}>
        <span className="truncate">{label}</span><Chevron open={open} size={11} />
      </button>
      {open && <FloatingMenu anchor={ref} menuRef={menuRef} className="rounded-xl p-3 w-[320px] max-w-[calc(100vw-24px)] max-h-[420px] overflow-y-auto">{children(() => setOpen(false))}</FloatingMenu>}
    </div>
  )
}

const FIELD = { background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }

function RuleList({ rules, sign, onChange }: { rules: Rule[]; sign: string; onChange: (r: Rule[]) => void }) {
  const [col, setCol] = useState("cost"), [op, setOp] = useState<Rule["op"]>("min"), [value, setValue] = useState("")
  const n = Number(value.replace(",", ".")), ok = value.trim() !== "" && Number.isFinite(n)
  const unit = (k: string) => (COL[k].kind === "money" ? sign : "")
  const add = () => { if (!ok) return; onChange([...rules.filter((r) => !(r.col === col && r.op === op)), { col, op, value: n }]); setValue("") }
  return (
    <div className="space-y-2 text-[12.5px]" style={{ color: "var(--text)" }}>
      {!rules.length && <div style={{ color: "var(--text-dim)" }}>No number filters yet. All of them have to fit.</div>}
      {rules.map((r) => (
        <div key={r.col + r.op} className="flex items-center justify-between gap-2">
          <span>{COL[r.col].label} {r.op === "min" ? "at least" : "at most"} {unit(r.col)}{r.value}{COL[r.col].kind === "pct" ? "%" : ""}</span>
          <Button size="sm" variant="ghost" onClick={() => onChange(rules.filter((x) => x !== r))}>Remove</Button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <PillSelect value={col} onChange={setCol} options={FILTER_COLS.map((c) => ({ value: c.key, label: c.label }))} />
        <PillSelect value={op} onChange={(v) => setOp(v as Rule["op"])} options={[{ value: "min", label: "at least" }, { value: "max", label: "at most" }]} />
        <input value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} inputMode="decimal" aria-label="Number" placeholder={unit(col) || "0"} className="w-[70px] px-2 py-1 rounded-lg text-[12px] outline-none" style={FIELD} />
        <Button size="sm" variant="primary" disabled={!ok} onClick={add}>Add</Button>
      </div>
    </div>
  )
}

function PresetList({ ready, saved, now, on, pick, save, remove }: { ready: Preset[]; saved: Preset[] | null; now: Filters; on?: string; pick: (p: Preset) => void; save: (name: string) => void; remove: (name: string) => void }) {
  const [name, setName] = useState("")
  const empty = JSON.stringify(now) === JSON.stringify(NO_FILTERS)
  const line = (p: Preset, mine: boolean) => (
    <div key={p.name} className="flex items-center gap-1">
      <button type="button" onClick={() => pick(p)} className="flex-1 text-left px-2 py-1.5 rounded-md truncate row-hover" style={{ background: on === p.name ? "rgba(10,132,255,0.12)" : undefined, color: on === p.name ? "#cfe6ff" : "var(--text)" }}>{p.name}</button>
      {mine && <Button size="sm" variant="ghost" onClick={() => remove(p.name)}>Delete</Button>}
    </div>
  )
  const go = () => { if (name.trim()) { save(name.trim()); setName("") } }
  return (
    <div className="text-[12.5px]">
      {ready.map((p) => line(p, false))}
      {saved?.map((p) => line(p, true))}
      <div className="flex items-center gap-2 pt-2 mt-2" style={{ borderTop: "1px solid rgba(255,255,255,0.08)" }}>
        <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !empty && go()} aria-label="Name of the preset" placeholder="Name for these filters" className="flex-1 min-w-0 px-2 py-1 rounded-lg text-[12px] outline-none" style={FIELD} />
        <Button size="sm" variant="primary" disabled={!name.trim() || empty || !saved} onClick={go} title={!saved ? "Your saved presets couldn't be read just now" : empty ? "Set a filter first" : undefined}>Save</Button>
      </div>
    </div>
  )
}

function SizeTable({ got, row, money, off, ask, take }: { got: Sizes | undefined; row: PerfRow; money: (n: number) => string; off: boolean; ask: React.ReactNode; take: (v: PerfVariant) => void }) {
  if (!got || got === "loading") return <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>Reading the sizes and colours…</div>
  if (!Array.isArray(got)) return <div className="text-[12px]" style={{ color: "var(--orange)" }}>Sizes not read: {got.error}</div>
  const n = (x: number, f: (n: number) => string = (y) => y.toLocaleString("en-GB")) => (x ? f(x) : dash)
  const R = `${TD} text-right`, H = `${TH} text-right`
  return (
    <>
      {ask}
      <table className="text-[12px] table-tight">
        <thead><tr><th className={`${TH} text-left`}>Size / colour</th>{["Cost", "CV", "Qty.", "Clicks", "Views", "ROAS", "ROAS 7D", "ROAS 14D", "ROAS 30D"].map((h) => <th key={h} className={H}>{h}</th>)}<th className={TH} /></tr></thead>
        <tbody>
          {got.map((v) => (
            <tr key={v.id} style={ROW_BORDER}>
              <td className={TD}>{v.title}</td>
              <td className={R}>{n(v.p.cost, money)}</td><td className={R}>{n(v.p.sales, money)}</td><td className={R}>{n(v.p.units)}</td><td className={R}>{n(v.p.clicks)}</td><td className={R}>{n(v.p.views)}</td>
              {([v.p, v.d7, v.d14, v.d30] as const).map((w, i) => { const x = roas(w); return <td key={i} className={R}>{x == null ? dash : <Roas v={x} ber={row.ber} />}</td> })}
              <td className={TD}>{v.available == null ? <span style={{ color: "var(--text-dim)" }}>No longer sold</span> : !v.available ? <span style={{ color: "var(--text-dim)" }}>Sold out</span> : row.status === "active" ? <Button size="sm" disabled={off} onClick={() => take(v)}>Take offline</Button> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}
