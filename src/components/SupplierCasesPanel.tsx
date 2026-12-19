"use client"
// Supplier cases (slack-workflows.md): one case = one message in the supplier's Slack chat, edited in place. Customer
// service and Keano work here with buttons only (never a Slack format). Sections: what needs us, Overdue at supplier,
// waiting on the supplier, scorecard, holidays, announcements, the Slack pause switch.
import { useCallback, useEffect, useMemo, useState } from "react"
import { Button, Badge } from "@/components/ui"
import { SHOPIFY_STORES, STOPPED_STORES } from "@/lib/constants"

const STORES = Object.keys(SHOPIFY_STORES).filter((s) => !STOPPED_STORES[s])

type Field = { k: string; v: string }
type Case = {
  id: number; kind: string; key: string; supplier: "usadrop" | "shipgoods"; store: string | null; order_number: string | null; title: string
  fields: Field[]; status: string; channel: string | null; ts: string | null; opened_at: string; reminders: number; overdue: boolean; needs_look: boolean
  closed_at: string | null; data: Record<string, unknown> & { note?: string; email?: string; phone?: string; links?: Record<string, string>; offer?: { next?: string } }
  history: { at: string; by: string; text: string }[]
}
type Score = { supplier: string; kind: string; cases: number; answered: number; on_time: number; median_hours: number | null }
type Holiday = { supplier: string; from: string; to: string; note: string }
type Resp = { role?: string; paused: boolean; open: Case[]; closed: Case[]; scorecard: Score[]; holidays: Holiday[]; labels: Record<string, string>; error?: string }

const SUP: Record<string, string> = { usadrop: "USAdrop", shipgoods: "ShipGoods", all: "Both" }
const KIND: Record<string, string> = { not_shipped: "Not shipped", stuck: "Tracking / delivery", address: "Address", change: "Change / cancel", qc: "Quality check", bad_item: "Bad item", sizing: "Sizing", price: "Price", quote: "Quotes", credits: "Credits", cost: "Price list", question: "Question", announcement: "Announcement" }
const slackUrl = (c: Case) => (c.channel && c.ts ? `https://app.slack.com/client/T0CF6LFUYQH/${c.channel}/thread/${c.channel}-${c.ts}` : null)
const ago = (iso: string) => { const d = (Date.now() - Date.parse(iso)) / 86400000; return d < 1 ? `${Math.round(d * 24)} h` : `${Math.floor(d)} d` }
const US = new Set(["waiting_cs", "waiting_keano", "waiting_customer"])

