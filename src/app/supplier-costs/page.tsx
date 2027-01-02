"use client"
import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { readCache, writeCache } from "@/lib/cached-state"
import Link from "next/link"
import { PageShell } from "@/components/PageShell"
import { useLiveReload } from "@/lib/live"
import { cogsHighTodos, cogsHighProducts, COGS_LIST_SKIP } from "@/lib/issue-todos"
import { beingFixed, changeRuns, changeWho, cogsToFix, ladderRuns, ladderWho, productWho } from "@/lib/cogs-open"
import { sameProduct, type Who } from "@/lib/product-match"
import { FixBanner } from "@/components/FixBanner"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue, passesAny } from "@/components/FilterSelect"
import { ProductLink } from "@/components/ProductLink"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { TRANSACTION_FEE_RATE, breakEvenRoas, storeLabel } from "@/lib/constants"
import { mediaBuyerRateNow, type FeeSettings } from "@/lib/fee-settings"
import { useFeeSettingsRead } from "@/lib/use-fee-settings"
import { tidyDay } from "@/lib/tidy-number"
import { reloadHeavy } from "@/lib/supplier-guards"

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
  cost_qty?: number // units with a known cost
  total_sold: number // shop currency
  sold_qty?: number // units in total_sold (USAdrop orders carry no sold price)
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
  cogs_unit?: number | null // USD: the USAdrop price for Google stores (null = not quoted), else the ShipGoods average
  cogs_source?: "usadrop" | "none" | "unread" | "shipgoods" // unread = USAdrop's prices couldn't be read this time
  price_now?: number // shop currency: live price (Google stores) or average sold
  price_now_live?: boolean
  not_live?: boolean // Google: not on sale in the store now, so no COGS%
  product_ids?: string[]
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

const shopSign = (c?: string) => (c === "GBP" ? "£" : c === "EUR" ? "€" : c === "AUD" ? "A$" : "$")

const LINK_CACHE = "pnl:supplier-costs-links"

const paKey = (store: string, title: string) => `${store}|${title.toLowerCase().replace(/[^a-z0-9]/g, "")}`

