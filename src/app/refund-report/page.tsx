"use client"
// Finance → Refund Report. Amounts come from Shopify (the daily `refunds` sync),
// the WHY (reason, products, type) from the CS refund log (Customer Service → Refunds).
// Refund rate = refunded value ÷ revenue, per store in its own currency, overall in EUR.
import { useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useLiveReload } from "@/lib/live"
import { db } from "@/lib/db-client"
import { PageShell } from "@/components/PageShell"
import { FixBanner } from "@/components/FixBanner"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { STORE_CURRENCY, BACKUP_RATES_TEXT, fetchEurRates, toEur, type Currency, type EurRates } from "@/lib/currency"
import { keepGoodRates, type GoodRates } from "@/lib/keep-rates"
import { reasonShort, money, isGuessed, cleanNote, type CsRefund } from "@/lib/cs-log"
import { withoutReason, guessToCheck } from "@/lib/refund-rows"
import { dropStopped, isHiddenRow, STORE_COLORS, storeLabel } from "@/lib/constants"

// Database reads go through our logged-in server (/api/db), not the public Supabase key
const supabase = db
const TARGET = 5 // % of revenue
const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)
const fmtDay = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
const pct = (n: number | null) => (n == null || !isFinite(n) ? "—" : `${n.toFixed(1)}%`)
const cur = (s: string): Currency => STORE_CURRENCY[s] || "EUR"
const digits = (id: string | null | undefined) => (id ? (String(id).match(/(\d+)\D*$/)?.[1] ?? "") : "")

type Rev = { date: string; store: string; revenue: number; orders: number }
type Ref = { date: string; store: string; amount: number; order_id: string | null; source: string | null; reason: string | null }

// What CS wrote about a refund, without the import tags; vague = under 30 characters (same rule as the refund log), or
// a reason the Shopify import guessed that nobody checked yet (audit, 22 Dec 2026)
const noteOf = (r: CsRefund) => cleanNote(r.reason_note)
const isVague = (r: CsRefund) => guessToCheck(r) || noteOf(r).length < 30

