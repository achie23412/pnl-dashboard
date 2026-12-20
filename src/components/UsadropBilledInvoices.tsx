"use client"
// COGS Invoices → USAdrop (Kevin, 14 Dec 2026): every order on an uploaded USAdrop invoice, each line next to the
// product's USAdrop quote. Billed above the quote = red, below = amber, no quote yet = shown as missing (never guessed).
import { storeLabel } from "@/lib/constants"
import { Fragment, useEffect, useState } from "react"
import { Panel, Badge, Notice, Loading, TH, TD, ROW_BORDER } from "@/components/ui"
import { useLiveReload } from "@/lib/live"
import type { BilledOrder } from "@/lib/usadrop-invoice-prices"
import type { BilledSummary } from "@/lib/finance-guards"

const STATUS: Record<BilledOrder["status"], { label: string; tone: "red" | "amber" | "green" | "grey"; why: string }> = {
  over: { label: "Above quote", tone: "red", why: "USAdrop billed more than the quote for at least one item (over $0.50 per unit)." },
  under: { label: "Below quote", tone: "amber", why: "USAdrop billed less than the quote. The quote or the bill is wrong." },
  ok: { label: "As quoted", tone: "green", why: "Every item billed at its USAdrop quote." },
  partial: { label: "Partly quoted", tone: "amber", why: "Some items have no USAdrop quote yet. Only quoted items are compared." },
  no_quote: { label: "No USAdrop quote", tone: "grey", why: "None of these items has a USAdrop quote yet. The billed price becomes the quote (first price is locked)." },
  no_lines: { label: "No item prices", tone: "grey", why: "The invoice had no usable item prices for this order; only the order total is used as COGS." },
}
const usd = (n: number | null) => (n == null ? "—" : `$${n.toFixed(2)}`)
const day = (d: string | null) => (d ? new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—")

// onLoaded: the page's tiles count these orders too (summary30: the API's 30-day count over every billed order, missing
// when the read failed). onlyOffOutside: the page's Show filter (above quote / not as quoted).
export function UsadropBilledInvoices({ storeFilter, onLoaded, onlyOffOutside }: { storeFilter?: (store: string) => boolean; onLoaded?: (orders: BilledOrder[], summary30?: BilledSummary) => void; onlyOffOutside?: boolean }) {
  const [orders, setOrders] = useState<BilledOrder[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [onlyOff, setOnlyOff] = useState(false)
  useEffect(() => { if (onlyOffOutside !== undefined) setOnlyOff(onlyOffOutside) }, [onlyOffOutside])
  const load = () =>
    fetch("/api/usadrop-invoices?billed=1")
      .then((r) => r.json())
      .then((j) => { setOrders(j.orders || []); setError(j.error || null); onLoaded?.(j.orders || [], j.summary_30d) })
      .catch((e) => setError(String(e)))
  useEffect(() => { load() }, [])
  useLiveReload(load)

  const shown = (orders || []).filter((o) => (!storeFilter || storeFilter(o.store)) && (!onlyOff || o.status === "over" || o.status === "under"))
  const over = (orders || []).filter((o) => o.status === "over").length
  const noQuote = (orders || []).filter((o) => o.status === "no_quote" || o.status === "partial").length

  return (
    <Panel
      title="USAdrop invoices: billed vs quote"
      sub="Every order on the USAdrop invoices you uploaded, each item next to its USAdrop quote. Upload the daily invoice above; every line is read in."
      right={
        <span className="flex items-center gap-2">
          {orders && <Badge tone={over ? "red" : "green"}>{over} above quote</Badge>}
          {orders && noQuote > 0 && <Badge tone="grey" title="The first billed price becomes the product's quote">{noQuote} without a full quote</Badge>}
          {/* one place: "Only not as quoted" is the page's Show filter in the filter row (owner, 17 Dec 2026) */}
        </span>
      }
      pad={false}
    >
      {error && <div className="p-3"><Notice tone="error">Couldn&apos;t load USAdrop invoices: {error}</Notice></div>}
      {!orders && !error && <div className="p-3"><Loading>Loading USAdrop invoices…</Loading></div>}
      {orders && shown.length === 0 && <div className="p-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>{orders.length ? "No orders match." : "No USAdrop invoice uploaded yet."}</div>}
      {shown.length > 0 && (
        <table className="w-full text-[12.5px]">
          <thead>
            <tr style={{ color: "var(--text-dim)" }}>
              <th className={`${TH} text-left`}>Paid</th>
              <th className={`${TH} text-left`}>Store</th>
              <th className={`${TH} text-left`}>Order</th>
              <th className={`${TH} text-left`}>Items</th>
              <th className={`${TH} text-right`}>Billed</th>
              <th className={`${TH} text-right`}>Quote</th>
              <th className={`${TH} text-left`}>Check</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((o) => {
              const k = `${o.store}|${o.order_name}`
              const st = STATUS[o.status]
              return (
                <Fragment key={k}>
                  <tr className="row-hover cursor-pointer" style={ROW_BORDER} onClick={() => setOpen(open === k ? null : k)}>
                    <td className={TD}>{day(o.paid_date || o.order_date)}</td>
                    <td className={`${TD} whitespace-nowrap`}>{storeLabel(o.store)}</td>
                    <td className={TD}>{o.order_name}</td>
                    <td className={TD} style={{ color: "var(--text-muted)" }}>{o.lines.length ? ((n) => `${n} ${n === 1 ? "item" : "items"}`)(o.lines.reduce((s, l) => s + l.qty, 0)) : "—"}</td>
                    <td className={`${TD} text-right tabular-nums`}>{usd(o.billed_usd)}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{usd(o.quoted_usd)}</td>
                    <td className={TD}><Badge tone={st.tone} title={st.why}>{st.label}</Badge></td>
                  </tr>
                  {open === k && (
                    <tr style={ROW_BORDER}>
                      <td colSpan={7} className="px-4 py-2" style={{ background: "rgba(255,255,255,0.02)" }}>
                        {o.lines.length === 0 ? (
                          <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>{st.why}</div>
                        ) : (
                          o.lines.map((l, i) => (
                            <div key={i} className="flex items-center justify-between gap-3 text-[12px] py-0.5">
                              <span className="truncate" title={l.title}>{l.qty}× {l.title}</span>
                              <span className="tabular-nums whitespace-nowrap">
                                billed {usd(l.unit_usd)} · quote{" "}
                                <span style={{ color: l.status === "over" ? "var(--red)" : l.status === "under" ? "var(--orange)" : l.status === "ok" ? "var(--green)" : "var(--text-dim)" }}>
                                  {l.status === "no_product" ? "product not found in the store" : l.quote_usd == null ? "none yet" : usd(l.quote_usd)}
                                </span>
                              </span>
                            </div>
                          ))
                        )}
                        <div className="text-[11px] mt-1" style={{ color: "var(--text-dim)" }}>From {o.file}</div>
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
