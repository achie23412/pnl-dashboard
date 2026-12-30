"use client"
// COGS Invoices → "ShipGoods check" (owner, 30 Dec 2026: "this should be added to the dashboard cogs", "so its standard and shown
// automatic, should link to dashboard so synced fully"). The sheet of 29 Dec, kept up to date by the hourly check
// (lib/shipgoods-check.ts). Every number opens the rows it is made of, and those rows add up to it.
import { Fragment, useCallback, useEffect, useState } from "react"
import { Panel, Badge, Notice, TH, TD, ROW_BORDER } from "@/components/ui"
import { Chevron } from "@/components/motion"
import { More } from "@/components/Section"
import { storeLabel } from "@/lib/constants"
import { useLiveReload } from "@/lib/live"
import { tidyDay } from "@/lib/tidy-number"
import type { Group, Line, Payment, PlRow, View } from "@/lib/shipgoods-check-rules"

const usd = (n: number) => `${n < -0.004 ? "\u2212" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const num = (n: number) => n.toLocaleString("en-US")
const many = (n: number, one: string) => `${num(n)} ${one}${n === 1 ? "" : "s"}`
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" })
const dim = { color: "var(--text-dim)" }, muted = { color: "var(--text-muted)" }
const time = (at: string) => new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })

export function ShipgoodsCheck({ fresh = 0 }: { fresh?: number }) {
  const [v, setV] = useState<View | null | undefined>(undefined)
  const [error, setError] = useState("")
  const [open, setOpen] = useState<Record<string, boolean>>({ claim: true })
  const load = useCallback(async (again = false) => {
    try {
      const get = (u: string) => fetch(u).then(async (r) => ({ ok: r.ok, j: await r.json() }))
      let r = await get(`/api/shipgoods-check${again ? "?refresh=1" : ""}`)
      if (!r.ok && again) r = await get("/api/shipgoods-check")
      if (!r.ok) throw new Error(r.j.error || "Failed")
      setV(r.j.check); setError("")
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => { if (fresh) load(true) }, [fresh, load])
  useLiveReload(() => load())
  const flip = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }))

  // One line that opens what is under it
  const row = (key: string, label: string, count: string, amount: string, o: { level?: 0 | 1; hint?: string; color?: string; body?: React.ReactNode; strong?: boolean } = {}) => (
    <Fragment key={key}>
      <tr className={o.body ? "row-hover cursor-pointer" : ""} style={ROW_BORDER} onClick={o.body ? () => flip(key) : undefined}>
        <td className={TD} style={{ paddingLeft: o.level ? 38 : undefined, color: o.level ? "var(--text-muted)" : "var(--text)" }} title={o.hint || undefined}>
          <span className="inline-flex items-center gap-1.5">
            {o.body ? <button type="button" aria-expanded={!!open[key]} aria-label={`${open[key] ? "Hide" : "Show"} ${label}`} onClick={(e) => { e.stopPropagation(); flip(key) }}><Chevron open={!!open[key]} size={o.level ? 11 : 13} /></button> : <span className="invisible"><Chevron open={false} size={o.level ? 11 : 13} /></span>}
            <span className={o.strong ? "font-medium" : ""}>{label}</span>
          </span>
        </td>
        <td className={`${TD} text-right`} style={{ ...dim, whiteSpace: "normal" }}>{count}</td>
        <td className={`${TD} text-right whitespace-nowrap`} style={{ color: o.color || (o.level ? "var(--text-muted)" : "var(--text)") }}>{amount}</td>
      </tr>
      {o.body && open[key] && (o.level ? <tr><td colSpan={3} className="px-2.5 md:px-4 pb-3"><div className="overflow-x-auto rounded-lg" style={{ background: "rgba(255,255,255,0.02)" }}>{o.body}</div></td></tr> : o.body)}
    </Fragment>
  )
  const groups = (list: Group[], unit = "order") => list.map((g) => row(g.key, g.label, many(g.n, unit), usd(g.usd), { level: 1, hint: g.hint, body: <Lines g={g} /> }))
  const plOff = v ? v.pl.filter((p) => p.tone === "amber") : [], plQuote = v ? v.pl.filter((p) => p.tone === "grey") : []

  return (
    <Panel title="ShipGoods check" pad={false}
      sub={v ? `Every bill against the parcel, the price and Profit & Loss · checked ${time(v.at)}` : "Every bill against the parcel, the price and Profit & Loss"}
      right={v?.complete ? <Badge tone={v.claimUsd > 0.01 ? "red" : "green"}>{v.claimUsd > 0.01 ? `${usd(v.claimUsd)} to claim back` : "Nothing to claim back"}</Badge> : undefined}>
      {error && <div className="p-3"><Notice tone="error">Couldn&apos;t load the ShipGoods check: {error}</Notice></div>}
      {v === undefined && !error && <div className="p-4 text-[12.5px] loading-pulse" style={dim}>Loading the ShipGoods check…</div>}
      {v === null && <div className="p-4 text-[12.5px]" style={dim}>The first check runs within the hour, at :50.</div>}
      {v && v.warnings.length > 0 && <div className="px-3 pt-1 pb-3 space-y-1.5">{v.warnings.map((w) => <Notice key={w} tone="warning">{w}</Notice>)}</div>}
      {v && (
        <div>{/* own box: the phone rule for wide tables (globals.css) also sees the tables inside the rows */}
        <table className="w-full table-fixed text-[12.5px]">
          <thead><tr style={dim}><th className={`${TH} text-left`}>What</th><th className={`${TH} text-right w-[27%] md:w-[24%]`}>How many</th><th className={`${TH} text-right w-[28%] md:w-[16%]`}>Amount<span className="hidden md:inline"> (USD)</span></th></tr></thead>
          <tbody>
            {row("paid", "What ShipGoods cost in total", many(v.paid.orders.n, "order"), usd(v.paid.total), { strong: true, body: <>
              {row("orders", "Orders billed", many(v.paid.orders.n, "order"), usd(v.paid.orders.usd), { level: 1, body: <Months months={v.paid.months} /> })}
              {v.paid.extras.n > 0 && row("extras", "Extra charges for resends", many(v.paid.extras.n, "charge"), usd(v.paid.extras.usd), { level: 1, body: <Lines g={v.paid.extras} /> })}
              {row("back", "Paid back on orders", many(v.paid.back.n, "time"), usd(-v.paid.back.usd), { level: 1, body: <Lines g={v.paid.back} /> })}
              {row("in", "You paid in", many(v.paid.paidN, "payment"), usd(v.paid.paidIn), { level: 1, body: <Payments list={v.paid.payments.filter((p) => p.kind === "paid")} /> })}
              {v.paid.creditN > 0 && row("credit", "Credit they gave", many(v.paid.creditN, "time"), usd(v.paid.credit), { level: 1, body: <Payments list={v.paid.payments.filter((p) => p.kind === "credit")} credit /> })}
              {row("owed", v.paid.owed >= 0 ? "You still owe them" : "They still owe you", "", usd(Math.abs(v.paid.owed)), { level: 1, hint: v.paid.balance != null ? `ShipGoods' own balance: ${usd(v.paid.balance)}` : undefined })}
            </> })}
            {row("claim", "Paid too much: clear mistakes", many(v.claimN, "order"), usd(v.claimUsd), { strong: true, color: v.claimUsd > 0.01 ? "var(--red)" : "var(--green)", body: v.claim.length ? <>{groups(v.claim)}</> : undefined })}
            {row("ask", "Ask first, not proven", many(v.askN, "line"), usd(v.askUsd), { strong: true, color: v.askUsd > 0.01 ? "var(--orange)" : undefined, body: v.ask.length ? <>{groups(v.ask, "line")}</> : undefined })}
            {row("slack", "Already asked back in Slack", many(v.slack.reduce((t, g) => t + g.n, 0), "order"), usd(v.slackUsd), { strong: true, hint: "Refunded customers: the product cost was asked back. Not in the two lines above.", body: v.slack.length ? <>{groups(v.slack)}</> : undefined })}
            {row("euro", "Lost on the euro rate", many(v.euro.n, "payment"), usd(v.euro.lost), { strong: true, hint: `They ask for euros and count fewer dollars than the official rate (ECB). ${many(v.euro.unknown, "payment")} without a known euro amount.`, body: <tr><td colSpan={3} className="px-2.5 md:px-4 pb-3"><div className="overflow-x-auto rounded-lg" style={{ background: "rgba(255,255,255,0.02)" }}><Payments list={v.paid.payments.filter((p) => p.lost != null)} /></div>{v.euro.unknown > 0 && <div className="pt-2 text-[12px]" style={dim}>{many(v.euro.unknown, "payment")} not counted: their euro amount isn&apos;t known. Your bank statement has it.</div>}</td></tr> })}
            {v.wait.n > 0 && row("wait", "Not sent or not checked yet", many(v.wait.n, "order"), usd(v.wait.usd), { strong: true, hint: v.wait.hint, body: <tr><td colSpan={3} className="px-2.5 md:px-4 pb-3"><div className="overflow-x-auto rounded-lg" style={{ background: "rgba(255,255,255,0.02)" }}><Lines g={v.wait} /></div></td></tr> })}
            {row("pl", "Same in Profit & Loss?", plOff.length ? many(plOff.length, "store") + " not the same yet" : plQuote.length ? `Yes, ${many(plQuote.length, "store")} at your quote price` : "Yes", "", { strong: true, body: <tr><td colSpan={3} className="px-2.5 md:px-4 pb-3"><div className="overflow-x-auto rounded-lg" style={{ background: "rgba(255,255,255,0.02)" }}><PlTable rows={v.pl} /></div></td></tr> })}
          </tbody>
        </table>
        </div>
      )}
      {v && (
        <div className="p-3 md:px-4">
          <More>
            <div>Runs every hour. A number opens the orders behind it. All amounts are in dollars, as ShipGoods bills them.</div>
            <div>Clear mistake = proven twice: the parcel holds fewer items than the bill and ShipGoods&apos; own order got smaller, or there is no parcel 30 days after the bill, or the price is above their own price list of that day, or the $2 off per extra item is missing.</div>
            <div>{num(v.fine)} of {num(v.paid.orders.n)} orders have nothing wrong. What ShipGoods pays back comes off by itself; money they put on the balance for exactly your claim closes it.</div>
            <div>Checked by hand on 29 December, because Shopify only gives 60 days of orders: what the old supplier sent, order #500003 and the prices up to that day.</div>
            {v.noItems.n > 0 && <div>Not checkable: {v.noItems.n} bills without item lines (#{v.noItems.orders.join(", #")}, {usd(v.noItems.usd)}).</div>}
            <div>Profit &amp; Loss counts the same bills. For the Google stores it uses your quote price where there is one, until USAdrop took over. A credit without an order on it (21 December, $12.71) is only on the balance.</div>
          </More>
        </div>
      )}
    </Panel>
  )
}

