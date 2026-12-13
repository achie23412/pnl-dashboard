"use client"
import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import Link from "next/link"
import { PageShell } from "@/components/PageShell"
import { useLiveReload } from "@/lib/live"
import { cogsHighTodos, cogsHighProducts, cogsSupplierMessage } from "@/lib/issue-todos"
import { FixBanner } from "@/components/FixBanner"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue, passesAny } from "@/components/FilterSelect"
import { ProductLink } from "@/components/ProductLink"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { RelatedPages } from "@/components/RelatedPages"
import { TRANSACTION_FEE_RATE, breakEvenRoas } from "@/lib/constants"
import { mediaBuyerRateNow, type FeeSettings } from "@/lib/fee-settings"
import { useFeeSettings } from "@/lib/use-fee-settings"

// Breakeven ROAS for one product: (1 + media buyer fee) / (1 − COGS% − transaction fee).
// Same formula as Product Performance and the Ascend profit sheet.
function beRoasOf(store: string, cogsPct: number | null, fees: FeeSettings): number | null {
  if (cogsPct == null) return null
  const be = breakEvenRoas(cogsPct / 100, TRANSACTION_FEE_RATE[store] ?? 0.035, mediaBuyerRateNow(fees, store))
  return Number.isFinite(be) ? be : null
}
const fmtBe = (n: number | null) => (n == null ? "—" : `${n.toFixed(2)}x`)

interface SupplierProduct {
  title: string
  variant_title: string
  store: string
  total_qty: number
  total_cogs: number
  total_sold: number
  avg_cost: number
  min_cost: number
  max_cost: number
  cost_variance: number
  sale_price: number // in the shop's own currency
  sale_currency?: string
  sale_price_usd?: number
  quote_price: number | null
  orders: number
  last_order_date: string
  cogs_pct: number | null
  price_alert: string | null
  negotiation_alert: string | null
  cogs_alert: string | null
  cogs_action: string | null
}

interface Summary {
  products_tracked: number
  products_with_alerts: number
  active_stores: number
  avg_cogs_unit: number
  cogs_out_of_range: number
  cogs_above_32: number
  cogs_below_28: number
}

function cogsColor(pct: number | null): string {
  if (pct === null) return "var(--text-dim)"
  if (pct >= 28 && pct <= 32) return "var(--green)"
  if (pct > 32 && pct <= 35) return "var(--orange)"
  if (pct >= 25 && pct < 28) return "var(--orange)"
  return "var(--red)"
}

function cogsBadge(pct: number | null): { label: string; tone: "green" | "red" | "amber" } | null {
  if (pct === null) return null
  if (pct >= 28 && pct <= 32) return { label: "OK", tone: "green" }
  if (pct > 32) return { label: "High", tone: "red" }
  return { label: "Low", tone: "amber" }
}