export default function SupplierCasesPanel({ cs: csProp = false }: { cs?: boolean }) {
  const [r, setR] = useState<Resp | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [tab, setTab] = useState<"us" | "overdue" | "supplier" | "closed">("us")
  const [input, setInput] = useState<Record<string, string>>({})
  const load = useCallback(() => fetch("/api/cases", { cache: "no-store" }).then((x) => x.json()).then((j: Resp) => { if (j.error) throw new Error(j.error); setR(j); setErr(null) }).catch((e) => setErr(String(e instanceof Error ? e.message : e))), [])
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t) }, [load])

  const act = async (body: Record<string, unknown>, label: string) => {
    setBusy(label)
    try {
      const j = await fetch("/api/cases", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((x) => x.json())
      if (j.error) throw new Error(j.error)
      await load()
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)) } finally { setBusy(null) }
  }
  const val = (k: string) => input[k] || ""
  const setVal = (k: string, v: string) => setInput((p) => ({ ...p, [k]: v }))

  const lists = useMemo(() => {
    const open = r?.open || []
    return {
      us: open.filter((c) => US.has(c.status) || c.needs_look),
      overdue: open.filter((c) => c.overdue && !US.has(c.status)),
      supplier: open.filter((c) => !c.overdue && !US.has(c.status) && !c.needs_look),
      closed: r?.closed || [],
    }
  }, [r])
  const list = lists[tab]
  const cs = csProp || r?.role === "cs"

  const buttons = (c: Case) => {
    const b = (label: string, body: Record<string, unknown>, tone: "primary" | "secondary" = "secondary") => <Button key={label} size="sm" variant={tone} disabled={!!busy} onClick={() => act({ id: c.id, ...body }, `${c.id}${label}`)}>{busy === `${c.id}${label}` ? "…" : label}</Button>
    const out: React.ReactNode[] = []
    if (c.closed_at) return out
    if (c.kind === "address") {
      if ((c.fields.find((f) => f.k === "Customer contacted")?.v || "No") !== "Yes") out.push(b("Emailed the customer", { action: "emailed" }))
    }
    // New address: address problems, and parcels returned to sender (the supplier then answers with the resend cost)
    if (c.kind === "address" || (c.kind === "stuck" && /return/i.test(`${c.title} ${c.fields.find((f) => f.k === "Parcel status")?.v || ""}`)))
      out.push(<span key="addr" className="inline-flex items-end gap-1"><textarea rows={4} value={val(`a${c.id}`)} onChange={(e) => setVal(`a${c.id}`, e.target.value)} placeholder={"Full Name: …\nStreet: …\nApartment: …\nCity: …\nState: …\nZIP: …\nCountry: …\nPhone: …"} className="rounded-md px-2 py-1 text-[12px] w-64" style={{ border: "1px solid var(--border)", background: "transparent", color: "var(--text)" }} />{b("Send new address", { action: "correct_address", address: val(`a${c.id}`) }, "primary")}</span>)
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
      out.push(<span key="ctr" className="inline-flex gap-1"><input value={val(`p${c.id}`)} onChange={(e) => setVal(`p${c.id}`, e.target.value)} placeholder="Your price" className="rounded-md px-2 py-1 text-[12px] w-20" style={{ border: "1px solid var(--border)", background: "transparent", color: "var(--text)" }} />{b("Counter", { action: "counter_price", price: Number(val(`p${c.id}`).replace(",", ".")) })}</span>)
    }
    if (!cs && c.kind === "qc") { out.push(b("Scale", { action: "qc_decision", decision: "scale" }, "primary")); out.push(b("Hold", { action: "qc_decision", decision: "hold" })); out.push(b("Drop", { action: "qc_decision", decision: "drop" })) }
    if (!cs && c.kind === "credits") out.push(b("Credit received", { action: "credited" }, "primary"))
    if (!cs && c.kind === "cost") {
      if (c.data.offer?.next) out.push(b(`Accept $${c.data.offer.next}`, { action: "cost_decision", decision: "accept" }, "primary"))
      out.push(b("Drop product", { action: "cost_decision", decision: "drop" }))
      out.push(b("Raise our price", { action: "cost_decision", decision: "raise" }))
      out.push(b("Keep", { action: "cost_decision", decision: "keep" }))
    }
    out.push(<span key="msg" className="inline-flex gap-1"><input value={val(`m${c.id}`)} onChange={(e) => setVal(`m${c.id}`, e.target.value)} placeholder="Message to the supplier" className="rounded-md px-2 py-1 text-[12px] w-56" style={{ border: "1px solid var(--border)", background: "transparent", color: "var(--text)" }} />{b("Send", { action: "reply", text: val(`m${c.id}`) })}</span>)
    if (!cs) out.push(b("Close", { action: "resolve" }))
    return out
  }

  return (
    <div className="rounded-xl mb-4" style={{ border: "1px solid var(--border)", background: "var(--card, transparent)" }}>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 pb-2">
        <div className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>Supplier chats (Slack ⇄ dashboard)</div>
        <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }} title="Order problems are lines in one daily list per chat; product questions are one message each. Use the buttons here; the supplier answers in Slack with short words (shipped + tracking, will resend, lost, done).">One case per order or product question</div>
        {r && !cs && (
          <span className="ml-auto inline-flex items-center gap-2">
            <Badge tone={r.paused ? "amber" : "green"}>{r.paused ? "Slack posting paused" : "Slack posting on"}</Badge>
            <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => { if (r.paused && !confirm("Turn Slack posting on? Today's lists and waiting messages are posted.")) return; act({ action: "pause", on: !r.paused }, "pause") }}>{r.paused ? "Turn on" : "Pause"}</Button>
          </span>
        )}
      </div>
      {err && <div className="px-4 pb-2 text-[12px]" style={{ color: "#f2555a" }}>{err}</div>}
      {!r && !err && <div className="px-4 pb-3 text-[12px]" style={{ color: "var(--text-dim)" }}>Loading…</div>}
      {r && (
        <>
          {r.holidays.filter((h) => h.to >= new Date().toISOString().slice(0, 10)).map((h, i) => (
            <div key={i} className="mx-4 mb-2 rounded-md px-3 py-1.5 text-[12px]" style={{ background: "rgba(224,185,74,0.1)", color: "var(--text)" }}>{SUP[h.supplier] || h.supplier} holiday {h.from} – {h.to}{h.note ? `: ${h.note}` : ""}. Deadlines are paused these days.</div>
          ))}
          <div className="flex gap-1 px-4 pb-2 text-[11.5px]">
            {([["us", `Needs us (${lists.us.length})`], ["overdue", `Overdue at supplier (${lists.overdue.length})`], ["supplier", `Waiting on supplier (${lists.supplier.length})`], ["closed", `Closed, 7 days (${lists.closed.length})`]] as const).map(([k, label]) => (
              <button key={k} onClick={() => setTab(k)} className="rounded-md px-2 py-1" style={{ border: "1px solid var(--border)", color: tab === k ? "var(--text)" : "var(--text-dim)", fontWeight: tab === k ? 600 : 400 }}>{label}</button>
            ))}
          </div>
          {!list.length && <div className="px-4 pb-3 text-[12px]" style={{ color: "var(--text-dim)" }}>Nothing here.</div>}
          <div className="divide-y" style={{ borderColor: "var(--border)" }}>
            {list.slice(0, 150).map((c) => (
              <div key={c.id} className="px-4 py-2.5 text-[12.5px]" style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="grey">{SUP[c.supplier]}</Badge>
                  <Badge tone="grey">{KIND[c.kind] || c.kind}</Badge>
                  <span className="font-semibold" style={{ color: "var(--text)" }}>{c.title}</span>
                  <span style={{ color: "var(--text-dim)" }}>{ago(c.opened_at)} open{c.reminders ? ` · ${c.reminders} reminder${c.reminders > 1 ? "s" : ""}` : ""}</span>
                  <Badge tone={c.overdue ? "red" : US.has(c.status) ? "amber" : c.closed_at ? "green" : "blue"}>{r.labels[c.status] || c.status}{c.data.note ? `: ${c.data.note}` : ""}</Badge>
                  {c.needs_look && <Badge tone="amber">reply to read</Badge>}
                  {!c.ts && !c.closed_at && <Badge tone="grey">not in Slack yet</Badge>}
                  <span className="ml-auto flex gap-2">
                    {slackUrl(c) && <a href={slackUrl(c)!} target="_blank" rel="noreferrer" className="hover:underline" style={{ color: "#85b3ee" }}>Slack</a>}
                    {c.data.links?.shopify && <a href={c.data.links.shopify} target="_blank" rel="noreferrer" className="hover:underline" style={{ color: "#85b3ee" }}>Shopify</a>}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5" style={{ color: "var(--text-muted)" }}>
                  {c.fields.filter((f) => f.k !== "Action required").map((f) => <span key={f.k}><span style={{ color: "var(--text-dim)" }}>{f.k}:</span> {f.v}</span>)}
                  {c.kind === "address" && c.data.email && <span><span style={{ color: "var(--text-dim)" }}>Email (dashboard only):</span> {String(c.data.email)}</span>}
                </div>
                {c.history.length > 1 && <div className="mt-1 text-[11.5px]" style={{ color: "var(--text-dim)" }}>Last: {c.history[c.history.length - 1].by}: {c.history[c.history.length - 1].text.slice(0, 200)}</div>}
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">{buttons(c)}</div>
              </div>
            ))}
          </div>
          {!cs && <Extras r={r} act={act} busy={busy} />}
        </>
      )}
    </div>
  )
}