export default function SupplierCostsPage() {
  const { feeSettings, feeNotLoaded } = useFeeSettingsRead()
  const [products, setProducts] = useState<SupplierProduct[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [usadropErrors, setUsadropErrors] = useState<string[]>([]) // USAdrop orders or prices that couldn't be read
  const [unread, setUnread] = useState<Record<string, string | null>>({}) // those stores → when their shown lines were read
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

  // fresh = the Refresh button: reads ShipGoods and USAdrop now (20-30 s). Every other load takes the saved copy.
  const fetchData = useCallback(async (silent = false, fresh = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    try {
      const res = await fetch(fresh ? "/api/supplier-data?fresh=1" : "/api/supplier-data")
      // A server time-out answers with a plain-text page, not JSON: say so in words
      const text = await res.text()
      let data: { error?: string; products?: SupplierProduct[]; summary?: Summary | null; usadrop_errors?: string[]; usadrop_unread?: Record<string, string | null>; stale?: boolean; stale_error?: string; saved_at?: string } = {}
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error(res.status === 504 ? "ShipGoods took too long to answer. Try Refresh in a minute." : `The server answered with an error page (HTTP ${res.status}).`)
      }
      if (!res.ok) throw new Error(data.error || "Failed")
      setProducts(data.products || [])
      setSummary(data.summary || null)
      setUsadropErrors(data.usadrop_errors || [])
      setUnread(data.usadrop_unread || {})
      // Numbers from the last good read (ShipGoods failed just now): shown, with a note
      if (data.stale && !silent) setError(`Showing the last good read${data.saved_at ? ` (${new Date(data.saved_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})` : ""}: ShipGoods didn't answer just now (${data.stale_error || "error"}).`)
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
  type PaSug = { product_name: string; store: string; current_price: number; suggested_price: number; rule: string; rule_id?: string; cooldown_until: string | null; product_ids?: string[] }
  const [paSugs, setPaSugs] = useState<PaSug[] | null>(null) // null = not read (yet), also for the ladders
  const [paFailed, setPaFailed] = useState<string[]>([])
  const [udPrices, setUdPrices] = useState<Map<string, number>>(new Map())
  // Active Price Ladders (owner, 18 Dec 2026: "are they being fixed are they in price ladder in batch? make them then
  // orange if there getting worked on"): a product on a ladder gets no new Product Actions card, the ladder steps it
  type PaLadder = { store: string; product_name: string; status: string; current_price: number; next_price: number | null; target_price: number | null; is_last: boolean; can_advance: boolean; product_id?: string }
  const [paLadders, setPaLadders] = useState<PaLadder[] | null>(null)
  const readOk = (name: string, ok: boolean) => setPaFailed((xs) => [...xs.filter((x) => x !== name), ...(ok ? [] : [name])])
  // Read again with the live reload too (they stayed as they were when the page opened). silent = live reload: a failed
  // read keeps what's on the page and shows no message (audit, 22 Dec 2026)
  const loadStatus = useCallback((silent = false) => Promise.all([
    fetch("/api/price-ladder", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (j.error || !Array.isArray(j.ladders)) throw new Error("no list")
        setPaLadders((j.ladders as PaLadder[]).filter(ladderRuns))
        readOk("Price Ladder", true)
      })
      .catch(() => { if (!silent) readOk("Price Ladder", false) }),
    fetch("/api/price-suggestions", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (j.error || !Array.isArray(j.suggestions)) throw new Error(String(j.error || "no list"))
        // Raises and cuts (a cut: COGS under 28% on a quote from 18 Dec on)
        setPaSugs((j.suggestions as PaSug[]).filter(changeRuns))
        readOk("Product Actions", true)
      })
      .catch(() => { if (!silent) readOk("Product Actions", false) }),
    fetch("/api/usadrop-prices", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => { if (Array.isArray(j.prices)) setUdPrices(new Map((j.prices as { store: string; title: string | null; price_usd: number }[]).filter((r) => r.title).map((r) => [paKey(r.store, r.title!), Number(r.price_usd)]))) })
      .catch(() => {}),
  ]), [])
  useEffect(() => { loadStatus() }, [loadStatus])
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
  useLiveReload((reason) => Promise.all([fetchData(true), loadDone(), reloadHeavy(reason) ? loadStatus(true) : null]))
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
  // High-COGS products (for the store page links in the issue titles)
  const highProducts = useMemo(() => cogsHighProducts(products).filter((p) => !COGS_LIST_SKIP.has(p.store)), [products])
  // The ladder and the price change of a product: found by its Shopify id, so a renamed product keeps them (cogs-open.ts)
  const fixOf = (who: Who) => ({ ld: paLadders?.find((l) => sameProduct(ladderWho(l), who)), sg: paSugs?.find((x) => sameProduct(changeWho(x), who)) })
  const fixes = useMemo(() => new Map(highProducts.map((p) => [p.key, fixOf(productWho(p))])), [highProducts, paLadders, paSugs]) // eslint-disable-line react-hooks/exhaustive-deps
  // The ones nothing is fixing: the number in the title, in the menu and on the to-do list. null = not known yet
  const toFix = useMemo(() => {
    const fixing = beingFixed(paLadders, paSugs)
    return fixing && new Set(cogsToFix(products, fixing).map((t) => t.key))
  }, [products, paLadders, paSugs])
  // Store page link per high-COGS product (looked up in Shopify), for the message and the issue titles
  // Remembered for a day in this browser (owner, 17 Dec 2026 "more smooth": every visit looked up ~50 links in Shopify)
  const [links, setLinks] = useState<Record<string, string>>({})
  const linkAsked = useRef(new Set<string>()) // look each product up once, not again on every live reload
  useEffect(() => {
    const saved = () => {
      const c = readCache<{ at: number; links: Record<string, string> }>(LINK_CACHE)
      return c && Date.now() - c.at < 86_400_000 ? c : { at: Date.now(), links: {} as Record<string, string> }
    }
    const known = saved().links
    if (Object.keys(known).length) setLinks((m) => ({ ...known, ...m }))
    highProducts.forEach((p) => {
      if (linkAsked.current.has(p.key) || known[p.key]) return
      linkAsked.current.add(p.key)
      const q = new URLSearchParams({ store: p.store, title: p.title, format: "json" })
      fetch(`/api/product-link?${q}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!j?.url) return
          setLinks((m) => ({ ...m, [p.key]: j.url }))
          const c = saved()
          writeCache(LINK_CACHE, { at: c.at, links: { ...c.links, [p.key]: j.url } })
        })
        .catch(() => {})
    })
  }, [highProducts])
  // Google products sold in the last 30 days without a USAdrop price (one per product)
  const unquoted = useMemo(() => {
    const seen = new Map<string, SupplierProduct>()
    for (const p of products) if (p.cogs_source === "none" && !seen.has(`${p.store}|${p.title.trim()}`)) seen.set(`${p.store}|${p.title.trim()}`, p)
    return Array.from(seen.values())
  }, [products])
  // "Carter & Collins (14:05)": stores that couldn't be read now, with the time of the lines shown
  const oldLines = Object.entries(unread).flatMap(([s, at]) => (at ? [`${storeLabel(s)} (${new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})`] : []))
  // What nobody is fixing comes first: that is what the title counts
  const openIssues = issues.filter((i) => !doneKeys.has(i.key)).sort((a, b) => Number(!!toFix?.has(b.key)) - Number(!!toFix?.has(a.key)))
  const openToFix = toFix && openIssues.filter((i) => toFix.has(i.key)).length
  const doneIssues = issues.filter((i) => doneKeys.has(i.key))
  // The sidebar shows this same number (owner, 18 Dec 2026: list said 32, sidebar 37)
  useEffect(() => {
    if (!loading && openToFix != null) window.dispatchEvent(new CustomEvent("supplier-cogs-count", { detail: openToFix }))
  }, [loading, openToFix])
  const showIssue = (store: string) => {
    setFilterStore({ mode: "include", values: [store] })
    setFilterAlerts({ mode: "include", values: ["cogs"] })
    setSortBy("cogs_pct")
    document.getElementById("supplier-table")?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  const isOnTarget = (p: SupplierProduct) => p.cogs_pct !== null && p.cogs_pct >= 28 && p.cogs_pct <= 32
  // Tiles are numbers only (owner, 17 Dec 2026): their filters live in the filter row (Store, Show, Alerts, Sort)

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
  // Above 32% has its own list right above, with what is being fixed already: not counted here a second time (owner, 2 Jan 2027)
  const alertCount = products.filter((p) => p.price_alert || p.negotiation_alert || (p.cogs_alert && !(toFix && (p.cogs_pct ?? 0) > 32))).length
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
      title="Supplier Costs"
      breadcrumb="Finance → Supplier Costs"
      description="COGS (what we pay the supplier) per product. Google stores: the USAdrop price against today's live price (the same as Product Actions); Lumé: ShipGoods. Goal: COGS is 28–32% of the price. Check the alerts below and act on them."
      stats={[
        { label: "Products", value: summary ? String(summary.products_tracked) : "—" },
        { label: "Avg COGS per unit", value: summary ? usd(summary.avg_cogs_unit) : "—", sub: "in USD" },
        { label: "COGS% on target", value: loading ? "—" : `${inRange}/${products.filter((p) => p.cogs_pct !== null).length}` },
        { label: "COGS% alerts", value: loading ? "—" : String(cogsAlerts), color: cogsAlerts > 0 ? "var(--red)" : undefined },
        { label: "Break-even ROAS (avg)", value: loading ? "—" : fmtBe(avgBe), sub: "products that sell more count more" },
      ]}
      actions={
        <Button onClick={() => fetchData(false, true)} disabled={loading} title="Reads ShipGoods and USAdrop now, about 30 seconds">
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      {/* one place: COGS Invoices, Profit & Loss and Quality Checks are in the sidebar (owner, 17 Dec 2026) */}
      <FixBanner />
      {/* Every Google product above 32% COGS as its own issue (Blinky left out: stopped 26 Nov; Lumé left out: 17 Dec) */}
      {/* One short line per product (owner, 18 Dec 2026: "simplify the text its to much text ... everything should always
          be in one line"): % · product · store · where its fix is · Show. The details (variants, prices) are on hover. */}
      {(issues.length > 0 || unquoted.length > 0) && (
        <Panel
          title={openToFix ? `${openToFix} ${openToFix === 1 ? "product" : "products"} above 32% COGS that nothing is fixing` : openToFix == null ? "COGS above 32%" : openIssues.length ? "COGS above 32%: every product is being fixed" : "COGS above 32%: all done"}
          sub="Product Actions raises each to 28-32% COGS (Kevin's steps). Hover a line for details."
          className="mb-4"
        >
          {unquoted.length > 0 && (
            <div
              className="py-1 text-[12.5px] whitespace-nowrap overflow-hidden text-ellipsis"
              style={{ color: "var(--text-muted)" }}
              title={unquoted.map((p) => `${p.title.trim()} (${storeLabel(p.store)})`).join("\n")}
            >
              <b style={{ color: "var(--text)" }}>{unquoted.length} Google {unquoted.length === 1 ? "product has" : "products have"} no USAdrop price</b>: no COGS% yet, so no raise. Hover to see them.
            </div>
          )}
          {paFailed.length > 0 && openToFix == null && (
            <div className="py-1 text-[12.5px]" style={{ color: "var(--orange)" }}>{paFailed.join(" and ")} didn&apos;t load, so it isn&apos;t known what is being fixed. Reload to try again.</div>
          )}
          {openToFix != null && openIssues.length > 0 && (() => {
            const google = openIssues.filter((i) => i.store && !COGS_LIST_SKIP.has(i.store))
            const when = new Map<string, number>()
            const none = openToFix
            let now = 0, onLadder = 0
            for (const i of google) {
              const { ld, sg } = fixes.get(i.key) || {}
              if (ld) { onLadder++; continue }
              if (!sg) continue
              const d = sg.cooldown_until && new Date(sg.cooldown_until) > new Date() ? sg.cooldown_until.slice(0, 10) : null
              if (!d) now++
              else when.set(d, (when.get(d) || 0) + 1)
            }
            const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
            const parts = [onLadder ? `${onLadder} on a Price Ladder` : "", now ? `${now} ready now` : "", ...Array.from(when.entries()).sort().map(([d, n]) => `${n} on ${day(d)}`)].filter(Boolean)
            return (
              <div className="py-1 mb-1.5 text-[12.5px] whitespace-nowrap overflow-hidden text-ellipsis" style={{ color: "var(--text-muted)" }}>
                <b style={{ color: "var(--text)" }}>{google.length - none} being fixed</b>{none ? <> · <b style={{ color: "var(--text)" }}>{none} not yet</b></> : ""} · {parts.join(" · ")} ·{" "}
                <Link href="/product-actions" className="hover:underline" style={{ color: "#64b5ff" }}>Product Actions →</Link>
              </div>
            )
          })()}
          <div>
            {[...openIssues, ...(showDoneIssues ? doneIssues : [])].map((i) => {
              const done = doneKeys.has(i.key)
              const name = i.title.replace(/^COGS [\d.]+%:\s*/, "")
              const pct = (i.title.match(/^COGS ([\d.]+)%/) || [])[1] || ""
              const ik = i.store ? paKey(i.store, name) : ""
              const { sg, ld } = fixes.get(i.key) || {}
              const ud = udPrices.get(ik)
              // Orange = being fixed: on a Price Ladder, or a raise lined up in Product Actions (ready or waiting its 7 days)
              const fixing = !!i.store && (!!ld || !!sg)
              const tone = done ? null : fixing ? "orange" : "red"
              const color = tone === "orange" ? "var(--orange)" : tone === "red" ? "#ff453a" : "var(--text-dim)"
              const wait = sg?.cooldown_until && new Date(sg.cooldown_until) > new Date() ? new Date(sg.cooldown_until).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null
              const google = !!i.store && ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"].includes(i.store)
              const status = ld ? `Ladder: now ${ld.current_price.toFixed(2)}${ld.next_price != null ? `, next ${ld.next_price.toFixed(2)}` : ""}`
                : paSugs === null || paLadders === null ? (paFailed.length ? `${paFailed[0]} didn't load` : "loading…")
                : sg ? `${sg.current_price.toFixed(2)} → ${sg.suggested_price.toFixed(2)} · ${wait ? `ready ${wait}` : "ready now"}`
                : google ? (ud ? "no raise at today's price" : "no USAdrop price") : "no price rule"
              return (
                <div
                  key={i.key}
                  className="py-2 flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-0.5 whitespace-nowrap text-[12.5px]"
                  style={{ ...ROW_BORDER, opacity: done ? 0.5 : 1 }}
                  title={`${i.why}${ld && ld.target_price != null ? ` Price Ladder ends at ${ld.target_price.toFixed(2)}.` : ""}`}
                >
                  <button
                    onClick={() => setIssueDone(i.key, i.title, !done)}
                    aria-label={done ? `Mark "${i.title}" as not done` : `Mark "${i.title}" as done`}
                    className="shrink-0 w-4 h-4 rounded flex items-center justify-center"
                    style={{ border: `1.5px solid ${done ? "var(--green)" : "rgba(255,255,255,0.25)"}`, background: done ? "rgba(48,209,88,0.2)" : "transparent" }}
                  >
                    {done && (
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </button>
                  <span className="shrink-0 w-12 text-right tabular-nums font-semibold" style={{ color }}>{pct}%</span>
                  {links[i.key] ? (
                    <a href={links[i.key]} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 overflow-hidden text-ellipsis font-medium hover:underline" style={{ color: "var(--text)", textDecoration: done ? "line-through" : undefined }}>
                      {name}
                    </a>
                  ) : (
                    <span className="min-w-0 flex-1 overflow-hidden text-ellipsis font-medium" style={{ color: "var(--text)", textDecoration: done ? "line-through" : undefined }}>{name}</span>
                  )}
                  <span className="order-last sm:order-none w-full sm:w-auto pl-[76px] sm:pl-0 flex flex-wrap sm:flex-nowrap items-center gap-x-3 sm:shrink-0">
                  <span className="shrink-0 text-[11.5px]" style={{ color: "var(--text-dim)" }}>{storeLabel(i.store)}</span>
                  {ld || sg ? (
                    <Link href={ld ? "/price-ladder" : "/product-actions?tab=prices"} className="shrink-0 font-medium hover:underline tabular-nums" style={{ color: "var(--text-muted)" }}>{status} →</Link>
                  ) : (
                    <span className="shrink-0 tabular-nums" style={{ color: "var(--text-muted)" }}>{status}</span>
                  )}
                  </span>
                  {!done && i.store && (
                    <button type="button" onClick={() => showIssue(i.store!)} className="shrink-0 text-[11.5px] font-semibold" style={{ color: "#64b5ff" }}>
                      Show
                    </button>
                  )}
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
      {alertCount > 0 && (
        // one place: these labels no longer filter; the Alerts filter in the filter row does (owner, 17 Dec 2026)
        <Panel title={`${alertCount} ${alertCount !== 1 ? "products need" : "product needs"} action`} sub="Use the Alerts filter below to see only these." className="mb-4">
          <div className="space-y-1.5 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
            {[
              toFix
                ? !!summary?.cogs_below_28 && ["var(--red)", `${summary.cogs_below_28} product${summary.cogs_below_28 === 1 ? "" : "s"} below 28% COGS: check the price`]
                : cogsAlerts > 0 && ["var(--red)", `${summary?.cogs_above_32 ?? 0} product${summary?.cogs_above_32 === 1 ? "" : "s"} above 32% · ${summary?.cogs_below_28 ?? 0} below 28%: check the price`],
              priceAlerts > 0 && ["var(--orange)", `${priceAlerts} price${priceAlerts !== 1 ? "s" : ""} not matching the quote: ask the supplier`],
              negotiateAlerts > 0 && ["var(--blue)", `${negotiateAlerts} product${negotiateAlerts !== 1 ? "s" : ""}: ask for a volume discount`],
            ].map((l) => l && <div key={l[1]} className="flex items-center gap-2.5"><span aria-hidden className="w-2 h-2 rounded-full shrink-0" style={{ background: l[0] }} />{l[1]}</div>)}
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
        {/* one place: "COGS% on target" was a tile click; now this filter (owner, 17 Dec 2026) */}
        <PillSelect
          label="Show"
          value={onTarget ? "ontarget" : "all"}
          onChange={(v) => setOnTarget(v === "ontarget")}
          options={[
            { value: "all", label: "All products" },
            { value: "ontarget", label: "COGS% on target (28–32%)" },
          ]}
        />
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

      {feeNotLoaded && <Notice tone="warning">Media buyer fee not loaded, so break-even ROAS is without it.</Notice>}

      {usadropErrors.length > 0 && <Notice tone="warning">Not read: {usadropErrors.join("; ")}. {oldLines.length ? `Shown from the last good read: ${oldLines.join(", ")}.` : ""} {oldLines.length < Object.keys(unread).length || !oldLines.length ? "Products or prices may be missing." : ""}</Notice>}

      {loading && products.length === 0 && <Loading>Loading supplier costs…</Loading>}

      {/* Product cost table */}
      {filtered.length > 0 && (
        <Panel pad={false}>
          <table className="w-full text-[12.5px] table-tight">
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Product</th>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}>Store</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Units (30 days)</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}>Sale price</th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }} title="Google stores: the USAdrop price. Lumé: the ShipGoods average.">COGS (USD)</th>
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
                      <div><ProductLink store={p.store} name={p.title} maxWidth={290} /></div>
                      {p.variant_title && <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{p.variant_title}</div>}
                      {isExpanded && (
                        <div className="mt-2 p-2 rounded-lg text-[11.5px] space-y-1" style={{ background: "rgba(255,255,255,0.02)" }}>
                          <div className="flex gap-4" style={{ color: "var(--text-muted)" }}>
                            <span>Orders: {p.orders}</span>
                            <span>Total COGS: {p.cost_qty === 0 ? "—" : usd(p.total_cogs)}{p.cost_qty != null && p.cost_qty > 0 && p.cost_qty < p.total_qty ? ` (${p.cost_qty} of ${p.total_qty} units have a price)` : ""}</span>
                            {(p.sold_qty ?? p.total_qty) === p.total_qty && <span>Total revenue: {shopSign(p.sale_currency)}{p.total_sold.toFixed(2)}</span>}
                          </div>
                          <div className="flex gap-4" style={{ color: "var(--text-dim)" }}>
                            <span>Lowest – highest cost: {p.cost_qty === 0 ? "—" : `${usd(p.min_cost)} – ${usd(p.max_cost)}`}</span>
                            {p.quote_price !== null && <span>Quoted price: {usd(p.quote_price)}</span>}
                            <span>Last order: {tidyDay(p.last_order_date)}</span>
                          </div>
                          {p.cogs_alert && (
                            <div className="mt-1" style={{ color: "var(--red)" }}>
                              {p.cogs_alert}
                            </div>
                          )}
                          {p.cogs_action && (
                            <div className="mt-1" style={{ color: "var(--accent)" }}>
                              Next step: {p.cogs_action}
                            </div>
                          )}
                          {p.price_alert && (
                            <div className="mt-1" style={{ color: "var(--orange)" }}>
                              {p.price_alert}
                            </div>
                          )}
                          {p.negotiation_alert && (
                            <div className="mt-1" style={{ color: "var(--accent)" }}>
                              {p.negotiation_alert}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className={`${TD} text-[11.5px] whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{storeLabel(p.store)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{p.total_qty}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>
                      {p.not_live ? <span style={{ color: "var(--text-dim)" }} title="Not on sale in the store now, so it has no COGS%">not live</span> : (p.price_now ?? p.sale_price) > 0 ? `${shopSign(p.sale_currency)}${(p.price_now ?? p.sale_price).toFixed(2)}` : "—"}
                      {p.price_now_live && <div className="text-[10px]" style={{ color: "var(--text-dim)" }}>live</div>}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>
                      {p.cogs_source === "none" || p.cogs_source === "unread" ? <span style={{ color: "var(--orange)" }}>{p.cogs_source === "none" ? "no USAdrop price" : "price not read"}</span> : usd(p.cogs_unit ?? p.avg_cost)}
                      {p.cogs_source === "usadrop" && <div className="text-[10px]" style={{ color: "var(--text-dim)" }}>USAdrop</div>}
                    </td>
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
                        {/* Where the COGS fix is (owner, 18 Dec 2026: "are all these automatic being pushed to product
                            actions?"): orange = being fixed (Price Ladder steps, or a Product Actions card), red = nothing yet */}
                        {p.cogs_alert && (() => {
                          const { ld, sg } = fixOf({ store: p.store, name: p.title, ids: p.product_ids || [] })
                          if (ld) return <Link href="/price-ladder"><Badge tone="amber" title={`Price Ladder: now ${ld.current_price.toFixed(2)}${ld.next_price != null ? `, next ${ld.next_price.toFixed(2)}` : ""}${ld.target_price != null ? `, ends at ${ld.target_price.toFixed(2)}` : ""}`}>Ladder</Badge></Link>
                          if (sg) return <Link href="/product-actions?tab=prices"><Badge tone="amber" title={`${sg.rule}: ${sg.current_price.toFixed(2)} → ${sg.suggested_price.toFixed(2)}${sg.cooldown_until && new Date(sg.cooldown_until) > new Date() ? `, ready ${sg.cooldown_until.slice(0, 10)}` : ", ready now"}`}>Product Actions</Badge></Link>
                          return <Badge tone="red" title={p.cogs_action || p.cogs_alert}>COGS</Badge>
                        })()}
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
