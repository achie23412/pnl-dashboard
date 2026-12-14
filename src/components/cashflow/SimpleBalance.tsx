"use client"
// Cashflow & Balance in coach Kevin's sheet layout (14 Dec 2026: "simplify it, see the photo"):
// Liquid funds + Non-liquid funds = Total funds; open invoices (pay this week / delayed); TOTAL BALANCE = funds − due.
// Live numbers come from Shopify, Whop, PayPal and USAdrop; bank, ad accounts and other bills are typed in.
import { useState } from "react"
import { Button } from "@/components/ui"

export type BalRow = { label: string; eur: number | null; sub?: string; live?: boolean; editKey?: string } // editKey: typed-in balance, click to change
type Manual = Record<string, { balance: number; date: string }>

const eur = (n: number | null | undefined) =>
  n == null ? "—" : `${n < 0 ? "−" : ""}€${Math.abs(n).toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export const TYPED = {
  bank: "Bank: ",
  ad: "Ad account: ",
  due: "Invoice: ",
  delayed: "Delayed invoice: ",
} as const

function TypedRows({ prefix, manual, onSave, onRemove, placeholder }: { prefix: string; manual: Manual; onSave: (k: string, v: number) => Promise<void>; onRemove: (k: string) => Promise<void>; placeholder: string }) {
  const rows = Object.entries(manual).filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
  const [name, setName] = useState("")
  const [amount, setAmount] = useState("")
  const [edit, setEdit] = useState<string | null>(null)
  const [val, setVal] = useState("")
  const v = Number(amount.replace(",", "."))
  return (
    <>
      {rows.map(([k, r]) => {
        const age = Math.round((Date.now() - Date.parse(r.date + "T12:00:00")) / 86400000)
        return (
          <Line key={k} label={k.slice(prefix.length)} sub={`typed in ${age === 0 ? "today" : `${age}d ago`}`} subWarn={age > 7}
            value={edit === k ? (
              <input autoFocus className="bg-transparent border rounded px-1.5 py-0.5 text-[12px] w-24 text-right tabular-nums" style={{ borderColor: "rgba(255,255,255,0.15)", color: "var(--text)" }}
                value={val} onChange={(e) => setVal(e.target.value.replace(/[^0-9.,-]/g, ""))}
                onBlur={async () => { const n = Number(val.replace(",", ".")); setEdit(null); if (val !== "" && Number.isFinite(n)) await onSave(k, n) }}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEdit(null) }} />
            ) : (
              <span className="flex items-center gap-2">
                <button className="tabular-nums hover:underline" title="Click to change" onClick={() => { setVal(String(r.balance)); setEdit(k) }}>{eur(r.balance)}</button>
                <button className="text-[10.5px]" style={{ color: "var(--text-dim)" }} title="Remove" onClick={() => onRemove(k)}>✕</button>
              </span>
            )} />
        )
      })}
      <div className="flex items-center gap-1.5 py-1">
        <input className="bg-transparent border rounded px-1.5 py-0.5 text-[11.5px] flex-1 min-w-0" style={{ borderColor: "rgba(255,255,255,0.12)", color: "var(--text)" }} placeholder={placeholder} value={name} onChange={(e) => setName(e.target.value)} />
        <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>€</span>
        <input className="bg-transparent border rounded px-1.5 py-0.5 text-[11.5px] w-20 tabular-nums" style={{ borderColor: "rgba(255,255,255,0.12)", color: "var(--text)" }} placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,-]/g, ""))} />
        <Button variant="ghost" size="sm" disabled={!name.trim() || amount === "" || !Number.isFinite(v)} onClick={async () => { await onSave(`${prefix}${name.trim()}`, v); setName(""); setAmount("") }}>Add</Button>
      </div>
    </>
  )
}

function EditAmount({ k, value, onSave }: { k: string; value: number | null; onSave: (k: string, v: number) => Promise<void> }) {
  const [edit, setEdit] = useState(false)
  const [val, setVal] = useState("")
  if (!edit) return <button className="tabular-nums hover:underline" style={{ color: value == null ? "var(--orange)" : undefined }} title="Click to type the balance" onClick={() => { setVal(value == null ? "" : String(value)); setEdit(true) }}>{value == null ? "type in" : eur(value)}</button>
  return (
    <input autoFocus className="bg-transparent border rounded px-1.5 py-0.5 text-[12px] w-24 text-right tabular-nums" style={{ borderColor: "rgba(255,255,255,0.15)", color: "var(--text)" }}
      value={val} onChange={(e) => setVal(e.target.value.replace(/[^0-9.,-]/g, ""))}
      onBlur={async () => { const n = Number(val.replace(",", ".")); setEdit(false); if (val !== "" && Number.isFinite(n)) await onSave(k, n) }}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEdit(false) }} />
  )
}

function Line({ label, value, sub, subWarn, live }: { label: string; value: React.ReactNode; sub?: string; subWarn?: boolean; live?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1 text-[12.5px]" style={{ borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
      <div className="min-w-0">
        <div style={{ color: "var(--text)" }}>{label}{live && <span className="ml-1.5 text-[10px]" style={{ color: "var(--green)" }}>live</span>}</div>
        {sub && <div className="text-[10.5px]" style={{ color: subWarn ? "var(--orange)" : "var(--text-dim)" }}>{sub}</div>}
      </div>
      <div className="tabular-nums whitespace-nowrap" style={{ color: "var(--text)" }}>{value}</div>
    </div>
  )
}

function Block({ title, total, children, color }: { title: string; total: number; children: React.ReactNode; color?: string }) {
  return (
    <div className="glass rounded-2xl p-4 flex flex-col">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] uppercase tracking-wider font-semibold" style={{ color: "var(--text-muted)" }}>{title}</span>
      </div>
      <div className="flex-1">{children}</div>
      <div className="flex items-center justify-between pt-2 mt-1 text-[13px] font-semibold" style={{ borderTop: "1px solid rgba(255,255,255,0.12)" }}>
        <span>Total</span><span className="tabular-nums" style={{ color: color || "var(--text)" }}>{eur(total)}</span>
      </div>
    </div>
  )
}

const sumTyped = (manual: Manual, prefix: string) => Object.entries(manual).filter(([k]) => k.startsWith(prefix)).reduce((a, [, v]) => a + v.balance, 0)

export function SimpleBalance({ liquid, nonLiquid, autoDue, manual, onSave, onRemove }: {
  liquid: BalRow[]
  nonLiquid: BalRow[]
  autoDue: BalRow[]
  manual: Manual
  onSave: (k: string, v: number) => Promise<void>
  onRemove: (k: string) => Promise<void>
}) {
  const liquidTotal = liquid.reduce((a, r) => a + (r.eur || 0), 0) + sumTyped(manual, TYPED.bank) + sumTyped(manual, TYPED.ad)
  const nonLiquidTotal = nonLiquid.reduce((a, r) => a + (r.eur || 0), 0)
  const funds = liquidTotal + nonLiquidTotal
  const dueWeek = autoDue.reduce((a, r) => a + (r.eur || 0), 0) + sumTyped(manual, TYPED.due)
  const dueDelayed = sumTyped(manual, TYPED.delayed)
  const balance = funds - dueWeek - dueDelayed
  const missing = [
    ...[...liquid, ...nonLiquid].filter((r) => r.eur == null).map((r) => r.label),
    ...(Object.keys(manual).some((k) => k.startsWith(TYPED.bank)) ? [] : ["bank"]),
  ]
  const pctOf = (n: number) => (funds > 0 ? `${((n / funds) * 100).toFixed(1)}%` : "—")
  const rm = async (k: string) => { if (confirm(`Remove "${k.replace(/^[^:]+: /, "")}"?`)) await onRemove(k) }

  return (
    <div className="space-y-std mb-4">
      <div className="glass rounded-2xl p-4 grid grid-cols-2 sm:grid-cols-4 gap-std">
        {[
          { l: "Total balance", v: eur(balance), s: missing.length ? `missing: ${missing.join(", ")}` : "all funds − open invoices", c: balance >= 0 ? "var(--green)" : "var(--red)", big: true },
          { l: "Total funds", v: eur(funds), s: `liquid ${pctOf(liquidTotal)} · non-liquid ${pctOf(nonLiquidTotal)}` },
          { l: "Liquid", v: eur(liquidTotal), s: "bank, ad accounts, Shopify balance, Whop withdrawable" },
          { l: "Open invoices", v: eur(dueWeek + dueDelayed), s: `this week ${eur(dueWeek)} · delayed ${eur(dueDelayed)}` },
        ].map((x) => (
          <div key={x.l}>
            <div className="text-[10.5px] uppercase tracking-wider mb-0.5" style={{ color: "var(--text-dim)" }}>{x.l}</div>
            <div className={`${x.big ? "text-[20px]" : "text-[16px]"} font-semibold tabular-nums`} style={{ color: x.c || "var(--text)" }}>{x.v}</div>
            <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{x.s}</div>
          </div>
        ))}
      </div>

      <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-std">
        <Block title="Liquid funds" total={liquidTotal}>
          <TypedRows prefix={TYPED.bank} manual={manual} onSave={onSave} onRemove={rm} placeholder="Bank account, e.g. Revolut" />
          <TypedRows prefix={TYPED.ad} manual={manual} onSave={onSave} onRemove={rm} placeholder="Ad account, e.g. Google Ads prepaid" />
          {liquid.map((r) => <Line key={r.label} label={r.label} sub={r.sub} subWarn={r.eur == null} live={r.live} value={eur(r.eur)} />)}
        </Block>
        <Block title="Non-liquid funds" total={nonLiquidTotal}>
          {nonLiquid.length ? nonLiquid.map((r) => <Line key={r.label} label={r.label} sub={r.sub} subWarn={r.eur == null} live={r.live} value={r.editKey ? <EditAmount k={r.editKey} value={r.eur} onSave={onSave} /> : eur(r.eur)} />) : <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>Nothing held back.</div>}
        </Block>
        <Block title="Open invoices: pay this week" total={dueWeek} color="var(--orange)">
          {autoDue.map((r) => <Line key={r.label} label={r.label} sub={r.sub} live={r.live} value={eur(r.eur)} />)}
          <TypedRows prefix={TYPED.due} manual={manual} onSave={onSave} onRemove={rm} placeholder="Supplier or bill, e.g. Shipgoods" />
        </Block>
        <Block title="Open invoices: delayed" total={dueDelayed} color="var(--orange)">
          <TypedRows prefix={TYPED.delayed} manual={manual} onSave={onSave} onRemove={rm} placeholder="Bill we pay later" />
        </Block>
      </div>
    </div>
  )
}
