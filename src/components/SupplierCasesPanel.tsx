"use client"
// Supplier cases (slack-workflows.md): one case = one message in the supplier's Slack chat, edited in place. Customer
// service and Keano work here with buttons only (never a Slack format). Sections: what needs us, Overdue at supplier,
// waiting on the supplier, scorecard, holidays, announcements, the Slack pause switch.
import { PillSelect } from "@/components/PillSelect"
import { useCallback, useEffect, useMemo, useState } from "react"
import { Button, Badge } from "@/components/ui"
import { SHOPIFY_STORES, STOPPED_STORES } from "@/lib/constants"
import { SlidingTabs, PickLine, UndoToast, type Toast } from "@/components/motion"
import { tidyDay } from "@/lib/tidy-number"
import { sentText, type SentAnswer } from "@/lib/supplier-sent"
import { FoldLine } from "@/components/Section"
import { isLowerPrice, overdueAtSupplier } from "@/lib/case-rules"

const STORES = Object.keys(SHOPIFY_STORES).filter((s) => !STOPPED_STORES[s])

type Field = { k: string; v: string }
type Case = {
  id: number; kind: string; key: string; supplier: "usadrop" | "shipgoods"; store: string | null; order_number: string | null; title: string
  fields: Field[]; status: string; channel: string | null; ts: string | null; opened_at: string; reminders: number; overdue: boolean; needs_look: boolean
  closed_at: string | null; data: Record<string, unknown> & { note?: string; email?: string; phone?: string; links?: Record<string, string>; offer?: { next?: string }; ai?: { meaning: string; preview: string | null; msg: string; decided?: string } }
  history: { at: string; by: string; text: string }[]
}
type Score = { supplier: string; kind: string; cases: number; answered: number; on_time: number; median_hours: number | null }
type Holiday = { supplier: string; from: string; to: string; note: string }
type Resp = { role?: string; paused: boolean; buttons?: { on: boolean; clicks: { at: string; side: string; action: string }[] } | null; open: Case[]; closed: Case[]; scorecard: Score[]; holidays: Holiday[]; labels: Record<string, string>; error?: string }

const SUP: Record<string, string> = { usadrop: "USAdrop", shipgoods: "ShipGoods", all: "Both" }
const KIND: Record<string, string> = { not_shipped: "Not shipped", stuck: "Tracking / delivery", address: "Address", change: "Change / cancel", qc: "Quality check", bad_item: "Bad item", sizing: "Sizing", price: "Price", quote: "Quotes", credits: "Credits", cost: "Price list", question: "Question", announcement: "Announcement", stock: "Out of stock" }
const slackUrl = (c: Case) => (c.channel && c.ts ? `https://app.slack.com/client/T0CF6LFUYQH/${c.channel}/thread/${c.channel}-${c.ts}` : null)
const ago = (iso: string) => { const d = (Date.now() - Date.parse(iso)) / 86400000; return d < 1 ? `${Math.round(d * 24)} h` : `${Math.floor(d)} d` }
const FIELD = { border: "1px solid rgba(255,255,255,0.1)", background: "rgba(255,255,255,0.04)", color: "var(--text)" }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const US = new Set(["waiting_cs", "waiting_keano", "waiting_customer"])
const ref = (c: Case) => (c.order_number ? `order #${c.order_number.replace(/\D/g, "")}` : c.title.slice(0, 40))
type Answer = SentAnswer & { error?: string; case?: Case }
type Act = (body: Record<string, unknown>, label: string, said?: (a: Answer) => string) => Promise<boolean>

