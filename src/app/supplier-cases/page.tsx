"use client"
import { useState, useEffect, useCallback } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { More } from "@/components/Section"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { STORE_COLORS, storeLabel } from "@/lib/constants"
import { useLiveReload } from "@/lib/live"
import { pricesUnread } from "@/lib/supplier-guards"

interface Order {
  order_id: string
  order_number: string
  store: string
  status: string
  problem: string
  amount: number
  created_at: string
  age_hours: number
}

interface SupplierProduct {
  title: string
  store: string
  cogs_pct: number | null
  price_alert: string | null
  negotiation_alert: boolean
  cogs_alert: string | null
  cogs_action: string | null
  total_qty: number
  avg_cost: number
  shipgoods_avg?: number | null // what ShipGoods billed on average, to hold against its own quote
  sale_price: number
  quote_price: number | null
}

interface Summary {
  address_errors: number
  waiting_process: number
  quote_pending: number
  stores: Record<string, { total: number; issues: number; shipped: number }>
}

type CaseType = "overcharged" | "address_error" | "stuck_order" | "quality"

interface AggregatedCase {
  type: CaseType
  store: string
  description: string
  affected_orders: number
  // "units" for overcharged products (units bought in 30 days), "orders" for the rest
  affected_unit: "orders" | "units"
  severity: "high" | "medium" | "low"
  action: string
}

const CASE_BADGE: Record<CaseType, { label: string; tone: "red" | "amber" | "green" | "grey" }> = {
  overcharged: { label: "Overcharged", tone: "red" },
  address_error: { label: "Address", tone: "red" },
  stuck_order: { label: "Stuck", tone: "amber" },
  quality: { label: "Quality", tone: "amber" },
}

// Names for the Type filter (the raw codes are not readable)
const CASE_TYPE_NAME: Record<CaseType, string> = {
  overcharged: "Overcharged",
  address_error: "Wrong address",
  stuck_order: "Stuck order (48h+)",
  quality: "Quality",
}

// The API's cogs_alert is a sentence ("COGS% 35.0% — above 32% target" or "... below 28% floor"),
// so check for the "above" case in the sentence, with cogs_pct as a fallback
const cogsAbove = (p: SupplierProduct) =>
  (p.cogs_alert != null && p.cogs_alert.includes("above")) || (p.cogs_pct != null && p.cogs_pct > 32)

