"use client"
// ROAS trend (owner, 14 Dec 2026): every product's ROAS over 7, 14, 30 and 90 days and all-time side by side (like
// Adgain's product table), with Kevin's read of the trend on top of the drafting rules:
//   - "30 days 3+, 14 days 2+, 7 days 1.9": ROAS is dropping → do nothing yet, keep watching. 7 and 14 days both under 1 is
//     a draft (Kevin, 22 Dec 2026; To do has it, on whole days without today).
//   - "30 days 2.5 while 14 days is 0": the product stopped selling → raise the price or draft it (owner decides).
// Labels only: nothing here changes a product. Drafting stays with the Drafting SOP and Kevin's rules (To do tab).
import { storeLabel } from "@/lib/constants"
import { OPEN_HERE_EVENT } from "@/lib/command-search"
import { Fragment, useEffect, useMemo, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { FilterBar } from "@/components/PillSelect"
import { ProductLink } from "@/components/ProductLink"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { STORE_CURRENCY } from "@/lib/currency"
import { LIFE_FROM, type WindowProduct } from "@/lib/product-alerts"
import { catalogNotComplete, spendNotRead } from "@/lib/catalog-save"
import { useLiveReload } from "@/lib/live"

const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
const KEVIN_LINE = 1.9 // Kevin: ROAS under 1.9 on a product with sales = not good enough

const WINDOWS = [
  { key: "d7", label: "7d", from: () => day(6) },
  { key: "d14", label: "14d", from: () => day(13) },
  { key: "d30", label: "30d", from: () => day(29) },
  { key: "d90", label: "90d", from: () => day(89) },
  { key: "all", label: "All", from: () => LIFE_FROM },
] as const
type WKey = (typeof WINDOWS)[number]["key"]
type Cell = { roas: number | null; spend: number; units: number }
type Trend = "stopped" | "dropping" | "rising" | "steady" | "no-data"
type Row = { store: string; name: string; id?: string; w: Record<WKey, Cell | null>; trend: Trend }

const TREND: Record<Trend, { label: string; tone: "red" | "amber" | "green" | "grey"; advice: string }> = {
  stopped: { label: "Stopped", tone: "red", advice: "Sold well over 30 days, nothing in the last 14 with spend. Kevin: raise the price or draft it. Your call." },
  dropping: { label: "Dropping", tone: "amber", advice: "ROAS falls 30d → 14d → 7d but is still selling. Kevin: do nothing yet, keep watching. 7 and 14 days both under 1 = draft (Kevin, 22 Dec 2026), see To do." },
  rising: { label: "Rising", tone: "green", advice: "ROAS climbs 30d → 14d → 7d." },
  steady: { label: "Steady", tone: "grey", advice: "No clear trend." },
  "no-data": { label: "No spend", tone: "grey", advice: "No ad spend in the last 30 days." },
}

async function loadWindow(from: string, to: string) {
  const res = await fetch(`/api/product-catalog?store=all&from=${from}&to=${to}`)
  const json = await res.json()
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
  return { products: (json.products || []) as WindowProduct[], incomplete: (json.incomplete_sales || []) as string[], half: catalogNotComplete(json), noSpend: spendNotRead(json) }
}

const keyOf = (p: WindowProduct) => `${p.store}|${p.product_ids?.[0] || p.product_name}`

function trendOf(w: Record<WKey, Cell | null>): Trend {
  const d30 = w.d30, d14 = w.d14, d7 = w.d7
  if (!d30 || !d30.spend) return "no-data"
  if (d30.units > 0 && (d30.roas ?? 0) >= KEVIN_LINE && d14 && d14.spend > 0 && d14.units === 0) return "stopped"
  const r30 = d30.roas ?? 0, r14 = d14?.roas ?? 0, r7 = d7?.roas ?? 0
  if (d7 && d7.units > 0 && r30 > r14 && r14 > r7) return "dropping"
  if (d7 && d7.units > 0 && r7 > r14 && r14 > r30) return "rising"
  return "steady"
}

export function TrendTab() {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [waiting, setWaiting] = useState<string[]>([]) // stores Shopify didn't give all sales of: left out, their ROAS would be too low
  const [noSpend, setNoSpend] = useState<string | null>(null) // Google's ad spend not read: why the list is empty or not complete
  const [fStore, setFStore] = useState<FilterValue>(EMPTY_FILTER)
  const [fTrend, setFTrend] = useState<FilterValue>(EMPTY_FILTER)
  const [q, setQ] = useState("")
  // Opened from the Cmd+K search: ?q=<product name>&store=<store> fills the search box and picks the store (also when
  // this tab was already open). Both are then taken off the address, so the other tabs don't filter on them.
  useEffect(() => {
    const read = () => {
      const u = new URL(window.location.href)
      const v = u.searchParams.get("q")
      if (!v) return
      setQ(v)
      const st = u.searchParams.get("store")
      setFStore(st ? { mode: "include", values: [st] } : EMPTY_FILTER)
      u.searchParams.delete("q")
      u.searchParams.delete("store")
      window.history.replaceState(null, "", u.pathname + u.search + u.hash)
    }
    read()
    window.addEventListener(OPEN_HERE_EVENT, read)
    return () => window.removeEventListener(OPEN_HERE_EVENT, read)
  }, [])
  const [sort, setSort] = useState<{ k: WKey | "spend"; dir: 1 | -1 }>({ k: "spend", dir: -1 })

  // silent = reloads by itself: a failed or half read keeps the rows on screen (audit, 22 Dec 2026)
  const load = (silent = false) => {
    if (!silent) { setRows(null); setError(null) }
    return Promise.all(WINDOWS.map((w) => loadWindow(w.from(), day(0))))
      .then((lists) => {
        if (silent && rows && lists.some((l) => l.half)) return
        const m = new Map<string, Row>()
        const skip = new Set(lists.flatMap((l) => l.incomplete))
        setWaiting(Array.from(skip).map(storeLabel))
        setNoSpend(lists.find((l) => l.noSpend)?.noSpend || null)
        lists.forEach((list, i) => {
          for (const p of list.products) {
            if (skip.has(p.store)) continue
            const k = keyOf(p)
            if (!m.has(k)) m.set(k, { store: p.store, name: p.product_name, id: p.product_ids?.[0], w: { d7: null, d14: null, d30: null, d90: null, all: null }, trend: "no-data" })
            m.get(k)!.w[WINDOWS[i].key] = { roas: p.roas, spend: p.ad_spend || 0, units: p.units_sold || 0 }
          }
        })
        const out = Array.from(m.values()).filter((r) => Object.values(r.w).some((c) => c && c.spend > 0))
        out.forEach((r) => { r.trend = trendOf(r.w) })
        setRows(out); setError(null)
      })
      .catch((e) => { if (!silent) setError(e instanceof Error ? e.message : String(e)) })
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useLiveReload((reason) => (reason === "tick" ? undefined : load(true)))

  const stores = useMemo(() => Array.from(new Set((rows || []).map((r) => r.store))).sort(), [rows])
  const shown = useMemo(() => {
    const list = (rows || []).filter((r) => passes(fStore, r.store) && passes(fTrend, TREND[r.trend].label) && (!q || r.name.toLowerCase().includes(q.toLowerCase())))
    const val = (r: Row) => (sort.k === "spend" ? r.w.d30?.spend ?? -1 : r.w[sort.k]?.roas ?? -1)
    return list.sort((a, b) => (val(a) - val(b)) * sort.dir)
  }, [rows, fStore, fTrend, q, sort])
  const count = (t: Trend) => (rows || []).filter((r) => passes(fStore, r.store) && r.trend === t).length

  const roasCell = (c: Cell | null) => {
    if (!c || !c.spend) return <span style={{ color: "var(--text-dim)" }}>—</span>
    const r = c.roas ?? 0
    const color = c.units === 0 ? "var(--red)" : r >= KEVIN_LINE ? "var(--green)" : r >= 1 ? "var(--orange)" : "var(--red)"
    return <span style={{ color }} title={`${c.units} sold`}>{r.toFixed(2)}</span>
  }
  const head = (k: WKey | "spend", label: string) => (
    <th className={`${TH} text-right cursor-pointer select-none`} onClick={() => setSort((s) => ({ k, dir: s.k === k ? (s.dir === 1 ? -1 : 1) : -1 }))}>
      {label}{sort.k === k ? (sort.dir === -1 ? " ↓" : " ↑") : ""}
    </th>
  )

  return (
    <PageShell
      title="ROAS trend"
      breadcrumb="Front End → Product Actions → ROAS trend"
      description="Every product with ad spend: ROAS over 7, 14, 30 and 90 days and since the store started, side by side, so you see whether a product is rising, dropping or has stopped. Labels follow Kevin's advice; nothing here changes a product."
      stats={[
        { label: "Stopped", value: rows ? String(count("stopped")) : "—", color: "var(--red)", sub: "Raise the price or draft" },
        { label: "Dropping", value: rows ? String(count("dropping")) : "—", color: "var(--orange)", sub: "Do nothing yet" },
        { label: "Rising", value: rows ? String(count("rising")) : "—", color: "var(--green)", sub: "ROAS going up" },
        { label: "Products", value: rows ? String(shown.length) : "—", sub: "With ad spend" },
      ]}
    >
      {/* Refresh for the whole list on the right of the filter row (owner, 17 Dec 2026: every button in one place) */}
      <FilterBar right={<Button size="sm" onClick={() => load()}>Refresh</Button>}>
        <FilterSelect label="Store" options={stores} value={fStore} onChange={setFStore} />
        <FilterSelect label="Trend" options={Object.values(TREND).map((t) => t.label)} value={fTrend} onChange={setFTrend} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search product…" className="h-8 px-3 rounded-lg text-[12.5px] bg-transparent" style={{ border: "1px solid rgba(255,255,255,0.12)", color: "var(--text)" }} />
      </FilterBar>
      {error && <Notice tone="error">{error}</Notice>}
      {waiting.length > 0 && <Notice tone="warning">Shopify didn't give all sales of {waiting.join(", ")} just now, so {waiting.length === 1 ? "this store is" : "these stores are"} left out. Click Refresh in a minute.</Notice>}
      {rows && noSpend && <Notice tone="warning">{noSpend}</Notice>}
      {!rows && !error && <Loading>Loading 7, 14, 30, 90 days and all-time…</Loading>}
      {rows && !shown.length && !(noSpend && !rows.length) && <EmptyState title="No products">No product with ad spend matches these filters.</EmptyState>}
      {rows && shown.length > 0 && (
        <Panel title="Products" sub={`ROAS = revenue ÷ Google ad spend, in the store's currency. Green ${KEVIN_LINE}+, orange 1–${KEVIN_LINE}, red under 1 or no sales. All-time = since ${LIFE_FROM}.`} pad={false} icon={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr>
                  <th className={`${TH} text-left`}>Store</th>
                  <th className={`${TH} text-left`}>Product</th>
                  {head("spend", "Spend 30d")}
                  {WINDOWS.map((w) => <Fragment key={w.key}>{head(w.key, `ROAS ${w.label}`)}</Fragment>)}
                  <th className={`${TH} text-right`}>Sold 7/14/30d</th>
                  <th className={`${TH} text-left`}>Trend</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const c = SIGN[STORE_CURRENCY[r.store] || "EUR"] || ""
                  return (
                    <tr key={`${r.store}|${r.id || r.name}`} style={ROW_BORDER}>
                      <td className={`${TD} whitespace-nowrap`}>{storeLabel(r.store)}</td>
                      <td className={TD}><ProductLink store={r.store} name={r.name} productId={r.id} maxWidth={280} /></td>
                      <td className={`${TD} text-right whitespace-nowrap`}>{r.w.d30?.spend ? `${c}${r.w.d30.spend.toFixed(2)}` : "—"}</td>
                      {WINDOWS.map((w) => <td key={w.key} className={`${TD} text-right`}>{roasCell(r.w[w.key])}</td>)}
                      <td className={`${TD} text-right whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{r.w.d7?.units ?? 0} / {r.w.d14?.units ?? 0} / {r.w.d30?.units ?? 0}</td>
                      <td className={TD} title={TREND[r.trend].advice}><Badge tone={TREND[r.trend].tone} title={TREND[r.trend].advice}>{TREND[r.trend].label}</Badge></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </PageShell>
  )
}
