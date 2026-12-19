"use client"
// COGS Invoices → "Credits: asked back vs got back" (owner, 14 Dec 2026: "backcheck always if we got the difference back").
// One row per weekly "Supplier credits" message in Slack: what we asked back, what the supplier said, and what the
// uploaded invoices really show taken off (case-sources.ts checkCredits). Real invoice data only.
import { Fragment, useEffect, useState } from "react"
import { Panel, Badge, Notice, Loading, TH, TD, ROW_BORDER } from "@/components/ui"
import { useLiveReload } from "@/lib/live"

type Item = { key: string; text: string; amount: number | null; paid: boolean }
type Check = { owed: number; seen: number; files: string[] }
type CreditCase = {
  id: number; kind: string; key: string; supplier: "usadrop" | "shipgoods"; title: string; status: string; opened_at: string; closed_at: string | null
  fields: { k: string; v: string }[]; data: { items?: Item[]; note?: string | null; credit_check?: Check }
}
const usd = (n: number) => `$${n.toFixed(2)}`
const SUP = { usadrop: "USAdrop", shipgoods: "ShipGoods" }

function state(c: CreditCase, owed: number, seen: number): { label: string; tone: "green" | "amber" | "red" | "grey" } {
  if (c.status === "resolved") return { label: "Got it back", tone: "green" }
  if (["refunded", "cancelled", "unverified"].includes(c.status)) return { label: "Closed", tone: "grey" }
  if (c.status === "waiting_keano") return { label: "You check", tone: "amber" }
  if (c.status === "checking") return { label: "Says credited, checking invoice", tone: "amber" }
  if (seen > 0 && seen < owed - 0.5) return { label: "Partly back", tone: "amber" }
  return { label: "Not back yet", tone: "red" }
}

export function CreditsBackcheck() {
  const [rows, setRows] = useState<CreditCase[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<number | null>(null)
  const load = () =>
    fetch("/api/cases")
      .then((r) => r.json())
      .then((j) => setRows([...(j.open || []), ...(j.closed || [])].filter((c: CreditCase) => c.kind === "credits").sort((a: CreditCase, b: CreditCase) => b.opened_at.localeCompare(a.opened_at))))
      .catch((e) => setError(String(e)))
  useEffect(() => { load() }, [])
  useLiveReload(load)

  const owedOf = (c: CreditCase) => (c.data.items || []).filter((i) => i.paid && i.amount != null).reduce((t, i) => t + (i.amount || 0), 0)
  const totalOwed = (rows || []).filter((c) => c.status !== "resolved").reduce((t, c) => t + owedOf(c) - (c.data.credit_check?.seen || 0), 0)

  return (
    <Panel
      title="Credits: asked back vs got back"
      sub="Every overcharge goes to the supplier's Slack payments channel once (weekly Supplier credits message). Then every invoice is checked for money taken off. USAdrop: the Discount column or a minus line. ShipGoods: a discount above its standard $2 per extra item. Enough taken off = done; supplier says credited but the next invoice shows less = asked again in the thread."
      right={rows ? <Badge tone={totalOwed > 0.5 ? "red" : "green"}>{totalOwed > 0.5 ? `${usd(totalOwed)} still to get back` : "Nothing open"}</Badge> : undefined}
      pad={false}
    >
      {error && <div className="p-3"><Notice tone="error">Couldn&apos;t load the credits: {error}</Notice></div>}
      {!rows && !error && <div className="p-3"><Loading>Loading credits…</Loading></div>}
      {rows && !rows.length && <div className="p-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No overcharges asked back yet.</div>}
      {rows && rows.length > 0 && (
        <table className="w-full text-[12.5px]">
          <thead>
            <tr style={{ color: "var(--text-dim)" }}>
              <th className={`${TH} text-left`}>Message</th>
              <th className={`${TH} text-left`}>Supplier</th>
              <th className={`${TH} text-right`}>Asked back</th>
              <th className={`${TH} text-right`}>Seen on invoices</th>
              <th className={`${TH} text-left`}>Supplier said</th>
              <th className={`${TH} text-left`}>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => {
              const owed = owedOf(c)
              const seen = c.data.credit_check?.seen || 0
              const st = state(c, owed, seen)
              const said = c.fields.find((f) => f.k === "Credited")?.v
              return (
                <Fragment key={c.id}>
                  <tr className="row-hover cursor-pointer" style={ROW_BORDER} onClick={() => setOpen(open === c.id ? null : c.id)}>
                    <td className={TD}>{c.title} <span style={{ color: "var(--text-dim)" }}>({(c.data.items || []).length} {(c.data.items || []).length === 1 ? "line" : "lines"})</span></td>
                    <td className={TD}>{SUP[c.supplier]}</td>
                    <td className={`${TD} text-right tabular-nums`}>{owed ? usd(owed) : "—"}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: seen >= owed - 0.5 && owed ? "var(--green)" : seen ? "var(--orange)" : "var(--text-dim)" }}>
                      {usd(seen)}
                    </td>
                    <td className={TD} style={{ color: "var(--text-muted)" }}>{said ? `Credited ${said}` : "nothing yet"}</td>
                    <td className={TD}><Badge tone={st.tone} title={c.data.note || undefined}>{st.label}</Badge></td>
                  </tr>
                  {open === c.id && (
                    <tr style={ROW_BORDER}>
                      <td colSpan={6} className="px-4 py-2 text-[12px]" style={{ background: "rgba(255,255,255,0.02)" }}>
                        {(c.data.items || []).map((i) => <div key={i.key} className="py-0.5">{i.text}</div>)}
                        {c.data.credit_check?.files?.length ? <div className="mt-1" style={{ color: "var(--text-dim)" }}>Taken off on: {c.data.credit_check.files.join(", ")}</div> : null}
                        {c.data.note && <div className="mt-1" style={{ color: "var(--text-dim)" }}>{c.data.note}</div>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      )}
    </Panel>
  )
}
