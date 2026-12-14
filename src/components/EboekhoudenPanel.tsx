"use client"
// Real Results → "From e-Boekhouden" (owner, 14 Dec 2026): the month's ledger totals from the bookkeeping, read-only.
// Pick once which bill each ledger fills; "Fill bills" puts those totals in the bills (click Save month to keep them).
import { useEffect, useState } from "react"
import { Panel, Notice, Loading, Button, TH, TD, ROW_BORDER } from "@/components/ui"

type Ledger = { id: number; code: string; description: string; category: string; amount: number | null }
const eur = (n: number) => `€${n.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function EboekhoudenPanel({ month, bills, onFill, disabled }: { month: string; bills: string[]; onFill: (fill: Record<string, number[]>) => void; disabled?: boolean }) {
  const [state, setState] = useState<{ configured: boolean; ledgers: Ledger[]; error?: string } | null>(null)
  const [map, setMap] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    setState(null)
    fetch(`/api/eboekhouden?month=${month}`).then((r) => r.json()).then((j) => { setState(j); setMap(j.map || {}) }).catch((e) => setState({ configured: true, ledgers: [], error: String(e) }))
  }, [month, open])

  const saveMap = (m: Record<string, string>) => {
    setMap(m)
    fetch("/api/eboekhouden", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ map: m }) }).catch(() => setMsg("Couldn't save the ledger choices"))
  }
  const fill = () => {
    const out: Record<string, number[]> = {}
    for (const l of state?.ledgers || []) {
      const bill = map[l.code]
      if (bill && l.amount !== null) (out[bill] = out[bill] || []).push(l.amount)
    }
    onFill(out)
    setMsg(`${Object.keys(out).length} bills filled from e-Boekhouden. Click Save month to keep them.`)
  }
  const mapped = (state?.ledgers || []).filter((l) => map[l.code]).length

  return (
    <Panel title="From e-Boekhouden" sub="Read-only: the month's total per ledger account from your bookkeeping. Pick once which bill each ledger fills, then click Fill bills." pad={false}
      right={<Button onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</Button>}>
      {open && (
        <div style={{ padding: "0 var(--space-card) var(--space-card)" }}>
          {!state && <Loading>Reading e-Boekhouden…</Loading>}
          {state && !state.configured && <Notice tone="warning">Not connected yet. In e-Boekhouden go to Beheer → API-token, make a token (it&apos;s shown once), and add it in Vercel as EBOEKHOUDEN_API_TOKEN. Don&apos;t paste it in a chat.</Notice>}
          {state?.error && <Notice tone="error">{state.error}</Notice>}
          {state?.configured && !state.error && (
            <>
              <table className="w-full text-[12.5px] mb-3">
                <thead><tr style={{ color: "var(--text-dim)" }}>
                  <th className={`${TH} text-left`}>Ledger</th><th className={`${TH} text-right`}>This month</th><th className={`${TH} text-left`}>Fills bill</th>
                </tr></thead>
                <tbody>
                  {state.ledgers.map((l) => (
                    <tr key={l.id} style={ROW_BORDER}>
                      <td className={TD}>{l.code} {l.description} <span style={{ color: "var(--text-dim)" }}>{l.category}</span></td>
                      <td className={`${TD} text-right tabular-nums`}>{l.amount === null ? "unknown" : eur(l.amount)}</td>
                      <td className={TD}>
                        <select disabled={disabled} value={map[l.code] || ""} onChange={(e) => saveMap({ ...map, [l.code]: e.target.value })} className="bg-transparent text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                          <option value="">not used</option>
                          {bills.map((b) => <option key={b} value={b}>{b}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex items-center gap-3">
                <Button variant="primary" onClick={fill} disabled={disabled || !mapped}>Fill bills ({mapped} ledgers)</Button>
                {msg && <span className="text-[12px]" style={{ color: "var(--text-muted)" }}>{msg}</span>}
              </div>
            </>
          )}
        </div>
      )}
    </Panel>
  )
}
