"use client"
import { useEffect, useMemo, useState } from "react"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { PageShell } from "@/components/PageShell"
import { FixBanner } from "@/components/FixBanner"
import { FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Notice, Loading, EmptyState, SectionLabel, TH, TD } from "@/components/ui"
import { SHOPIFY_STORES, STORE_COLORS } from "@/lib/constants"
import { STORE_CURRENCY } from "@/lib/currency"
import { useLiveReload } from "@/lib/live"
import { buildAlerts, productStatuses, alertState, LIFE_FROM, type AlertInput, type ProductFacts } from "@/lib/product-alerts"
import { FeedLimitBar } from "@/components/FeedLimitBar"
import { useChangeFacts, PriorityCell, whenByRoom, PRIORITY_HELP } from "@/components/ChangePriority"
import { scoreChange, factKey, type Priority } from "@/lib/change-priority"

interface CatalogProduct {
  product_name: string
  store: string
  cogs_usd: number | null
  retail_price: number | null
  cog_pct: number | null
  units_sold: number
  sales_revenue: number
  cogs_source: "usadrop" | "shipgoods" | "sheet" | "quote" | "catalog" | "estimate" | "none"
  ad_spend: number | null
  roas: number | null
  be_roas: number | null
  product_ids: string[]
  // From the catalog API: revenue − COGS − ad spend − media buyer fee − transaction fee (store currency)
  profit: number | null
  margin: number | null
  margin_basis: "net" | "before_ads" | null
  // Same money in EUR from the catalog API (shown here; the rules keep using store currency)
  eur?: { revenue: number; ad_spend: number | null; profit: number | null }
}

interface StoreSummary {
  store: string
  revenue: number
  ad_spend: number
  roas: number | null
  be_roas: number | null
  product_level_spend: boolean
  spend_threshold: number
  currency: string
}

type Verdict = "scale" | "live" | "review" | "price" | "draft" | "new" | "done"

interface RatedProduct extends CatalogProduct {
  verdict: Verdict
  rule: string
  tip?: PriceTip
}

// Badge colours follow STYLE.md: red = must fix, amber = check, green = good, blue = info, grey = no data.
const VERDICT_META: Record<Verdict, { label: string; color: string; bg: string; tone: "green" | "blue" | "amber" | "red" | "grey" }> = {
  scale: { label: "Scale", color: "#4ade80", bg: "rgba(74,222,128,0.12)", tone: "green" },
  live: { label: "Live", color: "#60a5fa", bg: "rgba(96,165,250,0.12)", tone: "blue" },
  review: { label: "Review", color: "#fbbf24", bg: "rgba(251,191,36,0.12)", tone: "amber" },
  price: { label: "Raise price", color: "#fb923c", bg: "rgba(251,146,60,0.12)", tone: "amber" },
  draft: { label: "Draft", color: "#ff453a", bg: "rgba(255,69,58,0.12)", tone: "red" },
  new: { label: "New", color: "var(--text-muted)", bg: "rgba(255,255,255,0.05)", tone: "grey" },
  done: { label: "Done", color: "var(--text-muted)", bg: "rgba(255,255,255,0.05)", tone: "grey" },
}

const SYM: Record<string, string> = { EUR: "€", GBP: "£", USD: "$", AUD: "A$" }
const money = (n: number, cur: string) => `${SYM[cur] || cur + " "}${n.toFixed(n >= 100 ? 0 : 2)}`
const x = (r: number | null) => (r == null ? "—" : `${r.toFixed(2)}x`)

const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)

type SortKey = "priority" | "product" | "store" | "verdict" | "units" | "revenue" | "spend" | "roas" | "be_roas" | "margin"
const VERDICT_ORDER: Record<Verdict, number> = { draft: 0, price: 1, review: 2, live: 3, scale: 4, new: 5, done: 6 }

// A price increase on Price Suggestions for this product (key "store|product")
type PriceTip = { current_price: number; suggested_price: number; change_pct: number; rule: string; cooldown_until: string | null }

async function loadWindow(from: string, to: string) {
  const res = await fetch(`/api/product-catalog?store=all&from=${from}&to=${to}`)
  const json = await res.json()
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
  return json as { products: CatalogProduct[]; stores: StoreSummary[]; errors?: string[] }
}