export default function SupplierCasesPanel({ cs: csProp = false }: { cs?: boolean }) {
  const [r, setR] = useState<Resp | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [actErr, setActErr] = useState<string | null>(null) // a click that failed: stays until the next click, the 30-second reload doesn't wipe it
  const [toast, setToast] = useState<Toast | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [tab, setTab] = useState<"us" | "overdue" | "supplier" | "closed">("us")
  const [input, setInput] = useState<Record<string, string>>({})
  const load = useCallback(() => fetch("/api/cases", { cache: "no-store" }).then((x) => x.json()).then((j: Resp) => { if (j.error) throw new Error(j.error); setR(j); setErr(null) }).catch((e) => setErr(String(e instanceof Error ? e.message : e))), [])
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t) }, [load])

  // true = saved: the caller then empties its field, so a second click never sends the same again (31 Dec 2026)
  const act: Act = async (body, label, said) => {
    setBusy(label); setActErr(null)
    try {
      const j: Answer = await fetch("/api/cases", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json())
      if (j.error) throw new Error(j.error)
      if (said) setToast({ id: Date.now(), text: said(j) })
      await load()
      return true
    } catch (e) {
      const text = String(e instanceof Error ? e.message : e)
      setActErr(text)
      if (said) setToast({ id: Date.now(), text, bad: true })
      return false
    } finally { setBusy(null) }
  }
  const val = (k: string) => input[k] || ""
  const setVal = (k: string, v: string) => setInput((p) => ({ ...p, [k]: v }))

  const lists = useMemo(() => {
    const open = r?.open || []
    return {
      us: open.filter((c) => US.has(c.status) || c.needs_look),
      overdue: open.filter(overdueAtSupplier),
      supplier: open.filter((c) => !overdueAtSupplier(c) && !isLowerPrice(c) && !US.has(c.status) && !c.needs_look),
      closed: r?.closed || [],
    }
  }, [r])
  const list = lists[tab]
  // Lower prices that are with the supplier: one line under the orders of their tab, not in its number (case-rules.ts)
  const lower = (r?.open || []).filter((c) => isLowerPrice(c) && !US.has(c.status) && (tab === "overdue" ? c.overdue : tab === "supplier" && !c.overdue && !c.needs_look))
  const cs = csProp || r?.role === "cs"

  const buttons = (c: Case) => {
    // field + what: a message typed here. Sent = its box is emptied and the page says so
    const b = (label: string, body: Record<string, unknown>, tone: "primary" | "secondary" = "secondary", field?: string, what?: string) => <Button key={label} size="sm" variant={tone} disabled={!!busy} onClick={async () => { if (await act({ id: c.id, ...body }, `${c.id}${label}`, what ? (a) => sentText(`${what}, ${ref(c)}`, SUP[c.supplier], a) : undefined) && field) setInput((p) => (p[field] === input[field] ? { ...p, [field]: "" } : p)) }}>{busy === `${c.id}${label}` ? "…" : label}</Button>
    const out: React.ReactNode[] = []
    if (c.closed_at) return out
    if (c.kind === "address") {
      if ((c.fields.find((f) => f.k === "Customer contacted")?.v || "No") !== "Yes") out.push(b("Emailed the customer", { action: "emailed" }))
      if (!c.data.released_at && (c.fields.find((f) => f.k === "Correct address")?.v || "-") === "-") out.push(b("Address is right", { action: "address_ok" }))
    }
    // New address: address problems, and parcels returned to sender (the supplier then answers with the resend cost)
    if (c.kind === "address" || (c.kind === "stuck" && /return/i.test(`${c.title} ${c.fields.find((f) => f.k === "Parcel status")?.v || ""}`)))
      out.push(<span key="addr" className="inline-flex flex-wrap items-end gap-1"><textarea rows={4} value={val(`a${c.id}`)} onChange={(e) => setVal(`a${c.id}`, e.target.value)} placeholder={"Full Name: …\nStreet: …\nApartment: …\nCity: …\nState: …\nZIP: …\nCountry: …\nPhone: …"} className="rounded-xl px-3 py-1.5 text-[12px] w-64" style={FIELD} />{b("Send new address", { action: "correct_address", address: val(`a${c.id}`) }, "primary", `a${c.id}`, "new address")}</span>)
    if (["not_shipped", "stuck", "bad_item", "address", "change"].includes(c.kind)) {
      // Who pays (slack-templates.md): supplier mistake / lost = free resend; wrong address from the customer = the
      // customer pays the cost the supplier named, then "paid, please resend" (or Keano waives it)
      if (c.data.fee) {
        out.push(b(`Customer paid ${c.data.fee}, resend`, { action: "resend", note: "paid" }, "primary"))
        if (!cs) out.push(b("Free resend (waive the fee)", { action: "resend", note: "free" }))
      } else if (c.kind !== "change" && c.kind !== "address") out.push(b("Resend", { action: "resend" }))
      out.push(b("Refunded", { action: "refund" }))
    }
    if (!cs && c.kind === "price") {
      if (c.data.offer?.next) out.push(b(`Accept $${c.data.offer.next}`, { action: "accept_price" }, "primary"))
      out.push(<span key="ctr" className="inline-flex gap-1"><input value={val(`p${c.id}`)} onChange={(e) => setVal(`p${c.id}`, e.target.value)} placeholder="Your price" className="rounded-full px-3 py-1 text-[12px] w-24" style={FIELD} />{b("Counter", { action: "counter_price", price: Number(val(`p${c.id}`).replace(",", ".")) }, "secondary", `p${c.id}`, "your price")}</span>)
    }
    if (!cs && c.kind === "qc") { out.push(b("Scale", { action: "qc_decision", decision: "scale" }, "primary")); out.push(b("Hold", { action: "qc_decision", decision: "hold" })); out.push(b("Drop", { action: "qc_decision", decision: "drop" })) }
    // Turned off by itself (stock-auto.ts): Keano can answer for the supplier; the next run does it in the store
    if (!cs && c.kind === "stock" && (!c.data.back_at || c.needs_look)) { out.push(b("Back in stock", { action: "stock_back" }, "primary")); if (c.status === "waiting_supplier" || c.needs_look) out.push(b("Still out", { action: "stock_out" })) }
    if (!cs && c.kind === "credits") out.push(b("Credit received", { action: "credited" }, "primary"))
    if (!cs && c.kind === "cost") {
      if (c.data.offer?.next) out.push(b(`Accept $${c.data.offer.next}`, { action: "cost_decision", decision: "accept" }, "primary"))
      out.push(b("Drop product", { action: "cost_decision", decision: "drop" }))
      out.push(b("Raise our price", { action: "cost_decision", decision: "raise" }))
      out.push(b("Keep", { action: "cost_decision", decision: "keep" }))
    }
    out.push(<span key="msg" className="inline-flex gap-1"><input value={val(`m${c.id}`)} onChange={(e) => setVal(`m${c.id}`, e.target.value)} placeholder="Message to the supplier" className="rounded-full px-3 py-1 text-[12px] w-56" style={FIELD} />{b("Send", { action: "reply", text: val(`m${c.id}`) }, "secondary", `m${c.id}`, "message")}</span>)
    if (!cs) out.push(b("Close", { action: "resolve" }))
    return out
  }

  return (
    <div className="glass rounded-2xl mb-4">
      <div className="flex flex-wrap items-center gap-2 px-6 pt-5 pb-3">
        <div className="text-[15px] font-medium" style={{ color: "var(--text)" }}>Cases</div>
        <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }} title="Order problems are lines in one daily list per chat; product questions are one message each. Use the buttons here; the supplier answers in Slack with short words (shipped + tracking, will resend, lost, done).">One case per order or product question</div>
        {r && !cs && (
          <span className="ml-auto inline-flex items-center gap-2">
            {r.buttons && (
              <Button size="sm" variant="ghost" disabled={!!busy}
                title={`Buttons "Shipped", "Out of stock", "Need info" under new order messages in Slack. First turn on Interactivity in the Slack app (Request URL: ${typeof window !== "undefined" ? window.location.origin : ""}/api/slack/interact).${r.buttons.clicks.length ? ` Last clicks: ${r.buttons.clicks.map((k) => `${k.action.replace("case_", "")} by ${k.side}`).join(", ")}` : " No clicks yet."}`}
                onClick={() => { if (!r.buttons!.on && !confirm("Turn Slack buttons on? Only after Interactivity is on in the Slack app. New order messages get Shipped / Out of stock / Need info.")) return; act({ action: "buttons", on: !r.buttons!.on }, "buttons") }}>
                Slack buttons: {r.buttons.on ? "on" : "off"}
              </Button>
            )}
            <Badge tone={r.paused ? "amber" : "green"}>{r.paused ? "Slack posting paused" : "Slack posting on"}</Badge>
            <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => { if (r.paused && !confirm("Turn Slack posting on? Today's lists and waiting messages are posted.")) return; act({ action: "pause", on: !r.paused }, "pause") }}>{r.paused ? "Turn on" : "Pause"}</Button>
          </span>
        )}
      </div>
      {actErr && <div className="px-6 pb-2 text-[12px]" style={{ color: "var(--red)" }}>{actErr}</div>}
      {err && err !== actErr && <div className="px-6 pb-2 text-[12px]" style={{ color: "var(--red)" }}>{err}</div>}
      <UndoToast toast={toast} onEnd={() => setToast(null)} />
      {!r && !err && <div className="px-6 pb-5 text-[12px]" style={{ color: "var(--text-dim)" }}>Loading…</div>}
      {r && (
        <>
          {r.holidays.filter((h) => h.to >= new Date().toISOString().slice(0, 10)).map((h, i) => (
            <div key={i} className="mx-6 mb-3 callout text-[12.5px]"><span aria-hidden className="inline-block w-2 h-2 rounded-full mr-2" style={{ background: "var(--orange)" }} /><span style={{ color: "var(--text)" }}>{SUP[h.supplier] || h.supplier} holiday {tidyDay(h.from)} – {tidyDay(h.to)}</span>{h.note ? `: ${h.note.replace(/\.$/, "")}` : ""}. Deadlines are paused these days.</div>
          ))}
          <div className="px-6 pb-4"><SlidingTabs label="Supplier chats" value={tab} onChange={setTab} tabs={[{ value: "us", label: "Needs us", count: lists.us.length }, { value: "overdue", label: "Overdue at supplier", count: lists.overdue.length }, { value: "supplier", label: "Waiting on supplier", count: lists.supplier.length }, { value: "closed", label: "Closed, 7 days", count: lists.closed.length }]} /></div>
          {!list.length && !lower.length && <div className="px-6 pb-5 text-[12px]" style={{ color: "var(--text-dim)" }}>Nothing here.</div>}
          <div>
            {/* The orders first, the lower prices in one line under them; both lists draw a case the same way */}
            {((rows: (cases: Case[]) => React.ReactNode) => <>
              {rows(list)}
              {lower.length > 0 && (
                <FoldLine key={tab} className="[&>button]:px-6" title={<span title="One list per supplier goes out on Monday, with the products that sold most in the last 30 days. Nobody has to chase these one by one.">
                  {lower.length} lower price{lower.length === 1 ? "" : "s"} <span style={{ color: "var(--text-dim)" }}>· {r.paused ? "the weekly list waits until Slack posting is on" : "the best sellers go on Monday's list"}</span>
                </span>}>{rows(lower)}</FoldLine>
              )}
            </>)((cases) => cases.slice(0, 150).map((c) => (
              <div key={c.id} className="px-6 py-3.5 text-[12.5px]" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13.5px] font-medium" style={{ color: "var(--text)" }}>{c.title}</span>
                  <Badge tone={c.overdue ? "red" : US.has(c.status) ? "amber" : c.closed_at ? "green" : "blue"}>{cap(r.labels[c.status] || c.status)}</Badge>
                  {c.needs_look && !(c.data.customer_late && !c.data.replied_at && (!c.data.ai || c.data.ai.decided)) && <Badge tone="blue">Reply to read</Badge>}
                  {!c.ts && !c.closed_at && <Badge tone="grey">Not in Slack yet</Badge>}
                  <span className="ml-auto flex gap-2">
                    {slackUrl(c) && <a href={slackUrl(c)!} target="_blank" rel="noreferrer" className="hover:underline" style={{ color: "#64b5ff" }}>Slack</a>}
                    {c.data.links?.shopify && <a href={c.data.links.shopify} target="_blank" rel="noreferrer" className="hover:underline" style={{ color: "#64b5ff" }}>Shopify</a>}
                  </span>
                </div>
                <div className="mt-0.5 text-[12px] [overflow-wrap:anywhere]" style={{ color: "var(--text-dim)" }}>{SUP[c.supplier]} · {KIND[c.kind] || c.kind} · {ago(c.opened_at)} open{c.reminders ? ` · ${c.reminders} reminder${c.reminders > 1 ? "s" : ""}` : ""}{c.data.note ? ` · ${c.data.note}` : ""}</div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 min-w-0 [overflow-wrap:anywhere]" style={{ color: "var(--text-muted)" }}>
                  {c.fields.filter((f) => f.k !== "Action required").map((f) => <span key={f.k}><span style={{ color: "var(--text-dim)" }}>{f.k}:</span> {f.v}</span>)}
                  {c.kind === "address" && c.data.email && <span><span style={{ color: "var(--text-dim)" }}>Email (dashboard only):</span> {String(c.data.email)}</span>}
                </div>
                {c.history.length > 1 && <div className="mt-1 text-[11.5px] [overflow-wrap:anywhere]" style={{ color: "var(--text-dim)" }}>Last: {c.history[c.history.length - 1].by}: {c.history[c.history.length - 1].text.slice(0, 200)}</div>}
                {c.data.ai && !c.data.ai.decided && !c.closed_at && (
                  // An answer that isn't clear enough to apply by itself (ai-read.ts): nothing changes before Right / Wrong
                  <div className="mt-2 callout text-[12px] flex flex-wrap items-center gap-x-3 gap-y-1.5 [overflow-wrap:anywhere]" title={`The supplier wrote: ${c.data.ai.msg}`}>
                    <span className="min-w-0 flex-1" style={{ color: "var(--text-muted)" }}>
                      <span style={{ color: "var(--text-dim)" }}>Claude reads:</span> <span style={{ color: "var(--text)" }}>{c.data.ai.meaning}</span>
                      {c.data.ai.preview && <> <span style={{ color: "var(--text-dim)" }}>· Right sets</span> {c.data.ai.preview}</>}
                    </span>
                    <span className="flex gap-1.5 shrink-0">
                      <Button size="sm" variant="primary" disabled={!!busy} onClick={() => act({ action: "ai_right", id: c.id }, `ai${c.id}`)}>Right</Button>
                      <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => act({ action: "ai_wrong", id: c.id }, `ai${c.id}`)}>Wrong</Button>
                    </span>
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-end gap-1.5">{buttons(c)}</div>
              </div>
            )))}
          </div>
          {!cs && <Extras r={r} act={act} busy={busy} />}
        </>
      )}
    </div>
  )
}

