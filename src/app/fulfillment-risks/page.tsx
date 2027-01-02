"use client"
// Only what still goes through ShipGoods: Lumé, and a Google store while one of its old ShipGoods orders has a problem
// (owner, 2 Jan 2027: "go fix all"). USAdrop ships the Google stores, so "0 issues, Healthy" said nothing about them, and
// Blinky is stopped. The products are the to-do's own list (lumeToRestock), not ShipGoods' whole catalogue.
import { STOPPED_STORES, storeLabel } from "@/lib/constants"
import { lumeToRestock } from "@/lib/issue-todos"
import { Fragment, useState, useEffect, useCallback } from "react"
import { PageShell } from "@/components/PageShell"
import { FixBanner } from "@/components/FixBanner"
import { More } from "@/components/Section"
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
  quote_pending: boolean
  usadrop?: boolean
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
  balance_usd: number
}

const isIssue = (o: OrderRow) => o.status === "address_error" || o.status === "waiting_process"
// The orders on this page, per store: Lumé always, another store only while an old ShipGoods order has a problem
function shipGoodsOrders(all: OrderRow[]): Map<string, OrderRow[]> {
  const by = new Map<string, OrderRow[]>()
  for (const o of all) if (!o.usadrop && !STOPPED_STORES[o.store]) by.set(o.store, [...(by.get(o.store) || []), o])
  return new Map(Array.from(by.entries()).filter(([store, xs]) => store === "LUMEGLASSES" || xs.some(isIssue)))
}

function fmtDay(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}

// What is being done for an order with a problem (owner, 18 Dec 2026: "Address validation failed here also is it being
// fixed a message sent, is customer reached out etc"): read from the supplier cases (Slack ⇄ dashboard). Orange = being
// handled, red = nothing yet or the customer is not marked as emailed, green = closed. ShipGoods numbers Lumé orders
// without Shopify's leading 1 (21130 = #121130).
type CaseLite = {
  kind: string; store: string | null; order_number: string | null; status: string; supplier: string
  opened_at: string; closed_at?: string | null; fields: { k: string; v: string }[]; data: Record<string, unknown>
}
const SUP: Record<string, string> = { shipgoods: "ShipGoods", usadrop: "USAdrop" }
const WAITING: Record<string, string> = {
  waiting_supplier: "waiting for the supplier", waiting_customer: "waiting for the customer", waiting_cs: "customer service to act",
  waiting_keano: "waiting for you", waiting_owner: "waiting for you", checking: "checking",
}
function handling(o: OrderRow, cases: CaseLite[]): { tone: "red" | "orange" | "green" | "grey"; text: string; full: string } {
  // Short text in the row (owner, 18 Dec 2026: "everything should always be in one line"), the whole story on hover
  const nums = [o.order_number, `1${o.order_number}`]
  const find = (kind: string) => cases.find((c) => c.kind === kind && c.store === o.store && nums.includes(String(c.order_number || "")))
  const field = (c: CaseLite, k: string) => c.fields.find((x) => x.k === k)?.v || ""
  const r = (tone: "red" | "orange" | "green" | "grey", text: string, full: string[]) => ({ tone, text, full: full.filter(Boolean).join(". ") })
  const ns = find("not_shipped")
  const day7 = ns && !ns.closed_at && ns.status === "waiting_cs" ? "Over 7 days unshipped: customer service decides on the refund (never by itself)" : ""
  if (o.status === "address_error") {
    const c = find("address")
    if (!c) return r("red", "No case yet", ["The case opens by itself at the next case run (every 2 hours in the day)"])
    if (c.closed_at) return r("green", `Closed ${fmtDay(c.closed_at)}`, [])
    const sup = SUP[c.supplier] || c.supplier
    const emailed = field(c, "Customer contacted") === "Yes"
    const emailedAt = typeof c.data.emailed_at === "string" ? fmtDay(c.data.emailed_at) : ""
    const repliedAt = typeof c.data.replied_at === "string" ? fmtDay(c.data.replied_at) : ""
    const refund = fmtDay(new Date(Date.parse(c.opened_at) + 5 * 86400000).toISOString())
    const base = [`Slack case since ${fmtDay(c.opened_at)}, ${sup} told not to ship`]
    const late = c.status === "waiting_customer" && typeof c.data.customer_late === "string" ? `On Angel's to-do since ${fmtDay(c.data.customer_late)}` : ""
    if (c.status === "waiting_supplier") return r("orange", `New address sent to ${sup}`, [...base, "Waiting for it to ship", day7])
    if (c.status === "checking") return r("orange", "Shipped, checking", [...base, "Checking Shopify for the tracking"])
    if (c.status === "waiting_cs") return r("orange", "No reply: CS refunds", [...base, "No new address in 5 days: customer service refunds and cancels (never by itself)", day7])
    if (repliedAt) return r("orange", `Customer replied ${repliedAt}`, [...base, `Emailed ${emailedAt}, the customer replied ${repliedAt} (CommsLayer): take the new address from there`, day7])
    if (emailed) return r("orange", `Emailed${emailedAt ? ` ${emailedAt}` : ""}, no reply yet`, [...base, "Customer emailed (seen in CommsLayer or marked), waiting for the new address", `No answer by ${refund}: customer service refunds and cancels`, late, day7])
    return r("red", "Customer not emailed yet", [...base, "Customer service emails the customer from CommsLayer; the dashboard sees it there within 2 hours", `No answer by ${refund}: customer service refunds and cancels`, late, day7])
  }
  if (ns && !ns.closed_at) return r("orange", day7 ? "7+ days: CS refunds" : `Not-shipped case: ${WAITING[ns.status] || ns.status}`, [`Not-shipped case since ${fmtDay(ns.opened_at)}`, day7])
  if (ns?.closed_at) return r("green", `Closed ${fmtDay(ns.closed_at)}`, [])
  if (o.age_hours < 72) return r("grey", "Normal wait", ["A not-shipped case opens by itself 3 days after the order"])
  return r("red", "Over 3 days, no case yet", ["The not-shipped case opens by itself at the next case run"])
}
const TONE_COLOR = { red: "var(--red)", orange: "var(--orange)", green: "var(--green)", grey: "var(--text-dim)" } as const