export default function SupplierCostsPage() {
  const feeSettings = useFeeSettings()
  const [products, setProducts] = useState<SupplierProduct[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [filterStore, setFilterStore] = useState<FilterValue>(EMPTY_FILTER)
  const [filterAlerts, setFilterAlerts] = useState<FilterValue>(EMPTY_FILTER)
  const [sortBy, setSortBy] = useState<"qty" | "cogs" | "variance" | "cogs_pct">("qty")
  const [expanded, setExpanded] = useState<string | null>(null)
  // "COGS% on target" tile: only products with COGS% 28–32 (also from the URL: ?show=ontarget or ?show=cogs)
  const [onTarget, setOnTarget] = useState(false)
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "ontarget") setOnTarget(true)
    if (v === "cogs") setFilterAlerts({ mode: "include", values: ["cogs"] })
  }, [])

  const fetchData = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    try {
      const res = await fetch("/api/supplier-data")
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed")
      setProducts(data.products || [])
      setSummary(data.summary || null)
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  // COGS-above-32% issues: one per product, the same items (and the same tick) as the Calendar to-do list.
  const issues = useMemo(() => cogsHighTodos(products), [products])
  const [doneKeys, setDoneKeys] = useState<Set<string>>(new Set())
  const [showDoneIssues, setShowDoneIssues] = useState(false)
  // Product Actions link (owner, 13 Dec 2026: "this links automatic to the product actions right? if not do it"):
  // each COGS alert shows the price change Product Actions has for that product. Google stores: Product Actions works
  // from the USAdrop price (owner: only USAdrop prices are Google COGS), so it can differ from this ShipGoods cost.
  type PaSug = { product_name: string; store: string; current_price: number; suggested_price: number; rule: string; rule_id?: string; cooldown_until: string | null }
  const [paSugs, setPaSugs] = useState<Map<string, PaSug> | null>(null)
  const [paError, setPaError] = useState("")
  const [udPrices, setUdPrices] = useState<Map<string, number>>(new Map())
  const paKey = (store: string, title: string) => `${store}|${title.toLowerCase().replace(/[^a-z0-9]/g, "")}`
  useEffect(() => {
    fetch("/api/price-suggestions", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (j.error) { setPaError(String(j.error)); return }
        const m = new Map<string, PaSug>()
        for (const sg of (j.suggestions || []) as PaSug[]) if (sg.suggested_price > sg.current_price) m.set(paKey(sg.store, sg.product_name), sg)
        setPaSugs(m)
      })
      .catch((e) => setPaError(e instanceof Error ? e.message : String(e)))
    fetch("/api/usadrop-prices", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => setUdPrices(new Map(((j.prices || []) as { store: string; title: string | null; price_usd: number }[]).filter((r) => r.title).map((r) => [paKey(r.store, r.title!), Number(r.price_usd)]))))
      .catch(() => {})
  }, [])
  const loadDone = useCallback(
    () =>
      fetch("/api/todos", { cache: "no-store" })
        .then((r) => r.json())
        .then((j) => { if (Array.isArray(j.doneKeys)) setDoneKeys(new Set(j.doneKeys as string[])) })
        .catch(() => {}),
    [],
  )
  useEffect(() => {
    loadDone()
  }, [loadDone])
  useLiveReload(() => Promise.all([fetchData(true), loadDone()]))
  const setIssueDone = async (key: string, label: string, done: boolean) => {
    const flip = (on: boolean) =>
      setDoneKeys((s) => {
        const n = new Set(s)
        if (on) n.add(key)
        else n.delete(key)
        return n
      })
    flip(done)
    const res = await fetch("/api/todos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_key: key, label, done }),
    }).catch(() => null)
    if (!res || !res.ok) flip(!done) // roll back if saving failed
  }
  // Ready-to-send message for the supplier: today's open (not ticked) high-COGS products with a target price
  const highProducts = useMemo(() => cogsHighProducts(products), [products])
  // Store page link per high-COGS product (looked up in Shopify), for the message and the issue titles
  const [links, setLinks] = useState<Record<string, string>>({})
  const linkAsked = useRef(new Set<string>()) // look each product up once, not again on every live reload
  useEffect(() => {
    highProducts.forEach((p) => {
      if (linkAsked.current.has(p.key)) return
      linkAsked.current.add(p.key)
      const q = new URLSearchParams({ store: p.store, title: p.title, format: "json" })
      fetch(`/api/product-link?${q}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => j?.url && setLinks((m) => ({ ...m, [p.key]: j.url })))
        .catch(() => {})
    })
  }, [highProducts])
  const supplierMessage = useMemo(() => cogsSupplierMessage(highProducts.filter((p) => !doneKeys.has(p.key)), links), [highProducts, doneKeys, links])
  const [copied, setCopied] = useState(false)
  const [showMessage, setShowMessage] = useState(false)
  // "Message sent" checkbox — keyed by the current open-issue set so it resets when issues change
  const sentStorageKey = useMemo(() => {
    const keys = highProducts.filter((p) => !doneKeys.has(p.key)).map((p) => p.key).sort().join(",")
    return keys ? `supplier-msg-sent:${keys}` : ""
  }, [highProducts, doneKeys])
  const [messageSent, setMessageSent] = useState(false)
  useEffect(() => {
    if (!sentStorageKey) { setMessageSent(false); return }
    try { setMessageSent(localStorage.getItem(sentStorageKey) === "1") } catch { setMessageSent(false) }
  }, [sentStorageKey])
  const toggleMessageSent = () => {
    const next = !messageSent
    setMessageSent(next)
    if (!sentStorageKey) return
    try { if (next) localStorage.setItem(sentStorageKey, "1"); else localStorage.removeItem(sentStorageKey) } catch {}
  }
  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(supplierMessage)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setShowMessage(true) // clipboard blocked: show it so it can be copied by hand
    }
  }
  const openIssues = issues.filter((i) => !doneKeys.has(i.key))
  const doneIssues = issues.filter((i) => doneKeys.has(i.key))
  const showIssue = (store: string) => {
    setFilterStore({ mode: "include", values: [store] })
    setFilterAlerts({ mode: "include", values: ["cogs"] })
    setSortBy("cogs_pct")
    document.getElementById("supplier-table")?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  const isOnTarget = (p: SupplierProduct) => p.cogs_pct !== null && p.cogs_pct >= 28 && p.cogs_pct <= 32
  const jump = () => setTimeout(() => document.getElementById("supplier-table")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const noStore = !filterStore.values.length
  const onlyCogs = noStore && !onTarget && filterAlerts.mode === "include" && filterAlerts.values.length === 1 && filterAlerts.values[0] === "cogs"
  const onlyTarget = noStore && onTarget && !filterAlerts.values.length
  const showAll = () => { setFilterStore(EMPTY_FILTER); setFilterAlerts(EMPTY_FILTER); setOnTarget(false) }
  const hint = (on: boolean) => (on ? "Showing only these · click again for all" : "Click to see only these")

  const stores = Array.from(new Set(products.map((p) => p.store)))
  const filtered = products
    .filter((p) => {
      if (!passes(filterStore, p.store)) return false
      if (onTarget && !isOnTarget(p)) return false
      const kinds = [p.cogs_alert ? "cogs" : null, p.price_alert ? "price" : null, p.negotiation_alert ? "negotiate" : null, !p.price_alert && !p.negotiation_alert && !p.cogs_alert ? "none" : null]
      if (!passesAny(filterAlerts, kinds)) return false
      return true
    })
    .sort((a, b) => {
      if (sortBy === "qty") return b.total_qty - a.total_qty
      if (sortBy === "cogs") return b.total_cogs - a.total_cogs
      if (sortBy === "cogs_pct") return (b.cogs_pct ?? 0) - (a.cogs_pct ?? 0)
      return b.cost_variance - a.cost_variance
    })

  const usd = (n: number) => `$${n.toFixed(2)}`
  const alertCount = products.filter((p) => p.price_alert || p.negotiation_alert || p.cogs_alert).length
  const priceAlerts = products.filter((p) => p.price_alert).length
  const negotiateAlerts = products.filter((p) => p.negotiation_alert).length
  const cogsAlerts = products.filter((p) => p.cogs_alert).length
  const inRange = products.filter(isOnTarget).length
  // Average breakeven ROAS, weighted by units sold (what our ad spend actually has to beat).
  const beRows = products.map((p) => ({ q: p.total_qty, be: beRoasOf(p.store, p.cogs_pct, feeSettings) })).filter((x) => x.be != null && x.q > 0)
  const beQty = beRows.reduce((a, x) => a + x.q, 0)
  const avgBe = beQty > 0 ? beRows.reduce((a, x) => a + (x.be as number) * x.q, 0) / beQty : null

  return (
    <PageShell
      supplierNote="shipgoods-only"
      title="Supplier Costs"
      breadcrumb="Finance → Supplier Costs"
      description="COGS (what we pay the supplier) per product, from ShipGoods. Goal: COGS is 28–32% of the sale price. Check the alerts below and act on them."
      stats={[
        { label: "Products", value: summary ? String(summary.products_tracked) : "—", sub: "Click to see all", onClick: () => { showAll(); jump() } },
        { label: "Avg COGS per unit (USD)", value: summary ? usd(summary.avg_cogs_unit) : "—" },
        { label: "COGS% on target", value: loading ? "—" : `${inRange}/${products.filter((p) => p.cogs_pct !== null).length}`, sub: hint(onlyTarget), active: onlyTarget, onClick: () => { showAll(); if (!onlyTarget) { setOnTarget(true); jump() } } },
        { label: "COGS% alerts", value: loading ? "—" : String(cogsAlerts), color: cogsAlerts > 0 ? "var(--red)" : undefined, sub: hint(onlyCogs), active: onlyCogs, onClick: () => { showAll(); if (!onlyCogs) { setFilterAlerts({ mode: "include", values: ["cogs"] }); jump() } } },
        { label: "Break-even ROAS (avg)", value: loading ? "—" : fmtBe(avgBe), sub: sortBy === "cogs_pct" ? "products that sell more count more · Sorted by highest COGS% · click again to reset" : "products that sell more count more · Click to sort by highest COGS% (highest break-even)", active: sortBy === "cogs_pct", onClick: () => { if (sortBy === "cogs_pct") setSortBy("qty"); else { setSortBy("cogs_pct"); jump() } } },
      ]}
      actions={
        <Button onClick={() => fetchData()} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <RelatedPages links={[
        { label: "COGS Invoices", href: "/cogs-invoices" },
        { label: "Profit & Loss", href: "/profit-loss" },
        { label: "Quality Checks", href: "/quality-checks" },
      ]} />
      <FixBanner />
      {/* Every product above 32% COGS as its own issue (Blinky left out: stopped 26 Nov) */}
      {!loading && issues.length > 0 && (
        <Panel
          title={openIssues.length ? `${openIssues.length} ${openIssues.length === 1 ? "product" : "products"} with COGS above 32%` : "COGS above 32%: all done"}
          sub="One line per product. Tick it here and it is also ticked in the to-do list (and the other way round). It comes back if a new variant goes above 32%."
          right={
            <Link href="/calendar" className="text-[11.5px] font-semibold whitespace-nowrap px-2 py-0.5 rounded-md" style={{ background: "rgba(10,132,255,0.15)", color: "#64b5ff" }}>
              To-do list →
            </Link>
          }
          className="mb-4"
        >
          {supplierMessage && (
            <div className="rounded-lg px-3 py-2 mb-2" style={{ background: "rgba(10,132,255,0.08)", border: "1px solid rgba(10,132,255,0.2)" }}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[12.5px] font-semibold flex-1" style={{ color: "var(--text)" }}>
                  Message for the supplier: ask for a lower price on {openIssues.length} {openIssues.length === 1 ? "product" : "products"}
                </span>
                <button type="button" onClick={() => setShowMessage(!showMessage)} className="text-[11.5px] font-semibold" style={{ color: "#64b5ff" }}>
                  {showMessage ? "Hide" : "Show"}
                </button>
                <button type="button" onClick={copyMessage} className="text-[11.5px] font-semibold px-2 py-0.5 rounded-md" style={{ background: "rgba(10,132,255,0.2)", color: "#cfe6ff" }}>
                  {copied ? "Copied ✓" : "Copy message"}
                </button>
                <button
                  type="button"
                  onClick={toggleMessageSent}
                  className="flex items-center gap-1 text-[11.5px] font-semibold px-2 py-0.5 rounded-md"
                  style={{
                    background: messageSent ? "rgba(48,209,88,0.15)" : "rgba(255,255,255,0.06)",
                    color: messageSent ? "var(--green)" : "var(--text-muted)",
                    border: `1px solid ${messageSent ? "rgba(48,209,88,0.3)" : "rgba(255,255,255,0.1)"}`,
                  }}
                >
                  <span className="inline-flex items-center justify-center w-3 h-3 rounded-sm" style={{
                    border: `1.5px solid ${messageSent ? "var(--green)" : "rgba(255,255,255,0.25)"}`,
                    background: messageSent ? "rgba(48,209,88,0.2)" : "transparent",
                  }}>
                    {messageSent && (
                      <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </span>
                  {messageSent ? "Sent" : "Mark as sent"}
                </button>
              </div>
              <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>
                This message changes when the list changes. Target price = the unit price that gives 30% COGS at today&apos;s sale price. When the supplier answers, tick the product below. It then leaves the message.
              </div>
              {showMessage && (
                <textarea
                  readOnly
                  value={supplierMessage}
                  rows={Math.min(18, supplierMessage.split("\n").length + 1)}
                  className="w-full mt-2 rounded-md p-2 text-[12.5px] font-mono"
                  style={{ background: "rgba(0,0,0,0.2)", color: "var(--text)", border: "1px solid rgba(255,255,255,0.08)" }}
                  onFocus={(e) => e.currentTarget.select()}
                />
              )}
            </div>
          )}
          <div className="space-y-1.5">
            {[...openIssues, ...(showDoneIssues ? doneIssues : [])].map((i) => {
              const done = doneKeys.has(i.key)
              return (
                <div
                  key={i.key}
                  className="rounded-lg px-3 py-2"
                  style={{
                    background: i.priority === "high" && !done ? "rgba(255,69,58,0.06)" : "rgba(255,255,255,0.02)",
                    borderLeft: `2px solid ${i.priority === "high" && !done ? "#ff453a" : "rgba(255,255,255,0.08)"}`,
                    opacity: done ? 0.5 : 1,
                  }}
                >
                  <div className="flex items-start gap-2">
                    <button
                      onClick={() => setIssueDone(i.key, i.title, !done)}
                      aria-label={done ? `Mark "${i.title}" as not done` : `Mark "${i.title}" as done`}
                      className="shrink-0 w-4 h-4 mt-[2px] rounded flex items-center justify-center"
                      style={{ border: `1.5px solid ${done ? "var(--green)" : "rgba(255,255,255,0.25)"}`, background: done ? "rgba(48,209,88,0.2)" : "transparent" }}
                    >
                      {done && (
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </button>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {links[i.key] ? (
                          <a href={links[i.key]} target="_blank" rel="noopener noreferrer" className="text-[12.5px] font-semibold hover:underline" style={{ color: "var(--text)", textDecoration: done ? "line-through" : undefined }} title="Open the product in the store">
                            {i.title} ↗
                          </a>
                        ) : (
                          <span className="text-[12.5px] font-semibold" style={{ color: "var(--text)", textDecoration: done ? "line-through" : undefined }}>{i.title}</span>
                        )}
                        <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{i.store}</span>
                        {i.priority === "high" && !done && <Badge tone="red">above 40%</Badge>}
                      </div>
                      <div className="text-[11.5px] mt-0.5 leading-relaxed" style={{ color: "var(--text-muted)" }}><b>Why:</b> {i.why}</div>
                      <div className="text-[11.5px] leading-relaxed" style={{ color: "var(--text)" }}><b>Fix:</b> {i.fix}</div>
                      {i.store && (() => {
                        const pk = paKey(i.store, i.title.replace(/^COGS [\d.]+%:\s*/, ""))
                        const sg = paSugs?.get(pk)
                        const ud = udPrices.get(pk)
                        const google = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"].includes(i.store)
                        const wait = sg?.cooldown_until && new Date(sg.cooldown_until) > new Date() ? new Date(sg.cooldown_until).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null
                        return (
                          <div className="text-[11.5px] leading-relaxed mt-0.5" style={{ color: "var(--text-muted)" }}>
                            <b style={{ color: "var(--text)" }}>Product Actions:</b>{" "}
                            {paSugs === null ? (paError ? `couldn't load (${paError})` : "loading…")
                              : sg ? (
                                <Link href="/product-actions?tab=prices" className="font-semibold hover:underline" style={{ color: "#64b5ff" }}>
                                  {sg.rule}: {sg.current_price.toFixed(2)} → {sg.suggested_price.toFixed(2)}{wait ? ` (ready ${wait}, 7 days after the last change)` : " (ready to approve)"} →
                                </Link>
                              )
                              : google ? (ud
                                ? `no raise: Product Actions works from the USAdrop price ($${ud.toFixed(2)}, not this ShipGoods cost) and suggests no raise at today's price.`
                                : <>no raise yet: no USAdrop price for this product. <Link href="/quotations" className="font-semibold hover:underline" style={{ color: "#64b5ff" }}>Get it quoted →</Link></>)
                              : "no COGS price rule for this store (Product Actions only raises Google-store prices on COGS)."}
                          </div>
                        )
                      })()}
                    </div>
                    {!done && i.store && (
                      <button type="button" onClick={() => showIssue(i.store!)} className="shrink-0 text-[11.5px] font-semibold whitespace-nowrap" style={{ color: "#64b5ff" }}>
                        Show in table
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
            {doneIssues.length > 0 && (
              <button type="button" className="text-[11.5px] font-medium px-1" style={{ color: "#64b5ff" }} onClick={() => setShowDoneIssues(!showDoneIssues)}>
                {showDoneIssues ? "Hide done" : `Show ${doneIssues.length} done`}
              </button>
            )}
          </div>
        </Panel>
      )}
      {/* Alerts banner */}
      {!loading && alertCount > 0 && (
        <Panel title={`${alertCount} ${alertCount !== 1 ? "products need" : "product needs"} action`} sub="Click a label to see only those products." className="mb-4">
          <div className="flex flex-wrap gap-2">
            {cogsAlerts > 0 && (
              <button type="button" onClick={() => setFilterAlerts({ mode: "include", values: ["cogs"] })}>
                <Badge tone="red">
                  {summary?.cogs_above_32 ?? 0} above 32% · {summary?.cogs_below_28 ?? 0} below 28%: check the price
                </Badge>
              </button>
            )}
            {priceAlerts > 0 && (
              <button type="button" onClick={() => setFilterAlerts({ mode: "include", values: ["price"] })}>
                <Badge tone="amber">
                  {priceAlerts} price{priceAlerts !== 1 ? "s" : ""} not matching the quote: ask the supplier
                </Badge>
              </button>
            )}
            {negotiateAlerts > 0 && (
              <button type="button" onClick={() => setFilterAlerts({ mode: "include", values: ["negotiate"] })}>
                <Badge tone="blue">
                  {negotiateAlerts} product{negotiateAlerts !== 1 ? "s" : ""}: ask for a volume discount
                </Badge>
              </button>
            )}
          </div>
        </Panel>
      )}

      {/* Filters */}
      <div id="supplier-table" />
      <FilterBar
        right={
          <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
            {filtered.length} products
          </span>
        }
      >
        <FilterSelect label="Store" options={stores} value={filterStore} onChange={setFilterStore} />
        {onTarget && <button type="button" onClick={() => setOnTarget(false)} className="text-[11.5px] underline" style={{ color: "var(--text-dim)" }}>Only COGS% on target · show all</button>}
        <FilterSelect
          label="Alerts"
          options={[
            { value: "cogs", label: "COGS% off target" },
            { value: "price", label: "Price not matching quote" },
            { value: "negotiate", label: "Volume discount" },
            { value: "none", label: "No alerts" },
          ]}
          value={filterAlerts}
          onChange={setFilterAlerts}
        />
        <PillSelect
          label="Sort"
          value={sortBy}
          onChange={(v) => setSortBy(v as typeof sortBy)}
          options={[
            { value: "qty", label: "Quantity" },
            { value: "cogs", label: "Total COGS" },
            { value: "cogs_pct", label: "COGS%" },
            { value: "variance", label: "Cost changes most" },
          ]}
        />
      </FilterBar>

      {error && <Notice tone="error">Couldn&apos;t load supplier costs: {error}.</Notice>}

      {loading && products.length === 0 && <Loading>Loading supplier costs from ShipGoods…</Loading>}

      {/* Product cost table */}
      {!loading && filtered.length > 0 && (
        <Panel pad={false}>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Product</th>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Store</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Units (30 days)</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Sale price</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Avg cost (USD)</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>
                  COGS%
                  <span className="block text-[9.5px] font-normal normal-case tracking-normal" style={{ color: "var(--text-dim)" }}>target 28–32%</span>
                </th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }} title="Break-even ROAS. Formula: (1 + media buyer fee) ÷ (1 − COGS% − transaction fee). Google stores: 6% transaction fee. Meta stores: 2.9% transaction fee. Media buyer fee: the % of ad spend set per store in Store Settings (0 before its start date). Your ROAS must be above this to make profit.">
                  BE ROAS
                  <span className="block text-[9.5px] font-normal normal-case tracking-normal" style={{ color: "var(--text-dim)" }}>ROAS must be higher</span>
                </th>
                <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}>Status</th>
                <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p, i) => {
                const key = `${p.title}::${p.variant_title}::${p.store}`
                const isExpanded = expanded === key
                const badge = cogsBadge(p.cogs_pct)
                const hasAnyAlert = p.price_alert || p.negotiation_alert || p.cogs_alert
                return (
                  <tr key={i}
                    className="row-hover cursor-pointer"
                    style={ROW_BORDER}
                    onClick={() => setExpanded(isExpanded ? null : key)}>
                    <td className={TD}>
                      <div><ProductLink store={p.store} name={p.title} maxWidth={220} /></div>
                      {p.variant_title && <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{p.variant_title}</div>}
                      {isExpanded && (
                        <div className="mt-2 p-2 rounded-lg text-[11.5px] space-y-1" style={{ background: "rgba(255,255,255,0.02)" }}>
                          <div className="flex gap-4" style={{ color: "var(--text-muted)" }}>
                            <span>Orders: {p.orders}</span>
                            <span>Total COGS: {usd(p.total_cogs)}</span>
                            <span>Total revenue: {usd(p.total_sold)}</span>
                          </div>
                          <div className="flex gap-4" style={{ color: "var(--text-dim)" }}>
                            <span>Lowest – highest cost: {usd(p.min_cost)} – {usd(p.max_cost)}</span>
                            {p.quote_price !== null && <span>Quoted price: {usd(p.quote_price)}</span>}
                            <span>Last order: {p.last_order_date}</span>
                          </div>
                          {p.cogs_alert && (
                            <div className="mt-1 px-2 py-1 rounded" style={{ background: "rgba(255,69,58,0.08)", color: "var(--red)" }}>
                              {p.cogs_alert}
                            </div>
                          )}
                          {p.cogs_action && (
                            <div className="mt-1 px-2 py-1 rounded" style={{ background: "rgba(10,132,255,0.08)", color: "var(--accent)" }}>
                              Next step: {p.cogs_action}
                            </div>
                          )}
                          {p.price_alert && (
                            <div className="mt-1 px-2 py-1 rounded" style={{ background: "rgba(250,204,21,0.08)", color: "var(--orange)" }}>
                              {p.price_alert}
                            </div>
                          )}
                          {p.negotiation_alert && (
                            <div className="mt-1 px-2 py-1 rounded" style={{ background: "rgba(10,132,255,0.08)", color: "var(--accent)" }}>
                              {p.negotiation_alert}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{p.store}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{p.total_qty}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>
                      {p.sale_price > 0 ? `${p.sale_currency === "GBP" ? "£" : p.sale_currency === "EUR" ? "€" : p.sale_currency === "AUD" ? "A$" : "$"}${p.sale_price.toFixed(2)}` : "—"}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{usd(p.avg_cost)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: cogsColor(p.cogs_pct) }}>
                      {p.cogs_pct !== null ? `${p.cogs_pct.toFixed(1)}%` : "—"}
                    </td>
                    <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: "var(--text)" }}>{fmtBe(beRoasOf(p.store, p.cogs_pct, feeSettings))}</td>
                    <td className={`${TD} text-center`}>
                      {badge && (
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                      )}
                      {!badge && <span className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>—</span>}
                    </td>
                    <td className={`${TD} text-center`}>
                      <div className="flex items-center justify-center gap-1">
                        {p.cogs_alert && (
                          <Badge tone="red" title={p.cogs_action || p.cogs_alert}>COGS</Badge>
                        )}
                        {p.price_alert && (
                          <Badge tone="amber" title={p.price_alert}>Price</Badge>
                        )}
                        {p.negotiation_alert && (
                          <Badge tone="blue" title={p.negotiation_alert}>Discount</Badge>
                        )}
                        {!hasAnyAlert && <span className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>—</span>}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </Panel>
      )}

      {!loading && products.length > 0 && filtered.length === 0 && (
        <EmptyState title="No products match these filters">Clear the Store and Alerts filters to see all products.</EmptyState>
      )}

      {!loading && products.length === 0 && !error && (
        <EmptyState title="No supplier cost data from ShipGoods">
          Check that SHIPGOODS_TOKEN is set in the Vercel environment variables.
        </EmptyState>
      )}
    </PageShell>
  )
}
