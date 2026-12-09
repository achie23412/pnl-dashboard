"use client"
import { useEffect, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { Panel, Notice, Loading, Button, TH, TD, ROW_BORDER } from "@/components/ui"
import { STORE_COLORS } from "@/lib/constants"
import type { CashflowData } from "@/lib/cashflow"
import { useLiveReload } from "@/lib/live"
import { fetchEurRates, toEur, FALLBACK_RATES, type EurRates } from "@/lib/currency"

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
  useLiveReload(() => Promise.all([loadCashflow(true), reloadManual()]))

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
  const days = data ? (allDays ? data.days : data.days.slice(0, 7)) : []
  // These tiles are totals, so a click scrolls to the part of the page they come from
  const jump = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const toDaily = () => { setAllDays(false); jump("cf-daily") }

  return (
    <PageShell
      title="Cashflow & Balance"
      breadcrumb="Finance → Cashflow & Balance"
      description="How much cash we have right now (bank + Shopify Payments + Whop + PayPal + Whale Checkout). Also shows money coming in per payment processor and money going out (ads, COGS, refunds, fees). All amounts in EUR."
      stats={[
        {
          label: "Total cash (bank + processors)",
          value: t ? eur(totalCash) : "—",
          onClick: () => jump("cf-balances"),
          sub: t ? `Bank ${eur(bankTotal)} · Shopify ${eur(t.balance_known)}${whopEur != null ? ` · Whop ${eur(whopEur)}` : ""}${paypalEur != null ? ` · PayPal ${eur(paypalEur)}` : ""}${manualTotal ? ` · typed in ${eur(manualTotal)}` : ""}${missingBal.length ? ` · missing: ${missingBal.join(", ")}` : ""}` : undefined,
        },
        { label: "Money in (7 days)", value: t ? eur(t.incoming_7d) : "—", sub: "Click to see it per payment processor", onClick: () => jump("cf-processors") },
        { label: "Money out (7 days)", value: t ? eur(t.outgoing_7d) : "—", sub: "Click to see it per day", onClick: toDaily },
        { label: "In minus out (7 days)", value: t ? eur(t.net_7d) : "—", sub: "Click to see it per day", onClick: toDaily },
      ]}
    >
      {error && <Notice tone="error">Could not load the cashflow: {error}.</Notice>}
      {loading && !data && <Loading>Loading payouts and balances…</Loading>}

      {data && t && (
        <div className="space-y-4">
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
              {data.whop_balance.recent_payouts.length > 0 && (
                <div className="mt-3 pt-2" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                  <div className="text-[11.5px] font-medium mb-1" style={{ color: "var(--text-muted)" }}>Recent payouts</div>
                  <div className="space-y-0.5">
                    {data.whop_balance.recent_payouts.slice(0, 5).map((p) => (
                      <div key={p.id} className="flex items-center justify-between text-[11.5px]">
                        <span style={{ color: "var(--text-muted)" }}>{p.date ? fmtDay(p.date) : "—"}</span>
                        <span className="tabular-nums" style={{ color: p.status === "completed" ? "var(--green)" : "var(--orange)" }}>
                          ${p.amount_usd.toLocaleString("en-US", { maximumFractionDigits: 2 })} {p.status !== "completed" ? `(${p.status})` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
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

          {/* Bank accounts (typed in, no bank API) */}
          <Panel title="Bank accounts" right={<span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>typed in · {eur(bankTotal)}</span>}>
            <div className="space-y-1">
              {bankRows.length === 0 && (
                <div className="text-[11.5px]" style={{ color: "var(--orange)" }}>No bank balance yet. Add each business bank account below, so the total cash is complete.</div>
              )}
              {bankRows.map(([key, v]) => (
                <div key={key} className="flex items-center justify-between text-[12.5px]">
                  <span style={{ color: "var(--text)" }}>{key.slice(BANK_PREFIX.length)}</span>
                  <span className="flex items-center gap-2">
                    <ManualBalanceCell processor={key} saved={v} onSave={saveManual} />
                    <button className="text-[10.5px] underline" style={{ color: "var(--text-dim)" }} onClick={() => removeManual(key)} title="Remove this bank account">remove</button>
                  </span>
                </div>
              ))}
              <AddBankAccount onAdd={(name, v) => saveManual(`${BANK_PREFIX}${name}`, v)} />
              <div className="text-[10.5px] pt-1" style={{ color: "var(--text-dim)" }}>Type amounts in EUR. Payouts still &quot;on the way to bank&quot; are not in the bank yet, so they are not counted twice.</div>
            </div>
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
      )}
    </PageShell>
  )
}
