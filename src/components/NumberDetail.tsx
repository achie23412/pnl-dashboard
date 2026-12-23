"use client"
// Daily Report: a click on any number opens this. A sum shows every order, refund, ad account or day behind it; a worked out
// number (profit, ROAS, fees …) shows its parts, and each part opens its own rows (owner, 23 Dec 2026: "make everything
// clickable ... where the data came from ... all based on exact data always"). The rows are made in lib/report-detail.ts.
import { createPortal } from "react-dom"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Loading, Notice, TH, TD, ROW_BORDER } from "@/components/ui"
import { storeLabel, TRANSACTION_FEE_RATE } from "@/lib/constants"
import { mediaBuyerRate, type FeeSettings } from "@/lib/fee-settings"
import type { EurRates } from "@/lib/currency"
import type { OrderCogsLine } from "@/lib/order-cogs"
import type { SaleLine, RefundInfo } from "@/lib/report-lines"
import type { RevenueRow, SpendRow } from "@/lib/types"
import { adParts, cogsRows, eur2, feeParts, partsOf, ratesText, refundRows, saleRows, savedDayRows, spendRows, sumEur, visitRows, type AdRow, type CogsDay, type DetailKey, type DetailRow, type Part, type RefundSaved, type Totals } from "@/lib/report-detail"

export type OpenNumber = { key: DetailKey; store: string | null; channel?: string } // store null = all stores in the table
// How the supplier costs were read: error = not at all, old = these are the last costs that could be read, failed = stores
// whose USAdrop orders are missing or partial
export type CogsRead = { error: string | null; old: boolean; failed: string[]; errors: string[] }
export type StoreTotals = Totals & { store: string; be: number | null }

const TITLE: Record<DetailKey, string> = {
  revenue: "Revenue", orders: "Orders", aov: "Average order value", cvr: "Conversion rate", visits: "Visits", roas: "ROAS", be: "Break-even ROAS", spend: "Ad spend", cogs: "COGS", cogs_pct: "COGS %", refunds: "Refunds", fees: "Fees", profit: "Profit", profit_pct: "Profit %", ads: "Ad results",
}
// Where the rows come from, one line
const SOURCE: Partial<Record<DetailKey, string>> = {
  revenue: "From Shopify: every order placed in these days, at what the customer paid.",
  orders: "From Shopify: every order placed in these days, at what the customer paid.",
  refunds: "From Shopify: every refund made in these days. The order itself can be older.",
  cogs: "What the supplier charges for the orders placed in these days.",
  spend: "From the ad accounts: what they spent in these days, in the store's own time.",
  ads: "From the ad accounts, in the store's own time.",
  visits: "From Shopify Analytics: visits by real people, bots left out.",
}
const LISTS: DetailKey[] = ["revenue", "orders", "refunds", "cogs", "spend", "visits"]
const SHOWN = 100

// One read per store, kept for a minute so going back and forth doesn't ask Shopify again
type Read = { orders?: SaleLine[]; refunds?: RefundInfo[]; note?: string | null; error?: string }
const kept = new Map<string, { at: number; data: Promise<Read> }>()
function read(what: "orders" | "refunds", store: string, from: string, to: string): Promise<Read> {
  const url = `/api/report-lines?what=${what}&store=${encodeURIComponent(store)}&from=${from}&to=${to}`
  const hit = kept.get(url)
  if (hit && Date.now() - hit.at < 60_000) return hit.data
  const data = fetch(url, { cache: "no-store" }).then((r) => r.json() as Promise<Read>).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
  kept.set(url, { at: Date.now(), data })
  data.then((d) => { if (d.error) kept.delete(url) })
  return data
}