export default function RefundReportPage() {
  const [days, setDays] = useState("30")
  const [rev, setRev] = useState<Rev[]>([])
  const [refunds, setRefunds] = useState<Ref[]>([])
  const [log, setLog] = useState<CsRefund[]>([])
  const [rates, setRates] = useState<EurRates | null>(null)
  const [loading, setLoading] = useState(true)
  const [errors, setErrors] = useState<string[]>([])

  const from = day(Number(days) - 1)
  const to = day(0)

  // silent = live reload: no spinner, and a reload with errors keeps the data already on screen.
  // reqId drops a response that lands after a newer full load started (e.g. the period was changed).
  const reqId = useRef(0)
  const goodRates = useRef<GoodRates>(null) // the last ECB rates that did load, for a reload whose rate download fails
  const load = (silent = false) => {
    const id = silent ? reqId.current : ++reqId.current
    if (!silent) setLoading(true)
    const errs: string[] = []
    return Promise.all([
      supabase.from("daily_revenue").select("date,store,revenue,orders").gte("date", from).limit(5000),
      supabase.from("refunds").select("date,store,amount,order_id,source,reason").gte("date", from).limit(5000),
      fetch("/api/cs-log?kind=refund").then((r) => r.json()),
      fetchEurRates(from, to),
    ])
      .then(([r, f, l, x]) => {
        if (id !== reqId.current) return
        if (r.error) errs.push(`revenue: ${r.error.message}`)
        if (f.error) errs.push(`Shopify refunds: ${f.error.message}`)
        if (l.error) errs.push(`CS refund log: ${l.error}`)
        if (silent && errs.length) return
        // Stopped stores (Blinky) count until their stop date, then drop out
        setRev(dropStopped(r.data as Rev[]))
        setRefunds(dropStopped(f.data as Ref[]))
        setLog(((l.rows || []) as CsRefund[]).filter((y) => y.refund_date >= from && !isHiddenRow(y.store, y.refund_date)))
        const kept = keepGoodRates(goodRates.current, `${from}|${to}`, x)
        goodRates.current = kept.last
        setRates(kept.rates)
      })
      .catch((e: unknown) => errs.push(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        if (silent || id !== reqId.current) return
        setErrors(errs)
        setLoading(false)
      })
  }

  useEffect(() => {
    load()
  }, [from, to])
  useLiveReload(() => load(true))

  const eur = (amount: number, store: string, date: string) => (rates ? toEur(amount, cur(store), date, rates) : amount)

  const vague = log.filter(isVague)

  const byStore = useMemo(() => {
    const m = new Map<string, { store: string; revenue: number; orders: number; refunded: number; refundsN: number; logged: number }>()
    const row = (s: string) => {
      if (!m.has(s)) m.set(s, { store: s, revenue: 0, orders: 0, refunded: 0, refundsN: 0, logged: 0 })
      return m.get(s)!
    }
    for (const r of rev) {
      row(r.store).revenue += Number(r.revenue) || 0
      row(r.store).orders += Number(r.orders) || 0
    }
    for (const r of refunds) {
      row(r.store).refunded += Number(r.amount) || 0
      row(r.store).refundsN += 1
    }
    for (const r of log) if (!isGuessed(r)) row(r.store).logged += 1
    return Array.from(m.values()).sort((a, b) => b.revenue - a.revenue)
  }, [rev, refunds, log])

  const totals = useMemo(() => {
    const revenue = rev.reduce((a, r) => a + eur(Number(r.revenue) || 0, r.store, r.date), 0)
    const refunded = refunds.reduce((a, r) => a + eur(Number(r.amount) || 0, r.store, r.date), 0)
    return { revenue, refunded, rate: revenue > 0 ? (refunded / revenue) * 100 : null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, refunds, rates])

  const byReason = useMemo(() => {
    const m = new Map<string, { n: number; eur: number; full: number }>()
    for (const r of log) {
      const x = m.get(r.reason) || { n: 0, eur: 0, full: 0 }
      x.n += 1
      x.eur += eur(Number(r.amount) || 0, r.store, r.refund_date)
      if (r.refund_type !== "partial") x.full += 1
      m.set(r.reason, x)
    }
    return Array.from(m.entries()).sort((a, b) => b[1].n - a[1].n)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log, rates])

  const byProduct = useMemo(() => {
    const m = new Map<string, { title: string; store: string; refunds: number; qty: number; reasons: Record<string, number> }>()
    for (const r of log) {
      const list = r.items.length ? r.items : [{ title: "(no product logged)", qty: 0, price: 0, variant: null, product_id: null }]
      for (const i of list) {
        const k = `${r.store}::${i.title}`
        const x = m.get(k) || { title: i.title, store: r.store, refunds: 0, qty: 0, reasons: {} }
        x.refunds += 1
        x.qty += i.qty
        x.reasons[r.reason] = (x.reasons[r.reason] || 0) + 1
        m.set(k, x)
      }
    }
    return Array.from(m.values()).sort((a, b) => b.refunds - a.refunds).slice(0, 25)
  }, [log])

  // Shopify refunds without a reason from a person: not in the log, or only with the import's guess (audit, 22 Dec 2026:
  // the 07:00 import made this list empty although nobody had filled in a reason). `row` = the row to open.
  const shopifyRefunds = refunds.filter((r) => r.source === "shopify")
  const unlogged = useMemo(() => {
    return withoutReason(shopifyRefunds, log).sort((a, b) => b.refund.date.localeCompare(a.refund.date))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refunds, log])

  const loggedTotal = log.length
  const withReason = log.filter((r) => !isGuessed(r)).length
  // Tiles are numbers only (owner, 17 Dec 2026): no click-to-scroll; the tables are right below
  const rateTone = totals.rate == null ? undefined : totals.rate > TARGET ? "var(--red)" : "var(--green)"

  return (
    <PageShell
      title="Refund Report"
      breadcrumb="Finance → Refund Report"
      description="How much we refund per store (goal: under 5% of revenue). Also why customers get a refund and which products cause it. Reasons come from the CS refund log."
      stats={[
        { label: `Refund rate (${days} days)`, value: loading ? "—" : pct(totals.rate), color: rateTone, sub: `goal: under ${TARGET}% of revenue` },
        { label: `Refunded (${days} days)`, value: loading ? "—" : `€${Math.round(totals.refunded).toLocaleString("en-IE")}`, sub: `${refunds.length} refunds in Shopify` },
        { label: "Logged by CS", value: loading ? "—" : `${withReason} / ${shopifyRefunds.length}`, sub: `refunds with a reason filled in · ${unlogged.length} without a reason` },
        { label: "Top reason", value: loading ? "—" : byReason[0] ? reasonShort(byReason[0][0]) : "—", sub: byReason[0] ? `${byReason[0][1].n} of ${loggedTotal} logged` : undefined },
      ]}
    >
      {/* Filters live in the filter row (owner, 17 Dec 2026): the period moved here from the title row */}
      <FilterBar>
        <PillSelect label="Period" value={days} onChange={setDays} options={[{ value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }]} />
      </FilterBar>
      <FixBanner />
      {errors.length > 0 && <Notice tone="error">Couldn&apos;t load everything: {errors.join(" · ")}</Notice>}
      {/* The amounts below are in euros at the backup rates then: said, like on Profit & Loss (owner, 2 Jan 2027: "go fix all") */}
      {rates?.fallback && <Notice tone="warning">{BACKUP_RATES_TEXT}</Notice>}
      {loading && rev.length === 0 ? (
        <Loading>Loading refunds…</Loading>
      ) : (
        <>
          <div id="rr-stores" />
          <Panel title="Refund rate per store" sub="Refund rate = refunded amount ÷ revenue. Each store in its own currency. Refund amounts come from Shopify (updated every hour)." pad={false} className="mb-4">
            <table className="w-full">
              <thead>
                <tr style={{ color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left`}>Store</th>
                  <th className={`${TH} text-right`}>Revenue</th>
                  <th className={`${TH} text-right`}>Orders</th>
                  <th className={`${TH} text-right`}>Refunded amount</th>
                  <th className={`${TH} text-right`}>Number of refunds</th>
                  <th className={`${TH} text-right`}>Refund rate</th>
                  <th className={`${TH} text-right`}>Logged by CS</th>
                </tr>
              </thead>
              <tbody>
                {byStore.map((s) => {
                  const rate = s.revenue > 0 ? (s.refunded / s.revenue) * 100 : null
                  return (
                    <tr key={s.store} className="row-hover" style={ROW_BORDER}>
                      <td className={TD} style={{ color: "var(--text)" }}>
                        <span className="inline-flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: STORE_COLORS[s.store] || "#666" }} />
                          <span className="font-medium">{storeLabel(s.store)}</span>
                        </span>
                      </td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{money(s.revenue, cur(s.store))}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{s.orders}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{money(s.refunded, cur(s.store))}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{s.refundsN}</td>
                      <td className={`${TD} text-right`}>
                        {rate == null ? <span style={{ color: "var(--text-dim)" }}>—</span> : <Badge tone={rate > TARGET ? "red" : "green"}>{pct(rate)}</Badge>}
                      </td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: s.logged < s.refundsN ? "var(--orange)" : "var(--text-muted)" }}>{s.logged} / {s.refundsN}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </Panel>

          <div id="rr-reasons" className="grid lg:grid-cols-2 mb-4 gap-std">
            <Panel title="Why customers get refunded" sub="From the CS refund log." pad={false}>
              {byReason.length === 0 ? (
                <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No refunds logged in this period yet. CS logs them in Customer Service → Refunds.</div>
              ) : (
                <table className="w-full">
                  <thead>
                    <tr style={{ color: "var(--text-dim)" }}>
                      <th className={`${TH} text-left`}>Reason</th>
                      <th className={`${TH} text-right`}>Refunds</th>
                      <th className={`${TH} text-right`}>% of all</th>
                      <th className={`${TH} text-right`}>Full refunds</th>
                      <th className={`${TH} text-right`}>Value (EUR)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byReason.map(([k, v]) => (
                      <tr key={k} className="row-hover" style={ROW_BORDER}>
                        <td className={TD} style={{ color: "var(--text)" }}>{reasonShort(k)}</td>
                        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{v.n}</td>
                        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{pct((v.n / loggedTotal) * 100)}</td>
                        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{v.full}</td>
                        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{money(v.eur, "EUR")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Panel>

            <Panel title="Most refunded products" sub="From the CS refund log, with every reason per product. Many QUALITY → check the supplier; many SIZING → fix the size chart; many FULFILMENT/SHIPPING → talk to the supplier or agent." pad={false}>
              {byProduct.length === 0 ? (
                <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No products logged in this period yet.</div>
              ) : (
                <table className="w-full">
                  <thead>
                    <tr style={{ color: "var(--text-dim)" }}>
                      <th className={`${TH} text-left`}>Product</th>
                      <th className={`${TH} text-right`}>Refunds</th>
                      <th className={`${TH} text-right`}>Units</th>
                      <th className={`${TH} text-left`}>Reasons (how many)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {byProduct.map((p) => {
                      const reasons = Object.entries(p.reasons).sort((a, b) => b[1] - a[1])
                      return (
                        <tr key={`${p.store}${p.title}`} className="row-hover" style={ROW_BORDER}>
                          <td className={`${TD} max-w-[220px]`}>
                            <div className="truncate" style={{ color: "var(--text)" }}>{p.title}</div>
                            <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{storeLabel(p.store)}</div>
                          </td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{p.refunds}</td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{p.qty}</td>
                          <td className={TD} style={{ color: "var(--text-muted)" }}>
                            {reasons.length ? reasons.map(([k, n]) => <div key={k} className="text-[11.5px] whitespace-nowrap">{reasonShort(k)}{n > 1 ? ` ×${n}` : ""}</div>) : "—"}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </Panel>
          </div>

          {/* Kevin (14 Dec 2026): every refund says exactly what it was, not only the category */}
          <div id="rr-every" />
          <Panel
            title="Every refund: what it was"
            sub="Each logged refund with what CS wrote about it. Vague = shorter than 30 characters, only a category, or a reason the Shopify import guessed: open it on the Refunds page and write exactly which product, what was wrong and what was agreed."
            right={<Badge tone={vague.length ? "amber" : "green"}>{vague.length ? `${vague.length} too vague` : "all specific"}</Badge>}
            pad={false}
            className="mb-4"
          >
            {log.length === 0 ? (
              <div className="p-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No refunds logged in this period.</div>
            ) : (
              <table className="w-full">
                <thead>
                  <tr style={{ color: "var(--text-dim)" }}>
                    <th className={`${TH} text-left`}>Date</th>
                    <th className={`${TH} text-left`}>Store · order</th>
                    <th className={`${TH} text-left`}>Products</th>
                    <th className={`${TH} text-left`}>Reason</th>
                    <th className={`${TH} text-left`}>What exactly happened</th>
                    <th className={`${TH} text-right`}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {[...log].sort((a, b) => (a.refund_date < b.refund_date ? 1 : -1)).slice(0, 200).map((r) => {
                    const note = noteOf(r)
                    const bad = isVague(r)
                    return (
                      <tr key={r.id} className="row-hover align-top" style={ROW_BORDER}>
                        <td className={TD} style={{ color: "var(--text)" }}>{fmtDay(r.refund_date)}</td>
                        <td className={`${TD} text-[11.5px] whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{storeLabel(r.store)} · {r.order_number}</td>
                        <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)", maxWidth: 220 }}>{(r.items || []).map((i) => i.title).join(", ") || "—"}</td>
                        <td className={`${TD} text-[11.5px] whitespace-nowrap`}>{reasonShort(r.reason)}{r.refund_type === "partial" ? " · partial" : ""}</td>
                        <td className={`${TD} text-[12px]`} style={{ color: bad ? "var(--orange)" : "var(--text)", maxWidth: 420 }}>
                          {note || "nothing written"}
                          {bad && <> · <Link href={`/refunds?store=${encodeURIComponent(r.store)}&order=${encodeURIComponent(r.order_number)}`} className="underline" style={{ color: "var(--accent)" }}>make it specific</Link></>}
                        </td>
                        <td className={`${TD} text-right tabular-nums`}>{money(Number(r.amount), r.currency || cur(r.store))}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </Panel>

          <div id="rr-unlogged" />
          {/* One block layout (owner, 17 Dec 2026): a heading is a Panel title, not a filter row */}
          {unlogged.length === 0 ? (
            <EmptyState title="Every Shopify refund in this period has a reason">Nothing to do here.</EmptyState>
          ) : (
            <Panel title="Refunds in Shopify without a reason" sub="Log the reason for each one, so this report knows why." pad={false}>
              <table className="w-full">
                <thead>
                  <tr style={{ color: "var(--text-dim)" }}>
                    <th className={`${TH} text-left`}>Date</th>
                    <th className={`${TH} text-left`}>Store</th>
                    <th className={`${TH} text-left`}>Shopify order ID</th>
                    <th className={`${TH} text-right`}>Amount</th>
                    <th className={`${TH} text-right`}></th>
                  </tr>
                </thead>
                <tbody>
                  {unlogged.slice(0, 50).map(({ refund: r, row }, i) => (
                    <tr key={i} className="row-hover" style={ROW_BORDER}>
                      <td className={TD} style={{ color: "var(--text)" }}>{fmtDay(r.date)}</td>
                      <td className={`${TD} text-[11.5px] whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{storeLabel(r.store)}</td>
                      <td className={`${TD} text-[11.5px] tabular-nums`} style={{ color: "var(--text-muted)" }}>{digits(r.order_id)}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{money(Number(r.amount), cur(r.store))}</td>
                      <td className={`${TD} text-right`}>
                        {/* Already in the log with a guessed reason: open that row, a new form would log the refund twice */}
                        <Link href={row ? `/refunds?store=${encodeURIComponent(row.store)}&order=${encodeURIComponent(row.order_number)}` : `/refunds?store=${encodeURIComponent(r.store)}&order_id=${digits(r.order_id)}`} className="text-[11.5px] underline" style={{ color: "var(--accent)" }}>Log it</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          )}
        </>
      )}
    </PageShell>
  )
}
