"use client"
// Quality Checks: quality refund rate per product (refund log ÷ units sold, last 90 days).
// Flag at 10%+ with 20+ units sold; CS follows up (test unit → supplier → resolved / drafted).
import { Fragment, useCallback, useEffect, useMemo, useState } from "react"
import { safeHref } from "@/lib/safe-href"
import { PageShell } from "@/components/PageShell"
import { useLiveReload } from "@/lib/live"
import { FixBanner } from "@/components/FixBanner"
import { FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { ProductLink } from "@/components/ProductLink"
import {
  complaintEvents, productKey, daysAgo, QUALITY_REASONS, QUALITY_RATE, QUALITY_MIN_UNITS, type ComplaintEvent,
} from "@/lib/product-complaints"
import type { ProductFlag } from "@/app/api/product-flags/route"
import { QC_SALES, QC_STATUSES, QC_REPLY_HOURS, QC_MIN_PHOTOS, QC_MAX_REMINDERS, qcMissing, slackThreadUrl, QC_CHANNEL_SHIPGOODS, type QcProduct, type QcData } from "@/lib/qc-constants"
import { STOPPED_STORES } from "@/lib/constants"

// Where a 5-sales quality check stands, from its row in cs_product_flags (kind "qc") and the Slack sync
type QcStage = "todo" | "waiting" | "late" | "replied" | "done" | "problem" | "drafted"
const STAGE_TABS: { value: "todo" | "slack" | "done" | "all"; label: string; stages: QcStage[] }[] = [
  { value: "todo", label: "Needs QC", stages: ["todo"] },
  { value: "slack", label: "In Slack", stages: ["waiting", "late", "replied", "problem"] },
  { value: "done", label: "Done", stages: ["done", "drafted"] },
  { value: "all", label: "All", stages: ["todo", "waiting", "late", "replied", "done", "problem", "drafted"] },
]
const hoursSince = (iso?: string | null) => (iso ? (Date.now() - Date.parse(iso)) / 3600000 : 0)
const ago = (iso?: string | null) => {
  const h = hoursSince(iso)
  return h < 1 ? "just now" : h < 48 ? `${Math.floor(h)}h ago` : `${Math.floor(h / 24)} days ago`
}
function qcStage(flag?: ProductFlag): { stage: QcStage; label: string; tone: "red" | "amber" | "blue" | "green" | "grey"; detail: string; link: string | null } {
  const d = (flag?.data || {}) as QcData
  const link = d.slack_ts ? slackThreadUrl(d.slack_channel || QC_CHANNEL_SHIPGOODS, d.slack_ts) : null
  const st = flag?.status || "open"
  if (st === "ok") return { stage: "done", label: "Done: OK", tone: "green", detail: `${d.done_by === "reply" ? `Full checklist received (${d.photos} photos, ${d.videos || 0} video)${d.last_reply ? `: "${d.last_reply.slice(0, 80)}"` : ""}` : d.done_by === "slack" ? "✅ in Slack" : "Marked here"} · ${flag!.updated_at.slice(0, 10)}`, link }
  if (st === "problem") return { stage: "problem", label: "Problem found", tone: "red", detail: "Fix with the supplier or draft the product", link }
  if (st === "drafted") return { stage: "drafted", label: "Drafted", tone: "grey", detail: flag!.updated_at.slice(0, 10), link }
  if (st === "requested") {
    const since = d.requested_at || flag!.updated_at
    const r = d.reminders || 0
    const reminderText = r ? ` Reminder ${r}/${QC_MAX_REMINDERS} sent ${ago(d.last_reminder_at)}${r >= QC_MAX_REMINDERS ? ": no more automatic reminders, chase the supplier yourself" : ""}.` : ""
    if ((d.replies || 0) > 0) {
      const p = d.photos || 0, v = d.videos || 0
      const missing = qcMissing(p, v, !!d.answered)
      return { stage: "replied", label: "Reply incomplete", tone: "blue", detail: `${p} photos · ${v} video${missing.length ? ` · still missing: ${missing.join(", ")}` : ""}.${reminderText} Or ✅ the post to accept it.`, link }
    }
    if (hoursSince(since) > QC_REPLY_HOURS) return { stage: "late", label: `No reply after ${QC_REPLY_HOURS}h`, tone: "red", detail: `Posted ${ago(since)}.${reminderText || " A reminder goes into the thread on the next run."}`, link }
    return { stage: "waiting", label: "In Slack: waiting", tone: "amber", detail: link ? `Posted ${ago(since)} · reply due within ${Math.max(1, Math.ceil(QC_REPLY_HOURS - hoursSince(since)))}h` : "Asked outside Slack", link }
  }
  return { stage: "todo", label: "Needs QC", tone: "red", detail: "Goes to the supplier's Slack automatically within 2 hours (08:30–20:30), or press Send", link: null }
}

type CatalogProduct = { product_name: string; store: string; units_sold: number; product_ids?: string[] }
type Level = "flag" | "watch" | "ok"
const STATUSES = [
  { value: "open", label: "To check", tone: "red" as const },
  { value: "test_unit", label: "Test unit ordered", tone: "amber" as const },
  { value: "supplier", label: "Supplier contacted", tone: "amber" as const },
  { value: "resolved", label: "Resolved", tone: "green" as const },
  { value: "drafted", label: "Drafted", tone: "grey" as const },
]
const statusMeta = (s: string) => STATUSES.find((x) => x.value === s) || STATUSES[0]

export default function QualityChecksPage() {
  const [catalog, setCatalog] = useState<CatalogProduct[] | null>(null)
  const [events, setEvents] = useState<ComplaintEvent[]>([])
  const [flags, setFlags] = useState<ProductFlag[]>([])
  const [error, setError] = useState<string | null>(null)
  const [fStore, setFStore] = useState<FilterValue>(EMPTY_FILTER)
  const [fLevel, setFLevel] = useState<FilterValue>({ mode: "include", values: ["flag", "watch"] })
  const [open, setOpen] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState("")
  // 5-sales quality check (coach Kevin): every product with 5+ sales gets a supplier quality check
  const [qc, setQc] = useState<QcProduct[] | null>(null)
  const [qcErr, setQcErr] = useState<string | null>(null)
  const [qcFlags, setQcFlags] = useState<ProductFlag[]>([])
  const [qcTab, setQcTab] = useState<(typeof STAGE_TABS)[number]["value"]>("todo")
  // Tile filters (also from the URL: ?show=todo|slack|done|flagged|waiting): the list shows exactly what the tile counts
  const [qcPick, setQcPick] = useState<null | "todo" | "slack" | "done">(null)
  const [cPick, setCPick] = useState<null | "flagged" | "waiting">(null)
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "todo" || v === "slack" || v === "done") { setQcPick(v); setQcTab(v) }
    if (v === "flagged" || v === "waiting") setCPick(v)
  }, [])
  const [slackNote, setSlackNote] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const loadQcFlags = useCallback(() => fetch("/api/product-flags?kind=qc").then((r) => r.json()).then((d) => setQcFlags(d.rows || [])), [])
  const loadQc = useCallback(() => Promise.all([
    fetch("/api/qc-check").then((r) => r.json()).then((d) => { if (d.error) throw new Error(d.error); setQc(d.products || []); setQcErr(d.errors?.length ? d.errors.join("; ") : null) }),
    // Read the supplier's replies (and ✅) from Slack first, then load the statuses
    fetch("/api/qc-check/slack").then((r) => r.json()).then((d) => setSlackNote(d.error ? `Slack replies not read: ${d.error}${/missing_scope|groups:history/.test(d.error) ? " (add the bot scope groups:history to the PnL Coach Report app)" : ""}` : null)).catch(() => null).then(loadQcFlags),
  ]).catch((e) => setQcErr(e instanceof Error ? e.message : String(e))), [loadQcFlags])
  useEffect(() => { loadQc() }, [loadQc])
  const sendToSlack = async () => {
    setSending(true)
    try {
      const d = await fetch("/api/qc-check/slack", { method: "POST" }).then((r) => r.json())
      setSlackNote(d.error ? `Couldn't send: ${d.error}` : d.slack_errors?.length ? `Slack: ${d.slack_errors.join("; ")}` : `Posted ${d.posted} to Slack${d.waiting ? `, ${d.waiting} more go out on the next runs` : ""}.`)
      await loadQcFlags()
    } finally { setSending(false) }
  }
  const [sendingOne, setSendingOne] = useState<string | null>(null)
  const sendOne = async (r: QcProduct) => {
    setSendingOne(`${r.store}|${r.title}`)
    try {
      const d = await fetch("/api/qc-check/slack", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store: r.store, product_title: r.title, product_id: r.product_id, orders: r.orders, units: r.units, fifth_order: r.fifth_order }) }).then((x) => x.json())
      setSlackNote(d.error ? `Couldn't send ${r.title}: ${d.error}` : `Sent ${r.title} to Slack.`)
      await loadQcFlags()
    } finally { setSendingOne(null) }
  }
  const qcRows = useMemo(() => {
    const fm = new Map(qcFlags.map((f) => [`${f.store}|${f.product_title}`, f]))
    // Every product with 5+ sales, plus checks already in Slack whose product dropped out of the 180-day window
    const rows = (qc || []).map((p) => ({ ...p, flag: fm.get(`${p.store}|${p.title.slice(0, 300)}`) }))
    const seen = new Set(rows.map((r) => `${r.store}|${r.title.slice(0, 300)}`))
    for (const f of qcFlags) {
      if (seen.has(`${f.store}|${f.product_title}`) || f.status === "open") continue
      const d = f.data as QcData
      rows.push({ store: f.store, product_id: String(d.product_id || `title:${f.product_title}`), title: f.product_title, orders: Number(d.orders || 0), units: Number(d.units || 0), first_order: "", fifth_order: d.fifth_order || null, flag: f })
    }
    return rows.map((r) => ({ ...r, st: qcStage(r.flag) }))
  }, [qc, qcFlags])
  const qcStore = qcRows.filter((r) => passes(fStore, r.store))
  const qcCount = (stages: QcStage[]) => qcStore.filter((r) => stages.includes(r.st.stage)).length
  const qcTodo = qcRows.filter((r) => r.st.stage === "todo")
  const QC_TILE: Record<"todo" | "slack" | "done", QcStage[]> = { todo: ["todo"], slack: ["waiting", "late", "replied"], done: ["done"] }
  const qcShown = qcPick ? qcRows.filter((r) => QC_TILE[qcPick].includes(r.st.stage)) : qcStore.filter((r) => STAGE_TABS.find((t) => t.value === qcTab)!.stages.includes(r.st.stage))
  const setQcStatus = async (r: (typeof qcRows)[number], status: string) => {
    await fetch("/api/product-flags", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "qc", store: r.store, product_title: r.title, status, note: r.flag?.note ?? null, data: { product_id: r.product_id, orders: r.orders } }) })
    loadQcFlags()
  }

  const loadFlags = useCallback(() => fetch("/api/product-flags?kind=quality").then((r) => r.json()).then((d) => setFlags(d.rows || [])), [])
  const loadData = useCallback((silent = false) => {
    const from = daysAgo(89), to = daysAgo(0)
    return Promise.all([
      fetch(`/api/product-catalog?store=all&from=${from}&to=${to}`).then((r) => r.json()),
      fetch("/api/cs-log?kind=refund").then((r) => r.json()),
      fetch("/api/inbox?only=complaints").then((r) => r.json()),
    ]).then(([cat, ref, tix]) => {
      if (cat.error) throw new Error(`products: ${cat.error}`)
      if (ref.error) throw new Error(`refund log: ${ref.error}`)
      if (silent && tix.error) return // keep the old complaints
      setCatalog(cat.products || [])
      setEvents(complaintEvents(ref.rows || [], tix.rows || []))
      if (silent) setError(null)
    }).catch((e) => { if (!silent) setError(e instanceof Error ? e.message : String(e)) })
  }, [])
  useEffect(() => {
    loadData()
    loadFlags()
  }, [loadData, loadFlags])
  useLiveReload(() => Promise.all([loadData(true), loadFlags().catch(() => {})]))

  const rows = useMemo(() => {
    if (!catalog) return []
    const since = daysAgo(89)
    const units = new Map<string, { units: number; product: CatalogProduct }>()
    for (const p of catalog) {
      const k = productKey(p.store, p.product_name)
      const prev = units.get(k)
      units.set(k, { units: (prev?.units || 0) + (p.units_sold || 0), product: prev?.product || p })
    }
    const byKey = new Map<string, ComplaintEvent[]>()
    for (const e of events) if (e.date >= since) byKey.set(e.key, [...(byKey.get(e.key) || []), e])
    const keys = new Set([...Array.from(byKey.keys())])
    const flagMap = new Map(flags.map((f) => [productKey(f.store, f.product_title), f]))
    flags.forEach((f) => keys.add(productKey(f.store, f.product_title)))
    return Array.from(keys).map((key) => {
      const ev = byKey.get(key) || []
      const u = units.get(key)
      const quality = ev.filter((e) => e.source === "refund" && QUALITY_REASONS.includes(e.reason)).length
      const size = ev.filter((e) => ["size_fit", "size_too_small", "size_too_big"].includes(e.reason)).length
      const other = ev.length - quality - size
      const sold = u?.units || 0
      const rate = sold > 0 ? quality / sold : null
      const flag = flagMap.get(key)
      const store = ev[0]?.store || flag?.store || u?.product.store || ""
      // A stopped store (Blinky) is never flagged: its products are off sale and there's no supplier to ask
      const level: Level = STOPPED_STORES[store] ? "ok"
        : rate != null && rate >= QUALITY_RATE && sold >= QUALITY_MIN_UNITS ? "flag"
        : (rate != null && rate >= QUALITY_RATE) || (rate != null && rate >= QUALITY_RATE / 2 && quality >= 2) || (sold === 0 && quality >= 2) ? "watch" : "ok"
      const product = ev[0]?.product || flag?.product_title || u?.product.product_name || ""
      return { key, store, product, productId: u?.product.product_ids?.[0], sold, quality, size, other, rate, level, events: ev, flag }
    }).sort((a, b) => ({ flag: 0, watch: 1, ok: 2 }[a.level] - { flag: 0, watch: 1, ok: 2 }[b.level]) || (b.rate || 0) - (a.rate || 0))
  }, [catalog, events, flags])

  const isFlagged = (r: (typeof rows)[number]) => r.level === "flag" && (!r.flag || ["open", "test_unit", "supplier"].includes(r.flag.status))
  const isWaiting = (r: (typeof rows)[number]) => r.flag?.status === "supplier"
  const shown = rows.filter((r) => passes(fStore, r.store) && (cPick === "flagged" ? isFlagged(r) : cPick === "waiting" ? isWaiting(r) : passes(fLevel, r.level)))
  const stores = Array.from(new Set(rows.map((r) => r.store))).filter(Boolean)
  const flagged = rows.filter(isFlagged).length
  const awaiting = rows.filter(isWaiting).length
  const resolved30 = flags.filter((f) => ["resolved", "drafted"].includes(f.status) && f.updated_at >= daysAgo(30)).length

  const jump = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const HINT_ON = "Showing only these · click again for all", HINT_OFF = "Click to see only these"
  const qcTile = (v: "todo" | "slack" | "done", sub: string) => ({
    sub: `${sub} · ${qcPick === v ? HINT_ON : HINT_OFF}`,
    active: qcPick === v,
    onClick: () => { if (qcPick === v) setQcPick(null); else { setQcPick(v); setQcTab(v); setFStore(EMPTY_FILTER); jump("qc-list") } },
  })
  const cTile = (v: "flagged" | "waiting", sub: string) => ({
    sub: `${sub} · ${cPick === v ? HINT_ON : HINT_OFF}`,
    active: cPick === v,
    onClick: () => { if (cPick === v) setCPick(null); else { setCPick(v); setFStore(EMPTY_FILTER); jump("complaints-list") } },
  })

  const setStatus = async (r: (typeof rows)[number], status: string, note?: string) => {
    await fetch("/api/product-flags", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "quality", store: r.store, product_title: r.product, status, note: note ?? r.flag?.note ?? null, data: { rate: r.rate, sold: r.sold, quality: r.quality } }) })
    loadFlags()
  }

  return (
    <PageShell
      title="Quality Checks"
      breadcrumb="Customer Service → Quality Checks"
      description={`1. Every product that reaches ${QC_SALES} sales gets a supplier quality check. Every 2 hours (08:30–20:30) new ones are posted automatically to the supplier's quality-check channel in Slack, one thread per product. Once posted it moves to In Slack; when the supplier's replies cover the checklist (${QC_MIN_PHOTOS} photos, plus a stitching photo or a fabric video, plus an answer to question 8), or a ✅ is put on the post, it moves to Done. Not complete after ${QC_REPLY_HOURS} hours: a reminder is posted in the thread automatically, then once a day (max ${QC_MAX_REMINDERS}). If the photos show a problem, set it to Problem found. 2. Below that: products refunded for quality, compared to units sold in the last 90 days.`}
      stats={[
        { label: `Needs QC (${QC_SALES}+ sales)`, value: qc ? String(qcTodo.length) : "—", color: qcTodo.length ? "var(--red)" : undefined, ...qcTile("todo", "not in Slack yet") },
        { label: "QC in Slack", value: qc ? String(qcRows.filter((r) => ["waiting", "late", "replied"].includes(r.st.stage)).length) : "—", color: qcRows.some((r) => r.st.stage === "late") ? "var(--red)" : undefined, ...qcTile("slack", `${qcRows.filter((r) => r.st.stage === "replied").length} replied · ${qcRows.filter((r) => r.st.stage === "late").length} late (${QC_REPLY_HOURS}h+)`) },
        { label: "QC done", value: qc ? String(qcRows.filter((r) => r.st.stage === "done").length) : "—", ...qcTile("done", `${qcRows.filter((r) => r.st.stage === "problem").length} problem found`) },
        { label: "Flagged by complaints", value: catalog ? String(flagged) : "—", color: flagged ? "var(--red)" : undefined, ...cTile("flagged", "10%+ quality refunds and 20+ sold") },
        { label: "Complaints: waiting on supplier", value: String(awaiting), ...cTile("waiting", `${resolved30} resolved in the last 30 days`) },
      ]}
    >
      <FixBanner />
      {error && <Notice tone="error">Couldn&apos;t load quality data: {error}.</Notice>}

      <div id="qc-list" />
      <Panel
        title={`Quality check after ${QC_SALES} sales`}
        sub={`Every product with ${QC_SALES}+ sales (last 180 days) gets a thread in the supplier's Slack quality-check channel asking for fabric close-up, stitching, fabric video, size chart, on-model and packaging photos (1080×1080). Sent automatically every 2 hours (08:30–20:30, up to 8 at a time); use Send to Slack to post one right away.`}
        right={
          <span className="inline-flex items-center gap-2">
            {STAGE_TABS.map((t) => (
              <button key={t.value} onClick={() => { setQcTab(t.value); setQcPick(null) }} className="text-[11.5px] px-2 py-[2px] rounded-full"
                style={{ background: qcTab === t.value ? "rgba(100,181,255,0.18)" : "transparent", color: qcTab === t.value ? "#64b5ff" : "var(--text-dim)" }}>
                {t.label} ({qcCount(t.stages)})
              </button>
            ))}
            <Button onClick={sendToSlack} disabled={sending || !qcTodo.length}>{sending ? "Sending…" : "Send next 8 now"}</Button>
          </span>
        }
        pad={false}
        className="mb-4"
      >
        {qcErr && <div className="px-4 pb-2 text-[12px]" style={{ color: "var(--amber, #ffb340)" }}>Some stores didn&apos;t load: {qcErr}</div>}
        {slackNote && <div className="px-4 pb-2 text-[12px]" style={{ color: "var(--amber, #ffb340)" }}>{slackNote}</div>}
        {!qc && !qcErr && <div className="px-4 pb-4"><Loading>Counting sales per product in Shopify…</Loading></div>}
        {qc && qcShown.length === 0 && <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>Nothing in this tab.</div>}
        {qc && qcShown.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap">
              <thead><tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Product</th><th className={`${TH} text-right`}>Sales</th><th className={`${TH} text-left`}>{QC_SALES}th sale</th><th className={`${TH} text-left`}>Status</th><th className={`${TH} text-left`}>Slack</th><th className={`${TH} text-left`}>Set to</th>
              </tr></thead>
              <tbody>
                {qcShown.map((r) => {
                  const cur = r.flag?.status || "open"
                  return (
                    <tr key={`${r.store}${r.product_id}`} style={ROW_BORDER} className="row-hover">
                      <td className={TD}><ProductLink store={r.store} name={r.title} productId={r.product_id.startsWith("title:") ? undefined : r.product_id} maxWidth={280} /><div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{r.store}</div></td>
                      <td className={`${TD} text-right tabular-nums`}>{r.orders}</td>
                      <td className={TD} style={{ color: "var(--text-muted)" }}>{r.fifth_order || "—"}</td>
                      <td className={TD}><Badge tone={r.st.tone}>{r.st.label}</Badge></td>
                      <td className={TD} style={{ color: "var(--text-muted)" }}>
                        <div className="text-[11.5px] max-w-[340px] whitespace-normal">{r.st.detail}</div>
                        {r.st.link && <a href={r.st.link} target="_blank" rel="noreferrer" className="text-[11.5px] hover:underline" style={{ color: "#64b5ff" }}>Open thread in Slack ↗</a>}
                      </td>
                      <td className={TD}>
                        <span className="inline-flex gap-1.5">
                          {r.st.stage === "todo" && <Button onClick={() => sendOne(r)} disabled={!!sendingOne}>{sendingOne === `${r.store}|${r.title}` ? "Sending…" : "Send to Slack"}</Button>}
                          {QC_STATUSES.filter((x) => x.value !== cur && x.value !== "requested").map((x) => (
                            <Button key={x.value} onClick={() => setQcStatus(r, x.value)}>{x.label}</Button>
                          ))}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <div id="complaints-list" />
      <FilterBar right={<span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{shown.length} products</span>}>
        <FilterSelect label="Store" options={stores.map((s) => ({ value: s, count: rows.filter((r) => r.store === s).length }))} value={fStore} onChange={(v) => { setFStore(v); setQcPick(null); setCPick(null) }} />
        <FilterSelect label="Level" options={[{ value: "flag", label: "Flagged", count: rows.filter((r) => r.level === "flag").length }, { value: "watch", label: "Watch", count: rows.filter((r) => r.level === "watch").length }, { value: "ok", label: "OK", count: rows.filter((r) => r.level === "ok").length }]} value={fLevel} onChange={(v) => { setFLevel(v); setCPick(null) }} />
      </FilterBar>

      {!catalog && !error && <Loading>Loading refunds and units sold…</Loading>}
      {catalog && shown.length === 0 && (
        <EmptyState title="No quality problems in this view">
          A product shows up here when: 1. a refund is logged for a defect or not as described (Customer Service → Refunds), or 2. an Inbox Queue ticket is marked as a product complaint.
        </EmptyState>
      )}
      {catalog && shown.length > 0 && (
        <Panel pad={false} className="mb-4">
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap">
              <thead><tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Product</th><th className={`${TH} text-right`}>Sold (90 days)</th><th className={`${TH} text-right`}>Quality refunds</th><th className={`${TH} text-right`} title="Quality refunds ÷ units sold">Rate</th><th className={`${TH} text-right`} title="Size / fit complaints">Size</th><th className={`${TH} text-right`} title="Other complaints">Other</th><th className={`${TH} text-left`}>Level</th><th className={`${TH} text-left`}>Follow-up</th>
              </tr></thead>
              <tbody>
                {shown.map((r) => (
                  <Fragment key={r.key}>
                    <tr style={ROW_BORDER} className="row-hover cursor-pointer hover:bg-white/[0.02]" onClick={() => { setOpen(open === r.key ? null : r.key); setNoteDraft(r.flag?.note || "") }}>
                      <td className={TD}><ProductLink store={r.store} name={r.product} productId={r.productId} maxWidth={280} /><div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{r.store}</div></td>
                      <td className={`${TD} text-right tabular-nums`}>{r.sold || "—"}</td>
                      <td className={`${TD} text-right tabular-nums`}>{r.quality}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: r.level === "flag" ? "var(--red)" : r.level === "watch" ? "var(--orange)" : "var(--text-muted)" }}>{r.rate != null ? `${(r.rate * 100).toFixed(1)}%` : "—"}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.size || "—"}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.other || "—"}</td>
                      <td className={TD}><Badge tone={r.level === "flag" ? "red" : r.level === "watch" ? "amber" : "green"}>{r.level === "flag" ? "Flagged" : r.level === "watch" ? "Watch" : "OK"}</Badge></td>
                      <td className={TD}>{r.flag ? <Badge tone={statusMeta(r.flag.status).tone}>{statusMeta(r.flag.status).label}</Badge> : <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>—</span>}</td>
                    </tr>
                    {open === r.key && (
                      <tr><td colSpan={8} className="px-3 pb-3 whitespace-normal text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                        <div className="mb-2">
                          {r.level === "flag" ? "Over the limit. 1. Order a test unit and see the problem yourself. 2. Send the photos and order numbers to the supplier. 3. Ask for a fix or a COGS refund (playbook 9.5). If it cannot be fixed, draft the product."
                            : r.level === "watch" ? "Close to the limit, or too few sales to judge. Watch for new refunds. Check the photos customers sent."
                              : "Within the limit."}
                          {r.size > 0 && ` ${r.size} size refund${r.size > 1 ? "s" : ""}: check the size chart and the fit text on the product page.`}
                        </div>
                        <div className="space-y-0.5 mb-2">
                          {r.events.slice(0, 12).map((e, i) => (
                            <div key={i} className="text-[11.5px]">{e.date} · {e.reasonLabel}{e.order ? ` · ${e.order}` : ""}{e.note ? ` · “${e.note}”` : ""}{e.url && <> · <a href={safeHref(e.url)} target="_blank" rel="noreferrer" className="underline">conversation</a></>}</div>
                          ))}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <input value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} placeholder="Note (test unit result, supplier answer…)" className="px-2 py-1 rounded-md text-[12.5px] flex-1 min-w-[220px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }} />
                          {STATUSES.map((s) => <Button key={s.value} size="sm" variant={r.flag?.status === s.value ? "primary" : "secondary"} onClick={() => setStatus(r, s.value, noteDraft)}>{s.label}</Button>)}
                        </div>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
        Quality refunds = refunds with reason &quot;Quality / defect&quot; or &quot;Not as expected / described&quot;. Units sold come from Shopify (product catalog), last 90 days. Flagged = {QUALITY_RATE * 100}%+ with {QUALITY_MIN_UNITS}+ units sold (dashboard rule). Watch = {QUALITY_RATE * 100}%+ with fewer sales, or {QUALITY_RATE * 50}%+ with 2+ quality refunds. For supplier claims, follow CS playbook section 9.5.
      </div>
    </PageShell>
  )
}