// Same rules and same answer as Product Alerts (shared in lib/product-alerts). An alert marked
// "Done" there shows here as Done, so a product you already handled doesn't stay on Draft.
function classifyProducts(
  d30: CatalogProduct[],
  d14: CatalogProduct[],
  d7: CatalogProduct[],
  prev7: CatalogProduct[],
  stores: StoreSummary[],
  doneKeys: Set<string>,
  facts: ProductFacts,
  priceTips: Map<string, PriceTip>,
  extra: Partial<AlertInput> = {}, // since live / 60 / 90 days + live dates: same answer as Product Alerts
): RatedProduct[] {
  const input = { d30, d14, d7, prev7, stores, ...extra } as unknown as AlertInput
  const statuses = productStatuses(input, buildAlerts(input))
  return d30.map((p) => {
    const s = statuses.get(`${p.store}|${p.product_name}`)
    if (!s) return { ...p, verdict: "live", rule: "Active product" }
    if (s.alert) {
      const st = alertState(s.alert, doneKeys, facts)
      if (st.state === "done") return { ...p, verdict: "done", rule: st.how === "drafted" ? `${s.rule} (${st.status} in Shopify)` : `${s.rule} (marked done in To do)` }
    }
    // Coach Kevin (9 Dec 2026): a price raise is allowed but optional, so it no longer holds a draft back.
    // When Price Suggestions has a raise for a draft product, it's shown as an option in the rule text.
    const tip = priceTips.get(`${p.store}|${p.product_name}`)
    if (s.verdict === "draft" && p.units_sold > 0 && tip && tip.change_pct > 0) {
      const cur = STORE_CURRENCY[p.store] || "EUR"
      return { ...p, verdict: "draft", rule: `${s.rule}. Optional: raise the price ${money(tip.current_price, cur)} → ${money(tip.suggested_price, cur)} (+${tip.change_pct}%) instead (Kevin doesn't anymore).`, tip }
    }
    // On Review (30-day ROAS 1.9–2.2, kept live per Kevin) with sales: raise the price first (owner, 9 Dec 2026)
    if (s.verdict === "review" && p.units_sold > 0 && tip && tip.change_pct > 0) {
      const cur = STORE_CURRENCY[p.store] || "EUR"
      const wait = tip.cooldown_until && Date.parse(tip.cooldown_until) > Date.now() ? ` Price already raised; wait until ${tip.cooldown_until.slice(0, 10)}, then check again.` : ""
      return { ...p, verdict: "price", rule: `${s.rule}. It sells, so raise the price first: ${money(tip.current_price, cur)} → ${money(tip.suggested_price, cur)} (+${tip.change_pct}%, ${tip.rule}) on Price Suggestions.${wait}`, tip }
    }
    return { ...p, verdict: s.verdict, rule: s.rule }
  })
}