export default function SupplierCasesPage() {
  const [cases, setCases] = useState<AggregatedCase[]>([])
  const [overchargedProducts, setOverchargedProducts] = useState<SupplierProduct[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [priceError, setPriceError] = useState<string | null>(null) // the prices weren't read: the overcharged products are missing
  const [filterStore, setFilterStore] = useState<FilterValue>(EMPTY_FILTER)
  const [filterType, setFilterType] = useState<FilterValue>(EMPTY_FILTER)
  // Priority filter: only high or only medium priority
  const [sev, setSev] = useState<"high" | "medium" | null>(null)

  // deep link: ?show=high or ?show=medium
  useEffect(() => {
    const show = new URLSearchParams(window.location.search).get("show")
    if (show === "high" || show === "medium") setSev(show)
  }, [])

  const fetchData = useCallback(async (silent = false, fresh = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    try {
      const q = fresh ? "?fresh=1" : ""
      const [scRes, sdRes] = await Promise.all([
        fetch(`/api/supply-chain${q}`),
        fetch(`/api/supplier-data${q}`),
      ])
      const scData = await scRes.json()
      const sdData = await sdRes.json().catch(() => null)
      if (!scRes.ok) throw new Error(scData.error || "Failed")
      const unread = pricesUnread(sdRes.ok, sdRes.status, sdData)
      if (unread && silent) return // a live reload without the prices keeps the list that is there
      setPriceError(unread)

      const summary = scData.summary as Summary
      const orders = scData.orders as Order[]
      const aggregated: AggregatedCase[] = []

      // Address errors by store
      const addrByStore: Record<string, number> = {}
      for (const o of orders) {
        if (o.status === "address_error") {
          addrByStore[o.store] = (addrByStore[o.store] || 0) + 1
        }
      }
      for (const [store, count] of Object.entries(addrByStore)) {
        aggregated.push({
          type: "address_error",
          store,
          description: `${count} order${count > 1 ? "s have" : " has"} a wrong address that must be fixed`,
          affected_orders: count,
          affected_unit: "orders",
          severity: count >= 3 ? "high" : "medium",
          action: "Fix the address in the ShipGoods dashboard",
        })
      }

      // Stuck orders by store
      const stuckByStore: Record<string, number> = {}
      for (const o of orders) {
        if (o.status === "waiting_process" && o.age_hours > 48) {
          stuckByStore[o.store] = (stuckByStore[o.store] || 0) + 1
        }
      }
      for (const [store, count] of Object.entries(stuckByStore)) {
        aggregated.push({
          type: "stuck_order",
          store,
          description: `${count} order${count > 1 ? "s" : ""} stuck in processing for 48+ hours`,
          affected_orders: count,
          affected_unit: "orders",
          severity: count >= 5 ? "high" : "medium",
          action: "Contact ShipGoods support",
        })
      }

      // Overcharged products from supplier-data
      const overcharged: SupplierProduct[] = []
      if (!unread) {
        for (const p of sdData.products as SupplierProduct[]) {
          if (p.price_alert || cogsAbove(p)) {
            overcharged.push(p)
          }
        }
        const storeGroups: Record<string, SupplierProduct[]> = {}
        for (const p of overcharged) {
          if (!storeGroups[p.store]) storeGroups[p.store] = []
          storeGroups[p.store].push(p)
        }
        for (const [store, products] of Object.entries(storeGroups)) {
          const overQuote = products.filter((p) => p.price_alert).length
          const highCogs = products.filter((p) => !p.price_alert && cogsAbove(p)).length
          const parts: string[] = []
          if (overQuote) parts.push(`${overQuote} product${overQuote > 1 ? "s" : ""} charged more than the quote`)
          if (highCogs) parts.push(`${highCogs} product${highCogs > 1 ? "s" : ""} with COGS above 32% of the sale price`)
          aggregated.push({
            type: "overcharged",
            store,
            description: parts.join(", "),
            affected_orders: products.reduce((a, p) => a + p.total_qty, 0),
            affected_unit: "units",
            severity: products.length >= 3 ? "high" : "medium",
            action: "Ask the supplier for the quoted price, or update the quote",
          })
        }
      }
      setOverchargedProducts(overcharged)

      setCases(aggregated.sort((a, b) => {
        const sev = { high: 0, medium: 1, low: 2 }
        return sev[a.severity] - sev[b.severity]
      }))
      if (silent) setError("")
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => { fetchData() }, [fetchData])
  useLiveReload(() => fetchData(true))

  const stores = Array.from(new Set(cases.map((c) => c.store)))
  // Only types that have cases (so "Quality", which nothing creates yet, stays hidden)
  const types = Array.from(new Set(cases.map((c) => c.type))).map((t) => ({ value: t, label: CASE_TYPE_NAME[t] }))
  const filtered = cases.filter((c) => {
    if (!passes(filterStore, c.store)) return false
    if (!passes(filterType, c.type)) return false
    if (sev && c.severity !== sev) return false
    return true
  })

  const highCount = cases.filter((c) => c.severity === "high").length
  const medCount = cases.filter((c) => c.severity === "medium").length

  return (
    <PageShell
      title="Supplier Cases"
      breadcrumb="Supply Chain → Supplier Cases"
      description="Supplier problems in one list: COGS (what we pay the supplier) above the quote or above 32% of the sale price, wrong addresses and stuck orders. Built from ShipGoods orders and invoices, and USAdrop orders for COGS%."
      // one place: the tiles are numbers only, the priority is picked in the "Priority" filter (owner, 17 Dec 2026)
      stats={[
        { label: "Open cases", value: loading ? "—" : String(cases.length) },
        { label: "High priority", value: loading ? "—" : String(highCount) },
        { label: "Medium priority", value: loading ? "—" : String(medCount) },
        { label: "Overcharged products", value: loading || priceError ? "—" : String(overchargedProducts.length) },
      ]}
      actions={
        <Button onClick={() => fetchData(false, true)} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <div id="cases-table" />
      <FilterBar
        right={
          <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
            {filtered.length} {filtered.length === 1 ? "case" : "cases"}
          </span>
        }
      >
        <FilterSelect label="Store" options={stores} value={filterStore} onChange={setFilterStore} />
        <FilterSelect label="Type" options={types} value={filterType} onChange={setFilterType} />
        <PillSelect label="Priority" value={sev || "all"} onChange={(v) => setSev(v === "high" || v === "medium" ? v : null)} options={[{ value: "all", label: "All" }, { value: "high", label: "High", count: highCount }, { value: "medium", label: "Medium", count: medCount }]} />
      </FilterBar>

      {error && <Notice tone="error">Couldn&apos;t load supplier cases: {error}.</Notice>}
      {!loading && !error && priceError && <Notice tone="error">Prices couldn&apos;t be read, overcharged products are missing: {priceError}</Notice>}
      {loading && <Loading>Loading supplier cases…</Loading>}

      {!loading && filtered.length > 0 && (
        <Panel pad={false}>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}>Priority</th>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Type</th>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Store</th>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Problem</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Affected</th>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>What to do</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c, i) => (
                <tr key={i} style={ROW_BORDER} className="row-hover hover:bg-white/[0.02] transition-colors">
                  <td className={`${TD} text-center`}>
                    <Badge tone={c.severity === "high" ? "red" : c.severity === "medium" ? "amber" : "green"}>
                      {c.severity === "high" ? "High" : c.severity === "medium" ? "Medium" : "Low"}
                    </Badge>
                  </td>
                  <td className={TD} style={{ color: "var(--text-muted)" }}>{CASE_BADGE[c.type].label}</td>
                  <td className={TD}>
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" style={{ color: "var(--text)" }}>
                      <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[c.store] || "#666" }} />
                      {storeLabel(c.store)}
                    </span>
                  </td>
                  <td className={TD} style={{ color: "var(--text)" }}>{c.description}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                    {c.affected_orders} {c.affected_unit === "units" ? (c.affected_orders === 1 ? "unit" : "units") : (c.affected_orders === 1 ? "order" : "orders")}
                  </td>
                  <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{c.action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}

      {!loading && cases.length > 0 && filtered.length === 0 && (
        <EmptyState title="No cases match these filters">Remove the store or type filter{sev ? ", or set Priority to All" : ""}.</EmptyState>
      )}

      {!loading && cases.length === 0 && !error && !priceError && (
        <EmptyState title="No supplier cases">No overcharged products, wrong addresses or stuck orders.</EmptyState>
      )}

      {/* Overcharged products detail */}
      <div id="overcharged-products" />
      {!loading && overchargedProducts.length > 0 && (
        <Panel title="Overcharged products (above the quote, or COGS above 32%)" pad={false}>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Product</th>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Store</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Avg. COGS</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Quoted price</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>COGS %</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Qty (30 days)</th>
              </tr>
            </thead>
            <tbody>
              {overchargedProducts.slice(0, 20).map((p, i) => (
                <tr key={i} className="row-hover" style={ROW_BORDER}>
                  <td className={TD} style={{ color: "var(--text)" }}>
                    <div className="max-w-[250px] truncate">{p.title}</div>
                  </td>
                  <td className={TD}>
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] whitespace-nowrap" style={{ color: "var(--text-muted)" }}>
                      <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[p.store] || "#666" }} />
                      {storeLabel(p.store)}
                    </span>
                  </td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: p.quote_price != null && (p.shipgoods_avg ?? p.avg_cost) > p.quote_price + 0.005 ? "var(--red)" : "var(--text)" }} title={p.avg_cost > 0 ? undefined : "No price yet"}>
                    {(() => { const c = (p.quote_price != null && p.shipgoods_avg) || p.avg_cost; return c > 0 ? `$${c.toFixed(2)}` : "—" })()}
                  </td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                    {p.quote_price != null ? `$${p.quote_price.toFixed(2)}` : "—"}
                  </td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: p.cogs_pct != null && p.cogs_pct > 32 ? "var(--red)" : "var(--text)" }}>
                    {p.cogs_pct != null ? `${p.cogs_pct.toFixed(1)}%` : "—"}
                  </td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{p.total_qty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}

      <More>
        <div>• Cases are made automatically from ShipGoods orders and by comparing COGS invoices.</div>
        <div>• ShipGoods has no ticket API, so cases you open by hand are not shown here yet.</div>
        <div>• &quot;Overcharged&quot; = ShipGoods charged more than the COG $ in the launch sheet for that product, or COGS is above 32% of the sale price (Google stores: the USAdrop price, also for orders USAdrop ships).</div>
        <div>• For overcharged cases, &quot;Affected&quot; counts units bought in the last 30 days, not orders.</div>
      </More>
    </PageShell>
  )
}
