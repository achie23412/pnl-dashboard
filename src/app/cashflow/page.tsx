"use client"
import { useEffect, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { Panel, Notice, Loading, Button, TH, TD, ROW_BORDER } from "@/components/ui"
import { STORE_COLORS, storeLabel } from "@/lib/constants"
import type { CashflowData } from "@/lib/cashflow"
import { useLiveReload } from "@/lib/live"
import { shipgoodsDue, typedNotCounted, type ShipgoodsBalance } from "@/lib/cashflow-due"
import { fetchEurRates, toEur, BACKUP_RATES_TEXT, FALLBACK_RATES, type EurRates } from "@/lib/currency"
import { SimpleBalance, type BalRow } from "@/components/cashflow/SimpleBalance"
import { AmountInput } from "@/components/cashflow/AmountInput"
import { amountText, typedAmount } from "@/lib/typed-amount"
import { UsadropInvoiceUpload } from "@/components/product-actions/UsadropInvoiceUpload"
import { More, FoldLine } from "@/components/Section"

const eur = (n: number | null | undefined) =>
  n == null ? "—" : `${n < 0 ? "−" : ""}€${Math.abs(n).toLocaleString("en-IE", { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 })}`
const fmtDay = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })

function processorStatus(name: string, data: CashflowData): { connected: boolean; how: string } {
  if (name === "Shopify Payments") return { connected: true, how: "Read from each store's Shopify app (payouts, pending money, fees). Windsor is only a backup." }
  if (name === "Whop") {
    const unc = data.whop_uncovered || []
    const w = data.whop_eur
    if (w) return { connected: unc.length === 0, how: `Live from Whop: ${eur(w.total)} (available ${eur(w.available)} · pending ${eur(w.pending)} · reserve ${eur(w.reserve)})${unc.length ? ` · ${unc.join(", ")} has no Whop account connected, so that Whop money is missing` : ""}` }
    if (data.whop_balance?.available) return { connected: unc.length === 0, how: `Balance $${data.whop_balance.balance_usd.toLocaleString("en-US", { maximumFractionDigits: 2 })}` }
    if (data.whop_error) {
      const m = data.whop_error.match(/not authorized for the ([\w:]+) scope/i)
      return { connected: false, how: m ? `The Whop key is missing the "${m[1]}" permission. Go to Whop → Developer → API keys and give the key this permission.` : `Whop API error: ${data.whop_error.slice(0, 160)}` }
    }
    return { connected: false, how: "Not connected. Add WHOP_API_KEY in Vercel (find the key in Whop → Developer → API keys)." }
  }
  if (name === "PayPal" && data.paypal?.eur) {
    const e = data.paypal.eur
    return { connected: true, how: `Live from PayPal: ${eur(e.total)} (available ${eur(e.available)}${e.withheld ? ` · held ${eur(e.withheld)}` : ""})` }
  }
  if (name === "PayPal" && data.paypal?.tracked) {
    const k = data.paypal.tracked
    const base = k.anchor
      ? `${eur(k.anchor.balance)} you typed in on ${fmtDay(k.anchor.at.slice(0, 10))} + ${eur(k.since_anchor)} since`
      : "money in over the last 30 days, if nothing was taken out"
    return { connected: true, how: `Estimate from PayPal orders: ${eur(k.estimate)} (${base}). Last 30 days: ${k.orders_30d} orders, in ${eur(k.gross_30d)} − PayPal fees ${eur(k.fees_30d)} − refunds ${eur(k.refunds_30d)} = ${eur(k.net_30d)}.` }
  }
  if (name === "Whale Checkout" && data.whop_eur) return { connected: true, how: "Paid out into the stores' Whop accounts. Already counted in the Whop balance." }
  // Manual-entry processors show saved balance instead of setup instructions
  if (name === "PayPal" || name === "Whale Checkout" || name === "Other") return { connected: false, how: "" }
  return { connected: false, how: "Unknown gateway." }
}

// Hand-entered balances (PayPal, Whale Checkout, Other), saved in the database for everyone.
type Manual = Record<string, { balance: number; date: string }>
const OLD_MANUAL_KEY = "cashflow:manual-balances" // older browser-only copy, moved to the database once
const BANK_PREFIX = "Bank: " // bank accounts are typed-in balances saved as "Bank: <name>"