export function RulesTab() {
  const [products, setProducts] = useState<RatedProduct[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [fStore, setFStoreF] = useState<FilterValue>(EMPTY_FILTER)
  const [fVerdict, setFVerdictF] = useState<FilterValue>(EMPTY_FILTER)
  // Single-value setters (chips, Fix banner) on top of the multi-select filters.
  const setFStore = (v: string) => setFStoreF(v === "all" ? EMPTY_FILTER : { mode: "include", values: [v] })
  const setFVerdict = (v: "all" | Verdict) => setFVerdictF(v === "all" ? EMPTY_FILTER : { mode: "include", values: [v] })
  const [sortKey, setSortKey] = useState<SortKey>("priority")
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc")
  const [expanded, setExpanded] = useState<string | null>(null)

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    // Deep link: ?status=draft|review|live|scale|new|done
    const sv = sp.get("status")
    if (sv && ["draft", "price", "review", "live", "scale", "new", "done"].includes(sv)) setFVerdict(sv as Verdict)
    const st = sp.get("store") || sp.get("fix_store")
    if (st) setFStore(st)
  }, [])

  // silent = live reload: keep the old table on screen and don't show an error banner
  const load = (silent = false) =>
    Promise.all([
      loadWindow(day(29), day(0)),
      loadWindow(day(13), day(0)),
      loadWindow(day(6), day(0)),
      loadWindow(day(13), day(7)),
      // "Done" marks from Product Alerts (todos table)
      fetch("/api/todos", { cache: "no-store" }).then((r) => r.json()).then((j) => new Set<string>((j.doneKeys || []) as string[])).catch(() => new Set<string>()),
      // Shopify status per product (drafted = done by itself)
      fetch("/api/feed-watch", { cache: "no-store" }).then((r) => r.json()).then((j) => (j.statuses || {}) as ProductFacts).catch(() => ({}) as ProductFacts),
      // Price increases from Price Suggestions (shown as an optional step on draft products with sales)
      fetch("/api/price-suggestions", { cache: "no-store" }).then((r) => r.json())
        .then((j) => new Map<string, PriceTip>(((j.suggestions || []) as (PriceTip & { store: string; product_name: string })[]).filter((t) => t.change_pct > 0).map((t) => [`${t.store}|${t.product_name}`, t])))
        .catch(() => new Map<string, PriceTip>()),
      loadWindow(LIFE_FROM, day(0)).catch(() => null),
      loadWindow(day(59), day(0)).catch(() => null),
      loadWindow(day(89), day(0)).catch(() => null),
      fetch("/api/listings", { cache: "no-store" }).then((r) => r.json()).then((j) => ((j.listings || []) as { store: string; id: number; title: string; publishedAt?: string }[]).filter((l) => l.publishedAt).map((l) => ({ store: l.store, id: l.id, title: l.title, publishedAt: l.publishedAt! }))).catch(() => undefined),
    ])
      .then(([d30, d14, d7, prev7, doneKeys, facts, priceTips, life, d60, d90, live]) => {
        const extra = { life: life?.products, d60: d60?.products, d90: d90?.products, live } as unknown as Partial<AlertInput>
        const rated = classifyProducts(d30.products, d14.products, d7.products, prev7.products, d30.stores, doneKeys, facts, priceTips, extra)
        setProducts(rated)
        setWarnings((d30.errors || []).filter((e) => !e.includes("no Shopify token")))
      })
      .catch((e: unknown) => {
        if (!silent) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })

  useEffect(() => {
    load()
  }, [])
  useLiveReload(() => load(true))

  const stores = useMemo(() => Array.from(new Set(products.map((p) => p.store))).sort(), [products])
  // Which change to do first: draft / raise price / review rows ranked by euros at stake + trend (facts)
  const cf = useChangeFacts()
  const prio = useMemo(() => {
    const m = new Map<RatedProduct, Priority>()
    for (const p of products) {
      if (p.verdict !== "draft" && p.verdict !== "price" && p.verdict !== "review") continue
      const f = cf?.facts[factKey(p.store, p.product_ids[0] || "")] || cf?.facts[factKey(p.store, p.product_name)] || null
      m.set(p, scoreChange({
        action: p.verdict === "draft" ? "draft" : "raise", m: f,
        spend30: p.ad_spend, revenue30: p.sales_revenue, units30: p.units_sold, roas30: p.roas, beRoas: p.be_roas,
        changePct: p.tip?.change_pct ?? 10,
      }))
    }
    return m
  }, [products, cf])
  const ranked = useMemo(() => Array.from(prio.keys()).sort((a, b) => prio.get(b)!.score - prio.get(a)!.score), [prio])
  const rankOf = useMemo(() => new Map(ranked.map((p, i) => [p, i + 1])), [ranked])
  const whenOf = useMemo(() => whenByRoom(ranked, (p) => p.store, cf?.room), [ranked, cf])
  const visible = useMemo(() => {
    let list = products.filter(
      (p) => passes(fStore, p.store) && passes(fVerdict, p.verdict)
    )
    list.sort((a, b) => {
      let cmp = 0
      switch (sortKey) {
        case "product": cmp = a.product_name.localeCompare(b.product_name); break
        case "store": cmp = a.store.localeCompare(b.store); break
        case "verdict": cmp = VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict]; break
        // Ranked changes first (#1 on top), then the rest by status
        case "priority": cmp = (rankOf.get(a) ?? 1e6) - (rankOf.get(b) ?? 1e6) || VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict]; break
        case "units": cmp = a.units_sold - b.units_sold; break
        case "revenue": cmp = (a.eur?.revenue ?? a.sales_revenue) - (b.eur?.revenue ?? b.sales_revenue); break
        case "spend": cmp = (a.eur?.ad_spend ?? a.ad_spend ?? 0) - (b.eur?.ad_spend ?? b.ad_spend ?? 0); break
        case "roas": cmp = (a.roas ?? 0) - (b.roas ?? 0); break
        case "be_roas": cmp = (a.be_roas ?? 0) - (b.be_roas ?? 0); break
        case "margin": cmp = (a.margin ?? 0) - (b.margin ?? 0); break
      }
      return sortDir === "asc" ? cmp : -cmp
    })
    return list
  }, [products, fStore, fVerdict, sortKey, sortDir, rankOf])

  const count = (v: Verdict) => products.filter((p) => p.verdict === v).length
  const jump = () => setTimeout(() => document.getElementById("rules-table")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const only = (v: Verdict) => fVerdict.mode === "include" && fVerdict.values.length === 1 && fVerdict.values[0] === v
  const tile = (v: Verdict) => ({
    sub: only(v) ? "Showing only these · click again for all" : "Click to see only these",
    active: only(v),
    onClick: () => { if (only(v)) setFVerdict("all"); else { setFVerdict(v); jump() } },
  })
  // Revenue-weighted: total profit ÷ total revenue of the products with a known margin
  const avgMargin = useMemo(() => {
    const withMargin = products.filter((p) => p.margin != null && p.profit != null && p.sales_revenue > 0)
    const rev = withMargin.reduce((s, p) => s + p.sales_revenue, 0)
    if (rev <= 0) return null
    return (withMargin.reduce((s, p) => s + p.profit!, 0) / rev) * 100
  }, [products])

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDir(sortDir === "asc" ? "desc" : "asc")
    else { setSortKey(key); setSortDir(key === "verdict" || key === "priority" ? "asc" : "desc") }
  }

  function shopifyLink(p: RatedProduct) {
    const cfg = SHOPIFY_STORES[p.store]
    if (!cfg || !p.product_ids[0]) return null
    return `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/products/${p.product_ids[0]}`
  }

  const thStyle = `${TH} cursor-pointer select-none whitespace-nowrap`

  const SortArrow = ({ k }: { k: SortKey }) =>
    sortKey === k ? <span className="ml-0.5 opacity-60">{sortDir === "asc" ? "▲" : "▼"}</span> : null

  return (
    <PageShell
      title="Product Rules"
      breadcrumb="Front End → Product Rules"
      description="Each product gets a status from the Ascend Drafting SOP. Draft = take offline. Review = check it. Live = fine. Scale = winning."
      stats={[
        // Click a tile → the table shows exactly those (click again = all)
        { label: "Live products", value: loading ? "—" : String(count("live")), ...tile("live") },
        { label: "To review", value: loading ? "—" : String(count("review")), color: !loading && count("review") > 0 ? "var(--orange)" : undefined, ...tile("review") },
        { label: "To draft", value: loading ? "—" : String(count("draft")), color: !loading && count("draft") > 0 ? "var(--red)" : undefined, ...tile("draft") },
        { label: "Raise price first", value: loading ? "—" : String(count("price")), color: !loading && count("price") > 0 ? "#fb923c" : undefined, ...tile("price"), sub: only("price") ? "Showing only these · click again for all" : "On review (ROAS 1.9–2.2) and selling" },
        { label: "Avg margin", value: loading ? "—" : avgMargin != null ? `${avgMargin.toFixed(1)}%` : "—", sub: sortKey === "margin" && sortDir === "asc" ? "Sorted lowest margin first · click again to reset" : "Click to sort lowest margin first", active: sortKey === "margin" && sortDir === "asc", onClick: () => { if (sortKey === "margin" && sortDir === "asc") { setSortKey("verdict"); setSortDir("asc") } else { setSortKey("margin"); setSortDir("asc"); jump() } } },
      ]}
    >
      <FeedLimitBar />
      <FixBanner onApply={(ctx) => {
        if (ctx.store) setFStore(ctx.store)
        setFVerdict("draft")
      }} />

      {/* Verdict summary pills */}
      {!loading && (
        <div className="flex flex-wrap gap-2 mb-4">
          {(["draft", "price", "review", "live", "scale", "new", "done"] as Verdict[]).map((v) => {
            const c = count(v)
            const meta = VERDICT_META[v]
            const active = fVerdict.mode === "include" && fVerdict.values.length === 1 && fVerdict.values[0] === v
            return (
              <button
                key={v}
                onClick={() => setFVerdict(active ? "all" : v)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium transition-all"
                style={{
                  background: active ? meta.bg : "rgba(255,255,255,0.03)",
                  border: `1px solid ${active ? meta.color : "rgba(255,255,255,0.08)"}`,
                  color: active ? meta.color : "var(--text-muted)",
                }}
              >
                <span className="w-2 h-2 rounded-full" style={{ background: meta.color }} />
                {meta.label}
                <span className="ml-0.5 opacity-70">{c}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Filters */}
      <FilterBar
        right={
          <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
            {visible.length} of {products.length} products
          </span>
        }
      >
        <FilterSelect
          label="Store"
          options={stores.map((s) => ({ value: s, count: products.filter((p) => p.store === s).length }))}
          value={fStore}
          onChange={setFStoreF}
        />
        <FilterSelect
          label="Status"
          options={(["draft", "price", "review", "live", "scale", "new", "done"] as Verdict[]).map((v) => ({ value: v, label: VERDICT_META[v].label, count: count(v) }))}
          value={fVerdict}
          onChange={setFVerdictF}
        />
      </FilterBar>

      {error && <Notice tone="error">Could not load product data: {error}.</Notice>}
      {warnings.length > 0 && (
        <Notice tone="warning">Some data did not load, so some statuses may be wrong or missing: {warnings.join("; ")}</Notice>
      )}

      {loading ? (
        <Loading>Checking products against the drafting rules…</Loading>
      ) : visible.length === 0 ? (
        <EmptyState title="No products match the filters">Clear the store or status filter to see all products.</EmptyState>
      ) : (
        <div className="glass rounded-2xl overflow-x-auto">
          <table id="rules-table" className="w-full text-[12.5px]" style={{ color: "var(--text)" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                <th className={`${thStyle} text-left`} style={{ color: "var(--text-dim)" }} onClick={() => toggleSort("verdict")}>
                  Status<SortArrow k="verdict" />
                  <button type="button" className="ml-2 underline normal-case" style={{ color: sortKey === "priority" ? "#4da3ff" : "var(--text-dim)" }} title={PRIORITY_HELP} onClick={(e) => { e.stopPropagation(); setSortKey("priority"); setSortDir("asc") }}>do first</button>
                </th>
                <th className={`${thStyle} text-left`} style={{ color: "var(--text-dim)" }} onClick={() => toggleSort("product")}>
                  Product<SortArrow k="product" />
                </th>
                <th className={`${thStyle} text-left`} style={{ color: "var(--text-dim)" }} onClick={() => toggleSort("store")}>
                  Store<SortArrow k="store" />
                </th>
                <th className={`${thStyle} text-right`} style={{ color: "var(--text-dim)" }} onClick={() => toggleSort("units")}>
                  Units<SortArrow k="units" />
                </th>
                <th className={`${thStyle} text-right`} style={{ color: "var(--text-dim)" }} onClick={() => toggleSort("revenue")}>
                  Revenue<SortArrow k="revenue" />
                </th>
                <th className={`${thStyle} text-right`} style={{ color: "var(--text-dim)" }} onClick={() => toggleSort("spend")}>
                  Spend<SortArrow k="spend" />
                </th>
                <th className={`${thStyle} text-right`} style={{ color: "var(--text-dim)" }} onClick={() => toggleSort("roas")}>
                  ROAS<SortArrow k="roas" />
                </th>
                <th className={`${thStyle} text-right`} style={{ color: "var(--text-dim)" }} onClick={() => toggleSort("be_roas")}>
                  BE ROAS<SortArrow k="be_roas" />
                </th>
                <th className={`${thStyle} text-right`} style={{ color: "var(--text-dim)" }} onClick={() => toggleSort("margin")}>
                  Margin<SortArrow k="margin" />
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => {
                const vm = VERDICT_META[p.verdict]
                const k = `${p.store}|${p.product_name}`
                const isExpanded = expanded === k
                const link = shopifyLink(p)
                const roasColor =
                  p.roas == null ? "var(--text-dim)" :
                  p.be_roas != null && p.roas < p.be_roas ? "var(--red)" :
                  p.roas >= 2.2 ? "var(--green)" :
                  "var(--orange)"
                // Simo scale gate: net profit above 20%. Below 0 = losing money.
                const marginColor =
                  p.margin == null ? "var(--text-dim)" :
                  p.margin > 20 ? "var(--green)" :
                  p.margin >= 0 ? "var(--orange)" :
                  "var(--red)"

                return (
                  <tr
                    key={k}
                    className="cursor-pointer hover:bg-white/[0.02] transition-colors"
                    style={{ borderBottom: "1px solid rgba(255,255,255,0.04)" }}
                    onClick={() => setExpanded(isExpanded ? null : k)}
                  >
                    <td className={TD}>
                      <Badge tone={vm.tone}>{vm.label}</Badge>
                      {rankOf.get(p) && prio.get(p) && <div className="mt-1"><PriorityCell rank={rankOf.get(p)!} p={prio.get(p)!} when={whenOf.get(p)} /></div>}
                    </td>
                    <td className={TD}>
                      <div className="flex flex-col">
                        <span className="font-medium truncate max-w-[200px]" title={p.product_name}>
                          {link ? (
                            <a href={link} target="_blank" rel="noreferrer" className="hover:underline" onClick={(e) => e.stopPropagation()}>
                              {p.product_name}
                            </a>
                          ) : p.product_name}
                        </span>
                        {isExpanded && (
                          <span className="text-[10.5px] mt-0.5 whitespace-normal max-w-[420px]" style={{ color: vm.color }}>
                            {p.rule}
                            {p.verdict === "price" && (
                              <> <a href="/product-actions?tab=prices&show=high" onClick={(e) => e.stopPropagation()} className="underline" style={{ color: "#64b5ff" }}>Open Price Suggestions →</a></>
                            )}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className={TD}>
                      <span className="inline-flex items-center gap-1 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                        <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[p.store] || "#666" }} />
                        {p.store}
                      </span>
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>{p.units_sold}</td>
                    <td className={`${TD} text-right tabular-nums`}>
                      {p.sales_revenue > 0 ? (p.eur ? money(p.eur.revenue, "EUR") : money(p.sales_revenue, STORE_CURRENCY[p.store] || "EUR")) : "—"}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: p.ad_spend != null ? "var(--text)" : "var(--text-dim)" }}>
                      {p.ad_spend != null ? (p.eur?.ad_spend != null ? money(p.eur.ad_spend, "EUR") : money(p.ad_spend, STORE_CURRENCY[p.store] || "EUR")) : "—"}
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums`}
                      style={{ color: roasColor }}
                      title={p.roas == null ? (p.ad_spend == null ? "No ad spend per product for this store (Meta/TikTok: only per store)" : "No ad spend on this product in this period, so no ROAS") : undefined}
                    >
                      {p.roas != null ? (
                        <span className="inline-block px-2 py-[2px] rounded-full" style={{ background: `color-mix(in srgb, ${roasColor} 14%, transparent)` }}>{x(p.roas)}</span>
                      ) : p.ad_spend === 0 ? <span className="text-[10.5px]">no spend</span> : "—"}
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums`}
                      style={{ color: "var(--text-dim)" }}
                      title={
                        p.be_roas != null
                          ? `COGS (what we pay the supplier) from ${p.cogs_source === "usadrop" ? "the USAdrop price (our supplier from now on)" : p.cogs_source === "shipgoods" ? "ShipGoods charges" : p.cogs_source === "quote" ? "the launch sheet quote (COG $)" : p.cogs_source === "catalog" ? "the ShipGoods catalog price (not charged yet)" : p.cogs_source === "estimate" ? "an ESTIMATE: this store's average COGS % (no ShipGoods charge or supplier quote yet)" : "the COGS sheet"}`
                          : p.cogs_usd == null
                            ? "No COGS yet. ShipGoods has not charged this product, it is not in the ShipGoods catalog and has no COG $ in the launch sheet. Add the COG $ in the launch sheet."
                            : "No sales in this period"
                      }
                    >
                      {p.be_roas != null ? x(p.be_roas) : p.cogs_usd == null ? <span className="text-[10.5px]" style={{ color: "var(--orange)" }}>no COGS</span> : "—"}
                      {p.cogs_source === "estimate" && <span className="text-[9.5px] ml-1" style={{ color: "var(--orange)" }}>est.</span>}
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums`}
                      style={{ color: marginColor }}
                      title={
                        p.margin == null
                          ? p.cogs_usd == null ? "No COGS known for this product" : "No sales in this period"
                          : `Profit ${p.eur?.profit != null ? money(p.eur.profit, "EUR") : money(p.profit!, STORE_CURRENCY[p.store] || "EUR")} on ${p.eur ? money(p.eur.revenue, "EUR") : money(p.sales_revenue, STORE_CURRENCY[p.store] || "EUR")} revenue${p.margin_basis === "before_ads" ? " (before ads: this store has no ad spend per product)" : ""}`
                      }
                    >
                      {p.margin != null ? `${p.margin.toFixed(1)}%` : p.cogs_usd == null ? <span className="text-[10.5px]" style={{ color: "var(--orange)" }}>no COGS</span> : "—"}
                      {p.cogs_source === "estimate" && <span className="text-[9.5px] ml-1" style={{ color: "var(--orange)" }}>est.</span>}
                      {p.margin_basis === "before_ads" && <span className="text-[9.5px] ml-1" style={{ color: "var(--text-dim)" }}>pre-ads</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Legend */}
      <Panel className="mt-4">
        <SectionLabel>How each status is decided (Ascend Drafting SOP)</SectionLabel>
        <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
          <div><span style={{ color: VERDICT_META.draft.color }} className="font-semibold">Draft</span>: €30+ spend with no sales (SOP 1), under 2 sales in 90 days or nothing in 60 days (SOP 2, 3), expensive clicks with no recent sale (SOP 5). A product that sells is never drafted for its ROAS, also under 1 (SOP 4): it gets a price change or duplicate (Kevin)</div>
          <div><span style={{ color: VERDICT_META.price.color }} className="font-semibold">Raise price</span>: on review (30-day ROAS 1.9–2.2, kept live) and it sells. Raise the price 10% once first for a better margin (Price Suggestions), then check again after 7 days</div>
          <div><span style={{ color: VERDICT_META.review.color }} className="font-semibold">Review</span>: 30-day ROAS 1.9 or higher, so kept live (Kevin) but worth a look: SOP 6 (ROAS going up), SOP 7 (high spend at ROAS under 2 in the last 7 or 14 days), SOP 9 (ROAS going down), SOP 10 (no sales in 14 days), below its own breakeven ROAS, or SOP 11 (30-day ROAS 2.2 or lower with no other alert: check again next week)</div>
          <div><span style={{ color: VERDICT_META.scale.color }} className="font-semibold">Scale</span>: ROAS above 2.2x with 3+ sales and spend above the threshold: add budget</div>
          <div><span style={{ color: VERDICT_META.live.color }} className="font-semibold">Live</span>: product is fine, nothing to do</div>
        </div>
        <div className="text-[10.5px] mt-2" style={{ color: "var(--text-dim)" }}>
          Google stores (Walsh &amp; Farley, Carter &amp; Collins, Susan &amp; Allen, Helen Downey) have ad spend per product from Google Shopping. The Meta store (LUMEGLASSES) only gets a status based on the whole store and on margin. Click a row to see the rule.
          {" "}Margin = (revenue − COGS − ad spend − media buyer fee − transaction fee) ÷ revenue, same as the profit sheet. Google stores: 6% transaction fee. Media buyer fee counts from its start date in Store Settings. Meta stores show margin before ads (pre-ads). Revenue, spend and profit are shown in EUR (ECB rate of the period&apos;s days). The rules themselves work in each store&apos;s own currency (€30 threshold converted). Green = above the 20% net profit rule (Simo), orange = 0–20%, red = losing money.
        </div>
      </Panel>
    </PageShell>
  )
}
