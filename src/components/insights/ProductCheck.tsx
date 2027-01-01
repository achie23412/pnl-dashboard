"use client"
// One product on top of Insights, opened from a Draft line of Product Actions (owner, 31 Dec 2026: "the draft make it link
// to the insights page that i can see it also to check"). The same whole days and the same numbers as the coach's rule
// "7 and 14 days red" counts with, and its colours, because only a whole colour is ever excluded (Kevin, 31 Dec 2026).
import { useEffect, useState } from "react"
import { ProductLink } from "@/components/ProductLink"
import { Badge, Button, Loading, Notice, Panel, TH, TD, ROW_BORDER } from "@/components/ui"
import { SHOPIFY_STORES, storeLabel } from "@/lib/constants"
import { STORE_CURRENCY } from "@/lib/currency"
import { spendNotRead } from "@/lib/catalog-save"
import { roasOf } from "@/lib/finance-guards"
import type { InsightVariant } from "@/lib/insights"
import { KEVIN_ROAS, type WindowProduct } from "@/lib/product-alerts"

const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
const show = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
type Line = { days: number; from: string; to: string; name: string; spend: number; clicks: number; units: number; sales: number; be: number | null; min: number | null; unread: string | null }
type Colour = { name: string; spend: number; clicks: number; conversions: number; units: number | null; sales: number | null }

async function period(store: string, id: string, days: number): Promise<Line> {
  const from = day(days), to = day(1)
  const r = await fetch(`/api/product-catalog?store=all&from=${from}&to=${to}`)
  const j = await r.json() as { products?: (WindowProduct & { ad_clicks?: number })[]; incomplete_sales?: string[]; errors?: string[]; error?: string; stores?: { store: string; spend_threshold?: number }[] }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
  const rows = (j.products || []).filter((p) => p.store === store && (p.product_ids || []).includes(id)) // listed again = two rows
  const sum = (f: (p: (typeof rows)[number]) => number | null | undefined) => rows.reduce((n, p) => n + (f(p) || 0), 0)
  return { days, from, to, name: rows[0]?.product_name || "", spend: sum((p) => p.ad_spend), clicks: sum((p) => p.ad_clicks), units: sum((p) => p.units_sold), sales: sum((p) => p.sales_revenue), be: rows[0]?.be_roas ?? null, min: (j.stores || []).find((s) => s.store === store)?.spend_threshold ?? null, // €30 in the store's currency
    unread: (j.incomplete_sales || []).includes(store) ? "Shopify didn't give all sales just now" : spendNotRead(j) ? "Google's ad spend wasn't read just now" : null }
}
async function byColour(store: string, id: string): Promise<Colour[]> {
  const q = `store=${encodeURIComponent(store)}`
  const get = async <T,>(url: string) => { const r = await fetch(url), j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j as T }
  const [ins, shop] = await Promise.all([
    get<{ variants: InsightVariant[] }>(`/api/insights?${q}&from=${day(30)}&to=${day(1)}`),
    get<{ colours?: Record<string, string> }>(`/api/insights?view=names&${q}&product=${id}`),
  ])
  const out = new Map<string, Colour>()
  for (const v of ins.variants.filter((x) => x.product_id === id)) {
    const name = shop.colours?.[v.variant_id] || "No colour"
    const c = out.get(name) || { name, spend: 0, clicks: 0, conversions: 0, units: 0, sales: 0 }
    out.set(name, { name, spend: c.spend + v.spend, clicks: c.clicks + v.clicks, conversions: c.conversions + v.conversions,
      units: c.units == null || v.units == null ? null : c.units + v.units, sales: c.sales == null || v.sales == null ? null : c.sales + v.sales })
  }
  return Array.from(out.values()).sort((a, b) => b.spend - a.spend || (b.sales || 0) - (a.sales || 0))
}

