"use client"
import { useEffect, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { Panel, Notice, Loading, Button, TH, TD, ROW_BORDER } from "@/components/ui"
import { STORE_COLORS } from "@/lib/constants"
import type { CashflowData } from "@/lib/cashflow"
import { useLiveReload } from "@/lib/live"
import { fetchEurRates, toEur, FALLBACK_RATES, type EurRates } from "@/lib/currency"
import { SimpleBalance, type BalRow } from "@/components/cashflow/SimpleBalance"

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
  const v = Number(amount.replace(",", "."))
  const ok = name.trim() !== "" && amount !== "" && Number.isFinite(v)
  return (
    <div className="flex items-center gap-1.5 pt-1">
      <input className="bg-transparent border rounded px-1.5 py-0.5 text-[11.5px] w-40" style={{ borderColor: "rgba(255,255,255,0.15)", color: "var(--text)" }} placeholder="Bank account, e.g. Revolut EUR" value={name} onChange={(e) => setName(e.target.value)} />
      <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>€</span>
      <input className="bg-transparent border rounded px-1.5 py-0.5 text-[11.5px] w-24 tabular-nums" style={{ borderColor: "rgba(255,255,255,0.15)", color: "var(--text)" }} placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,-]/g, ""))} />
      <Button variant="ghost" size="sm" disabled={!ok} onClick={async () => { await onAdd(name.trim(), v); setName(""); setAmount("") }}>Add</Button>
    </div>
  )
}