const H = ({ cols }: { cols: [string, boolean?][] }) => <thead><tr style={dim}>{cols.map(([c, right], i) => <th key={i} className={`${TH} ${right ? "text-right" : "text-left"}`}>{c}</th>)}</tr></thead>
const cell = `${TD} whitespace-nowrap`

function Lines({ g }: { g: Group }) {
  const [all, setAll] = useState(false)
  const list = all ? g.lines : g.lines.slice(0, 25), claim = g.lines.some((l) => l.should != null), note = g.lines.some((l) => l.note)
  const link = (l: Line) => l.order ? (l.shopify ? <a href={l.shopify} target="_blank" rel="noopener noreferrer" style={{ color: "#64b5ff" }}>#{l.order}</a> : `#${l.order}`) : "\u2014"
  return (
    <>
      <table className="w-full text-[12px]">
        <H cols={[["Order"], ["Store"], ["Billed on"], ...(claim ? [["Billed", true], ["Should be", true]] as [string, boolean][] : []), ["Amount", true], ...(note ? [["In Slack"]] as [string][] : []), ["Why"]]} />
        <tbody>
          {list.map((l) => (
            <tr key={l.id} style={ROW_BORDER}>
              <td className={cell}>{link(l)}</td>
              <td className={cell} style={muted}>{storeLabel(l.store)}</td>
              <td className={cell} style={muted}>{tidyDay(l.day)}</td>
              {claim && <><td className={`${cell} text-right`} style={muted} title={l.back ? `${usd(l.back)} already paid back` : undefined}>{l.billed == null ? "\u2014" : usd(l.billed - l.back)}</td><td className={`${cell} text-right`} style={muted}>{l.should == null ? "\u2014" : usd(l.should)}</td></>}
              <td className={`${cell} text-right`}>{usd(l.usd)}</td>
              {note && <td className={cell}>{l.note ? (l.note.url ? <a href={l.note.url} target="_blank" rel="noopener noreferrer"><Badge tone={l.note.tone} title={l.note.said}>{l.note.label}</Badge></a> : <Badge tone={l.note.tone} title={l.note.said}>{l.note.label}</Badge>) : <span style={dim}>Not asked yet</span>}</td>}
              <td className={TD} style={muted}><div className="truncate" style={{ maxWidth: 380 }} title={l.text}>{l.text}</div></td>
            </tr>
          ))}
        </tbody>
      </table>
      {g.lines.length > 25 && <button type="button" className="px-4 py-2 text-[12px] hover:underline" style={{ color: "#64b5ff" }} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${g.lines.length}`}</button>}
    </>
  )
}

function Payments({ list, credit }: { list: Payment[]; credit?: boolean }) {
  return (
    <table className="w-full text-[12px]">
      <H cols={credit ? [["Counted on"], ["Dollars", true], ["For"]] : [["Counted on"], ["Dollars counted", true], ["Euros paid", true], ["Their rate", true], ["Official rate", true], ["Lost", true]]} />
      <tbody>
        {list.map((p) => (
          <tr key={p.counted} style={ROW_BORDER}>
            <td className={cell} title={p.text || undefined}>{tidyDay(p.counted)}</td>
            <td className={`${cell} text-right`}>{usd(p.usd)}</td>
            {credit ? <td className={cell} style={muted}>{p.text}</td> : <>
              <td className={`${cell} text-right`} style={muted}>{p.eur == null ? "Not known" : `€${p.eur.toLocaleString("en-US", { minimumFractionDigits: 2 })}`}</td>
              <td className={`${cell} text-right`} style={muted}>{p.rate == null ? "\u2014" : p.rate.toFixed(4)}</td>
              <td className={`${cell} text-right`} style={muted}>{p.ecb == null ? "\u2014" : p.ecb.toFixed(4)}</td>
              <td className={`${cell} text-right`}>{p.lost == null ? "\u2014" : usd(p.lost)}</td>
            </>}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// Month → day → order, so every order billed can be found
function Months({ months }: { months: View["paid"]["months"] }) {
  const [open, setOpen] = useState<string | null>(null), [day, setDay] = useState<string | null>(null)
  const [got, setGot] = useState<Record<string, { store: string; order: string; day: string; usd: number }[]>>({}), [error, setError] = useState("")
  const show = (m: string) => {
    setOpen(open === m ? null : m); setDay(null); setError("")
    if (!got[m]) fetch(`/api/shipgoods-check?month=${m}`).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error); setGot((g) => ({ ...g, [m]: j.orders })) }).catch((e) => setError(e instanceof Error ? e.message : String(e)))
  }
  const line = (key: string, name: string, n: string, amount: number, pad: number, on: boolean, click?: () => void) => (
    <tr key={key} style={ROW_BORDER} className={click ? "row-hover cursor-pointer" : ""} onClick={click}>
      <td className={cell} style={{ paddingLeft: pad }}><span className="inline-flex items-center gap-1.5">{click && <Chevron open={on} size={11} />}{name}</span></td>
      <td className={`${cell} text-right`} style={dim}>{n}</td><td className={`${cell} text-right`}>{usd(amount)}</td>
    </tr>
  )
  return (
    <table className="w-full text-[12px]"><tbody>
      {months.map((m) => {
        const orders = got[m.month], days = open === m.month && orders ? Array.from(new Set(orders.map((o) => o.day))) : []
        return (
          <Fragment key={m.month}>
            {line(m.month, monthName(m.month), many(m.n, "order"), m.usd, 14, open === m.month, () => show(m.month))}
            {open === m.month && !orders && <tr><td colSpan={3} className={TD} style={dim}>{error ? `Couldn't load: ${error}` : "Loading…"}</td></tr>}
            {days.map((d) => { const l = orders.filter((o) => o.day === d); return (
              <Fragment key={d}>
                {line(d, tidyDay(d), many(l.length, "order"), l.reduce((t, o) => t + o.usd, 0), 32, day === d, () => setDay(day === d ? null : d))}
                {day === d && l.map((o, i) => line(`${d}${i}`, `#${o.order}`, storeLabel(o.store), o.usd, 54, false))}
              </Fragment>
            ) })}
          </Fragment>
        )
      })}
    </tbody></table>
  )
}

