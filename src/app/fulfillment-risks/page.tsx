"use client"
import { Fragment, useState, useEffect, useCallback } from "react"
import { PageShell } from "@/components/PageShell"
import { FixBanner } from "@/components/FixBanner"
import { FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { useLiveReload } from "@/lib/live"
import { OrderRefundBadge } from "@/components/OrderRefundBadge"

interface OrderRow {
  order_id: string
  order_number: string
  store: string
  status: string
  problem: string
  amount: number
  currency: string
  created_at: string
  updated_at: string
  age_hours: number
  trackings: { tracking_number: string; carrier: string; tracking_url: string; item_count: number }[]
}

interface RiskProduct {
  name: string
  variant: string
  stock: number
  unit_price: number
  countries: string[]
  updated_at: string
  risk: "high" | "medium" | "low"
  reasons: string[]
}

interface Summary {
  total_orders: number
  address_errors: number
  waiting_process: number
  trace_added: number
  quote_pending: number
  balance_usd: number
  low_stock_products: number
  carriers: Record<string, number>
  stores: Record<string, { total: number; issues: number; shipped: number }>
}

const RISK_BADGE: Record<string, { tone: "red" | "amber" | "green" }> = {
  high: { tone: "red" },
  medium: { tone: "amber" },
  low: { tone: "green" },
}

function fmtDay(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}

export default function FulfillmentRisksPage() {
  const [products, setProducts] = useState<RiskProduct[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [orders, setOrders] = useState<OrderRow[]>([])
  const [expandedStore, setExpandedStore] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [riskFilter, setRiskFilter] = useState<"all" | "high" | "medium">("all")

  const fetchData = useCallback(async (silent = false, fresh = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    try {
      const res = await fetch(fresh ? "/api/supply-chain?fresh=1" : "/api/supply-chain")
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed")
      setProducts(data.products_at_risk || [])
      setSummary(data.summary)
      setOrders(data.orders || [])
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])
  useLiveReload(() => fetchData(true))

  useEffect(() => { fetchData() }, [fetchData])
  // Deep link: ?show=high|medium opens the product list with only that risk level
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "high" || v === "medium") setRiskFilter(v)
  }, [])
  const jump = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const tile = (v: "high" | "medium") => ({
    sub: riskFilter === v ? "Showing only these · click again for all" : "Click to see only these",
    active: riskFilter === v,
    onClick: () => { if (riskFilter === v) setRiskFilter("all"); else { setRiskFilter(v); jump("risk-products") } },
  })

  const filtered = products.filter((p) => {
    if (riskFilter === "all") return true
    return p.risk === riskFilter
  })

  const highCount = products.filter((p) => p.risk === "high").length
  const medCount = products.filter((p) => p.risk === "medium").length
  // Stores with ShipGoods orders in the last 30 days, and how many of them had an order in the last 7 days
  const totalStores = summary ? Object.keys(summary.stores).length : 0
  const activeStores = new Set(orders.filter((o) => o.age_hours <= 7 * 24).map((o) => o.store)).size
  const issueRate = summary && summary.total_orders > 0
    ? ((summary.address_errors + summary.waiting_process) / summary.total_orders * 100).toFixed(1)
    : "0"

  return (
    <PageShell
      supplierNote="shipgoods-only"
      title="Fulfillment Risks"
      breadcrumb="Supply Chain → Fulfillment Risks"
      description="Products and stores that may cause shipping problems: low stock, wrong addresses, stuck orders, products not updated for a long time. Data from ShipGoods."
      stats={[
        { label: "High risk products", value: loading ? "—" : String(highCount), ...tile("high") },
        { label: "Medium risk products", value: loading ? "—" : String(medCount), ...tile("medium") },
        { label: "Issue rate (last 30 days)", value: loading ? "—" : `${issueRate}%`, sub: "Click to see it per store", onClick: () => jump("store-health") },
        { label: "ShipGoods balance", value: summary ? `$${summary.balance_usd.toFixed(2)}` : "—" },
      ]}
      actions={
        <Button onClick={() => fetchData(false, true)} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <FixBanner />
      {error && <Notice tone="error">Couldn&apos;t load risk data: {error}.</Notice>}
      {loading && <Loading>Loading fulfillment risk data…</Loading>}

      {/* Risk overview cards */}
      {summary && !loading && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-std">
          {[
            {
              label: "Address errors",
              value: summary.address_errors,
              total: summary.total_orders,
              color: summary.address_errors > 0 ? "var(--red)" : "var(--green)",
            },
            {
              label: "Waiting to be processed",
              value: summary.waiting_process,
              total: summary.total_orders,
              color: summary.waiting_process > 3 ? "var(--red)" : summary.waiting_process > 0 ? "var(--orange)" : "var(--green)",
            },
            {
              label: "Waiting for quote",
              value: summary.quote_pending,
              total: summary.total_orders,
              color: summary.quote_pending > 0 ? "var(--orange)" : "var(--green)",
            },
            {
              label: "Active stores (last 7 days)",
              value: activeStores,
              total: totalStores,
              color: "var(--text)",
            },
          ].map((card) => (
            <div key={card.label} className="glass rounded-2xl p-3">
              <div className="text-[10.5px] uppercase tracking-wider mb-1" style={{ color: "var(--text-dim)" }}>
                {card.label}
              </div>
              <div className="text-[18px] font-bold tabular-nums" style={{ color: card.color }}>
                {card.value}
              </div>
              <div className="text-[10.5px] tabular-nums" style={{ color: "var(--text-dim)" }}>
                of {card.total} {card.label.startsWith("Active stores") ? "stores (30 days)" : "orders"}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Store risk summary */}
      <div id="store-health" />
      {summary && Object.keys(summary.stores).length > 0 && (
        <Panel title="Shipping health per store" pad={false}>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Store</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Orders</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Issues</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Shipped</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Issue rate</th>
                <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}>Health</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(summary.stores)
                .sort(([, a], [, b]) => (b.issues / (b.total || 1)) - (a.issues / (a.total || 1)))
                .map(([store, s]) => {
                  const rate = s.total > 0 ? s.issues / s.total : 0
                  const health = rate > 0.1 ? "At risk" : rate > 0 ? "Watch" : "Healthy"
                  const tone = rate > 0.1 ? "red" : rate > 0 ? "amber" : "green"
                  return (
                    <Fragment key={store}>
                    <tr className="row-hover" style={ROW_BORDER}>
                      <td className={`${TD} font-medium`} style={{ color: "var(--text)" }}>{store}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{s.total}</td>
                      <td className={`${TD} text-right tabular-nums`}>
                        {s.issues > 0 ? (
                          <button
                            onClick={() => setExpandedStore(expandedStore === store ? null : store)}
                            className="underline decoration-dotted underline-offset-2 hover:decoration-solid transition-colors cursor-pointer"
                            style={{ color: "var(--red)", background: "none", border: "none", font: "inherit" }}
                          >
                            {s.issues}
                          </button>
                        ) : (
                          <span style={{ color: "var(--text-muted)" }}>0</span>
                        )}
                      </td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--green)" }}>{s.shipped}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: rate > 0.1 ? "var(--red)" : "var(--text-muted)" }}>
                        {s.total > 0 ? `${(rate * 100).toFixed(1)}%` : "—"}
                      </td>
                      <td className={`${TD} text-center`}>
                        <Badge tone={tone as "red" | "amber" | "green"}>{health}</Badge>
                      </td>
                    </tr>
                    {expandedStore === store && (() => {
                      const storeIssues = orders.filter(
                        (o) => o.store === store && (o.status === "address_error" || o.status === "waiting_process")
                      )
                      return (
                        <tr>
                          <td colSpan={6} className="px-3 pb-3">
                            <div className="rounded-lg p-3 mt-1" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }}>
                              <div className="text-[11.5px] font-medium mb-2" style={{ color: "var(--text-muted)" }}>
                                {storeIssues.length} issue{storeIssues.length !== 1 ? "s" : ""} for {store}
                              </div>
                              {storeIssues.length === 0 ? (
                                <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>No details for these issues.</div>
                              ) : (
                                <table className="w-full text-[11.5px]">
                                  <thead>
                                    <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                                      <th className="text-left py-1 px-2 font-medium" style={{ color: "var(--text-dim)" }}>Order</th>
                                      <th className="text-left py-1 px-2 font-medium" style={{ color: "var(--text-dim)" }}>Problem</th>
                                      <th className="text-right py-1 px-2 font-medium" style={{ color: "var(--text-dim)" }}>Amount</th>
                                      <th className="text-right py-1 px-2 font-medium" style={{ color: "var(--text-dim)" }}>Time since order</th>
                                      <th className="text-left py-1 px-2 font-medium" style={{ color: "var(--text-dim)" }}>Tracking</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {storeIssues.map((o) => (
                                      <tr key={o.order_id} style={{ borderBottom: "1px solid rgba(255,255,255,0.03)" }}>
                                        <td className="py-1.5 px-2 font-mono" style={{ color: "var(--text)" }}>#{o.order_number}<OrderRefundBadge store={o.store} order={o.order_number} /></td>
                                        <td className="py-1.5 px-2" style={{ color: o.status === "address_error" ? "var(--red)" : "var(--orange)" }}>
                                          {o.problem}
                                        </td>
                                        <td className="py-1.5 px-2 text-right tabular-nums" style={{ color: "var(--text)" }}>
                                          {/* ShipGoods amounts are always USD */}
                                          ${Math.abs(o.amount).toFixed(2)}
                                        </td>
                                        <td className="py-1.5 px-2 text-right tabular-nums" style={{ color: o.age_hours > 72 ? "var(--red)" : "var(--text-muted)" }}>
                                          {o.age_hours < 24 ? `${o.age_hours}h` : `${Math.floor(o.age_hours / 24)}d`}
                                        </td>
                                        <td className="py-1.5 px-2" style={{ color: "var(--text-muted)" }}>
                                          {o.trackings.length > 0
                                            ? o.trackings.map((t) => t.carrier).join(", ")
                                            : "—"}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })()}
                    </Fragment>
                  )
                })}
            </tbody>
          </table>
        </Panel>
      )}

      {/* Product risk table */}
      <div id="risk-products" />
      {!loading && products.length > 0 && (
        <>
          <FilterBar
            right={
              <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                {filtered.length} products at risk
              </span>
            }
          >
            <div className="flex gap-1">
              {(["all", "high", "medium"] as const).map((r) => (
                <button
                  key={r}
                  onClick={() => setRiskFilter(r)}
                  className="px-2 py-0.5 rounded text-[11.5px] transition-colors"
                  style={{
                    background: riskFilter === r ? "rgba(255,255,255,0.1)" : "transparent",
                    color: riskFilter === r ? "var(--text)" : "var(--text-muted)",
                  }}
                >
                  {r === "all" ? "All" : r.charAt(0).toUpperCase() + r.slice(1)}
                </button>
              ))}
            </div>
          </FilterBar>

          <Panel title="Products at risk" pad={false}>
            <table className="w-full text-[12.5px]">
              <thead>
                <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                  <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}>Risk</th>
                  <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Product</th>
                  <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Variant</th>
                  <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Stock</th>
                  <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Price per unit</th>
                  <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Countries</th>
                  <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Reasons</th>
                  <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Last updated</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, 50).map((p, i) => (
                  <tr key={i} style={ROW_BORDER} className="row-hover hover:bg-white/[0.02] transition-colors">
                    <td className={`${TD} text-center`}>
                      <Badge tone={RISK_BADGE[p.risk].tone}>{p.risk}</Badge>
                    </td>
                    <td className={TD}>
                      <div className="max-w-[200px] truncate" style={{ color: "var(--text)" }}>{p.name}</div>
                    </td>
                    <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>
                      <div className="max-w-[120px] truncate">{p.variant || "—"}</div>
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums font-medium`}
                      style={{ color: p.stock <= 0 ? "var(--red)" : p.stock <= 5 ? "var(--orange)" : "var(--text)" }}
                    >
                      {p.stock}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>
                      ${p.unit_price.toFixed(2)}
                    </td>
                    <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>
                      {p.countries.join(", ") || "—"}
                    </td>
                    <td className={TD}>
                      <div className="text-[11.5px] space-y-0.5">
                        {p.reasons.map((r, j) => (
                          <div key={j} style={{ color: p.risk === "high" ? "var(--red)" : "var(--orange)" }}>{r}</div>
                        ))}
                      </div>
                    </td>
                    <td className={`${TD} tabular-nums text-[11.5px]`} style={{ color: "var(--text-dim)" }}>
                      {fmtDay(p.updated_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filtered.length > 50 && (
              <div className="text-center py-2 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                Showing 50 of {filtered.length} products
              </div>
            )}
          </Panel>
        </>
      )}

      {!loading && products.length === 0 && !error && (
        <EmptyState title="No shipping risks">All ShipGoods products have enough stock and no issues.</EmptyState>
      )}

      {/* Balance warning */}
      {summary && summary.balance_usd < -500 && (
        <Notice tone="warning">
          ShipGoods balance is ${summary.balance_usd.toFixed(2)} USD. Top up the balance so orders do not get delayed.
        </Notice>
      )}

      <div className="text-[10.5px] space-y-0.5" style={{ color: "var(--text-dim)" }}>
        <div>• Risk is based on stock and on when ShipGoods last updated the product.</div>
        <div>• High risk: out of stock, or 5 units or less. Medium risk: 20 units or less, or not updated for 30+ days.</div>
        <div>• Issue rate = (wrong addresses + orders waiting to be processed) ÷ all orders in the last 30 days.</div>
      </div>
    </PageShell>
  )
}
