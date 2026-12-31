"use client"
// Insights: our own version of Adgain's Insights page (owner, 21 Dec 2026: "also make a own version of it"). One Google
// store at a time: ad spend, Google's conversions, Shopify sales and refunds per product, and per size / colour on a
// click. Labels only: nothing here changes a product. Sizes the Drafting SOP takes out go to Product Actions.
import Link from "next/link"
import { Fragment, useEffect, useMemo, useRef, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { SlidingTabs } from "@/components/motion"
import { ProductLink } from "@/components/ProductLink"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { storeLabel } from "@/lib/constants"
import { STORE_CURRENCY } from "@/lib/currency"
import { LIFE_FROM, type WindowProduct } from "@/lib/product-alerts"
import { sizeOut, SIZE_OUT_ROAS, SIZE_OUT_SPEND_EUR, type InsightVariant } from "@/lib/insights"
import { roasOf } from "@/lib/finance-guards"
import { catalogNotComplete, spendNotRead } from "@/lib/catalog-save"
import { useLiveReload } from "@/lib/live"

const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
const PERIODS = [
  { value: "7", label: "7 days", from: () => day(6) },
  { value: "14", label: "14 days", from: () => day(13) },
  { value: "30", label: "30 days", from: () => day(29) },
  { value: "90", label: "90 days", from: () => day(89) },
  { value: "live", label: "Since live", from: () => LIFE_FROM },
]

type CatalogProduct = WindowProduct & { profit?: number | null }
type StoreRow = { store: string; spend_threshold: number }
type Insights = { sizes: boolean; variants: InsightVariant[]; errors: string[]; refunds: Record<string, number> | null }
type Status = { label: string; tone: "green" | "amber" | "red" | "grey"; why: string }
type Row = {
  name: string; id?: string; spend: number; clicks: number; units: number; sales: number; refunds: number
  roas: number | null; be: number | null; conversions: number; googleRoas: number | null; variants: InsightVariant[]; status: Status
}

function statusOf(r: Omit<Row, "status">, threshold: number, sign: string, noSpend: boolean): Status {
  if (noSpend) return { label: "Ad spend not read", tone: "grey", why: "Google's ad spend could not be read just now" }
  if (!r.spend) return { label: "No ad spend", tone: "grey", why: "No Google ad spend in this period" }
  if (!r.units) return r.spend >= threshold
    ? { label: "No sales", tone: "red", why: `${sign}${r.spend.toFixed(2)} ad spend without a sale (store threshold ${sign}${threshold})` }
    : { label: "No sales yet", tone: "grey", why: `Under the store's ${sign}${threshold} spend threshold` }
  const roas = r.roas ?? 0
  // ROAS never has refunds taken off (owner, 22 Dec 2026), so they are named next to it
  const refunded = r.refunds ? `. Refunds ${sign}${r.refunds.toFixed(2)} are not in ROAS` : ""
  if (r.be == null) return { label: "No COGS", tone: "grey", why: "No break-even ROAS: no COGS for this product yet" }
  if (roas >= r.be) return { label: "Above break-even", tone: "green", why: `ROAS ${roas.toFixed(2)}, break-even ${r.be.toFixed(2)}${refunded}` }
  if (roas >= 1) return { label: "Under break-even", tone: "amber", why: `ROAS ${roas.toFixed(2)}, break-even ${r.be.toFixed(2)}${refunded}` }
  return { label: "Losing money", tone: "red", why: `ROAS ${roas.toFixed(2)}: sales are less than the ad spend${refunded}` }
}

export default function InsightsPage() {
  const [store, setStore] = useState(STORES[0])
  const [period, setPeriod] = useState("30")
  const [products, setProducts] = useState<CatalogProduct[] | null>(null)
  const [threshold, setThreshold] = useState(30)
  const [ins, setIns] = useState<Insights | null>(null)
  const [incomplete, setIncomplete] = useState(false)
  const [noSpend, setNoSpend] = useState<string | null>(null) // Google's ad spend not read: unknown, never 0 (audit, 22 Dec 2026)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  // Shopify's names of the opened product's sizes and colours, per product id (Google's titles carry the size only)
  const [names, setNames] = useState<Record<string, Record<string, string> | "loading" | "error">>({})
  const [q, setQ] = useState("")
  const [sort, setSort] = useState<"spend" | "roas" | "sales">("spend")

  const asked = useRef("") // the store and period on screen: an answer for another one is dropped
  // silent = reloads by itself: a failed or half read keeps the numbers on screen (audit, 22 Dec 2026)
  const load = (silent = false) => {
    const from = PERIODS.find((p) => p.value === period)!.from(), to = day(0)
    const mine = `${store}|${period}`
    asked.current = mine
    if (!silent) { setProducts(null); setIns(null); setError(null); setOpen(null); setNames({}) }
    const cat = fetch(`/api/product-catalog?store=all&from=${from}&to=${to}`).then(async (r) => {
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `Product numbers: HTTP ${r.status}`)
      return j as { products?: CatalogProduct[]; stores?: StoreRow[]; incomplete_sales?: string[]; errors?: string[] }
    })
    const sizes = fetch(`/api/insights?store=${encodeURIComponent(store)}&from=${from}&to=${to}`).then(async (r) => {
      const j = await r.json()
      if (!r.ok) return { sizes: false, variants: [], errors: [j.error || `HTTP ${r.status}`], refunds: null } as Insights
      return j as Insights
    }).catch((e: unknown) => ({ sizes: false, variants: [], errors: [String(e)], refunds: null }) as Insights)
    return Promise.all([cat, sizes]).then(([c, s]) => {
      if (asked.current !== mine || (silent && products && catalogNotComplete(c))) return
      setProducts((c.products || []).filter((p) => p.store === store))
      setThreshold(c.stores?.find((x) => x.store === store)?.spend_threshold ?? 30)
      setIncomplete((c.incomplete_sales || []).includes(store))
      setNoSpend(spendNotRead(c))
      setIns((old) => (silent && old && !old.errors.length && s.errors.length ? old : s))
      setError(null)
    }).catch((e) => { if (!silent && asked.current === mine) setError(e instanceof Error ? e.message : String(e)) })
  }
  useEffect(() => { load() }, [store, period]) // eslint-disable-line react-hooks/exhaustive-deps
  useLiveReload((reason) => (reason === "tick" ? undefined : load(true)))

  const sign = SIGN[STORE_CURRENCY[store] || "EUR"] || ""
  const money = (n: number) => `${sign}${Math.round(n).toLocaleString("en-GB")}`
  const rows = useMemo<Row[]>(() => {
    if (!products) return []
    const vars = ins?.variants || []
    return products.filter((p) => (p.ad_spend || 0) > 0 || p.units_sold > 0).map((p) => {
      const ids = new Set(p.product_ids || [])
      const v = vars.filter((x) => ids.has(x.product_id))
      const spend = p.ad_spend || 0
      const refunds = Object.entries(ins?.refunds || {}).reduce((n, [k, x]) => n + (ids.has(k) || k === `t:${p.product_name.trim()}` ? x : 0), 0)
      const spendEur = v.reduce((n, x) => n + x.spend_eur, 0), conv = v.reduce((n, x) => n + x.conv_value, 0)
      const base = {
        name: p.product_name, id: p.product_ids?.[0], spend, clicks: p.ad_clicks || 0, units: p.units_sold, sales: p.sales_revenue, refunds,
        roas: roasOf(p.sales_revenue, spend), be: p.be_roas,
        conversions: Math.round(v.reduce((n, x) => n + x.conversions, 0) * 10) / 10, googleRoas: spendEur > 0 ? conv / spendEur : null, variants: v,
      }
      return { ...base, status: statusOf(base, threshold, sign, !!noSpend) }
    })
  }, [products, ins, threshold, sign, noSpend])
  const shown = useMemo(() => {
    const list = rows.filter((r) => !q || r.name.toLowerCase().includes(q.toLowerCase()))
    const val = (r: Row) => (sort === "spend" ? r.spend : sort === "sales" ? r.sales : r.roas ?? -1)
    return list.sort((a, b) => val(b) - val(a))
  }, [rows, q, sort])

  const tot = rows.reduce((t, r) => ({ spend: t.spend + r.spend, sales: t.sales + r.sales, refunds: t.refunds + r.refunds, units: t.units + r.units }), { spend: 0, sales: 0, refunds: 0, units: 0 })
  const gv = (ins?.variants || []).reduce((t, v) => ({ eur: t.eur + v.spend_eur, conv: t.conv + v.conv_value }), { eur: 0, conv: 0 })
  const sinceLive = period === "live"
  const flagged = sinceLive && ins?.sizes ? rows.reduce((n, r) => n + r.variants.filter(sizeOut).length, 0) : 0
  const ready = !!products && !!ins
  const cell = (n: number | null, d = 2) => (n == null ? <span style={{ color: "var(--text-dim)" }}>—</span> : n.toFixed(d))
  const openRow = (k: string, r: Row) => {
    if (open === k) { setOpen(null); return }
    setOpen(k)
    for (const pid of Array.from(new Set(r.variants.map((v) => v.product_id)))) {
      if (names[pid] && names[pid] !== "error") continue
      setNames((n) => ({ ...n, [pid]: "loading" }))
      fetch(`/api/insights?view=names&store=${encodeURIComponent(store)}&product=${pid}`)
        .then(async (res) => { const j = await res.json(); if (!res.ok) throw new Error(j.error); return j.names as Record<string, string> })
        .then((m) => setNames((n) => ({ ...n, [pid]: m })))
        .catch(() => setNames((n) => ({ ...n, [pid]: "error" })))
    }
  }
  const nameOf = (v: InsightVariant) => { const m = names[v.product_id]; return (typeof m === "object" && m[v.variant_id]) || v.variant }
  const roasColor = (r: number | null, be: number | null) => (r == null ? undefined : be != null && r >= be ? "var(--green)" : r >= 1 ? "var(--orange)" : "var(--red)")

  return (
    <PageShell
      title="Insights"
      breadcrumb="Front End → Insights"
      description={`Our own version of Adgain's Insights: one Google store at a time. Ad spend and clicks come from Google (Windsor), sales and refunds from Shopify (a refund counts on the day of its order, as on Product Performance). ROAS = sales ÷ ad spend (refunds are their own column), in the store's currency; Google ROAS = Google's own conversion value ÷ ad spend. Click a product for its sizes and colours. Nothing here changes a product: sizes the Drafting SOP takes out (€${SIZE_OUT_SPEND_EUR}+ spend, ROAS under ${SIZE_OUT_ROAS} since live) go to Product Actions as "Take size offline".`}
      stats={[
        { label: "Ad spend", value: ready && !noSpend ? money(tot.spend) : "—" },
        { label: "Sales", value: ready ? money(tot.sales) : "—", sub: ready ? `${tot.units} units` : undefined },
        { label: "Refunds", value: ready && ins?.refunds ? money(tot.refunds) : "—", sub: ready && !ins?.refunds ? "Not read from Shopify" : undefined },
        { label: "ROAS", value: ready && tot.spend ? (tot.sales / tot.spend).toFixed(2) : "—", sub: "Sales ÷ ad spend" },
        { label: "Google ROAS", value: ready && gv.eur ? (gv.conv / gv.eur).toFixed(2) : "—", sub: "Google's own count" },
      ]}
    >
      <div className="mb-4"><SlidingTabs label="Store" value={store} onChange={setStore} tabs={STORES.map((s) => ({ value: s, label: storeLabel(s) }))} /></div>
      <FilterBar right={<Button size="sm" onClick={() => load()}>Refresh</Button>}>
        <PillSelect label="Period" value={period} onChange={setPeriod} options={PERIODS.map((p) => ({ value: p.value, label: p.label }))} />
        <PillSelect label="Sort" value={sort} onChange={(v) => setSort(v as typeof sort)} options={[{ value: "spend", label: "Ad spend" }, { value: "roas", label: "ROAS" }, { value: "sales", label: "Sales" }]} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search product…" className="h-8 px-3 rounded-lg text-[12.5px] bg-transparent" style={{ border: "1px solid rgba(255,255,255,0.12)", color: "var(--text)" }} />
      </FilterBar>
      {error && <Notice tone="error">{error}</Notice>}
      {incomplete && <Notice tone="warning">Shopify didn&apos;t give all sales of {storeLabel(store)} just now, so sales and ROAS are too low. Click Refresh in a minute.</Notice>}
      {ready && noSpend && <Notice tone="warning">{noSpend}</Notice>}
      {ins && ins.errors.length > 0 && <Notice tone="info">Sizes and colours: {ins.errors.join("; ")}</Notice>}
      {flagged > 0 && <Notice tone="warning">{flagged} size{flagged === 1 ? "" : "s"} here {flagged === 1 ? "has" : "have"} €{SIZE_OUT_SPEND_EUR}+ ad spend and ROAS under {SIZE_OUT_ROAS} since live. They&apos;re in <Link href="/product-actions" className="underline">Product Actions</Link> as &quot;Take size offline&quot; when still on sale.</Notice>}
      {!ready && !error && <Loading>Loading {storeLabel(store)}…</Loading>}
      {ready && !shown.length && !(noSpend && !rows.length) && <EmptyState title="No products">No product with ad spend or sales in this period.</EmptyState>}
      {ready && shown.length > 0 && (
        <Panel title="Products" sub={`${shown.length} products · green = above break-even, orange = between 1 and break-even, red = under 1`} pad={false} icon={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr>
                  <th className={`${TH} text-left`}>Product</th>
                  <th className={`${TH} text-right`}>Spend</th>
                  <th className={`${TH} text-right`}>Clicks</th>
                  <th className={`${TH} text-right`} title="Google's own conversion count">Google conv.</th>
                  <th className={`${TH} text-right`}>Units</th>
                  <th className={`${TH} text-right`}>Sales</th>
                  <th className={`${TH} text-right`}>Refunds</th>
                  <th className={`${TH} text-right`} title="Sales ÷ ad spend. Refunds are their own column">ROAS</th>
                  <th className={`${TH} text-right`} title="Break-even ROAS">BE</th>
                  <th className={`${TH} text-left`}>Status</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const k = r.id || r.name
                  const isOpen = open === k
                  return (
                    <Fragment key={k}>
                      <tr style={{ ...ROW_BORDER, cursor: "pointer" }} onClick={() => openRow(k, r)} title="Click for sizes and colours">
                        <td className={TD}><span className="inline-flex items-center gap-1.5"><span style={{ color: "var(--text-dim)" }}>{isOpen ? "▾" : "▸"}</span><ProductLink store={store} name={r.name} productId={r.id} maxWidth={300} /></span></td>
                        <td className={`${TD} text-right`}>{r.spend ? `${sign}${r.spend.toFixed(2)}` : "—"}</td>
                        <td className={`${TD} text-right`}>{r.clicks || "—"}</td>
                        <td className={`${TD} text-right`} title={r.googleRoas != null ? `Google ROAS ${r.googleRoas.toFixed(2)}` : undefined}>{r.conversions || "—"}</td>
                        <td className={`${TD} text-right`}>{r.units}</td>
                        <td className={`${TD} text-right`}>{`${sign}${r.sales.toFixed(2)}`}</td>
                        <td className={`${TD} text-right`} style={{ color: r.refunds ? "var(--red)" : "var(--text-dim)" }}>{r.refunds ? `${sign}${r.refunds.toFixed(2)}` : "—"}</td>
                        <td className={`${TD} text-right`} style={{ color: roasColor(r.roas, r.be) }}>{cell(r.roas)}</td>
                        <td className={`${TD} text-right`} style={{ color: "var(--text-muted)" }}>{cell(r.be)}</td>
                        <td className={TD}><Badge tone={r.status.tone} title={r.status.why}>{r.status.label}</Badge></td>
                      </tr>
                      {isOpen && (
                        <tr style={ROW_BORDER}>
                          <td colSpan={10} className="px-3 py-2" style={{ background: "rgba(255,255,255,0.03)" }}>
                            {r.variants.some((v) => names[v.product_id] === "loading") ? (
                              <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>Reading the sizes and colours from Shopify…</div>
                            ) : !r.variants.length ? (
                              <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>No size or colour with Google ad spend{ins?.sizes ? " or sales" : ""} in this period.</div>
                            ) : (
                              <>
                              {r.variants.some((v) => names[v.product_id] === "error") && <div className="text-[12px] mb-1" style={{ color: "var(--orange)" }}>Shopify didn&apos;t give the size names just now, so these are Google&apos;s (colour may be missing). Close and open again to retry.</div>}
                              <table className="w-full text-[12px]">
                                <thead>
                                  <tr>
                                    <th className={`${TH} text-left`}>Size / colour</th>
                                    <th className={`${TH} text-right`}>Spend</th>
                                    <th className={`${TH} text-right`}>Clicks</th>
                                    <th className={`${TH} text-right`}>Google conv.</th>
                                    <th className={`${TH} text-right`}>Units</th>
                                    <th className={`${TH} text-right`}>Sales</th>
                                    <th className={`${TH} text-right`} title="Sales ÷ ad spend">ROAS</th>
                                    <th className={`${TH} text-left`}></th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {r.variants.map((v) => (
                                    <tr key={v.variant_id}>
                                      <td className={TD}>{nameOf(v)}</td>
                                      <td className={`${TD} text-right`}>{v.spend ? `${sign}${v.spend.toFixed(2)}` : "—"}</td>
                                      <td className={`${TD} text-right`}>{v.clicks || "—"}</td>
                                      <td className={`${TD} text-right`}>{v.conversions || "—"}</td>
                                      <td className={`${TD} text-right`}>{v.units ?? "—"}</td>
                                      <td className={`${TD} text-right`}>{v.sales != null ? `${sign}${v.sales.toFixed(2)}` : "—"}</td>
                                      <td className={`${TD} text-right`} style={{ color: roasColor(v.roas, r.be) }}>{cell(v.roas)}</td>
                                      <td className={TD}>{sinceLive && sizeOut(v) ? <Badge tone="red" title={`€${v.spend_eur.toFixed(2)} ad spend since live, ROAS under ${SIZE_OUT_ROAS}: Drafting SOP takes this size out`}>Take out</Badge> : null}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                              </>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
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