function Extras({ r, act, busy }: { r: Resp; act: Act; busy: string | null }) {
  const [f, setF] = useState<Record<string, string>>({ supplier: "all" })
  const [ch, setCh] = useState<Record<string, string>>({ store: STORES[0] || "", request: "Cancel" })
  const inp = (k: string, ph: string, w = "w-40", src = f, set = setF) => <input value={src[k] || ""} onChange={(e) => set((p) => ({ ...p, [k]: e.target.value }))} placeholder={ph} className={`rounded-full px-3 py-1 text-[12px] ${w}`} style={FIELD} />
  const sendChange = async () => {
    const what = `${ch.request === "Change" ? "change" : "cancel"} #${(ch.order_number || "").replace(/\D/g, "")}`
    if (await act({ action: "change", ...ch }, "change", (a) => sentText(what, SUP[a.case?.supplier || ""] || "the supplier", a))) setCh((p) => (p === ch ? { store: p.store, request: p.request } : p)) // typed on meanwhile = that stays
  }
  const post = async () => {
    const who = f.supplier === "all" ? "both suppliers" : SUP[f.supplier]
    if (await act({ action: "announcement", ...f, holiday: f.holiday === "1" }, "announce", (a) => sentText("announcement", who, a))) setF((p) => (p === f ? { supplier: p.supplier } : p))
  }
  const by: Record<string, Score[]> = {}
  for (const s of r.scorecard) (by[s.supplier] ||= []).push(s)
  return (
    <div className="grid md:grid-cols-3 gap-6 px-6 py-5" style={{ borderTop: "1px solid var(--border)" }}>
      <div>
        <div className="text-[13.5px] font-medium mb-2" style={{ color: "var(--text)" }}>Scorecard (30 days)</div>
        {!r.scorecard.length && <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>No cases yet.</div>}
        {Object.entries(by).map(([s, rows]) => {
          const t = rows.reduce((a, x) => ({ cases: a.cases + x.cases, answered: a.answered + x.answered, on_time: a.on_time + x.on_time }), { cases: 0, answered: 0, on_time: 0 })
          return (
            <div key={s} className="text-[12px] mb-1.5" style={{ color: "var(--text-muted)" }}>
              <span style={{ color: "var(--text)" }}>{SUP[s] || s}</span>: {t.cases} cases, {t.answered} answered, {t.cases ? Math.round((t.on_time / t.cases) * 100) : 0}% on time
              <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{rows.map((x) => `${KIND[x.kind] || x.kind} ${x.median_hours != null ? `${x.median_hours} h` : "-"}`).join(" · ")}</div>
            </div>
          )
        })}
      </div>
      <div>
        <div className="text-[13.5px] font-medium mb-2" style={{ color: "var(--text)" }}>Change or cancel an order</div>
        <div className="flex flex-wrap gap-1.5 items-center">
          <PillSelect value={ch.store} onChange={(v) => setCh((p) => ({ ...p, store: v }))} options={STORES.map((s) => ({ value: s, label: s === "LUMEGLASSES" ? "Lumé" : s }))} />
          {inp("order_number", "Order #", "w-24", ch, setCh)}
          <PillSelect value={ch.request} onChange={(v) => setCh((p) => ({ ...p, request: v }))} options={[{ value: "Cancel", label: "Cancel" }, { value: "Change", label: "Change" }]} />
          {inp("details", ch.request === "Change" ? "What changes (size M instead of L)" : "Reason (optional)", "w-56", ch, setCh)}
          <Button size="sm" variant="primary" disabled={!!busy} onClick={sendChange}>Send to supplier</Button>
        </div>
      </div>
      <div>
        <div className="text-[13.5px] font-medium mb-2" style={{ color: "var(--text)" }}>Announcement or holiday</div>
        <div className="flex flex-wrap gap-1.5 items-center">
          <PillSelect value={f.supplier} onChange={(v) => setF((p) => ({ ...p, supplier: v }))} options={[{ value: "all", label: "Both" }, { value: "usadrop", label: "USAdrop" }, { value: "shipgoods", label: "ShipGoods" }]} />
          {inp("what", "What changes", "w-56")}
          {inp("from", "From (2026-02-10)", "w-32")}{inp("to", "To", "w-28")}
          <PickLine className="text-[12px]" on={f.holiday === "1"} onChange={(v) => setF((p) => ({ ...p, holiday: v ? "1" : "" }))}><span style={{ color: "var(--text-muted)" }}>Holiday (pauses deadlines)</span></PickLine>
          <Button size="sm" variant="primary" disabled={!!busy} onClick={post}>Post</Button>
        </div>
        {r.holidays.map((h, i) => (
          <div key={i} className="text-[11.5px] mt-1" style={{ color: "var(--text-dim)" }}>{SUP[h.supplier] || h.supplier}: {tidyDay(h.from)} – {tidyDay(h.to)} <button className="hover:underline" style={{ color: "#64b5ff" }} onClick={() => act({ action: "holiday_remove", supplier: h.supplier, from: h.from, to: h.to }, "hol")}>Remove</button></div>
        ))}
      </div>
    </div>
  )
}