function ManualBalanceCell({ processor, saved, onSave }: { processor: string; saved?: { balance: number; date: string }; onSave: (proc: string, v: number) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [input, setInput] = useState("")
  const commit = async () => {
    const v = Number(input.replace(",", "."))
    setEditing(false)
    if (input !== "" && Number.isFinite(v)) await onSave(processor, v)
  }

  if (editing) {
    return (
      <div className="flex items-center gap-1">
        <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>€</span>
        <input
          autoFocus
          className="bg-transparent border rounded px-1.5 py-0.5 text-[11.5px] w-20 tabular-nums"
          style={{ borderColor: "rgba(255,255,255,0.15)", color: "var(--text)" }}
          placeholder="0.00"
          value={input}
          onChange={(e) => setInput(e.target.value.replace(/[^0-9.,-]/g, ""))}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit()
            if (e.key === "Escape") setEditing(false)
          }}
          onBlur={commit}
        />
      </div>
    )
  }

  if (saved) {
    const age = Math.round((Date.now() - Date.parse(saved.date + "T12:00:00")) / 86400000)
    return (
      <button onClick={() => { setInput(String(saved.balance)); setEditing(true) }} className="text-left group" title="Click to change the balance">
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
  const [rates, setRates] = useState<EurRates>(FALLBACK_RATES)
  // USAdrop orders not on an invoice yet = money we still owe USAdrop (USAdrop prices only; no price = $0)
  const [udOpen, setUdOpen] = useState<{ usd: number; orders: number; unpriced: number; error: string | null } | null>(null)
  const loadUdOpen = () =>
    fetch("/api/usadrop-invoices")
      .then((r) => r.json())
      .then((j) => {
        const open = (j.open || []) as { estimate_usd: number; unquoted: number }[]
        setUdOpen({ usd: open.reduce((a, o) => a + (Number(o.estimate_usd) || 0), 0), orders: open.length, unpriced: open.filter((o) => o.unquoted > 0).length, error: j.open_error || j.error || null })
      })
      .catch((e) => setUdOpen({ usd: 0, orders: 0, unpriced: 0, error: String(e) }))
  useEffect(() => { loadUdOpen() }, [])

  useEffect(() => {
    const today = new Date().toISOString().slice(0, 10)
    fetchEurRates(today, today).then(setRates).catch(() => {})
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
    const r = await fetch("/api/processor-balances", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ processor: proc, balance_eur: v }) })
    if (r.ok) setManual((m) => ({ ...m, [proc]: { balance: v, date: new Date().toISOString().slice(0, 10) } }))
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
  useLiveReload(() => Promise.all([loadCashflow(true), reloadManual(), loadUdOpen()]))

  const t = data?.totals
  const todayIso = new Date().toISOString().slice(0, 10)
  const whopEur = data?.whop_eur ? data.whop_eur.total : data?.whop_balance?.available ? toEur(data.whop_balance.balance_usd + data.whop_balance.pending_usd, "USD", todayIso, rates) : null
  const paypalEur = data?.paypal?.eur ? data.paypal.eur.total : data?.paypal?.tracked ? data.paypal.tracked.estimate : null
  const manualProcs = (data?.processors || []).map((p) => p.processor).filter((p) => p !== "Shopify Payments" && p !== "Whop" && !(p === "PayPal" && paypalEur != null) && !(p === "Whale Checkout" && whopEur != null))
  const manualTotal = manualProcs.reduce((a, p) => a + (manual[p]?.balance || 0), 0)
  const bankRows = Object.entries(manual).filter(([k]) => k.startsWith(BANK_PREFIX)).sort(([a], [b]) => a.localeCompare(b))
  const bankTotal = bankRows.reduce((a, [, v]) => a + v.balance, 0)
  const missingBal: string[] = (data?.processors || [])
    .filter((p) => p.incoming_30d > 0 && (p.processor === "Whop" ? whopEur == null : p.processor === "PayPal" ? paypalEur == null && !manual.PayPal : p.processor === "Whale Checkout" ? whopEur == null && !manual["Whale Checkout"] : p.processor !== "Shopify Payments" && !manual[p.processor]))
    .map((p): string => p.processor)
  if (!bankRows.length) missingBal.push("bank")
  if (whopEur != null) for (const st of data?.whop_uncovered || []) missingBal.push(`Whop ${st}`)
  for (const s of data?.stores || []) if (s.source !== "live") missingBal.push(`${s.store} Shopify (30-day estimate)`)
  const totalBalance = (t?.balance_known || 0) + (whopEur || 0) + (paypalEur || 0) + manualTotal
  const totalCash = totalBalance + bankTotal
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
  const ppAvail = data?.paypal?.eur ? data.paypal.eur.available : paypalEur
  const ppHeld = data?.paypal?.eur ? data.paypal.eur.withheld : 0
  const wAvail = data?.whop_eur?.available ?? 0
  const wLocked = (data?.whop_eur?.pending ?? 0) + (data?.whop_eur?.reserve ?? 0)
  const canWithdraw = wAvail + (ppAvail || 0)
  const onTheWay = spTransit + whopOnTheWay
  const notFreeYet = spPending + wLocked + ppHeld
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
    { label: "Shopify Payments", eur: t.balance_known, live: allLive, sub: `${eur(spPending)} pending · ${eur(spTransit)} on the way to the bank${allLive ? "" : " · some stores are a 30-day estimate"}` },
    data.whop_eur
      ? { label: "Whop (withdrawable)", eur: wAvail, live: true, sub: (data.whop_uncovered || []).length ? `${data.whop_uncovered.join(", ")} has no Whop account connected: that money is missing` : `${data.whop_accounts?.length || 1} Whop account${(data.whop_accounts?.length || 1) > 1 ? "s" : ""}` }
      : { label: "Whop", eur: null, sub: data.whop_error ? `not connected: ${data.whop_error.slice(0, 90)}` : "not connected: add WHOP_API_KEY in Vercel" },
  ] : []
  const nonLiquidRows: BalRow[] = data ? [
    ...(paypalEur != null ? [{ label: "PayPal", eur: paypalEur, live: !!data.paypal?.eur, sub: data.paypal?.eur ? (ppHeld ? `${eur(ppHeld)} held by PayPal` : "live from PayPal") : "estimate from PayPal orders; type the real balance under Details" }] : [{ label: "PayPal", eur: null, sub: "not connected" }]),
    ...(data.whop_eur && wLocked ? [{ label: "Whop pending + reserve", eur: wLocked, live: true, sub: `pending ${eur(data.whop_eur.pending)} · reserve ${eur(data.whop_eur.reserve)}` }] : []),
    ...(manualTotal ? [{ label: manualProcs.filter((p) => manual[p]).join(", ") || "Other processors", eur: manualTotal, sub: "typed in" }] : []),
  ] : []
  const dueRows: BalRow[] = udOpen ? [{
    label: "USAdrop: orders not paid yet",
    eur: toEur(udOpen.usd, "USD", todayIso, rates),
    live: true,
    sub: udOpen.error ? `could not read: ${udOpen.error.slice(0, 80)}` : `$${udOpen.usd.toFixed(2)} · ${udOpen.orders} orders not on an invoice${udOpen.unpriced ? ` · ${udOpen.unpriced} with items without a USAdrop price (counted $0)` : ""}`,
  }] : []

  // These tiles are totals, so a click scrolls to the part of the page they come from
  const jump = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const toDaily = () => { setAllDays(false); jump("cf-daily") }

  return (
    <PageShell
      title="Cashflow & Balance"
      breadcrumb="Finance → Cashflow & Balance"
      description="Kevin's balance sheet: liquid funds + non-liquid funds − open invoices = total balance. Shopify, Whop, PayPal and USAdrop are live; bank, ad accounts and other bills are typed in. All in EUR. The details (per store, Whop payouts, daily flow) are folded away below."
    >
      {error && <Notice tone="error">Could not load the cashflow: {error}.</Notice>}
      {loading && !data && <Loading>Loading payouts and balances…</Loading>}

      {data && t && (
        <>
        <SimpleBalance liquid={liquidRows} nonLiquid={nonLiquidRows} autoDue={dueRows} manual={manual} onSave={saveManual} onRemove={async (k) => { const r = await fetch(`/api/processor-balances?processor=${encodeURIComponent(k)}`, { method: "DELETE" }); if (r.ok) setManual((m) => { const n = { ...m }; delete n[k]; return n }) }} />
        <details className="mb-4">
          <summary className="cursor-pointer text-[12.5px] py-2" style={{ color: "var(--text-muted)" }}>Details: money in/out per day, per store, per processor, Whop payouts</summary>
        <div className="space-y-4 mt-2">
          {/* Where the money is: one line per place, then what you can use now */}
          <Panel title="Where your money is" sub="In EUR at today's rate. Bank is what you typed in below; Shopify, Whop and PayPal are live.">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-std">
              {[
                { label: "Bank", value: bankRows.length ? eur(bankTotal) : "not typed in", sub: bankAsOf ? `typed in ${fmtDay(bankAsOf)}` : "add it under Bank accounts", color: "var(--text)" },
                { label: "Shopify Payments", value: eur(t.balance_known), sub: `${eur(spPending)} pending · ${eur(spTransit)} on the way to bank`, color: "var(--text)" },
                { label: "Whop", value: whopEur != null ? eur(whopEur) : "—", sub: `${eur(wAvail)} withdrawable · ${eur(wLocked)} pending/reserve`, color: "var(--text)" },
                { label: "PayPal", value: paypalEur != null ? eur(paypalEur) : "—", sub: data.paypal?.eur ? "live" : data.paypal?.tracked ? "estimate from orders" : "not connected", color: "var(--text)" },
                { label: "Total", value: eur(totalCash), sub: "bank + all processors", color: "var(--text)" },
              ].map((x) => (
                <div key={x.label}>
                  <div className="text-[10.5px] uppercase tracking-wider mb-0.5" style={{ color: "var(--text-dim)" }}>{x.label}</div>
                  <div className="text-[15px] font-semibold tabular-nums" style={{ color: x.color }}>{x.value}</div>
                  <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{x.sub}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 pt-3 grid grid-cols-1 sm:grid-cols-4 gap-std" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
              {[
                { label: "Liquid now (in the bank)", value: bankRows.length ? eur(bankTotal) : "—", sub: "money you can spend today", color: "var(--green)" },
                { label: "Can withdraw now", value: eur(canWithdraw), sub: "Whop available + PayPal available", color: "var(--green)" },
                { label: "On the way to the bank", value: eur(onTheWay), sub: `Shopify ${eur(spTransit)} · Whop ${eur(whopOnTheWay)}`, color: "#64b5ff" },
                { label: "Not free yet", value: eur(notFreeYet), sub: "Shopify pending + Whop pending/reserve + PayPal held", color: "var(--orange)" },
              ].map((x) => (
                <div key={x.label}>
                  <div className="text-[10.5px] uppercase tracking-wider mb-0.5" style={{ color: "var(--text-dim)" }}>{x.label}</div>
                  <div className="text-[15px] font-semibold tabular-nums" style={{ color: x.color }}>{x.value}</div>
                  <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{x.sub}</div>
                </div>
              ))}
            </div>
            {whopSinceBank > 0.5 && (
              <div className="mt-2 text-[11.5px]" style={{ color: "var(--orange)" }}>
                {eur(whopSinceBank)} from Whop reached your bank after you last typed in the bank balance ({fmtDay(bankAsOf!)}). Update the bank balance below so the total is right.
              </div>
            )}
          </Panel>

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
                        {s.store}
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
                        {st.how ? st.how : <ManualBalanceCell processor={p.processor} saved={manual[p.processor]} onSave={saveManual} />}
                        {p.processor === "PayPal" && !data.paypal?.eur && data.paypal?.tracked && (
                          <div className="text-[10.5px] mt-1 flex items-center gap-1.5" style={{ color: "var(--text-dim)" }}>
                            <span>{data.paypal.tracked.anchor ? "Real PayPal balance:" : "To make this exact, type in today's PayPal balance once:"}</span>
                            <ManualBalanceCell processor="PayPal" saved={manual.PayPal} onSave={saveManual} />
                          </div>
                        )}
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
                    <span style={{ color: "var(--text-muted)" }}>{fmtDay(p.date)} · {p.store}</span>
                    <span className="tabular-nums" style={{ color: p.status === "PAID" ? "var(--green)" : "var(--orange)" }}>
                      {p.currency === "EUR" ? "€" : p.currency + " "}{p.amount.toLocaleString("en-IE")} {p.status !== "PAID" ? `(${p.status.toLowerCase()})` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          <div className="text-[10.5px] space-y-0.5" style={{ color: "var(--text-dim)" }}>
            {data.notes.map((n) => <div key={n}>• {n}</div>)}
            <div>Updated {new Date(data.generated_at).toLocaleString()}. Refreshes every 30 minutes.</div>
          </div>
        </div>
        </details>
        </>
      )}
    </PageShell>
  )
}