export function ProductCheck({ store, productId, onClose }: { store: string; productId: string; onClose: () => void }) {
  const [lines, setLines] = useState<Line[] | null>(null)
  const [colours, setColours] = useState<Colour[] | null>(null)
  const [error, setError] = useState<{ lines?: string; colours?: string }>({})
  useEffect(() => {
    let on = true
    const say = (k: "lines" | "colours") => (e: unknown) => { if (on) setError((o) => ({ ...o, [k]: e instanceof Error ? e.message : String(e) })) }
    Promise.all([7, 14, 30].map((n) => period(store, productId, n))).then((x) => { if (on) setLines(x) }).catch(say("lines"))
    byColour(store, productId).then((x) => { if (on) setColours(x) }).catch(say("colours"))
    return () => { on = false }
  }, [store, productId])

  const sign = SIGN[STORE_CURRENCY[store] || "EUR"] || ""
  const money = (n: number | null) => (n == null ? "—" : `${sign}${n.toFixed(2)}`)
  const roas = (sales: number | null, spend: number) => (sales == null ? null : roasOf(sales, spend))
  const cell = (r: number | null) => <td className={`${TD} text-right tabular-nums`} style={{ color: r == null ? "var(--text-dim)" : r >= 1 ? "var(--green)" : "var(--red)" }}>{r == null ? "—" : r.toFixed(2)}</td>
  const num = (v: string | number) => <td className={`${TD} text-right tabular-nums`}>{v}</td>
  const name = lines?.map((l) => l.name).find(Boolean) || ""
  const unread = lines?.find((l) => l.unread)?.unread
  const isRed = (l: Line) => (roas(l.sales, l.spend) ?? 1) < 1
  const [w7, w14, w30] = lines || []
  // Owner, 1 Jan 2027: a draft only with €30+ ad spend in the 7 days and in the 14 days, "otherwise not enough data yet"
  const min = w7?.min ?? null
  const enough = min != null && w7.spend >= min && w14.spend >= min
  const domain = SHOPIFY_STORES[store]?.domain.replace(".myshopify.com", "")
  const head = (first: string, extra: string[]) => <thead><tr><th className={`${TH} text-left`}>{first}</th>{[...extra, "ROAS"].map((h) => <th key={h} className={`${TH} text-right`}>{h}</th>)}</tr></thead>

  return (
    <Panel
      title={name ? <ProductLink store={store} name={name} productId={productId} maxWidth={520} /> : "Product check"}
      sub={`${storeLabel(store)} · whole days, up to and including yesterday · red = ROAS under 1`}
      right={<span className="inline-flex items-center gap-3">
        {domain && <a href={`https://admin.shopify.com/store/${domain}/products/${productId}`} target="_blank" rel="noreferrer" className="text-[12.5px] underline" style={{ color: "#64b5ff" }}>Open in Shopify</a>}
        <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
      </span>}
      pad={false} icon={false} className="mb-4"
    >
      <div style={{ paddingInline: "var(--space-card)" }}>
        {error.lines && <Notice tone="error">{error.lines}</Notice>}
        {unread && <Notice tone="warning">{unread}, so these numbers are too low. Open the page again in a minute.</Notice>}
        {!lines && !error.lines && <Loading>Reading 7, 14 and 30 days…</Loading>}
        {lines && !name && <Notice tone="info">No ad spend or sales in the last 30 days.</Notice>}
        {name && !unread && w7 && w14 && isRed(w7) && isRed(w14) && !enough && min != null && <p className="pb-2 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          <Badge tone="grey">Not enough data yet</Badge> Both red, but a draft needs {money(min)} (€30) or more ad spend in the 7 days and in the 14 days.
        </p>}
        {name && !unread && w7 && w14 && isRed(w7) && isRed(w14) && enough && <p className="pb-2 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          <Badge tone="red">7 and 14 days red</Badge> The coach&apos;s draft rule{(roas(w30.sales, w30.spend) ?? 0) >= KEVIN_ROAS ? `, but over 30 days ROAS is ${KEVIN_ROAS} or more, so you decide` : ""}.
        </p>}
      </div>
      {name && lines && <div className="overflow-x-auto"><table className="w-full text-[12.5px]">
        {head("Period", ["Ad spend", "Clicks", "Sold", "Sales"])}
        <tbody>{lines.map((l) => <tr key={l.days} style={ROW_BORDER}>
          <td className={TD}>Last {l.days} days <span className="whitespace-nowrap" style={{ color: "var(--text-dim)" }}>{show(l.from)} – {show(l.to)}</span></td>
          {num(money(l.spend))}{num(l.clicks)}{num(l.units)}{num(money(l.sales))}{cell(roas(l.sales, l.spend))}
        </tr>)}</tbody>
      </table></div>}
      {error.colours && <div style={{ paddingInline: "var(--space-card)" }}><Notice tone="info">Colours: {error.colours}</Notice></div>}
      {!!colours?.length && <div className="overflow-x-auto"><table className="w-full text-[12.5px]">
        {head("Colour, last 30 days", ["Ad spend", "Clicks", "Google sales", "Sold", "Sales"])}
        <tbody>{colours.map((c) => <tr key={c.name} style={ROW_BORDER}>
          <td className={TD}>{c.name}</td>
          {num(money(c.spend))}{num(c.clicks)}{num(Math.round(c.conversions * 10) / 10)}{num(c.units ?? "—")}{num(money(c.sales))}{cell(roas(c.sales, c.spend))}
        </tr>)}</tbody>
      </table></div>}
    </Panel>
  )
}
