"use client"
// Customer Service → Reports. Built from the CS log (Refunds + Store Credit pages).
// A "case" is one logged refund or store credit. "Kept the sale" = the customer took
// store credit or a partial refund instead of a full refund (the funnel worked).
import { useEffect, useMemo, useRef, useState } from "react"
import { db } from "@/lib/db-client"
import { useLiveReload } from "@/lib/live"
import { PageShell } from "@/components/PageShell"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { More } from "@/components/Section"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { Panel, Badge, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { SHOPIFY_STORES } from "@/lib/constants"
import { STORE_CURRENCY, fetchEurRates, toEur, type Currency, type EurRates } from "@/lib/currency"
import { reasonLabel, reasonShort, money, isGuessed, type CsRefund, type CsStoreCredit } from "@/lib/cs-log"
import { withoutReason } from "@/lib/refund-rows"
import { storeLabel } from "@/lib/constants"

// Database reads go through our logged-in server (/api/db), not the public Supabase key
const supabase = db
const UNLOGGED = "unlogged"
const reasonName = (k: string) => (k === UNLOGGED ? "No reason logged yet" : reasonLabel(k))
const digits = (id: string | null | undefined) => (id ? (String(id).match(/(\d+)\D*$/)?.[1] ?? "") : "")
type ShopifyRefund = { date: string; store: string; amount: number; order_id: string | null; source: string | null; reason: string | null }

type Case = {
  // "unlogged" = refunded in Shopify but CS hasn't logged why yet
  kind: "full" | "partial" | "credit" | "unlogged"
  date: string
  store: string
  reason: string
  eur: number
  by: string
  products: string[]
}

const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "—")
const asCur = (c: string): Currency => (c === "USD" || c === "GBP" || c === "AUD" ? c : "EUR")
// "Women's Lace Bodice Midi Dress – …" → "dress"
const productType = (title: string) => {
  const head = title.split(/\s[–—|-]\s/)[0].toLowerCase().replace(/[^a-z ]/g, " ").trim().split(/\s+/)
  const w = head[head.length - 1] || "other"
  return w.endsWith("es") && w.length > 5 ? w.slice(0, -2) : w.endsWith("s") && w.length > 4 && !w.endsWith("ss") ? w.slice(0, -1) : w
}

type Row = { key: string; cases: number; full: number; partial: number; credit: number; unlogged: number; eur: number }
function group(cases: Case[], keyOf: (c: Case) => string[]): Row[] {
  const m = new Map<string, Row>()
  for (const c of cases) {
    for (const key of keyOf(c)) {
      const r = m.get(key) || { key, cases: 0, full: 0, partial: 0, credit: 0, unlogged: 0, eur: 0 }
      r.cases += 1
      r[c.kind] += 1
      r.eur += c.eur
      m.set(key, r)
    }
  }
  return Array.from(m.values()).sort((a, b) => b.cases - a.cases)
}

function Breakdown({ title, sub, rows, label }: { title: string; sub?: string; rows: Row[]; label: (k: string) => string }) {
  return (
    <Panel title={title} sub={sub} pad={false}>
      {rows.length === 0 ? (
        <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>Nothing logged in this period.</div>
      ) : (
        <table className="w-full table-tight">
          <thead>
            <tr style={{ color: "var(--text-dim)" }}>
              <th className={`${TH} text-left`}></th>
              <th className={`${TH} text-right`} title="One case = one logged refund or store credit">Cases</th>
              <th className={`${TH} text-right`} title="Full refund">Full</th>
              <th className={`${TH} text-right`} title="Partial refund">Partial</th>
              <th className={`${TH} text-right`} title="Store credit">Credit</th>
              <th className={`${TH} text-right`} title="Refunded in Shopify, but CS did not log a reason yet">No reason</th>
              <th className={`${TH} text-right`} title="Customer took store credit or a partial refund, not a full refund">Kept sale</th>
              <th className={`${TH} text-right`} title="In EUR">Value</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const logged = r.cases - r.unlogged
              const kept = logged > 0 ? (r.partial + r.credit) / logged : 0
              return (
                <tr key={r.key} className="row-hover" style={ROW_BORDER}>
                  <td className={`${TD} max-w-[200px] truncate`} style={{ color: "var(--text)" }}>{label(r.key)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{r.cases}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.full}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.partial}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.credit}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: r.unlogged ? "var(--orange)" : "var(--text-dim)" }}>{r.unlogged}</td>
                  <td className={`${TD} text-right`}>{logged > 0 ? <Badge tone={kept >= 0.5 ? "green" : kept > 0 ? "amber" : "red"}>{pct(r.partial + r.credit, logged)}</Badge> : <span style={{ color: "var(--text-dim)" }}>—</span>}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{money(r.eur, "EUR")}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </Panel>
  )
}