function PlTable({ rows }: { rows: PlRow[] }) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <table className="w-full text-[12px]">
      <H cols={[["Store"], ["Until"], ["Profit & Loss", true], ["ShipGoods' bills", true], ["Difference", true], ["Why"]]} />
      <tbody>
        {rows.map((r) => (
          <Fragment key={r.store}>
            <tr style={ROW_BORDER} className={r.days.length ? "row-hover cursor-pointer" : ""} onClick={r.days.length ? () => setOpen(open === r.store ? null : r.store) : undefined}>
              <td className={cell}><span className="inline-flex items-center gap-1.5">{r.days.length ? <Chevron open={open === r.store} size={11} /> : <span className="invisible"><Chevron open={false} size={11} /></span>}{storeLabel(r.store)}</span></td>
              <td className={cell} style={muted}>{tidyDay(r.to)}</td>
              <td className={`${cell} text-right`}>{usd(r.pl)}</td><td className={`${cell} text-right`}>{usd(r.bills)}</td><td className={`${cell} text-right`}>{usd(r.diff)}</td>
              <td className={cell}><Badge tone={r.tone}>{r.why}</Badge></td>
            </tr>
            {open === r.store && r.days.map((d) => <tr key={d.day} style={ROW_BORDER}><td className={cell} style={{ ...muted, paddingLeft: 32 }}>{tidyDay(d.day)}</td><td /><td className={`${cell} text-right`} style={muted}>{usd(d.pl)}</td><td className={`${cell} text-right`} style={muted}>{usd(d.bills)}</td><td className={`${cell} text-right`} style={muted}>{usd(d.diff)}</td><td /></tr>)}
          </Fragment>
        ))}
      </tbody>
    </table>
  )
}