function Extras({ r, act, busy }: { r: Resp; act: (b: Record<string, unknown>, l: string) => Promise<void>; busy: string | null }) {
  const [f, setF] = useState<Record<string, string>>({ supplier: "all" })
  const [ch, setCh] = useState<Record<string, string>>({ store: STORES[0] || "", request: "Cancel" })
  const inp = (k: string, ph: string, w = "w-40", src = f, set = setF) => <input value={src[k] || ""} onChange={(e) => set((p) => ({ ...p, [k]: e.target.value }))} placeholder={ph} className={`rounded-md px-2 py-1 text-[12px] ${w}`} style={{ border: "1px solid var(--border)", background: "transparent", color: "var(--text)" }} />
  const by: Record<string, Score[]> = {}
  for (const s of r.scorecard) (by[s.supplier] ||= []).push(s)
  return (
    <div className="grid md:grid-cols-3 gap-4 px-4 py-3" style={{ borderTop: "1px solid var(--border)" }}>
      <div>
        <div className="text-[12.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>Scorecard (30 days)</div>
        {!r.scorecard.length && <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>No cases yet.</div>}
        {Object.entries(by).map(([s, rows]) => {
          const t = rows.reduce((a, x) => ({ cases: a.cases + x.cases, answered: a.answered + x.answered, on_time: a.on_time + x.on_time }), { cases: 0, answered: 0, on_time: 0 })
          return (
            <div key={s} className="text-[12px] mb-1.5" style={{ color: "var(--text-muted)" }}>
              <b style={{ color: "var(--text)" }}>{SUP[s] || s}</b>: {t.cases} cases, {t.answered} answered, {t.cases ? Math.round((t.on_time / t.cases) * 100) : 0}% on time
              <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{rows.map((x) => `${KIND[x.kind] || x.kind} ${x.median_hours != null ? `${x.median_hours} h` : "-"}`).join(" · ")}</div>
            </div>
          )
        })}
      </div>
      <div>
        <div className="text-[12.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>Change or cancel an order</div>
        <div className="flex flex-wrap gap-1.5 items-center">
          <select value={ch.store} onChange={(e) => setCh((p) => ({ ...p, store: e.target.value }))} className="rounded-md px-2 py-1 text-[12px]" style={{ border: "1px solid var(--border)", background: "var(--bg, #111)", color: "var(--text)" }}>{STORES.map((s) => <option key={s} value={s}>{s === "LUMEGLASSES" ? "Lumé" : s}</option>)}</select>
          {inp("order_number", "Order #", "w-24", ch, setCh)}
          <select value={ch.request} onChange={(e) => setCh((p) => ({ ...p, request: e.target.value }))} className="rounded-md px-2 py-1 text-[12px]" style={{ border: "1px solid var(--border)", background: "var(--bg, #111)", color: "var(--text)" }}><option>Cancel</option><option>Change</option></select>
          {inp("details", ch.request === "Change" ? "What changes (size M instead of L)" : "Reason (optional)", "w-56", ch, setCh)}
          <Button size="sm" variant="primary" disabled={!!busy} onClick={() => act({ action: "change", ...ch }, "change")}>Send to supplier</Button>
        </div>
      </div>
      <div>
        <div className="text-[12.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>Announcement or holiday</div>
        <div className="flex flex-wrap gap-1.5 items-center">
          <select value={f.supplier} onChange={(e) => setF((p) => ({ ...p, supplier: e.target.value }))} className="rounded-md px-2 py-1 text-[12px]" style={{ border: "1px solid var(--border)", background: "var(--bg, #111)", color: "var(--text)" }}><option value="all">Both</option><option value="usadrop">USAdrop</option><option value="shipgoods">ShipGoods</option></select>
          {inp("what", "What changes", "w-56")}
          {inp("from", "From (2026-02-10)", "w-32")}{inp("to", "To", "w-28")}
          <label className="text-[12px] inline-flex items-center gap-1" style={{ color: "var(--text-muted)" }}><input type="checkbox" checked={f.holiday === "1"} onChange={(e) => setF((p) => ({ ...p, holiday: e.target.checked ? "1" : "" }))} />Holiday (pauses deadlines)</label>
          <Button size="sm" variant="primary" disabled={!!busy} onClick={() => act({ action: "announcement", ...f, holiday: f.holiday === "1" }, "announce")}>Post</Button>
        </div>
        {r.holidays.map((h, i) => (
          <div key={i} className="text-[11.5px] mt-1" style={{ color: "var(--text-dim)" }}>{SUP[h.supplier] || h.supplier}: {h.from} – {h.to} <button className="hover:underline" onClick={() => act({ action: "holiday_remove", supplier: h.supplier, from: h.from, to: h.to }, "hol")}>remove</button></div>
        ))}
      </div>
    </div>
  )
}
