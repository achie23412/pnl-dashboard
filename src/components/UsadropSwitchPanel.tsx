"use client"
// Store Settings → "Supplier: switch to USAdrop". Per Google store the first order USAdrop fulfils.
// From that order on: COGS from the USAdrop quote sheet (ShipGoods for older orders) and quality
// checks to #usadrop-quality-check. Empty = everything stays ShipGoods. Owner only (server checks).
import { useEffect, useState } from "react"
import { Panel, Badge, Button, TH, TD, ROW_BORDER } from "@/components/ui"

const GOOGLE_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
type Row = { store: string; usadrop_from_order?: string | null; usadrop_from_date?: string | null }
const inputStyle = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const nice = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })

export function UsadropSwitchPanel() {
  const [rows, setRows] = useState<Record<string, Row>>({})
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [sheet, setSheet] = useState<string | null | undefined>(undefined)

  useEffect(() => {
    fetch("/api/store-settings").then((r) => r.json()).then((j) => {
      const m: Record<string, Row> = {}
      for (const r of (j.rows || []) as Row[]) m[r.store] = r
      setRows(m)
      setDraft(Object.fromEntries(GOOGLE_STORES.map((s) => [s, m[s]?.usadrop_from_date === "2000-01-01" ? "all" : m[s]?.usadrop_from_order || ""])))
    }).catch(() => {})
    const d = new Date().toISOString().slice(0, 10)
    fetch(`/api/usadrop-cogs?from=${d}&to=${d}`).then((r) => r.json()).then((j) => setSheet(j.sheet ?? null)).catch(() => setSheet(null))
  }, [])

  const save = async (store: string, value: string | null) => {
    if (value === null && !confirm(`Switch ${store} back to ShipGoods for all orders?`)) return
    setBusy(store)
    const r = await fetch("/api/store-settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store, usadrop_from_order: value }) })
    const j = await r.json()
    setBusy(null)
    setMsg({ ...msg, [store]: r.ok ? { ok: true, text: value ? "Saved. Run Refresh now to update today's COGS." : "Back to ShipGoods" } : { ok: false, text: j.error || "Couldn't save" } })
    if (r.ok) {
      setRows({ ...rows, [store]: j.row })
      setDraft({ ...draft, [store]: j.row.usadrop_from_date === "2000-01-01" ? "all" : j.row.usadrop_from_order || "" })
    }
  }

  return (
    <Panel title="Supplier: switch to USAdrop" sub="The first order USAdrop fulfils, per store. Older orders stay ShipGoods." pad={false} className="mb-4">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr style={{ color: "var(--text-dim)" }}>
              <th className={`${TH} text-left`}>Store</th>
              <th className={`${TH} text-left`}>Now</th>
              <th className={`${TH} text-left`}>First USAdrop order</th>
              <th className={TH} />
            </tr>
          </thead>
          <tbody>
            {GOOGLE_STORES.map((s) => {
              const r = rows[s]
              const on = !!r?.usadrop_from_order
              return (
                <tr key={s} style={ROW_BORDER}>
                  <td className={TD} style={{ color: "var(--text)" }}>{s}</td>
                  <td className={TD}>
                    {on ? <Badge tone="green">{r!.usadrop_from_date === "2000-01-01" ? "USAdrop: all orders" : `USAdrop from ${r!.usadrop_from_order}${r!.usadrop_from_date ? ` (${nice(r!.usadrop_from_date)})` : ""}`}</Badge> : <Badge tone="grey">ShipGoods</Badge>}
                  </td>
                  <td className={TD}>
                    <input value={draft[s] || ""} onChange={(e) => setDraft({ ...draft, [s]: e.target.value })} placeholder="#1234 or all"
                      className="w-28 px-2 py-1 rounded-md text-[12.5px]" style={inputStyle} />
                  </td>
                  <td className={`${TD} text-right whitespace-nowrap`}>
                    <span className="inline-flex items-center gap-2">
                      {msg[s] && <span className="text-[11.5px]" style={{ color: msg[s].ok ? "var(--green)" : "var(--red)" }}>{msg[s].text}</span>}
                      <Button size="sm" variant="primary" disabled={busy === s || !((draft[s] || "").replace(/\D/g, "") || (draft[s] || "").trim().toLowerCase() === "all")} onClick={() => save(s, draft[s])}>{busy === s ? "Checking…" : "Save"}</Button>
                      {on && <Button size="sm" variant="ghost" disabled={busy === s} onClick={() => save(s, null)}>Back to ShipGoods</Button>}
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="px-3 py-2 text-[11px] space-y-1" style={{ color: "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
        <div>From that order on: cost of goods = USAdrop quote (product + shipping) × quantity, from the USAdrop quote sheet. Items without a quote use the store average and show up as a to-do. Slack: quality checks go to #usadrop-quality-check and price changes to #usadrop-price-deductions. Orders before it keep their ShipGoods costs; if ShipGoods still bills an order after the switch, that real bill counts instead (never both). ShipGoods overcharges stay in #supplier-payments. Lumé stays ShipGoods (Blinky stopped on 26 Nov 2026).</div>
        <div>Type the first USAdrop order number. It may be the next order that isn&apos;t placed yet. Type <b>all</b> for a store where every order is USAdrop.</div>
        {sheet === null && <div style={{ color: "#ff9f0a" }}>The USAdrop quote sheet isn&apos;t linked yet: until it is, every USAdrop order is costed at the store average.</div>}
        {sheet && <div>Quote sheet: <a href={sheet} target="_blank" rel="noreferrer" className="underline" style={{ color: "#64b5ff" }}>open</a></div>}
      </div>
    </Panel>
  )
}