export default function CSReportsPage() {
  const [days, setDays] = useState("30")
  const [stores, setStores] = useState<FilterValue>(EMPTY_FILTER)
  const [refunds, setRefunds] = useState<CsRefund[]>([])
  const [credits, setCredits] = useState<CsStoreCredit[]>([])
  const [shopify, setShopify] = useState<ShopifyRefund[]>([])
  const [rates, setRates] = useState<EurRates | null>(null)
  const [loading, setLoading] = useState(true)
  // Refunds logged without clicking Find have no Shopify order id, so the same refund would also show
  // as "No reason" from Shopify. Look up their order id by store + order number (key: "store|number").
  const [foundIds, setFoundIds] = useState<Record<string, string>>({})
  const asked = useRef(new Set<string>()) // lookups already started (live reload must not repeat them)
  const [error, setError] = useState<string | null>(null)

  const load = (silent = false) =>
    Promise.all([
      fetch("/api/cs-log?kind=refund").then((r) => r.json()),
      fetch("/api/cs-log?kind=credit").then((r) => r.json()),
      fetchEurRates(day(120), day(0)),
      supabase.from("refunds").select("date,store,amount,order_id,source,reason").gte("date", day(120)).limit(5000),
    ])
      .then(([a, b, x, f]) => {
        // Live reload: keep the old numbers if any part failed
        if (silent && (a.error || b.error || f.error)) return
        setShopify(((f.data || []) as ShopifyRefund[]).filter((r) => r.source === "shopify"))
        if (a.error || b.error || f.error) setError(a.error || b.error || `Shopify refunds: ${f.error?.message}`)
        else if (silent) setError(null)
        setRefunds(a.rows || [])
        setCredits(b.rows || [])
        setRates(x)
      })
      .catch((e: unknown) => {
        if (!silent) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useLiveReload(() => load(true))
  useEffect(() => {
    const keyOf = (r: CsRefund) => `${r.store}|${digits(r.order_number)}`
    // Orders Shopify says don't exist (18 Dec 2026: 11 Lumé refund-sheet orders from October, older than the 60 days of
    // orders Shopify returns) are remembered in this browser, so they aren't asked again on every open
    const NOT_FOUND = "cs-reports-orders-not-found"
    let notFound = new Set<string>()
    try { notFound = new Set(JSON.parse(localStorage.getItem(NOT_FOUND) || "[]") as string[]) } catch { /* empty */ }
    const todo = Array.from(new Set(
      refunds
        .filter((r) => !digits(r.shopify_order_id) && digits(r.order_number) && r.refund_date >= day(120))
        .map(keyOf)
        .filter((k) => !asked.current.has(k) && !notFound.has(k)),
    )).slice(0, 40) // the Refunds page links these for good in the background; this only fixes the count now
    if (!todo.length) return
    todo.forEach((k) => asked.current.add(k))
    ;(async () => {
      const out: Record<string, string> = {}
      for (let i = 0; i < todo.length; i += 5) {
        await Promise.all(todo.slice(i, i + 5).map(async (k) => {
          const [store, num] = k.split("|")
          try {
            const res = await fetch(`/api/shopify-order?store=${encodeURIComponent(store)}&order=${encodeURIComponent(num)}`)
            const j = await res.json()
            out[k] = res.ok && j.shopify_order_id ? String(j.shopify_order_id) : ""
            if (res.status === 404) notFound.add(k)
          } catch {
            out[k] = ""
          }
        }))
      }
      setFoundIds((x) => ({ ...x, ...out }))
      try { localStorage.setItem(NOT_FOUND, JSON.stringify(Array.from(notFound).slice(-500))) } catch { /* full or blocked */ }
    })()
  }, [refunds])

  const from = day(Number(days) - 1)
  const cases: Case[] = useMemo(() => {
    const eur = (n: number, c: string, d: string) => (rates ? toEur(n, asCur(c), d, rates) : n)
    const list: Case[] = [
      // Only the import's guess = nobody gave a reason yet, and nobody on the team handled it (audit, 22 Dec 2026)
      ...refunds.map((r): Case => ({
        kind: isGuessed(r) ? "unlogged" : r.refund_type === "partial" ? "partial" : "full",
        date: r.refund_date,
        store: r.store,
        reason: isGuessed(r) ? UNLOGGED : r.reason,
        eur: eur(Number(r.amount) || 0, r.currency, r.refund_date),
        by: isGuessed(r) ? "(not logged)" : r.logged_by || "(no name)",
        products: r.items.map((i) => i.title),
      })),
      ...credits.map((c) => ({
        kind: "credit" as const,
        date: c.issue_date,
        store: c.store,
        reason: c.reason,
        eur: eur(Number(c.amount) || 0, c.currency, c.issue_date),
        by: c.logged_by || "(no name)",
        products: [],
      })),
    ]
    // Shopify refunds without a CS log entry count as "no reason logged yet" (the same rule as the Refund Report).
    // A logged refund without the order id is matched on store + order number (its id looked up above).
    const log = refunds.map((r) => (digits(r.shopify_order_id) ? r : { ...r, shopify_order_id: foundIds[`${r.store}|${digits(r.order_number)}`] || null }))
    for (const { refund: r, row } of withoutReason(shopify, log)) {
      if (row) continue // in the log with only a guess: counted above
      list.push({ kind: "unlogged", date: r.date, store: r.store, reason: UNLOGGED, eur: eur(Number(r.amount) || 0, STORE_CURRENCY[r.store] || "EUR", r.date), by: "(not logged)", products: [] })
    }
    return list.filter((c) => c.date >= from && passes(stores, c.store))
  }, [refunds, credits, shopify, rates, from, stores, foundIds])

  const unloggedN = cases.filter((c) => c.kind === "unlogged").length
  const loggedCases = cases.length - unloggedN
  const kept = cases.filter((c) => c.kind === "partial" || c.kind === "credit").length
  const byReason = group(cases, (c) => [c.reason])
  const topLogged = byReason.find((r) => r.key !== UNLOGGED)
  const byStore = group(cases, (c) => [c.store])
  const byType = group(cases.filter((c) => c.products.length), (c) => Array.from(new Set(c.products.map(productType))))
  const byPerson = group(cases.filter((c) => c.kind !== "unlogged"), (c) => [c.by])
  const creditsInPeriod = credits.filter((c) => c.issue_date >= from && passes(stores, c.store))
  const used = creditsInPeriod.filter((c) => c.status === "used").length

  // Cases per week (oldest → newest), for a quick trend.
  const weeks = useMemo(() => {
    const n = Math.ceil(Number(days) / 7)
    return Array.from({ length: n }, (_, i) => {
      const end = day(i * 7)
      const start = day(i * 7 + 6)
      const inWeek = cases.filter((c) => c.date >= start && c.date <= end)
      return { label: new Date(start + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }), n: inWeek.length, kept: inWeek.filter((c) => c.kind === "partial" || c.kind === "credit").length, unlogged: inWeek.filter((c) => c.kind === "unlogged").length }
    }).reverse()
  }, [cases, days])
  const maxWeek = Math.max(1, ...weeks.map((w) => w.n))
  // one place (owner, 17 Dec 2026): tiles are numbers only (no click to jump), and Store / Period sit in the filter row

  return (
    <PageShell
      title="Reports"
      breadcrumb="Customer Service → Reports"
      description="What CS handled. One case = one refund or store credit. See cases per reason, store, product type and team member. “Kept the sale” = the customer took store credit or a partial refund, not a full refund."
      stats={[
        { label: `Cases (last ${days} days)`, value: loading ? "—" : String(cases.length), sub: unloggedN ? `${unloggedN} without a reason yet` : "all logged by CS" },
        { label: "Kept the sale", value: loading ? "—" : loggedCases ? pct(kept, loggedCases) : "—", sub: loggedCases ? `${kept} of ${loggedCases} logged cases` : "needs logged cases", color: loggedCases ? (kept / loggedCases >= 0.5 ? "var(--green)" : "var(--orange)") : undefined },
        { label: "Most common reason", value: loading ? "—" : topLogged ? reasonShort(topLogged.key) : "—", sub: topLogged ? `${topLogged.cases} cases` : "needs logged cases" },
        { label: "Store credit used", value: loading ? "—" : creditsInPeriod.length ? `${used} / ${creditsInPeriod.length}` : "—", sub: "of the credits given in this period" },
      ]}
    >
      <FilterBar>
        <FilterSelect label="Store" options={Object.keys(SHOPIFY_STORES)} value={stores} onChange={setStores} />
        <PillSelect label="Period" value={days} onChange={setDays} options={[{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }]} />
      </FilterBar>
      {error && <Notice tone="error">Couldn&apos;t load the CS log: {error}</Notice>}
      {loading ? (
        <Loading>Loading CS cases…</Loading>
      ) : cases.length === 0 ? (
        <EmptyState title="No cases logged in this period">
          {/* one place: Refunds, Store Credit and Refund Report are in the sidebar, so no plain links here (owner, 17 Dec 2026) */}
          No refunds in Shopify and nothing logged in this period. This report fills up when CS logs refunds on Refunds and credits on Store Credit. Refunds as a % of revenue are on the Refund Report.
        </EmptyState>
      ) : (
        <>
          {unloggedN > 0 && (
            <Notice tone="warning">
              {unloggedN} refund{unloggedN !== 1 ? "s" : ""} in Shopify {unloggedN !== 1 ? "have" : "has"} no reason logged yet. Log them on the Refund Report (button &quot;Log it&quot;). Then this report can show why.
            </Notice>
          )}
          <Panel title="Cases per week" className="mb-4">
            <div className="flex items-end gap-2 h-[110px]">
              {weeks.map((w) => (
                <div key={w.label} className="flex-1 flex flex-col items-center gap-1">
                  <span className="text-[10.5px] tabular-nums" style={{ color: "var(--text-muted)" }}>{w.n || ""}</span>
                  <div className="w-full rounded-t flex flex-col justify-end overflow-hidden" style={{ height: `${(w.n / maxWeek) * 70}px` }}>
                    <div style={{ height: `${w.n ? (w.unlogged / w.n) * 100 : 0}%`, background: "#8e8e93" }} />
                    <div style={{ height: `${w.n ? ((w.n - w.unlogged - w.kept) / w.n) * 100 : 0}%`, background: "#b4505a" }} />
                    <div style={{ height: `${w.n ? (w.kept / w.n) * 100 : 0}%`, background: "#3fae6a" }} />
                  </div>
                  <span className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{w.label}</span>
                </div>
              ))}
            </div>
            <More label="Colours" className="mt-2">Green = sale kept (credit or partial refund). Red = full refund. Grey = no reason logged yet.</More>
          </Panel>
          <div className="grid lg:grid-cols-2 mb-4 gap-std">
            <Breakdown title="By reason" rows={byReason} label={reasonName} />
            <Breakdown title="By store" sub="Refunds as a % of revenue: see the Refund Report." rows={byStore} label={storeLabel} />
          </div>
          <div className="grid lg:grid-cols-2 gap-std">
            <Breakdown title="By product type" sub="Based on the products ticked on each refund." rows={byType} label={(k) => k.charAt(0).toUpperCase() + k.slice(1)} />
            <Breakdown title="By team member" sub="Based on the “Logged by” name on each case." rows={byPerson} label={(k) => k} />
          </div>
        </>
      )}
    </PageShell>
  )
}