export function NumberDetail({ open, onClose, from, to, label, stores, totals, revenue, spend, refunds, sessions, rates, cogsDays, cogsLines, cogsRead, feeSettings, ads }: {
  open: OpenNumber | null
  onClose: () => void
  from: string
  to: string
  label: string
  stores: StoreTotals[] // the rows of the table
  totals: StoreTotals
  revenue: RevenueRow[]
  spend: SpendRow[]
  refunds: RefundSaved[]
  sessions: { store: string; date: string; sessions: number }[]
  rates: EurRates
  cogsDays: CogsDay[]
  cogsLines: OrderCogsLine[] | null // null = still loading
  cogsRead: CogsRead
  feeSettings: FeeSettings
  ads: AdRow[]
}) {
  const [path, setPath] = useState<OpenNumber[]>([]) // opened parts, so "Back" goes to the number they belong to
  const [all, setAll] = useState(false)
  const [reads, setReads] = useState<Record<string, Read>>({})
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { setPath(open ? [open] : []) }, [open])
  const cur = path[path.length - 1] as OpenNumber | undefined
  const curKey = cur?.key, curStore = cur?.store ?? null
  const go = (key: DetailKey, store: string | null, channel?: string) => setPath((p) => [...p, { key, store, channel }])
  useEffect(() => { setAll(false); box.current?.scrollTo(0, 0) }, [curKey, curStore])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose() }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, onClose])

  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1
  const byOrder = days <= 31 // longer: the saved day totals (one read of a store's orders can't take more)
  const mine = useMemo(() => (curStore ? stores.filter((s) => s.store === curStore) : stores), [stores, curStore])
  const names = mine.map((s) => s.store).join("|")
  const what = !byOrder || !curKey ? null : curKey === "refunds" ? "refunds" as const : curKey === "revenue" || curKey === "orders" || curKey === "cogs" ? "orders" as const : null
  const id = useCallback((store: string) => `${what}|${store}|${from}|${to}`, [what, from, to])
  useEffect(() => {
    if (!what || !names) return
    let off = false
    for (const store of names.split("|")) {
      if (what === "refunds" && !refunds.some((r) => r.store === store)) continue
      read(what, store, from, to).then((d) => { if (!off) setReads((old) => ({ ...old, [id(store)]: d })) })
    }
    return () => { off = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [what, names, from, to])

  if (!open || !cur) return null
  const t = curStore ? mine[0] : totals
  const inStores = (s: string) => mine.some((x) => x.store === s)
  const isList = LISTS.includes(cur.key)
  const notes: string[] = [], warnings: string[] = []
  let rows: DetailRow[] = []
  let parts: Part[] = []
  let loading = false
  let shown: string | null = null // the number that was clicked, with cents
  const wants = what ? mine.filter((s) => what !== "refunds" || refunds.some((r) => r.store === s.store)) : []
  const got = (store: string) => reads[id(store)] as Read | undefined
  const failed = wants.filter((s) => got(s.store)?.error)
  const waiting = wants.some((s) => !got(s.store))

  if (t && (cur.key === "revenue" || cur.key === "orders")) {
    const saved = (list: StoreTotals[]) => savedDayRows(revenue.filter((r) => list.some((s) => s.store === r.store)), rates)
    shown = cur.key === "orders" ? String(t.orders) : eur2(t.revenue)
    if (!byOrder) { rows = saved(mine); notes.push("Per day, because the period is longer than 31 days. Pick 31 days or less to see every order.") }
    else {
      loading = waiting
      rows = [...mine.flatMap((s) => (got(s.store)?.orders ? saleRows(s.store, got(s.store)!.orders!, rates) : [])), ...saved(failed)]
      // The page shows the saved number; Shopify is asked now. Any difference is said, to the cent
      if (!loading && !failed.length) {
        const more = sumEur(rows) - t.revenue, moreOrders = rows.length - t.orders
        if (Math.abs(more) >= 0.05 || moreOrders) notes.push(`Shopify now has ${rows.length} order${rows.length === 1 ? "" : "s"} for ${eur2(sumEur(rows))}. The page still shows ${t.orders} for ${eur2(t.revenue)}, from its last update.`)
      }
      for (const s of failed) warnings.push(`${storeLabel(s.store)}: the orders couldn't be read from Shopify just now (${got(s.store)!.error}), so its saved day totals are shown.`)
    }
  } else if (t && cur.key === "refunds") {
    const info = new Map<string, RefundInfo>()
    for (const s of wants) for (const r of got(s.store)?.refunds || []) info.set(r.refund_id, r)
    rows = refundRows(refunds.filter((r) => inStores(r.store)), info, rates) // the saved refunds the page counted: right away
    shown = eur2(t.refunds)
    if (byOrder && waiting) notes.push("Reading the order numbers, products and who made them from Shopify…")
    if (!byOrder) notes.push("Pick 31 days or less to see the order numbers and products too.")
    for (const s of failed) warnings.push(`${storeLabel(s.store)}: the details couldn't be read from Shopify just now (${got(s.store)!.error}). The amounts are right.`)
    for (const s of wants) if (got(s.store)?.note) warnings.push(`${storeLabel(s.store)}: ${got(s.store)!.note}.`)
  } else if (t && cur.key === "cogs") {
    shown = eur2(t.cogs)
    loading = cogsLines === null
    rows = cogsRows(cogsDays.filter((d) => inStores(d.store)), (cogsLines || []).filter((l) => inStores(l.store)), Object.fromEntries(wants.map((s) => [s.store, got(s.store)?.orders])), rates, (s) => (!!cogsRead.error && !cogsRead.old) || cogsRead.failed.includes(s))
    if (byOrder && cogsRead.error && !cogsRead.old) warnings.push(`The supplier costs couldn't be read just now (${cogsRead.error}). This is not "no costs": open the page again in a few minutes.`)
    else if (cogsRead.old) warnings.push("The supplier costs couldn't be read just now: these are the last ones that could.")
    if (byOrder && !loading && waiting) notes.push("Reading the order numbers and products from Shopify…")
    const open0 = rows.filter((r) => r.warn).length
    if (open0 && !(cogsRead.error && !cogsRead.old)) warnings.push(`${open0} order${open0 === 1 ? " has" : "s have"} no full cost yet, so the real COGS is higher than ${shown}.`)
    if (!byOrder) notes.push("The saved cost per day, because the period is longer than 31 days. Pick 31 days or less to see every order.")
    for (const s of failed) warnings.push(`${storeLabel(s.store)}: orders without a cost can't be listed, Shopify couldn't be read just now (${got(s.store)!.error}).`)
    for (const e of cogsRead.errors) if (!curStore || e.startsWith(curStore) || !stores.some((s) => e.startsWith(s.store))) warnings.push(`Not every cost could be read just now: ${e}.`)
  } else if (t && cur.key === "spend") { rows = spendRows(spend.filter((r) => inStores(r.store))); shown = eur2(t.spend) }
  else if (t && cur.key === "visits") { rows = visitRows(sessions.filter((r) => inStores(r.store)), revenue); shown = t.sessions === null ? "—" : t.sessions.toLocaleString("en-IE") }
  else if (t && cur.key === "fees") parts = feeParts(mine.map((s) => {
    const byRate = new Map<number, number>()
    for (const r of spend) if (r.store === s.store) { const x = mediaBuyerRate(feeSettings, s.store, r.date); byRate.set(x, (byRate.get(x) || 0) + r.spend) }
    return { store: s.store, revenue: s.revenue, txnFee: s.txnFee, mbFee: s.mbFee, txnRate: TRANSACTION_FEE_RATE[s.store] ?? 0.035, mbBase: Array.from(byRate, ([rate, sp]) => ({ rate, spend: sp })) }
  }))
  else if (cur.key === "ads") {
    const list = ads.filter((r) => (!curStore || r.store === curStore) && (!cur.channel || r.channel === cur.channel))
    parts = adParts(list, spend.filter((r) => list.some((a) => a.store === r.store && a.channel === r.channel)).reduce((a, r) => a + r.spend, 0))
  }
  else if (t) parts = partsOf(cur.key, t, t.be)

  const perStore = !isList && !curStore && cur.key !== "fees" && cur.key !== "ads" && mine.length > 1 // the same number per store, each opens too
  const rate = ratesText(rows)
  const visible = all ? rows : rows.slice(0, SHOWN)
  const multi = !curStore && mine.length > 1
  const hasOwn = rows.some((r) => r.own), hasWhat = rows.some((r) => r.what), hasFrom = rows.some((r) => r.from), counts = cur.key === "visits", isDays = rows.every((r) => r.name === r.when)
  const link = { color: "#64b5ff" }
  const resultOf = (s: StoreTotals) => partsOf(cur.key, s, s.be).find((p) => p.result)
  const toneColor = (x?: "good" | "bad") => (x === "good" ? "var(--green)" : x === "bad" ? "var(--red)" : "var(--text)")

  // On the body: inside the page the phone's menu and search buttons stay on top of it and cover the close button
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-start justify-center p-3 md:p-10" style={{ background: "rgba(0,0,0,0.6)" }} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={TITLE[cur.key]} className={`w-full ${isList ? "max-w-[1120px]" : "max-w-[560px]"} max-h-[88vh] overflow-hidden flex flex-col rounded-2xl`} style={{ background: "var(--panel, #141414)", border: "1px solid rgba(255,255,255,0.08)" }} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 px-5 pt-4 pb-3">
          <div className="min-w-0">
            {path.length > 1 && <button type="button" onClick={() => setPath((p) => p.slice(0, -1))} className="text-[12px] mb-1" style={link}>← Back to {TITLE[path[path.length - 2].key]}</button>}
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="text-[17px] font-semibold" style={{ color: "var(--text)" }}>{TITLE[cur.key]} · {[cur.channel, curStore ? storeLabel(curStore) : "all stores in the table"].filter(Boolean).join(" · ")}</span>
              {shown && <span className="text-[17px] font-semibold tabular-nums" style={{ color: "var(--text)" }}>{shown}</span>}
            </div>
            <div className="text-[12px] mt-0.5" style={{ color: "var(--text-dim)" }}>{label}{SOURCE[cur.key] ? ` · ${SOURCE[cur.key]}` : ""}{rate ? ` ${rate}.` : ""}</div>
          </div>
          <button type="button" onClick={onClose} className="text-[20px] leading-none px-2" style={{ color: "var(--text-dim)" }} aria-label="Close">×</button>
        </div>

        {(warnings.length > 0 || notes.length > 0) && (
          <div className="px-5 pb-2 space-y-1.5">
            {warnings.map((w) => <Notice key={w} tone="warning">{w}</Notice>)}
            {notes.map((n) => <div key={n} className="text-[12px]" style={{ color: "var(--text-muted)" }}>{n}</div>)}
          </div>
        )}

        <div ref={box} className="overflow-auto px-2 pb-2">
          {isList && loading && <Loading>{cur.key === "cogs" ? "Loading supplier costs…" : "Reading the orders from Shopify…"}</Loading>}
          {isList && !loading && rows.length === 0 && <div className="px-3 py-6 text-[13px]" style={{ color: "var(--text-dim)" }}>Nothing in these days.</div>}
          {isList && !loading && rows.length > 0 && (
            <table className="w-full text-[12.5px] table-tight">
              <thead><tr style={{ color: "var(--text-dim)" }}>
                {!isDays && <th className={`${TH} text-left`}>{cur.key === "spend" ? "Platform" : "Order"}</th>}
                {hasWhat && <th className={`${TH} text-left hidden md:table-cell`}>{isDays ? "Orders" : cur.key === "refunds" ? "What for" : "Products"}</th>}
                {multi && <th className={`${TH} text-left hidden md:table-cell`}>Store</th>}
                <th className={`${TH} text-left ${isDays ? "" : "hidden md:table-cell"}`}>Day</th>
                {hasFrom && <th className={`${TH} text-left`}>{cur.key === "refunds" ? "Made by" : cur.key === "revenue" || cur.key === "orders" ? "Note" : "Where from"}</th>}
                {hasOwn && <th className={`${TH} text-right hidden md:table-cell`}>Own currency</th>}
                <th className={`${TH} text-right`}>{counts ? "Visits" : "In euros"}</th>
              </tr></thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.key} style={ROW_BORDER}>
                    {!isDays && <td className={`${TD} whitespace-nowrap`}>
                      {r.href ? <a href={r.href} target="_blank" rel="noreferrer" style={link} title="Open this order in Shopify">{r.name}</a> : <span style={{ color: "var(--text)" }}>{r.name}</span>}
                      {/* phone: the hidden columns, small, under the order */}
                      <span className="md:hidden block text-[11px] max-w-[42vw] truncate" style={{ color: "var(--text-dim)" }} title={r.what}>{[multi ? storeLabel(r.store) : "", r.when].filter(Boolean).join(" · ")}{r.what ? <span className="block truncate">{r.what}</span> : null}</span>
                    </td>}
                    {hasWhat && <td className={`${TD} hidden md:table-cell md:w-full md:max-w-0`} style={{ color: "var(--text-muted)" }}><span className="block truncate" title={r.what}>{r.what || "—"}</span></td>}
                    {multi && <td className={`${TD} whitespace-nowrap hidden md:table-cell`} style={{ color: "var(--text-muted)" }}>{storeLabel(r.store)}</td>}
                    <td className={`${TD} whitespace-nowrap ${isDays ? "" : "hidden md:table-cell"}`} style={{ color: isDays ? "var(--text)" : "var(--text-dim)" }}>{r.when}{isDays && multi && <span className="md:hidden block text-[11px]" style={{ color: "var(--text-dim)" }}>{storeLabel(r.store)}</span>}</td>
                    {hasFrom && <td className={TD} style={{ color: r.warn ? "var(--orange)" : "var(--text-muted)" }}><span className="block max-w-[34vw] md:max-w-[300px] md:truncate" title={r.from}>{r.from || ""}</span></td>}
                    {hasOwn && <td className={`${TD} text-right whitespace-nowrap hidden md:table-cell`} style={{ color: "var(--text-dim)" }} title={r.rate}>{r.own || ""}</td>}
                    <td className={`${TD} text-right whitespace-nowrap`} style={{ color: r.warn ? "var(--orange)" : "var(--text)" }} title={r.rate}>{counts ? (r.count || 0).toLocaleString("en-IE") : r.eur === null ? "€0.00" : eur2(r.eur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {isList && !loading && rows.length > SHOWN && !all && <button type="button" onClick={() => setAll(true)} className="px-3 py-2 text-[12px]" style={link}>Show all {rows.length} rows (the total already counts them)</button>}

          {!isList && (
            <div className="px-3 pb-3">
              {parts.map((p, i) => {
                const line = (
                  <>
                    <span className="w-4 shrink-0 text-center" style={{ color: "var(--text-dim)" }}>{p.sign || ""}</span>
                    <span className="min-w-0 text-left" style={{ color: p.result ? "var(--text)" : "var(--text-muted)" }}>{p.label}{p.note && <span className="block text-[11px]" style={{ color: "var(--text-dim)" }}>{p.note}</span>}</span>
                    <span className={`ml-auto pl-3 whitespace-nowrap tabular-nums ${p.result ? "text-[16px] font-semibold" : ""}`} style={{ color: p.result ? toneColor(p.tone) : "var(--text)" }}>{p.value}</span>
                    <span className="w-3 shrink-0 text-right" style={{ color: "var(--text-dim)" }}>{p.open ? "›" : ""}</span>
                  </>
                )
                const cls = "w-full flex items-center gap-2 px-2 py-2 text-[13px] rounded-lg"
                const border = i && !p.result ? {} : p.result ? { borderTop: "1px solid rgba(255,255,255,0.12)", borderRadius: 0, marginTop: 4 } : {}
                return p.open
                  ? <button key={`${p.label}${i}`} type="button" onClick={() => go(p.open!, curStore)} className={`${cls} number-part`} style={border} title={`See what ${p.label} is made of`}>{line}</button>
                  : <div key={`${p.label}${i}`} className={cls} style={border}>{line}</div>
              })}
              {cur.key === "ads" && !curStore && (
                <div className="mt-3 pt-2" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                  <div className="px-2 pb-1 text-[11px]" style={{ color: "var(--text-dim)" }}>Spend per store and platform</div>
                  {ads.map((a) => (
                    <button key={`${a.store}|${a.channel}`} type="button" onClick={() => go("ads", a.store, a.channel)} className="number-part w-full flex items-center gap-2 px-2 py-1.5 text-[13px] rounded-lg">
                      <span className="w-4 shrink-0" /><span style={{ color: "var(--text-muted)" }}>{storeLabel(a.store)} · {a.channel}</span>
                      <span className="ml-auto tabular-nums" style={{ color: "var(--text)" }}>{eur2(a.spend)}</span><span className="w-3 shrink-0 text-right" style={{ color: "var(--text-dim)" }}>›</span>
                    </button>
                  ))}
                </div>
              )}
              {perStore && (
                <div className="mt-3 pt-2" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                  <div className="px-2 pb-1 text-[11px]" style={{ color: "var(--text-dim)" }}>Per store</div>
                  {mine.map((s) => {
                    const r = resultOf(s)
                    return (
                      <button key={s.store} type="button" onClick={() => go(cur.key, s.store)} className="number-part w-full flex items-center gap-2 px-2 py-1.5 text-[13px] rounded-lg">
                        <span className="w-4 shrink-0" /><span style={{ color: "var(--text-muted)" }}>{storeLabel(s.store)}</span>
                        <span className="ml-auto tabular-nums" style={{ color: toneColor(r?.tone) }}>{r?.value ?? "—"}</span><span className="w-3 shrink-0 text-right" style={{ color: "var(--text-dim)" }}>›</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {isList && !loading && rows.length > 0 && (
          <div className="px-5 py-3 text-[13px] flex justify-between gap-3 font-semibold" style={{ borderTop: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }}>
            <span>Total of {rows.length} {cur.key === "refunds" ? "refund" : cur.key === "spend" ? "row" : isDays ? "day" : "order"}{rows.length === 1 ? "" : "s"}</span>
            <span className="tabular-nums">{counts ? rows.reduce((a, r) => a + (r.count || 0), 0).toLocaleString("en-IE") : eur2(sumEur(rows))}</span>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
