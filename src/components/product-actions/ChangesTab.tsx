"use client"
// Changes made: every product change that was applied, newest first, grouped by day (owner, 11 Dec 2026).
import { storeLabel } from "@/lib/constants"
import { useEffect, useMemo, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { ProductLink } from "@/components/ProductLink"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { useLiveReload } from "@/lib/live"
import { STORE_CURRENCY } from "@/lib/currency"
import type { AppliedChange } from "@/app/api/product-actions/changes/route"
import { isRecrawl, isTypeChange } from "@/lib/backcheck-rules"

const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
const KIND: Record<string, { label: string; tone: "red" | "green" | "amber" | "blue" | "grey" | "accent" }> = {
  draft: { label: "Drafted", tone: "red" }, publish: { label: "Published", tone: "green" }, price: { label: "Price", tone: "blue" },
  title: { label: "Title", tone: "accent" }, image: { label: "Image", tone: "amber" }, settings: { label: "Size settings", tone: "grey" },
  recrawl: { label: "Fix listing", tone: "amber" }, ptype: { label: "Product type", tone: "accent" },
}
// A "Fix listing" re-crawl and a product type are logged as kind settings (lib/backcheck-rules.ts)
const kindKey = (r: AppliedChange) => (isRecrawl(r) ? "recrawl" : isTypeChange(r) ? "ptype" : r.kind)
const day = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", weekday: "short", day: "numeric", month: "short" }).format(new Date(iso))
const time = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit" }).format(new Date(iso))

export function ChangesTab() {
  const [rows, setRows] = useState<AppliedChange[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [days, setDays] = useState(30)
  const [fStore, setFStore] = useState<FilterValue>(EMPTY_FILTER)
  const [fKind, setFKind] = useState<FilterValue>(EMPTY_FILTER)
  const [q, setQ] = useState("")
  const load = (silent = false) => fetch(`/api/product-actions/changes?days=${days}`, { cache: "no-store" }).then((r) => r.json())
    .then((j) => { if (j.error) throw new Error(j.error); setRows(j.rows); setError(null) })
    .catch((e) => { if (!silent) setError(e instanceof Error ? e.message : String(e)) })
  useEffect(() => { setRows(null); load() }, [days]) // eslint-disable-line react-hooks/exhaustive-deps
  useLiveReload(() => load(true))

  const stores = useMemo(() => Array.from(new Set((rows || []).map((r) => r.store))).sort(), [rows])
  const kinds = useMemo(() => Array.from(new Set((rows || []).map((r) => KIND[kindKey(r)]?.label || r.kind))).sort(), [rows])
  const shown = (rows || []).filter((r) => passes(fStore, r.store) && passes(fKind, KIND[kindKey(r)]?.label || r.kind) && (!q || (r.product || "").toLowerCase().includes(q.toLowerCase())))
  const groups = useMemo(() => {
    const m = new Map<string, AppliedChange[]>()
    for (const r of shown) { const d = day(r.at); if (!m.has(d)) m.set(d, []); m.get(d)!.push(r) }
    return Array.from(m.entries())
  }, [shown])
  const todayKey = day(new Date().toISOString())
  const count = (k: string) => shown.filter((r) => kindKey(r) === k).length
  const products = new Set(shown.map((r) => `${r.store}|${r.product_id || r.product}`)).size

  const value = (r: AppliedChange, v: string | null) => {
    if (v == null || v === "") return "—"
    // The hourly Shopify check logs one price per variant ("54.95,54.95,…"): show one price, or the range when they differ
    const nums = v.split(",").map((x) => Number(x.trim())).filter((n) => !isNaN(n) && n > 0)
    if (r.kind === "price" && nums.length) {
      const c = SIGN[STORE_CURRENCY[r.store] || "EUR"] || ""
      const lo = Math.min(...nums), hi = Math.max(...nums)
      return lo === hi ? `${c}${lo.toFixed(2)}` : `${c}${lo.toFixed(2)}–${c}${hi.toFixed(2)} (mixed)`
    }
    return v.length > 60 ? `${v.slice(0, 57)}…` : v
  }

  return (
    <PageShell
      title="Changes made"
      breadcrumb="Front End → Product Actions → Changes made"
      description="Every product change that was applied in Shopify, newest first: drafts, publishes, price changes and listing fixes, with the reason and who did it."
      stats={[
        { label: "Changes", value: rows ? String(shown.length) : "—", sub: `Last ${days} days` },
        { label: "Products changed", value: rows ? String(products) : "—", sub: "Different products" },
        { label: "Today", value: rows ? String(shown.filter((r) => day(r.at) === todayKey).length) : "—", color: "var(--green)", sub: "Applied today" },
        { label: "Prices · Drafts", value: rows ? `${count("price")} · ${count("draft")}` : "—", sub: `${count("publish")} published · ${count("title") + count("image") + count("recrawl") + count("ptype")} listing fixes · ${count("settings")} size settings` },
      ]}
    >
      {/* Refresh for the whole list on the right of the filter row (owner, 17 Dec 2026: every button in one place) */}
      <FilterBar right={<Button size="sm" onClick={() => load()}>Refresh</Button>}>
        <FilterSelect label="Store" options={stores} value={fStore} onChange={setFStore} />
        <FilterSelect label="Change" options={kinds} value={fKind} onChange={setFKind} />
        {/* A single choice: PillSelect (STYLE.md) */}
        <PillSelect label="Period" value={String(days)} onChange={(v) => { const n = parseInt(v); if (n) setDays(n) }}
          options={[7, 30, 90, 365].map((n) => ({ value: String(n), label: `${n} days` }))} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search product…" className="h-8 px-3 rounded-lg text-[12.5px] bg-transparent" style={{ border: "1px solid rgba(255,255,255,0.12)", color: "var(--text)" }} />
      </FilterBar>
      {error && <Notice tone="error">{error}</Notice>}
      {!rows && !error && <Loading>Loading changes…</Loading>}
      {rows && !shown.length && <EmptyState title="No changes found">Nothing was applied in this period with these filters.</EmptyState>}
      {groups.map(([d, list]) => (
        <Panel key={d} title={`${d === todayKey ? "Today · " : ""}${d}`} sub={`${list.length} change${list.length === 1 ? "" : "s"}`} pad={false} className="mb-4" icon={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr>
                  <th className={`${TH} text-left`}>Time</th>
                  <th className={`${TH} text-left`}>Store</th>
                  <th className={`${TH} text-left`}>Product</th>
                  <th className={`${TH} text-left`}>Change</th>
                  <th className={`${TH} text-left`}>Before → after</th>
                  <th className={`${TH} text-left`}>Why</th>
                  <th className={`${TH} text-left`}>By</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r, i) => (
                  <tr key={i} style={ROW_BORDER}>
                    <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{time(r.at)}</td>
                    <td className={`${TD} whitespace-nowrap`}>{storeLabel(r.store)}</td>
                    <td className={TD}>{r.product ? <ProductLink store={r.store} name={r.product} productId={r.product_id || undefined} maxWidth={320} /> : <span style={{ color: "var(--text-muted)" }}>{r.product_id || "—"}</span>}</td>
                    <td className={TD}><Badge tone={KIND[kindKey(r)]?.tone || "grey"}>{KIND[kindKey(r)]?.label || r.kind}</Badge></td>
                    <td className={`${TD} whitespace-nowrap`}>{r.old_value || r.new_value ? <>{value(r, r.old_value)} <span style={{ color: "var(--text-muted)" }}>→</span> {value(r, r.new_value)}</> : "—"}</td>
                    <td className={TD} style={{ color: "var(--text-muted)", maxWidth: 380 }}>{r.reason}</td>
                    <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{r.by || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ))}
    </PageShell>
  )
}