function AddBankAccount({ onAdd }: { onAdd: (name: string, v: number) => Promise<void> }) {
  const [name, setName] = useState("")
  const [amount, setAmount] = useState("")
  const v = typedAmount(amount)
  const ok = name.trim() !== "" && v != null
  return (
    <div className="flex items-center gap-1.5 pt-1">
      <input className="bg-transparent border rounded px-1.5 py-0.5 text-[11.5px] w-40" style={{ borderColor: "rgba(255,255,255,0.15)", color: "var(--text)" }} placeholder="Bank account, e.g. Revolut EUR" value={name} onChange={(e) => setName(e.target.value)} />
      <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>€</span>
      <input className="bg-transparent border rounded px-1.5 py-0.5 text-[11.5px] w-24 tabular-nums" style={{ borderColor: "rgba(255,255,255,0.15)", color: "var(--text)" }} placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,-]/g, ""))} />
      <Button variant="ghost" size="sm" disabled={!ok} onClick={async () => { if (v == null) return; await onAdd(name.trim(), v); setName(""); setAmount("") }}>Add</Button>
    </div>
  )
}

function ManualBalanceCell({ processor, saved, onSave }: { processor: string; saved?: { balance: number; date: string }; onSave: (proc: string, v: number) => Promise<void> }) {
  const [editing, setEditing] = useState(false)

  if (editing) {
    return (
      <div className="flex items-center gap-1">
        <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>€</span>
        <AmountInput start={saved ? amountText(saved.balance) : ""} className="text-[11.5px] w-20" onSave={(v) => onSave(processor, v)} onClose={() => setEditing(false)} />
      </div>
    )
  }

  if (saved) {
    const age = Math.round((Date.now() - Date.parse(saved.date + "T12:00:00")) / 86400000)
    return (
      <button onClick={() => setEditing(true)} className="text-left group" title="Click to change the balance">
        <span className="tabular-nums" style={{ color: "var(--green)" }}>€{saved.balance.toLocaleString("en-IE", { maximumFractionDigits: 2 })}</span>
        <span className="text-[10.5px] ml-1" style={{ color: age > 7 ? "var(--orange)" : "var(--text-dim)" }}>({age === 0 ? "today" : `${age}d ago`})</span>
        <span className="text-[10.5px] ml-1 opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: "var(--text-dim)" }}>update</span>
      </button>
    )
  }

  return (
    <button onClick={() => setEditing(true)} className="text-[11.5px] underline decoration-dotted underline-offset-2 hover:decoration-solid" style={{ color: "var(--orange)" }}>
      No live link: type in the balance
    </button>
  )
}

const CACHE_KEY = "cashflow:v4"

