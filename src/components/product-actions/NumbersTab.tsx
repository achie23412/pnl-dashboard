"use client"
import { FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { PageShell } from "@/components/PageShell"
import { Panel, Badge, Notice, Loading, TH, TD, ROW_BORDER } from "@/components/ui"
import { useEffect, useState, useMemo, useRef } from "react"
import { useLiveReload } from "@/lib/live"
import { STORES, STORE_COLORS, storeLabel } from "@/lib/constants"
import { DatePicker } from "@/components/DatePicker"
import { FixBanner } from "@/components/FixBanner"
import { getDateRange } from "@/lib/date-range"
import { ProductLink } from "@/components/ProductLink"
import { UsadropInvoiceUpload } from "@/components/product-actions/UsadropInvoiceUpload"
import { PillSelect } from "@/components/PillSelect"
import { More } from "@/components/Section"
import { SalesMixTable } from "@/components/SalesMixTable"
import { salesMix } from "@/lib/sales-mix"

interface CatalogProduct {
  product_name: string
  store: string
  cogs_usd: number | null
  retail_price: string
  cog_pct: string
  category: string
  units_sold: number
  sales_revenue: number
  cogs_source: "usadrop" | "shipgoods" | "sheet" | "quote" | "catalog" | "estimate" | "none"
  ad_spend: number | null
  roas: number | null
  be_roas: number | null
  product_ids?: string[]
  refunds?: number // refunded on this product in the period, store currency
  refunded_orders?: number
  // The same money in EUR (ECB rate of the period's days; ad spend is EUR already). Shown on this page.
  eur?: { revenue: number; ad_spend: number | null; refunds: number; cogs_unit: number | null; profit: number | null }
}

interface StoreSummary {
  store: string
  revenue: number
  ad_spend: number
  roas: number | null
  be_roas: number | null
  product_level_spend: boolean
  revenue_eur?: number
  ad_spend_eur?: number
}

interface CatalogResponse {
  products: CatalogProduct[]
  stores?: StoreSummary[]
  total_products: number
  products_with_sales: number
  products_with_cogs: number
  total_units_sold: number
  total_revenue: number
  total_revenue_eur?: number
  sales_sources?: Record<string, string>
  errors?: string[]
}

function fmt(n: number, decimals = 0): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

// Everything on this page is in EUR (the API's eur fields)
const eurOf = (p: CatalogProduct) => p.eur || { revenue: 0, ad_spend: null, refunds: 0, cogs_unit: null, profit: null }
// Profit on this page: revenue − COGS − refunds (before ads and fees), in EUR. null when COGS is unknown.
const grossProfit = (p: CatalogProduct): number | null => {
  const e = eurOf(p)
  return e.cogs_unit != null ? e.revenue - e.cogs_unit * p.units_sold - e.refunds : null
}
const eur = (n: number) => `${n < 0 ? "-" : ""}€${fmt(Math.abs(n))}`
const fmtRoas = (r: number | null) => (r == null ? "—" : `${r.toFixed(2)}x`)
const roasColor = (roas: number | null, be: number | null) =>
  roas == null ? "var(--text-dim)" : be == null ? "var(--text)" : roas >= be ? "var(--green)" : "var(--red)"

type SortKey = "units" | "revenue" | "profit" | "margin" | "cogs" | "spend" | "roas" | "be"
type SortDir = "asc" | "desc"

export function NumbersTab() {
  const [products, setProducts] = useState<CatalogProduct[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [store, setStore] = useState<FilterValue>(EMPTY_FILTER)
  const [sortKey, setSortKey] = useState<SortKey>("revenue")
  const [sortDir, setSortDir] = useState<SortDir>("desc")
  // "Show" filter (filter row): null = products with sales or ad spend (normal view)
  const [show, setShow] = useState<"all" | "sales" | "cogs" | null>(null)

  // deep link: ?show=all, ?show=sales or ?show=cogs
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "all" || v === "sales" || v === "cogs") setShow(v)
  }, [])
  const [dataErrors, setDataErrors] = useState<string[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [salesSources, setSalesSources] = useState<Record<string, string>>({})
  const [storeSummaries, setStoreSummaries] = useState<StoreSummary[]>([])
  const [preset, setPreset] = useState("last_30d")
  const [customFrom, setCustomFrom] = useState("")
  const [customTo, setCustomTo] = useState("")
  const [dateFrom, dateTo] = getDateRange(preset, customFrom, customTo)
  const [summary, setSummary] = useState({ total: 0, withSales: 0, withCogs: 0, totalUnits: 0, totalRevenue: 0 })

  // USAdrop price per product (USD), kept in the dashboard: the COGS from now on (owner, 10 Dec 2026)
  const [usaBusy, setUsaBusy] = useState<string | null>(null)
  const [mixStore, setMixStore] = useState("Walsh & Farley")
  const setUsadropPrice = async (p: CatalogProduct) => {
    const pid = p.product_ids?.[0]
    if (!pid) { window.alert("This product has no Shopify id in the data, so its USAdrop price can't be saved."); return }
    const now = p.cogs_source === "usadrop" && p.cogs_usd != null ? p.cogs_usd.toFixed(2) : ""
    const v = window.prompt(`USAdrop price in USD for "${p.product_name}" (${storeLabel(p.store)}). This becomes its COGS for every price rule and the P&L. Leave empty to remove it.`, now)
    if (v === null) return
    setUsaBusy(`${p.store}|${pid}`)
    try {
      const r = await fetch("/api/usadrop-prices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows: [{ store: p.store, product_id: pid, title: p.product_name, price_usd: v.trim() }] }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { window.alert(j.error || `Saving failed (${r.status})`); return }
      const res = await fetch(`/api/product-catalog?store=all&from=${dateFrom}&to=${dateTo}&fresh=1`)
      if (res.ok) apply((await res.json()) as CatalogResponse)
    } finally { setUsaBusy(null) }
  }

  const apply = (data: CatalogResponse) => {
    setProducts(data.products || [])
    setDataErrors(data.errors || [])
    setSalesSources(data.sales_sources || {})
    setStoreSummaries(data.stores || [])
    setSummary({
      total: data.total_products,
      withSales: data.products_with_sales,
      withCogs: data.products_with_cogs,
      totalUnits: data.total_units_sold,
      totalRevenue: data.total_revenue_eur ?? 0,
    })
  }

  // Live reload: re-fetch the current range silently (no "Updating…", no error); a failed
  // reload keeps the table, and a response for a range that's no longer selected is dropped.
  const rangeRef = useRef("")
  rangeRef.current = `${dateFrom}:${dateTo}`
  useLiveReload(async () => {
    const range = `${dateFrom}:${dateTo}`
    const r = await fetch(`/api/product-catalog?store=all&from=${dateFrom}&to=${dateTo}`)
    if (!r.ok) return
    const data = (await r.json()) as CatalogResponse
    if (rangeRef.current !== range) return
    apply(data)
    try {
      localStorage.setItem(`product-performance:v2:${range}`, JSON.stringify(data))
    } catch {
      // caching is optional
    }
  })

  useEffect(() => {
    let cancelled = false
    const cacheKey = `product-performance:v2:${dateFrom}:${dateTo}`

    // Show the last result for this date range immediately (if any), then refresh.
    let hadCache = false
    try {
      const raw = localStorage.getItem(cacheKey)
      if (raw) {
        apply(JSON.parse(raw) as CatalogResponse)
        hadCache = true
      }
    } catch {
      // storage unavailable or corrupt: just load normally
    }
    setLoading(!hadCache)
    setRefreshing(hadCache)
    setLoadError(null)

    fetch(`/api/product-catalog?store=all&from=${dateFrom}&to=${dateTo}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`Product API returned HTTP ${r.status}`)
        return r.json()
      })
      .then((data: CatalogResponse) => {
        if (cancelled) return
        apply(data)
        try {
          localStorage.setItem(cacheKey, JSON.stringify(data))
        } catch {
          // quota exceeded etc.: caching is optional
        }
        setLoading(false)
        setRefreshing(false)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setLoadError(e instanceof Error ? e.message : String(e))
        setLoading(false)
        setRefreshing(false)
      })
    return () => {
      cancelled = true
    }
  }, [dateFrom, dateTo])

  const filtered = useMemo(() => {
    let list = products.filter((p) => passes(store, p.store))
    // tile filters use the same rules as the tile counts
    if (show === "sales") list = list.filter((p) => p.units_sold > 0)
    else if (show === "cogs") list = list.filter((p) => p.cogs_usd != null)
    else if (show !== "all") {
      // products with sales, plus products with ad spend but no sales (ROAS 0)
      list = list.filter((p) => p.units_sold > 0 || (p.ad_spend || 0) > 0)
    }

    return [...list].sort((a, b) => {
      const ea = eurOf(a), eb = eurOf(b)
      const profitA = grossProfit(a) ?? ea.revenue - ea.refunds
      const profitB = grossProfit(b) ?? eb.revenue - eb.refunds
      const marginA = ea.revenue > 0 && ea.cogs_unit != null ? (profitA / ea.revenue) * 100 : 0
      const marginB = eb.revenue > 0 && eb.cogs_unit != null ? (profitB / eb.revenue) * 100 : 0

      let valA: number, valB: number
      switch (sortKey) {
        case "units": valA = a.units_sold; valB = b.units_sold; break
        case "revenue": valA = ea.revenue; valB = eb.revenue; break
        case "profit": valA = profitA; valB = profitB; break
        case "margin": valA = marginA; valB = marginB; break
        case "cogs": valA = ea.cogs_unit || 0; valB = eb.cogs_unit || 0; break
        case "spend": valA = ea.ad_spend ?? -1; valB = eb.ad_spend ?? -1; break
        case "roas": valA = a.roas ?? -1; valB = b.roas ?? -1; break
        case "be": valA = a.be_roas ?? -1; valB = b.be_roas ?? -1; break
        default: valA = ea.revenue; valB = eb.revenue
      }
      return sortDir === "desc" ? valB - valA : valA - valB
    })
  }, [products, store, sortKey, sortDir, show])

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "desc" ? "asc" : "desc"))
    else { setSortKey(key); setSortDir("desc") }
  }

  const SortHeader = ({ label, k, align = "right" }: { label: string; k: SortKey; align?: string }) => (
    <th
      className={`${TH} ${align === "left" ? "text-left" : "text-right"} cursor-pointer select-none`}
      style={{ color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }}
      onClick={() => toggleSort(k)}
    >
      {label} {sortKey === k ? (sortDir === "desc" ? "▾" : "▴") : ""}
    </th>
  )

  const thStyle = { color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }

  return (
    <PageShell
      title="Product Performance"
      breadcrumb="Front End → Product Performance"
      description={`Each product's ROAS next to its breakeven ROAS (the ROAS where you make no profit and no loss). ${dateFrom} → ${dateTo}.`}
      stats={[
        // Numbers only (owner, 17 Dec 2026): which products show is picked with "Show" in the filter row, units sort
        // from the Units column header
        { label: "Products", value: loading ? "—" : summary.total.toString() },
        { label: "With sales", value: loading ? "—" : summary.withSales.toString() },
        { label: "With COGS", value: loading ? "—" : summary.withCogs.toString() },
        { label: "Units sold", value: loading ? "—" : fmt(summary.totalUnits) },
        { label: "Product revenue", value: loading ? "—" : eur(summary.totalRevenue), sub: "All stores, in EUR", color: "var(--green)" },
      ]}
      actions={
        <>
          {refreshing && <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>Updating…</span>}
          <DatePicker
            preset={preset}
            customFrom={customFrom}
            customTo={customTo}
            onChange={(p, f, t) => {
              setPreset(p)
              if (f) setCustomFrom(f)
              if (t) setCustomTo(t)
            }}
          />
        </>
      }
    >
      <FixBanner onApply={(ctx) => {
        if (ctx.store) {
          const match = STORES.find((s) => s === ctx.store)
          if (match) setStore({ mode: "include", values: [match] })
        }
        setSortKey("spend")
        setSortDir("desc")
      }} />

      <UsadropInvoiceUpload />

      {!loading && (loadError || dataErrors.length > 0) && (
        <Notice tone="warning">
          <div className="font-semibold mb-1">Some product data could not be loaded.</div>
          {loadError && <div className="text-[11.5px]">Could not load products: {loadError}.</div>}
          {dataErrors.map((e) => (
            <div key={e} className="text-[11.5px]">{e}</div>
          ))}
        </Notice>
      )}

      {/* ROAS vs breakeven per store (revenue + ad spend as on the Main Hub, all channels) */}
      {!loading && storeSummaries.length > 0 && (
        <Panel pad={false} className="mb-4" title="ROAS vs breakeven per store" sub="Revenue and ad spend from all channels, same as on the Main Hub.">
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr>
                  {["Store", "Revenue", "Ad spend", "ROAS", "Breakeven ROAS", "Status", "Product-level spend"].map((h, i) => (
                    <th key={h} className={`${TH} ${i === 0 ? "text-left" : "text-right"}`} style={thStyle}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {storeSummaries
                  .filter((s) => passes(store, s.store))
                  .map((s) => {
                    const above = s.roas != null && s.be_roas != null ? s.roas >= s.be_roas : null
                    return (
                      <tr key={s.store} className="row-hover" style={ROW_BORDER}>
                        <td className={TD}>
                          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: "var(--text)" }}>
                            <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[s.store] || "#666" }} />
                            {storeLabel(s.store)}
                          </span>
                        </td>
                        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{eur(s.revenue_eur ?? 0)}</td>
                        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(s.ad_spend_eur ?? 0)}</td>
                        <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: roasColor(s.roas, s.be_roas) }}>{fmtRoas(s.roas)}</td>
                        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{fmtRoas(s.be_roas)}</td>
                        <td className={`${TD} text-right`}>
                          {above == null ? <span style={{ color: "var(--text-dim)" }}>—</span> : above ? <Badge tone="green">Above breakeven</Badge> : <Badge tone="red">Below breakeven</Badge>}
                        </td>
                        <td className={`${TD} text-right text-[11.5px]`} style={{ color: "var(--text-dim)" }}>{s.product_level_spend ? "Yes (Google)" : "No (Meta/TikTok: only per store)"}</td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* What sells per gender + product type (for listing batches; Kevin, 15 Dec 2026) */}
      {!loading && products.length > 0 && (() => {
        const sellers = Array.from(new Set(products.filter((p) => p.units_sold > 0).map((p) => p.store)))
        const st = sellers.includes(mixStore) ? mixStore : sellers[0]
        if (!st) return null
        const days = Math.round((Date.parse(dateTo) - Date.parse(dateFrom)) / 86400000) + 1
        return (
          <Panel className="mb-4" title="What sells: gender + product type" sub="List more of what sells hard. The upload planner on Product Opportunities uses the same numbers (last 30 days).">
            <div className="mb-2"><PillSelect label="Store" value={st} onChange={setMixStore} options={sellers} /></div>
            <SalesMixTable mix={salesMix(products, st)} days={days} limit={20} />
          </Panel>
        )
      })()}

      {/* Store filter */}
      <div id="products-table" />
      <FilterBar>
        <FilterSelect
          label="Store"
          options={Array.from(new Set([...storeSummaries.map((x) => x.store), ...products.map((x) => x.store)])).map((st) => ({ value: st, count: products.filter((x) => x.store === st).length }))}
          value={store}
          onChange={setStore}
        />
        {/* one place: this filter used to be the Products / With sales / With COGS tiles (owner, 17 Dec 2026) */}
        <PillSelect label="Show" value={show || "normal"} onChange={(v) => setShow(v === "all" || v === "sales" || v === "cogs" ? v : null)}
          options={[
            { value: "normal", label: "With sales or ad spend" },
            { value: "all", label: "All products", count: loading ? undefined : summary.total },
            { value: "sales", label: "With sales", count: loading ? undefined : summary.withSales },
            { value: "cogs", label: "With COGS", count: loading ? undefined : summary.withCogs },
          ]} />
      </FilterBar>

      {/* Table */}
      {loading ? (
        <Loading>Loading products…</Loading>
      ) : (
        <Panel pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr>
                  <th className={`${TH} text-left`} style={thStyle}>Product</th>
                  <th className={`${TH} text-left`} style={thStyle}>Store</th>
                  <SortHeader label="Units" k="units" />
                  <SortHeader label="Revenue" k="revenue" />
                  <SortHeader label="Ad spend" k="spend" />
                  <SortHeader label="ROAS" k="roas" />
                  <SortHeader label="BE ROAS" k="be" />
                  <SortHeader label="COGS/unit" k="cogs" />
                  <th className={`${TH} text-right`} style={thStyle} title="Money refunded on this product in this period (from the refund log). Taken off the profit.">Refunds</th>
                  <SortHeader label="Profit" k="profit" />
                  <SortHeader label="Margin" k="margin" />
                  <th className={`${TH} text-right`} style={thStyle}>Source</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr><td colSpan={12} className="text-center py-12 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No products with sales or ad spend in this period. Pick a longer date range or another store.</td></tr>
                ) : filtered.map((p, i) => {
                  const e = eurOf(p)
                  const profit = grossProfit(p)
                  const margin = profit != null && e.revenue > 0 ? (profit / e.revenue) * 100 : null
                  const profitColor = profit != null ? (profit >= 0 ? "var(--green)" : "var(--red)") : "var(--text-dim)"
                  const marginColor = margin != null ? (margin >= 30 ? "var(--green)" : margin >= 0 ? "var(--orange)" : "var(--red)") : "var(--text-dim)"

                  return (
                    <tr
                      key={`${p.product_name}-${p.store}-${i}`}
                      className="row-hover"
                      style={ROW_BORDER}
                    >
                      <td className={`${TD} max-w-[200px]`}>
                        <ProductLink store={p.store} name={p.product_name} productId={p.product_ids?.[0]} className="text-[12.5px] font-medium" maxWidth={200} />
                        {p.category && <span className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{p.category}</span>}
                      </td>
                      <td className={TD}>
                        <span className="inline-flex items-center gap-1 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                          <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[p.store] || "#666" }} />
                          {storeLabel(p.store)}
                        </span>
                      </td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{p.units_sold}</td>
                      <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: "var(--text)" }}>{eur(e.revenue)}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{e.ad_spend != null ? eur(e.ad_spend) : "—"}</td>
                      <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: roasColor(p.roas, p.be_roas) }}>{fmtRoas(p.roas)}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{fmtRoas(p.be_roas)}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: e.cogs_unit != null ? "var(--orange)" : "var(--text-dim)" }} title={p.cogs_usd != null ? `$${p.cogs_usd.toFixed(2)} (USD, as the supplier charges)` : undefined}>
                        {e.cogs_unit != null ? `€${e.cogs_unit.toFixed(2)}` : "—"}
                      </td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: e.refunds ? "var(--red)" : "var(--text-dim)" }} title={p.refunded_orders ? `${p.refunded_orders} refunded orders` : undefined}>
                        {e.refunds ? "−€" + fmt(e.refunds) : "—"}
                      </td>
                      <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: profitColor }}>
                        {profit != null ? eur(profit) : "—"}
                      </td>
                      <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: marginColor }}>
                        {margin != null ? `${margin.toFixed(1)}%` : "—"}
                      </td>
                      <td className={`${TD} text-right whitespace-nowrap`}>
                        <button className="text-[10.5px] underline mr-1.5" style={{ color: "#64b5ff" }} disabled={!!usaBusy} title="Set this product's USAdrop price (USD): it becomes the COGS" onClick={() => setUsadropPrice(p)}>{usaBusy === `${p.store}|${p.product_ids?.[0]}` ? "Saving…" : p.cogs_source === "usadrop" ? `$${p.cogs_usd?.toFixed(2)}` : "USAdrop $"}</button>
                        {p.cogs_source === "usadrop" ? <Badge tone="green">USAdrop</Badge> : p.cogs_source === "shipgoods" ? <Badge tone="green">SG</Badge> : p.cogs_source === "sheet" ? <Badge tone="amber">Sheet</Badge> : p.cogs_source === "quote" ? <Badge tone="blue">Quote</Badge> : p.cogs_source === "catalog" ? <Badge tone="blue">SG catalog</Badge> : p.cogs_source === "estimate" ? <Badge tone="amber">Estimate</Badge> : <Badge tone="grey">None</Badge>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="px-3 py-2 text-[10.5px]" style={{ color: "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
            {filtered.length} products · all amounts in EUR
            {/* How the numbers are worked out: folded (owner, 17 Dec 2026: "to many text") */}
            <More label="How the numbers work" className="mt-1">
              <div>All amounts in EUR: revenue and refunds at the ECB rate of the period&apos;s days, COGS/unit (what we pay the supplier, billed in USD) at the same rate, ad spend is EUR already.</div>
              <div>Profit = revenue − COGS − refunds (before ads and fees). ROAS per product uses Google Shopping spend only (Meta/TikTok stores show —, see the store table). BE ROAS (breakeven ROAS) = 1 ÷ (1 − COGS% − transaction fee%). Green = ROAS at or above breakeven. SG = real ShipGoods cost, Sheet = launch sheet.</div>
              {Object.keys(salesSources).length > 0 && (
                <div>Sales from: {Object.entries(salesSources).map(([s, src]) => `${s} ${src === "shopify" ? "Shopify" : src === "shipgoods" ? "ShipGoods (fulfilled orders)" : "none"}`).join(", ")}</div>
              )}
            </More>
          </div>
        </Panel>
      )}
    </PageShell>
  )
}