export default function FulfillmentRisksPage() {
  const [products, setProducts] = useState<RiskProduct[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [orders, setOrders] = useState<OrderRow[]>([])
  const [expandedStore, setExpandedStore] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [sold, setSold] = useState<{ store: string; title: string }[] | null>(null) // null = not read (yet)
  const [soldError, setSoldError] = useState("")
  const [cases, setCases] = useState<CaseLite[] | null>(null)

  const fetchData = useCallback(async (silent = false, fresh = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    // Which glasses sold in the last 30 days. Not read = said on the page, never "nothing is low"
    fetch("/api/supplier-data").then(async (r) => {
      const j = await r.json().catch(() => null)
      if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`)
      if (!Array.isArray(j?.products) || !j.products.some((p: { store: string }) => p.store === "LUMEGLASSES")) throw new Error("no Lumé products in the answer")
      setSold(j.products)
      setSoldError("")
    }).catch((e) => setSoldError(e instanceof Error ? e.message : String(e)))
    try {
      const res = await fetch(fresh ? "/api/supply-chain?fresh=1" : "/api/supply-chain")
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed")
      setProducts(data.products_at_risk || [])
      setSummary(data.summary)
      setOrders(data.orders || [])
      fetch("/api/cases", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (j) setCases([...(j.open || []), ...(j.closed || [])] as CaseLite[]) })
        .catch(() => {})
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])
  useLiveReload(() => fetchData(true))

  useEffect(() => { fetchData() }, [fetchData])

  const stores = shipGoodsOrders(orders)
  const shown = Array.from(stores.values()).flat()
  const count = (test: (o: OrderRow) => boolean) => shown.filter(test).length
  const addressErrors = count((o) => o.status === "address_error")
  const waiting = count((o) => o.status === "waiting_process")
  const quotes = count((o) => o.quote_pending)
  const restock = sold ? lumeToRestock(products, sold) : null
  const ready = !!summary && !loading

  return (
    <PageShell
      title="Fulfillment Risks: Lumé"
      breadcrumb="Supply Chain → Fulfillment Risks"
      description="What may cause shipping problems at ShipGoods: Lumé glasses to restock, wrong addresses and stuck orders. Only Lumé still ships through ShipGoods."
      stats={[
        { label: "Glasses models to restock", value: ready && restock ? String(restock.models) : "—", sub: "sold in 30 days, 5 or less in stock" },
        { label: "Issue rate (last 30 days)", value: ready && shown.length ? `${((addressErrors + waiting) / shown.length * 100).toFixed(1)}%` : "—" },
        { label: "ShipGoods balance", value: summary ? `$${summary.balance_usd.toFixed(2)}` : "—" },
        // One blue card for all numbers (owner, 20 Dec 2026): the order numbers were a second row of cards
        { label: "Address errors", value: ready ? String(addressErrors) : "—", sub: ready ? `of ${shown.length} orders` : undefined, color: addressErrors > 0 ? "var(--red)" : undefined },
        { label: "Waiting to be processed", value: ready ? String(waiting) : "—", sub: ready ? `of ${shown.length} orders` : undefined, color: waiting > 3 ? "var(--red)" : waiting > 0 ? "var(--orange)" : undefined },
        { label: "Waiting for quote", value: ready ? String(quotes) : "—", sub: ready ? `of ${shown.length} orders` : undefined, color: quotes > 0 ? "var(--orange)" : undefined },
      ]}
      actions={
        <Button onClick={() => fetchData(false, true)} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <FixBanner />
      <div className="mb-3 text-[12.5px]" style={{ color: "var(--text-muted)" }}>Only Lumé still ships through ShipGoods. Problems with USAdrop orders are on Supplier Chats.</div>
      {error && <Notice tone="error">Couldn&apos;t load risk data: {error}.</Notice>}
      {loading && <Loading>Loading fulfillment risk data…</Loading>}

      {/* Store risk summary */}
      {summary && stores.size > 0 && (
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
              {Array.from(stores.entries())
                .map(([store, xs]) => [store, { total: xs.length, issues: xs.filter(isIssue).length, shipped: xs.filter((o) => o.status === "trace_added").length }] as const)
                .sort(([, a], [, b]) => (b.issues / (b.total || 1)) - (a.issues / (a.total || 1)))
                .map(([store, s]) => {
                  const rate = s.total > 0 ? s.issues / s.total : 0
                  const health = rate > 0.1 ? "At risk" : rate > 0 ? "Watch" : "Healthy"
                  const tone = rate > 0.1 ? "red" : rate > 0 ? "amber" : "green"
                  return (
                    <Fragment key={store}>
                    <tr className="row-hover" style={ROW_BORDER}>
                      <td className={`${TD} font-medium whitespace-nowrap`} style={{ color: "var(--text)" }}>{storeLabel(store)}</td>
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
                      const storeIssues = (stores.get(store) || []).filter(isIssue)
                      return (
                        <tr>
                          <td colSpan={6} className="px-3 pb-3">
                            <div className="rounded-lg p-3 mt-1" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }}>
                              <div className="text-[11.5px] font-medium mb-2" style={{ color: "var(--text-muted)" }}>
                                {storeIssues.length} issue{storeIssues.length !== 1 ? "s" : ""} for {storeLabel(store)}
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
                                      {cases && <th className="text-left py-1 px-2 font-medium" style={{ color: "var(--text-dim)" }}>Being handled</th>}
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
                                        {cases && (() => {
                                          const h = handling(o, cases)
                                          return <td className="py-1.5 px-2 whitespace-nowrap" style={{ color: TONE_COLOR[h.tone] }} title={h.full}>{h.text}</td>
                                        })()}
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

      {/* Lumé glasses to restock: the same list as the to-do */}
      {soldError && !sold && <Notice tone="warning">Glasses to restock can&apos;t be shown: what sold in the last 30 days couldn&apos;t be read ({soldError}).</Notice>}
      {ready && restock && restock.rows.length > 0 && (
          <Panel title="Lumé glasses to restock" pad={false}>
            <table className="w-full text-[12.5px]">
              <thead>
                <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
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
                {restock.rows.map((p, i) => (
                  <tr key={i} style={ROW_BORDER} className="row-hover hover:bg-white/[0.02] transition-colors">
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
                          <div key={j} style={{ color: "var(--red)" }}>{r}</div>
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
          </Panel>
      )}

      {ready && restock && !restock.rows.length && !error && (
        <EmptyState title="No glasses to restock">No Lumé model that sold in the last 30 days has 5 or less in stock at ShipGoods.</EmptyState>
      )}

      {/* Balance warning */}
      {summary && summary.balance_usd < -500 && (
        <Notice tone="warning">
          ShipGoods balance is ${summary.balance_usd.toFixed(2)} USD. Top up the balance so orders do not get delayed.
        </Notice>
      )}

      <More label="How risk is worked out">
        <div>• Glasses to restock: Lumé models that sold in the last 30 days with 5 or less in stock at ShipGoods. The same list as the to-do.</div>
        <div>• A Google store is only here while one of its old ShipGoods orders has a problem.</div>
        <div>• Issue rate = (wrong addresses + orders waiting to be processed) ÷ all orders in the last 30 days.</div>
      </More>
    </PageShell>
  )
}