export default function CashflowPage() {
  const [data, setData] = useState<CashflowData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [allDays, setAllDays] = useState(false)
  const [manual, setManual] = useState<Manual>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [rates, setRates] = useState<EurRates>(FALLBACK_RATES)
  const [backupRates, setBackupRates] = useState(false) // the rates were asked and couldn't be read: USAdrop, ShipGoods and Whop payouts are on the backup rates
  const loadRates = () => {
    const today = new Date().toISOString().slice(0, 10)
    return fetchEurRates(today, today).then((r) => { setRates(r); setBackupRates(r.fallback) }).catch(() => setBackupRates(true))
  }
  // USAdrop orders not on an invoice yet = money we still owe USAdrop (USAdrop prices only; no price = $0)
  // last: the latest uploaded USAdrop invoice (its orders count as paid and leave the open invoices)
  // failed: the stores whose orders couldn't be read (null = nothing was read, so the amount isn't known; audit, 22 Dec 2026)
  type UdOpen = { usd: number; orders: number; unpriced: number; error: string | null; failed: string[] | null; byStore: Record<string, number>; last: { at: string; file: string; usd: number; orders: number } | null }
  const [udOpen, setUdOpen] = useState<UdOpen | null>(null)
  const loadUdOpen = () =>
    fetch("/api/usadrop-invoices")
      .then((r) => r.json())
      .then((j) => {
        const open = (j.open || []) as { store: string; estimate_usd: number; unquoted: number }[]
        const byStore: Record<string, number> = {}
        for (const o of open) byStore[o.store] = (byStore[o.store] || 0) + (Number(o.estimate_usd) || 0)
        const lu = j.last_upload as { at: string; file: string } | null
        const onLast = lu ? ((j.orders || []) as { file: string; billed_usd: number }[]).filter((o) => o.file === lu.file) : []
        setUdOpen({
          usd: open.reduce((a, o) => a + (Number(o.estimate_usd) || 0), 0), orders: open.length, unpriced: open.filter((o) => o.unquoted > 0).length,
          error: j.open_error || j.error || null, failed: Array.isArray(j.open_failed) ? j.open_failed : null, byStore,
          last: lu ? { at: lu.at, file: lu.file, usd: onLast.reduce((a, o) => a + (Number(o.billed_usd) || 0), 0), orders: onLast.length } : null,
        })
      })
      .catch((e) => setUdOpen({ usd: 0, orders: 0, unpriced: 0, error: String(e), failed: null, byStore: {}, last: null }))
  // ShipGoods' own balance, read every hour by the ShipGoods check on COGS Invoices. A reload that fails keeps the last one
  // (it gets too old by itself)
  const [sgBalance, setSgBalance] = useState<ShipgoodsBalance | null>(null)
  const loadSgBalance = () =>
    fetch("/api/shipgoods-check")
      .then((r) => r.json())
      .then((j) => {
        if (j.error) throw new Error(j.error)
        setSgBalance({ at: j.check?.at || null, usd: j.check?.paid?.balance ?? null, error: null })
      })
      .catch((e) => setSgBalance((last) => (last && !last.error ? last : { at: null, usd: null, error: e instanceof Error ? e.message : String(e) })))
  useEffect(() => { loadUdOpen(); loadSgBalance() }, [])

  useEffect(() => {
    loadRates()
    fetch("/api/processor-balances")
      .then((r) => r.json())
      .then(async (j) => {
        const m: Manual = {}
        for (const r of j.rows || []) m[r.processor] = { balance: Number(r.balance_eur), date: String(r.as_of).slice(0, 10) }
        // Move balances typed in before (saved only in this browser) to the database once
        try {
          const old = JSON.parse(localStorage.getItem(OLD_MANUAL_KEY) || "{}") as Record<string, { balance: string; date: string }>
          for (const [proc, v] of Object.entries(old)) {
            if (!m[proc] && Number.isFinite(Number(v.balance))) {
              await fetch("/api/processor-balances", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ processor: proc, balance_eur: Number(v.balance) }) })
              m[proc] = { balance: Number(v.balance), date: v.date }
            }
          }
          localStorage.removeItem(OLD_MANUAL_KEY)
        } catch {
          // nothing to move
        }
        setManual(m)
      })
      .catch(() => {})
  }, [])

  const removeManual = async (proc: string) => {
    if (!confirm(`Remove "${proc.replace(BANK_PREFIX, "")}"?`)) return
    const r = await fetch(`/api/processor-balances?processor=${encodeURIComponent(proc)}`, { method: "DELETE" })
    if (r.ok) setManual((m) => { const n = { ...m }; delete n[proc]; return n })
  }

  const saveManual = async (proc: string, v: number) => {
    try {
      const r = await fetch("/api/processor-balances", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ processor: proc, balance_eur: v }) })
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `HTTP ${r.status}`)
      setManual((m) => ({ ...m, [proc]: { balance: v, date: new Date().toISOString().slice(0, 10) } }))
      setSaveError(null)
    } catch (e) {
      setSaveError(`${proc.replace(/^[^:]+: /, "")} €${v.toLocaleString("en-IE", { maximumFractionDigits: 2 })} wasn't saved (${e instanceof Error ? e.message : String(e)}). Type it in again.`)
    }
  }

  useEffect(() => {
    try {
      const raw = localStorage.getItem(CACHE_KEY)
      if (raw) {
        setData(JSON.parse(raw))
        setLoading(false)
      }
    } catch {
      // ignore
    }
    loadCashflow()
  }, [])

  const loadCashflow = (silent = false) =>
    fetch("/api/cashflow")
      .then(async (r) => {
        const j = await r.json()
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
        setData(j)
        setError(null)
        if (j.backup_rates) return // shown, not kept for the next time this page opens
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify(j))
        } catch {
          // optional
        }
      })
      .catch((e: unknown) => {
        if (!silent) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })

  // Live reload: re-read the cashflow and the saved hand-entered balances (read only, no migration).
  const reloadManual = () =>
    fetch("/api/processor-balances")
      .then((r) => r.json())
      .then((j) => {
        if (!Array.isArray(j.rows)) return
        const m: Manual = {}
        for (const r of j.rows) m[r.processor] = { balance: Number(r.balance_eur), date: String(r.as_of).slice(0, 10) }
        setManual(m)
      })
      .catch(() => {})
  useLiveReload(() => Promise.all([loadCashflow(true), reloadManual(), loadUdOpen(), loadSgBalance(), backupRates ? loadRates() : null]))

  const t = data?.totals
  const todayIso = new Date().toISOString().slice(0, 10)
  const whopEur = data?.whop_eur ? data.whop_eur.total : data?.whop_balance?.available ? toEur(data.whop_balance.balance_usd + data.whop_balance.pending_usd, "USD", todayIso, rates) : null
  const paypalEur = data?.paypal?.eur ? data.paypal.eur.total : data?.paypal?.tracked ? data.paypal.tracked.estimate : null
  const manualProcs = (data?.processors || []).map((p) => p.processor).filter((p) => p !== "Shopify Payments" && p !== "Whop" && p !== "PayPal" && !(p === "Whale Checkout" && whopEur != null))
  const manualTotal = manualProcs.reduce((a, p) => a + (manual[p]?.balance || 0), 0)
  const bankRows = Object.entries(manual).filter(([k]) => k.startsWith(BANK_PREFIX)).sort(([a], [b]) => a.localeCompare(b))
  const bankTotal = bankRows.reduce((a, [, v]) => a + v.balance, 0)
  const missingBal: string[] = (data?.processors || [])
    .filter((p) => p.incoming_30d > 0 && (p.processor === "Whop" ? whopEur == null : p.processor === "PayPal" ? paypalEur == null && !manual.PayPal : p.processor === "Whale Checkout" ? whopEur == null && !manual["Whale Checkout"] : p.processor !== "Shopify Payments" && !manual[p.processor]))
    .map((p): string => p.processor)
  if (!bankRows.length) missingBal.push("bank")
  if (whopEur != null) for (const st of data?.whop_uncovered || []) missingBal.push(`Whop ${storeLabel(st)}`)
  for (const s of data?.stores || []) if (s.source !== "live") missingBal.push(`${storeLabel(s.store)} Shopify (30-day estimate)`)
  // Whop → bank: every Whop payout of the last 60 days in EUR, with where the money is now
  const FAILED = new Set(["failed", "reversed", "canceled", "denied"])
  const whopPayouts = (data?.whop_balance?.recent_payouts || []).map((p) => {
    const c = (p.currency || "usd").toUpperCase()
    const e = toEur(p.amount, (c === "USDT" ? "USD" : c) as Parameters<typeof toEur>[1], p.date || todayIso, rates)
    const where: "bank" | "way" | "failed" =
      FAILED.has(p.status) ? "failed" : p.status === "completed" && (!p.arrives || p.arrives <= todayIso) ? "bank" : "way"
    return { ...p, eur: e, where }
  })
  const whopToBank30 = whopPayouts.filter((p) => p.where === "bank" && p.date >= new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)).reduce((a, p) => a + p.eur, 0)
  const whopOnTheWay = whopPayouts.filter((p) => p.where === "way").reduce((a, p) => a + p.eur, 0)
  // Bank balances are typed in: Whop money that reached the bank after the oldest typed date is not in them yet
  const bankAsOf = bankRows.length ? bankRows.map(([, v]) => v.date).sort()[0] : null
  const whopSinceBank = bankAsOf ? whopPayouts.filter((p) => p.where === "bank" && (p.arrives || p.date) > bankAsOf).reduce((a, p) => a + p.eur, 0) : 0
  const spPending = (data?.stores || []).reduce((a, s) => a + s.pending, 0)
  const spTransit = (data?.stores || []).reduce((a, s) => a + s.in_transit, 0)
  const ppHeld = data?.paypal?.eur ? data.paypal.eur.withheld : 0
  const wAvail = data?.whop_eur?.available ?? 0
  const wLocked = (data?.whop_eur?.pending ?? 0) + (data?.whop_eur?.reserve ?? 0)
  const days = data ? (allDays ? data.days : data.days.slice(0, 7)) : []
  // Change vs the 7 days before (days are newest first)
  const sum7 = (from: number, f: (d: CashflowData["days"][number]) => number) => (data?.days || []).slice(from, from + 7).reduce((a, d) => a + f(d), 0)
  const out = (d: CashflowData["days"][number]) => d.ad_spend + d.cogs + d.refunds + d.fees
  const chg = (now: number, before: number) => (before > 0 && (data?.days.length || 0) >= 14 ? ((now - before) / before) * 100 : null)
  const dIn = chg(sum7(0, (d) => d.incoming), sum7(7, (d) => d.incoming))
  const dOut = chg(sum7(0, out), sum7(7, out))
  // Kevin's sheet layout (14 Dec 2026): liquid / non-liquid / open invoices
  const allLive = (data?.stores || []).every((s) => s.source === "live")
  const liquidRows: BalRow[] = data && t ? [
    {
      label: "Shopify Payments", eur: t.balance_known, live: allLive,
      sub: `Still in Shopify: ${eur(spPending)} not paid out yet · ${eur(spTransit)} on the way to the bank${allLive ? "" : " · some stores are a 30-day estimate"}`,
      parts: (data.stores || []).filter((s) => s.pending + s.in_transit > 0.005).sort((a, b) => b.pending + b.in_transit - (a.pending + a.in_transit))
        .map((s) => ({ label: storeLabel(s.store), eur: s.pending + s.in_transit, sub: s.in_transit > 0.005 ? `${eur(s.in_transit)} on the way` : s.paid_out_30d === 0 && s.pending > 0 ? "first payout on hold" : "not paid out yet", warn: s.paid_out_30d === 0 && s.pending > 0 })),
    },
    data.whop_eur
      ? {
          label: "Whop (withdrawable)", eur: wAvail, live: true,
          sub: (data.whop_uncovered || []).length ? `${data.whop_uncovered.join(", ")} has no Whop account connected: that money is missing` : "Can be paid out to the bank now",
          parts: (data.whop_accounts || []).filter((a) => a.eur && a.eur.available > 0.005).map((a) => ({ label: a.label, eur: a.eur!.available })),
        }
      : { label: "Whop", eur: null, sub: data.whop_error ? `not connected: ${data.whop_error.slice(0, 90)}` : "not connected: add WHOP_API_KEY in Vercel" },
  ] : []
  const nonLiquidRows: BalRow[] = data ? [
    // PayPal: live from the API, else the balance you typed (click to change). The order-based estimate is never
    // counted (owner: real data only); without either it shows as missing.
    data.paypal?.eur
      ? { label: "PayPal", eur: data.paypal.eur.total, live: true, sub: ppHeld ? `${eur(ppHeld)} held by PayPal` : "live from PayPal" }
      : { label: "PayPal", eur: manual.PayPal?.balance ?? null, editKey: "PayPal", sub: manual.PayPal ? `typed in ${fmtDay(manual.PayPal.date)}; click the amount to update` : "missing: type today's PayPal balance" },
    ...(data.whop_eur && wLocked ? [{
      label: "Whop pending + reserve", eur: wLocked, live: true,
      sub: `Still at Whop: pending ${eur(data.whop_eur.pending)} (released later) · reserve ${eur(data.whop_eur.reserve)} (Whop holds back)`,
      parts: (data.whop_accounts || []).filter((a) => a.eur && a.eur.pending + a.eur.reserve > 0.005).map((a) => ({ label: a.label, eur: a.eur!.pending + a.eur!.reserve, sub: `pending ${eur(a.eur!.pending)} · reserve ${eur(a.eur!.reserve)}` })),
    }] : []),
    ...(manualTotal ? [{ label: manualProcs.filter((p) => manual[p]).join(", ") || "Other processors", eur: manualTotal, sub: "typed in" }] : []),
  ] : []
  const bankStale = whopSinceBank > 0.5
    ? `${eur(whopSinceBank)} from Whop reached your bank after you last typed in the bank balance (${fmtDay(bankAsOf!)}). Update the bank balance so the total is right.`
    : null
  const udUnread = !!udOpen?.error && !udOpen.failed // nothing was read: no amount, never €0 (audit, 22 Dec 2026)
  const udMissing = udOpen?.error && udOpen.failed?.length ? udOpen.failed.join(", ") : ""
  const dueRows: BalRow[] = udOpen ? [{
    label: "USAdrop: orders not paid yet",
    eur: udUnread ? null : toEur(udOpen.usd, "USD", todayIso, rates),
    live: !udOpen.error,
    sub: udUnread ? `could not read: ${udOpen.error!.slice(0, 80)}` : `${udMissing ? `not read: ${udMissing} · ` : ""}$${udOpen.usd.toFixed(2)} · ${udOpen.orders} orders not on an invoice yet${udOpen.unpriced ? ` · ${udOpen.unpriced} with items without a USAdrop price (counted $0)` : ""}${udOpen.last ? ` · last invoice ${fmtDay(udOpen.last.at.slice(0, 10))}: $${udOpen.last.usd.toFixed(2)} for ${udOpen.last.orders} orders, counted as paid` : ""}`,
    parts: Object.entries(udOpen.byStore).filter(([, v]) => v > 0.005).sort(([, a], [, b]) => b - a).map(([st, v]) => ({ label: st, eur: toEur(v, "USD", todayIso, rates), sub: `$${v.toFixed(2)}` })),
  }] : []

  const sgRow = sgBalance ? shipgoodsDue(sgBalance, (usd) => toEur(usd, "USD", todayIso, rates)) : undefined

  // These tiles are totals, so a click scrolls to the part of the page they come from
  const jump = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const toDaily = () => { setAllDays(false); jump("cf-daily") }

  return (
    <PageShell
      title="Cashflow & Balance"
      breadcrumb="Finance → Cashflow & Balance"
      description="Kevin's balance sheet: liquid funds + non-liquid funds − open invoices = total balance. Shopify, Whop, PayPal, USAdrop and ShipGoods are live; bank, ad accounts and other bills are typed in. All in EUR. The details (per store, Whop payouts, daily flow) are folded away below."
    >
      {error && <Notice tone="error">Could not load the cashflow: {error}.</Notice>}
      {saveError && <Notice tone="error">{saveError}</Notice>}
      {loading && !data && <Loading>Loading payouts and balances…</Loading>}

      {data && t && (
        <>
        {!!data.unread_stores?.length && <Notice tone="warning">No sales read for: {data.unread_stores.join(", ")}. Their money in is missing here.</Notice>}
        {(backupRates || data.backup_rates) && <Notice tone="warning">{BACKUP_RATES_TEXT}</Notice>}
        {bankStale && <Notice tone="warning">{bankStale}</Notice>}
        <SimpleBalance liquid={liquidRows} nonLiquid={nonLiquidRows} autoDue={sgRow ? [...dueRows, sgRow] : dueRows} extraMissing={udMissing ? [`USAdrop orders of ${udMissing}`] : []} notCounted={typedNotCounted(Object.keys(manual), sgRow)} manual={manual} onSave={saveManual} onRemove={async (k) => { const r = await fetch(`/api/processor-balances?processor=${encodeURIComponent(k)}`, { method: "DELETE" }); if (r.ok) setManual((m) => { const n = { ...m }; delete n[k]; return n }) }} />
        {/* Paid USAdrop? Drop the invoice here: its orders count as paid, leave "Open invoices" and get their exact COGS
            (the same upload as COGS Invoices; both pages update by themselves). */}
        <div className="mb-4"><UsadropInvoiceUpload /></div>
        <FoldLine className="mb-4" title="Details: money in/out per day, per store, per processor, Whop payouts">
        <div className="space-y-4 mt-2">
          {/* Shopify Payments per store */}
          <div id="cf-balances" />
          <Panel title="Shopify Payments per store" pad={false}>
            <table className="w-full text-[12.5px]">
              <thead>
                <tr style={{ color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left`}>Store</th>
                  <th className={`${TH} text-right`}>Pending</th>
                  <th className={`${TH} text-right`}>On the way to bank</th>
                  <th className={`${TH} text-right`}>Paid out (30 days)</th>
                  <th className={`${TH} text-right`}>Fees (30 days)</th>
                  <th className={`${TH} text-right`}>Last payout</th>
                </tr>
              </thead>
              <tbody>
                {data.stores.map((s) => (
                  <tr key={s.store} className="row-hover" style={ROW_BORDER}>
                    <td className={TD}>
                      <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: "var(--text)" }}>
                        <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[s.store] || "#666" }} />
                        {storeLabel(s.store)}
                        {s.source === "live" ? (
                          <span className="text-[10.5px] font-normal" style={{ color: "var(--green)" }} title="Read live from Shopify Payments. This number is exact.">live</span>
                        ) : (
                          <span className="text-[10.5px] font-normal" style={{ color: "var(--orange)" }} title={`Could not read Shopify Payments live${s.error ? ` (${s.error})` : ""}. This is added up from the last 30 days of sales, so older unpaid sales may be missing.`}>30-day estimate</span>
                        )}
                      </span>
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--orange)" }}>{eur(s.pending)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }} title={(s.upcoming || []).map((p) => `${p.status} ${p.currency} ${p.amount}, arrives ${p.date}`).join(" · ") || undefined}>
                      {eur(s.in_transit)}
                      {(s.upcoming || []).length > 0 && <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>arrives {fmtDay(s.upcoming[s.upcoming.length - 1].date)}</div>}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--green)" }}>{eur(s.paid_out_30d)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(s.fees_30d)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                      {s.last_payout ? `${eur(s.last_payout.amount)} · ${fmtDay(s.last_payout.date)}` : s.pending + s.in_transit > 0 ? <span style={{ color: "var(--orange)" }} title="Shopify has not paid this store yet. Payouts are on hold at Shopify (business details sent, waiting for Shopify). The money is already counted in the balance. It arrives when Shopify releases the hold.">first payout on hold at Shopify</span> : s.source === "live" ? "no payout yet" : "none in 30 days"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          {/* Whop balance */}
          {data.whop_balance?.available && (
            <div className="glass rounded-2xl p-4">
              <div className="text-[12.5px] font-semibold mb-2" style={{ color: "var(--text)" }}>
                Whop balance, all currencies in EUR{(data.whop_accounts?.length || 0) > 1 ? ` · ${data.whop_accounts!.length} accounts added up` : data.whop_accounts?.[0] ? ` · ${data.whop_accounts[0].label}` : ""}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-std">
                {[
                  { label: "Available (withdrawable)", value: eur(data.whop_eur?.available ?? null), color: "var(--green)" },
                  { label: "Pending", value: eur(data.whop_eur?.pending ?? null), color: "var(--orange)" },
                  { label: "Reserve (Whop holds this back)", value: eur(data.whop_eur?.reserve ?? null), color: "var(--text-muted)" },
                  { label: "Total", value: whopEur != null ? eur(whopEur) : "—", color: "var(--text)" },
                ].map((s) => (
                  <div key={s.label}>
                    <div className="text-[10.5px] uppercase tracking-wider mb-0.5" style={{ color: "var(--text-dim)" }}>{s.label}</div>
                    <div className="text-[14px] font-semibold tabular-nums" style={{ color: s.color }}>{s.value}</div>
                  </div>
                ))}
              </div>
              {(data.whop_uncovered || []).length > 0 && (
                <div className="mt-2 text-[11.5px]" style={{ color: "var(--orange)" }}>
                  {data.whop_uncovered.join(", ")} took Whop payments but has no Whop account connected here. That money is not in this balance.
                </div>
              )}
              {(data.whop_accounts?.length || 0) > 1 && (
                <div className="mt-3 pt-2 space-y-0.5" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                  <div className="text-[11.5px] font-medium mb-1" style={{ color: "var(--text-muted)" }}>Per account</div>
                  {data.whop_accounts!.map((a) => (
                    <div key={a.label} className="flex items-center justify-between text-[11.5px]">
                      <span style={{ color: "var(--text-muted)" }}>{a.label}</span>
                      {a.balance?.available ? (
                        <span className="tabular-nums" style={{ color: "var(--text)" }}>
                          {a.eur ? eur(a.eur.total) : "—"}
                          <span style={{ color: "var(--text-dim)" }}>
                            {" "}· {(a.balance.balances || []).map((b) => `${b.currency.toUpperCase()} ${(b.available + b.pending + b.reserve).toLocaleString("en-US", { maximumFractionDigits: 2 })}`).join(" + ") || "empty"}
                          </span>
                        </span>
                      ) : (
                        <span style={{ color: "var(--red)" }} title={a.error || undefined}>not connected: {(a.error || "no balance").slice(0, 80)}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="mt-3 pt-2" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11.5px] font-medium" style={{ color: "var(--text-muted)" }}>Sent from Whop to your bank (last 60 days)</span>
                  <span className="text-[11px] tabular-nums" style={{ color: "var(--text-dim)" }}>in the bank (30 days) {eur(whopToBank30)} · on the way {eur(whopOnTheWay)}</span>
                </div>
                {data.whop_balance.payouts_error && whopPayouts.length === 0 ? (
                  <div className="text-[11.5px]" style={{ color: "var(--orange)" }}>
                    {/payout:withdrawal:read|scope|permission|403/i.test(data.whop_balance.payouts_error)
                      ? 'Whop does not let the dashboard read your payouts yet. In Whop → Developer → API keys, give each key the "payout:withdrawal:read" permission.'
                      : `Could not read Whop payouts: ${data.whop_balance.payouts_error.slice(0, 160)}`}
                  </div>
                ) : whopPayouts.length === 0 ? (
                  <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>No Whop payouts in the last 60 days.</div>
                ) : (
                  <div className="space-y-0.5">
                    {whopPayouts.map((p) => (
                      <div key={p.id} className="flex items-center justify-between text-[11.5px]">
                        <span style={{ color: "var(--text-muted)" }}>
                          {p.date ? fmtDay(p.date) : "—"}{p.account ? ` · ${p.account}` : ""}{p.source === "automatic" ? " · auto" : ""}
                        </span>
                        <span className="tabular-nums flex items-center gap-2">
                          <span style={{ color: "var(--text)" }}>{eur(p.eur)}</span>
                          {p.currency !== "eur" && <span style={{ color: "var(--text-dim)" }}>{p.currency.toUpperCase()} {p.amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}</span>}
                          <span style={{ color: p.where === "bank" ? "var(--green)" : p.where === "way" ? "#64b5ff" : "var(--red)" }}>
                            {p.where === "bank"
                              ? `in your bank${p.arrives ? ` since ${fmtDay(p.arrives)}` : ""}`
                              : p.where === "way"
                                ? `on the way${p.arrives ? `, arrives ${fmtDay(p.arrives)}` : ""} (${p.status.replace("_", " ")})`
                                : `${p.status}: money back in Whop`}
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Processors */}
          <div id="cf-processors" />
          <Panel title="Money in per payment processor" pad={false}>
            <table className="w-full text-[12.5px]">
              <thead>
                <tr style={{ color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left`}>Processor</th>
                  <th className={`${TH} text-right`}>Money in (7 days)</th>
                  <th className={`${TH} text-right`}>Money in (30 days)</th>
                  <th className={`${TH} text-right`}>Share (30 days)</th>
                  <th className={`${TH} text-left`}>Stores</th>
                  <th className={`${TH} text-left`}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {data.processors.map((p) => {
                  const st = processorStatus(p.processor, data)
                  const share = t.incoming_30d > 0 ? (p.incoming_30d / t.incoming_30d) * 100 : 0
                  return (
                    <tr key={p.processor} className="row-hover" style={ROW_BORDER}>
                      <td className={`${TD} font-medium`} style={{ color: "var(--text)" }}>{p.processor}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{eur(p.incoming_7d)}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{eur(p.incoming_30d)}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{share.toFixed(1)}%</td>
                      <td className={`${TD} text-[11.5px]`} style={{ color: "var(--text-muted)" }}>{p.stores.join(", ")}</td>
                      <td className={`${TD} text-[11.5px] max-w-[320px]`} style={{ color: st.connected ? "var(--green)" : "var(--orange)" }}>
                        {/* one place: the PayPal balance is typed in on its line under Non-liquid funds (owner, 17 Dec 2026) */}
                        {st.how ? st.how : p.processor === "PayPal" ? (
                          <span>{manual.PayPal ? `€${manual.PayPal.balance.toLocaleString("en-IE", { maximumFractionDigits: 2 })} typed in (change it under Non-liquid funds)` : "Type it in under Non-liquid funds"}</span>
                        ) : <ManualBalanceCell processor={p.processor} saved={manual[p.processor]} onSave={saveManual} />}
                        {p.processor === "PayPal" && data.paypal?.error && (
                          <div className="text-[10.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>PayPal API: {data.paypal.error.slice(0, 140)}</div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </Panel>


          {/* Daily flow */}
          <div id="cf-daily" />
          <Panel
            title="Daily cash flow"
            pad={false}
            right={<span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>Last 30 days: in {eur(t.incoming_30d)} · out {eur(t.outgoing_30d)} · net {eur(t.net_30d)}</span>}
          >
            <table className="w-full text-[12.5px]">
              <thead>
                <tr style={{ color: "var(--text-dim)" }}>
                  {["Date", "Money in (paid)", "Ad spend", "COGS", "Refunds", "Fees", "Net"].map((h, i) => (
                    <th key={h} className={`${TH} ${i === 0 ? "text-left" : "text-right"}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {days.map((d) => (
                  <tr key={d.date} className="row-hover" style={ROW_BORDER}>
                    <td className={TD} style={{ color: "var(--text)" }}>{fmtDay(d.date)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--green)" }}>{eur(d.incoming)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(d.ad_spend)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(d.cogs)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(d.refunds)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(d.fees)}</td>
                    <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: d.net >= 0 ? "var(--green)" : "var(--red)" }}>{eur(d.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.days.length > 7 && (
              <div className="flex justify-center py-1.5" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                <Button variant="ghost" size="sm" onClick={() => setAllDays((x) => !x)}>
                  {allDays ? "Show last 7 days only" : `Show ${data.days.length - 7} more days`}
                </Button>
              </div>
            )}
          </Panel>

          {/* Payouts */}
          <Panel title="Recent Shopify Payments payouts">
            {data.payouts.length === 0 ? (
              <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>No payouts in the last 30 days.</div>
            ) : (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-1">
                {data.payouts.map((p, i) => (
                  <div key={i} className="flex items-center justify-between text-[11.5px]">
                    <span style={{ color: "var(--text-muted)" }}>{fmtDay(p.date)} · {storeLabel(p.store)}</span>
                    <span className="tabular-nums" style={{ color: p.status === "PAID" ? "var(--green)" : "var(--orange)" }}>
                      {p.currency === "EUR" ? "€" : p.currency + " "}{p.amount.toLocaleString("en-IE")} {p.status !== "PAID" ? `(${p.status.toLowerCase()})` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <div className="text-[10.5px] space-y-0.5" style={{ color: "var(--text-dim)" }}>
            <div>Updated {new Date(data.generated_at).toLocaleString()}. Refreshes every 30 minutes.</div>
            {/* Owner, 17 Dec 2026 ("to many text"): how the numbers are read opens on a click */}
            <More>{data.notes.map((n) => <div key={n}>• {n}</div>)}</More>
          </div>
        </div>
        </FoldLine>
        </>
      )}
    </PageShell>
  )
}
