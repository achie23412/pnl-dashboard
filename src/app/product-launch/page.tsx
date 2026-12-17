"use client"
// Product Launch (owner, 17 Dec 2026: "make another page for product launching that shows all ready products and the
// batches we can put live, this all here is cluttery … so that I can check what store has what ready and what needs
// more batches"). The Product Importer writes and checks listings; this page is only about going live:
//   - per store: what can go live now, what is still on its way (check, draft, USAdrop quote), published today vs the
//     10-a-day limit, and the next 7 days with how many products are planned per day (Product Ideas → Plan the next
//     upload). An empty day = that store needs a new batch.
//   - per batch (go-live day): the products, what each still needs, and Make drafts / Publish buttons. Publishing uses
//     the Product Importer's own step (one by one, max 10 per store per day, the 15% feed limit, only once quoted).
import { useCallback, useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { PageShell } from "@/components/PageShell"
import { Panel, Button, Notice } from "@/components/ui"
import { type Job } from "@/components/ListingWorkflow"
import { useLiveReload } from "@/lib/live"
import { STORE_CURRENCY } from "@/lib/currency"

const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const OPEN: Job["status"][] = ["working", "review", "error", "approved", "in_shopify"]
type Gap = { opp_id: number; title: string; date: string; why: string }
type Sched = { store: string; opp_id: number; title: string; date: string }

const ams = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(d)
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
const money = (n: number | null | undefined, cur: string) => (n == null ? "no price" : new Intl.NumberFormat("en-GB", { style: "currency", currency: cur }).format(n))
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return "" } }
const titleOf = (j: Job) => j.after?.title || j.before?.title || j.source_url

// A draft made before USAdrop quoted it has the competitor-based price. Once quoted, its sale price must be the quote
// price (28-32% COGS) before it goes live (owner, 17 Dec 2026: "add a resync saleprice if we got the usadrop quote but
// only if they're still in draft"). Within 28-32% at today's rate = fine (no change for a small currency move).
function needsPrice(j: Job): boolean {
  const q = j.quote
  if (j.status !== "in_shopify" || q?.status !== "quoted") return false
  if (q.sale == null || j.price == null) return true
  if (Math.abs(j.price - q.sale) < 0.005) return false
  if (q.cogs_pct == null) return true
  const pct = ((q.sale * q.cogs_pct) / 100 / j.price) * 100
  return pct < 28 || pct > 32
}

// Where a product is on its way to live
type Step = "ready" | "price" | "quote" | "no_stock" | "draft" | "check" | "writing" | "error"
function stepOf(j: Job): Step {
  if (j.status === "in_shopify") return j.quote?.status === "no_stock" ? "no_stock" : j.quote?.status === "waiting" ? "quote" : needsPrice(j) ? "price" : "ready"
  if (j.status === "approved") return "draft"
  if (j.status === "error") return "error"
  if (j.status === "working") return "writing"
  return "check"
}
// label = group heading; short = in the batch summary line
const STEP: Record<Step, { label: string; short: string; color: string }> = {
  ready: { label: "Ready to go live", short: "ready", color: "#30d158" },
  price: { label: "Quoted: update the sale price first", short: "new sale price", color: "#64b5ff" },
  quote: { label: "Draft made, waiting for USAdrop's quote", short: "waiting for quote", color: "#facc15" },
  draft: { label: "Needs a Shopify draft", short: "need a draft", color: "#64b5ff" },
  check: { label: "To check in the Product Importer", short: "to check", color: "#94a3b8" },
  writing: { label: "Listing being written", short: "being written", color: "#94a3b8" },
  error: { label: "Error in the Product Importer", short: "error", color: "#ff6961" },
  no_stock: { label: "Not in stock at USAdrop", short: "not in stock", color: "#ff6961" },
}
const ORDER: Step[] = ["ready", "price", "quote", "draft", "check", "writing", "error", "no_stock"]

export default function ProductLaunchPage() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [publishedToday, setPublishedToday] = useState<Record<string, number>>({})
  const [limit, setLimit] = useState(10)
  const [sched, setSched] = useState<Sched[]>([])
  const [short, setShort] = useState<Record<string, { wanted: number; items: Gap[] }>>({})
  const [waiting, setWaiting] = useState<Record<string, { id: number; url: string }[]>>({})
  const [loaded, setLoaded] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const [storeF, setStoreF] = useState<string>("all")

  const load = useCallback(async () => {
    try {
      const get = (u: string) => fetch(u, { cache: "no-store" }).then(async (r) => { const t = await r.text(); try { return JSON.parse(t) } catch { throw new Error(`${u} answered ${r.status}`) } })
      const [lw, us, ti] = await Promise.all([get("/api/listing-workflow"), get("/api/upload-schedule").catch(() => null), get("/api/opportunities/to-importer").catch(() => null)])
      if (lw.error) throw new Error(lw.error)
      setJobs((lw.jobs || []) as Job[])
      setPublishedToday(lw.publishedToday || {})
      setLimit(lw.limit || 10)
      setSched((us?.items || []) as Sched[])
      setShort(us?.short || {})
      setWaiting(ti?.waiting || {})
      setErr(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
    setLoaded(true)
  }, [])
  useEffect(() => { load() }, [load])
  useLiveReload(() => { if (!busy) load() })

  const today = ams()
  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(today, i)), [today])

  const stores = useMemo(() => STORES.map((store) => {
    const open = jobs.filter((j) => j.store === store && OPEN.includes(j.status))
    const count = Object.fromEntries(ORDER.map((s) => [s, 0])) as Record<Step, number>
    for (const j of open) count[stepOf(j)]++
    const items = sched.filter((i) => i.store === store)
    const plannedOn = (d: string) => items.filter((i) => i.date === d).length
    // Batches: open products per go-live day; overdue days first, then the coming days, then no day planned
    const byDay = new Map<string, Job[]>()
    for (const j of open) {
      const k = j.planned_live || "none"
      byDay.set(k, [...(byDay.get(k) || []), j])
    }
    const days = Array.from(byDay.keys()).filter((k) => k !== "none").sort()
    const batches = [...days.map((d) => ({ day: d as string | null, jobs: byDay.get(d)! })), ...(byDay.has("none") ? [{ day: null as string | null, jobs: byDay.get("none")! }] : [])]
      .map((b) => ({ ...b, jobs: b.jobs.slice().sort((x, y) => ORDER.indexOf(stepOf(x)) - ORDER.indexOf(stepOf(y))) }))
    const lastPlanned = items.map((i) => i.date).filter((d) => d >= today).sort().pop() || null
    // A batch planned now can't be live today: the next batch is needed from the first empty day from tomorrow on
    const emptyDays = week.slice(1).filter((d) => plannedOn(d) === 0)
    const liveToday = publishedToday[store] || 0
    // Put live in the last 7 days (was the importer's Live tab), newest first
    const weekAgo = Date.now() - 7 * 86400000
    const recent = jobs.filter((j) => j.store === store && j.status === "published" && j.published_at && Date.parse(j.published_at) >= weekAgo)
      .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)))
    return {
      store, open, count, batches, recent, plannedOn, lastPlanned, emptyDays, liveToday, left: Math.max(0, limit - liveToday),
      waiting: (waiting[store] || []).length, gaps: short[store]?.items || [], currency: STORE_CURRENCY[store] || "USD",
    }
  }), [jobs, sched, short, waiting, publishedToday, limit, today, week])

  const totals = useMemo(() => ({
    ready: stores.reduce((n, s) => n + s.count.ready, 0),
    price: stores.reduce((n, s) => n + s.count.price, 0),
    quote: stores.reduce((n, s) => n + s.count.quote, 0),
    coming: stores.reduce((n, s) => n + s.count.draft + s.count.check + s.count.writing + s.waiting, 0),
    live: stores.reduce((n, s) => n + s.liveToday, 0),
    needBatch: stores.filter((s) => s.emptyDays.length > 0).length,
  }), [stores])

  // One product at a time with the Product Importer's own steps (same rules, same limits)
  const runSteps = async (key: string, list: Job[], action: "draft" | "publish") => {
    setBusy(key)
    let ok = 0
    const fails: string[] = []
    for (let i = 0; i < list.length; i++) {
      setMsg({ text: `${action === "publish" ? "Putting live" : "Making Shopify drafts"}: ${i + 1}/${list.length}…` })
      const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: list[i].id, action }) })
        .then((x) => x.json()).catch((e) => ({ error: String(e) }))
      if (r?.error) {
        fails.push(`${titleOf(list[i]).slice(0, 40)}: ${r.error}`)
        if (/published today/.test(String(r.error))) break // the store's 10 for today are used
      } else ok++
    }
    setMsg({ text: `${ok} ${action === "publish" ? "put live" : "Shopify draft(s) made"}${fails.length ? `. Not done: ${fails.join(" · ")}` : "."}`, error: fails.length > 0 && !ok })
    setBusy(null)
    load()
  }
  const publish = (key: string, store: string, list: Job[]) => {
    if (!list.length) return
    const names = list.map((j, i) => `${i + 1}. ${titleOf(j).slice(0, 70)}`).join("\n")
    if (!window.confirm(`Put ${list.length === 1 ? "this product" : `these ${list.length} products`} live in ${store} now?\n\n${names}\n\nMax ${limit} per store per day; the feed limit is checked per product.`)) return
    runSteps(key, list, "publish")
  }

  // Resync sale price: the quote price on these drafts, with the server's own checks (still DRAFT in Shopify, read back;
  // live products are never touched). A confirm lists every change first.
  const resyncPrices = async (key: string, store: string, list: Job[], currency: string) => {
    if (!list.length) return
    const lines = list.map((j, i) => `${i + 1}. ${titleOf(j).slice(0, 60)}: ${money(j.price, currency)} → ${money(j.quote?.sale, currency)}`).join("\n")
    if (!window.confirm(`Set USAdrop's quote price (28-32% COGS) on ${list.length === 1 ? "this draft" : `these ${list.length} drafts`} in ${store}?\n\n${lines}\n\nOnly products that are still a draft in Shopify change; each price is read back from Shopify.`)) return
    setBusy(key)
    setMsg({ text: `Setting ${list.length} sale price${list.length === 1 ? "" : "s"} in Shopify…` })
    const ids = new Set(list.map((j) => j.id))
    const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "quote_resync", apply: Array.from(ids) }) })
      .then((x) => x.json()).catch((e) => ({ error: String(e) }))
    if (r?.error) setMsg({ text: `Not done: ${r.error}`, error: true })
    else {
      const rows = ((r.rows || []) as { id: number; title: string; status: string; done?: string; error?: string }[]).filter((x) => ids.has(x.id))
      const done = rows.filter((x) => x.done)
      const not = rows.filter((x) => !x.done)
      setMsg({ text: `${done.length} sale price${done.length === 1 ? "" : "s"} set (read back from Shopify).${not.length ? ` Not changed: ${not.map((x) => `${x.title.slice(0, 40)}: ${x.error || x.status}`).join(" · ")}` : ""}`, error: !done.length && not.length > 0 })
    }
    setBusy(null)
    load()
  }
  const [openBatch, setOpenBatch] = useState<Set<string>>(new Set())
  const toggleBatch = (k: string) => setOpenBatch((x) => { const n = new Set(x); if (n.has(k)) n.delete(k); else n.add(k); return n })

  const shown = stores.filter((s) => storeF === "all" || s.store === storeF)

  return (
    <PageShell
      title="Product Launch"
      breadcrumb="Front end"
      description="What each store has ready to go live, the batches per go-live day, and which stores need a new batch. Writing and checking listings stays in the Product Importer."
      stats={[
        { label: "Ready to go live", value: String(totals.ready), sub: `${totals.live} put live today (max ${limit} per store)`, color: "#30d158" },
        { label: "New sale price to set", value: String(totals.price), sub: "USAdrop quoted them: Resync sale price", color: totals.price ? "#64b5ff" : undefined },
        { label: "Waiting for USAdrop", value: String(totals.quote), sub: "draft made, no quote yet", color: "#facc15" },
        { label: "On the way", value: String(totals.coming), sub: "to write, check or draft" },
        { label: "Stores needing a batch", value: String(totals.needBatch), sub: "an empty day in the next 6 (from tomorrow)", color: totals.needBatch ? "#ff9f0a" : undefined },
      ]}
      actions={<Link href="/product-importer" className="text-[12.5px]" style={{ color: "#64b5ff" }}>Product Importer →</Link>}
    >
      {err && <Notice tone="error">Couldn&apos;t load: {err}. It retries by itself.</Notice>}
      {msg && <Notice tone={msg.error ? "error" : "success"}>{msg.text}</Notice>}
      {!loaded && <Notice tone="info">Loading the stores…</Notice>}

      <div className="flex flex-wrap items-center gap-2 mb-3 text-[12.5px]">
        {["all", ...STORES].map((s) => (
          <button key={s} onClick={() => setStoreF(s)} className="px-3 py-1 rounded-full" style={{ background: storeF === s ? "rgba(10,132,255,0.25)" : "rgba(255,255,255,0.05)", color: "var(--text)" }}>
            {s === "all" ? "All stores" : s}
          </button>
        ))}
      </div>

      {/* Overview: one row per store */}
      <Panel title="Stores at a glance" sub="Ready now, on the way, and the next 7 days (products planned per day, max 10). An empty day means: plan a new batch.">
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ color: "var(--text-dim)" }}>
                <th className="text-left py-1.5 pr-3 font-medium">Store</th>
                <th className="text-left py-1.5 pr-3 font-medium">Ready</th>
                <th className="text-left py-1.5 pr-3 font-medium">Live today</th>
                <th className="text-left py-1.5 pr-3 font-medium">On the way</th>
                {week.map((d) => <th key={d} className="text-center py-1.5 px-1 font-medium">{dayLabel(d).replace(/ \w+$/, "")}</th>)}
                <th className="text-left py-1.5 pl-3 font-medium">Next batch</th>
              </tr>
            </thead>
            <tbody>
              {stores.map((s) => (
                <tr key={s.store} style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                  <td className="py-2 pr-3 font-semibold" style={{ color: "var(--text)" }}>
                    <button onClick={() => setStoreF(s.store)} className="text-left">{s.store}</button>
                  </td>
                  <td className="py-2 pr-3"><span style={{ color: s.count.ready ? "#30d158" : "var(--text-dim)" }}>{s.count.ready}</span>{s.count.price ? <span style={{ color: "#64b5ff" }}> +{s.count.price} new price</span> : null}{s.count.quote ? <span style={{ color: "#facc15" }}> +{s.count.quote} wait quote</span> : null}</td>
                  <td className="py-2 pr-3" style={{ color: "var(--text-muted)" }}>{s.liveToday}/{limit}</td>
                  <td className="py-2 pr-3" style={{ color: "var(--text-muted)" }}>
                    {[s.waiting && `${s.waiting} to write`, s.count.writing && `${s.count.writing} writing`, s.count.check && `${s.count.check} to check`, s.count.draft && `${s.count.draft} to draft`, s.count.error && `${s.count.error} error`].filter(Boolean).join(" · ") || "-"}
                  </td>
                  {week.map((d) => {
                    const n = s.plannedOn(d)
                    return (
                      <td key={d} className="text-center py-2 px-1">
                        <span className="inline-block min-w-[34px] px-1.5 py-0.5 rounded-md" style={{ background: n >= limit ? "rgba(48,209,88,0.15)" : n > 0 ? "rgba(250,204,21,0.12)" : "rgba(255,69,58,0.10)", color: n >= limit ? "#30d158" : n > 0 ? "#facc15" : "#ff6961" }}>
                          {n}/{limit}
                        </span>
                      </td>
                    )
                  })}
                  <td className="py-2 pl-3">
                    {s.emptyDays.length
                      ? <Link href={`/opportunities?plan=${encodeURIComponent(s.store)}`} style={{ color: "#ff9f0a" }}>Needed from {dayLabel(s.emptyDays[0])} → Plan a batch</Link>
                      : <span style={{ color: "#30d158" }}>Planned through {s.lastPlanned ? dayLabel(s.lastPlanned) : "-"}</span>}
                    {s.gaps.length > 0 && <div><Link href="/product-importer" style={{ color: "#ff9f0a" }}>{s.gaps.length} dropped out → Refill in Product Importer</Link></div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {/* Batches per store: one card per go-live day with its next step; products folded away, grouped by step */}
      {shown.map((s) => {
        const priceAll = s.open.filter((j) => stepOf(j) === "price")
        return (
        <Panel key={s.store} title={s.store} sub={`${s.liveToday}/${limit} put live today (${s.left} left) · prices in ${s.currency}`}
          right={priceAll.length > 0 ? (
            <Button size="sm" onClick={() => resyncPrices(`${s.store}|price`, s.store, priceAll, s.currency)} disabled={!!busy}>
              {busy === `${s.store}|price` ? "Setting prices…" : `Resync sale price (${priceAll.length})`}
            </Button>
          ) : undefined}>
          {!s.batches.length && <div className="text-[12.5px]" style={{ color: "var(--text-dim)" }}>Nothing on its way. <Link href={`/opportunities?plan=${encodeURIComponent(s.store)}`} style={{ color: "#64b5ff" }}>Plan a batch on Product Ideas →</Link></div>}
          <div className="space-y-2">
            {s.batches.map((b) => {
              const key = `${s.store}|${b.day || "none"}`
              const of = (st: Step) => b.jobs.filter((j) => stepOf(j) === st)
              const ready = of("ready"), toDraft = of("draft"), toPrice = of("price")
              const pub = ready.slice(0, s.left)
              const late = !!b.day && b.day < today
              const counts = ORDER.map((st) => [st, of(st).length] as const).filter(([, n]) => n)
              const open = openBatch.has(key)
              return (
                <div key={key} className="rounded-xl" style={{ background: "rgba(255,255,255,0.025)", border: `1px solid ${late ? "rgba(255,159,10,0.3)" : "rgba(255,255,255,0.06)"}` }}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                    <button onClick={() => toggleBatch(key)} className="flex items-center gap-2 text-left min-w-[150px]">
                      <span className="text-[11px] w-3" style={{ color: "var(--text-dim)" }}>{open ? "▾" : "▸"}</span>
                      <span className="text-[13.5px] font-semibold" style={{ color: "var(--text)" }}>{b.day ? dayLabel(b.day) : "Not planned for a day"}</span>
                      {b.day === today && <span className="text-[11px]" style={{ color: "#30d158" }}>today</span>}
                      {late && <span className="text-[11px]" style={{ color: "#ff9f0a" }}>late</span>}
                    </button>
                    {/* One line: how many products and where they are */}
                    <span className="text-[12px] flex flex-wrap items-center gap-x-3 gap-y-1" style={{ color: "var(--text-muted)" }}>
                      <span>{b.jobs.length} product{b.jobs.length === 1 ? "" : "s"}</span>
                      {counts.map(([st, n]) => (
                        <span key={st} className="inline-flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full" style={{ background: STEP[st].color }} />{n} {STEP[st].short}</span>
                      ))}
                    </span>
                    <span className="ml-auto flex flex-wrap gap-2">
                      {toPrice.length > 0 && (
                        <Button size="sm" onClick={() => resyncPrices(`${key}|price`, s.store, toPrice, s.currency)} disabled={!!busy}>
                          {busy === `${key}|price` ? "Setting prices…" : `Resync sale price (${toPrice.length})`}
                        </Button>
                      )}
                      {toDraft.length > 0 && (
                        <Button size="sm" onClick={() => runSteps(`${key}|draft`, toDraft, "draft")} disabled={!!busy}>
                          {busy === `${key}|draft` ? "Making drafts…" : `Make ${toDraft.length} Shopify draft${toDraft.length === 1 ? "" : "s"}`}
                        </Button>
                      )}
                      {ready.length > 0 && (
                        <Button size="sm" variant="primary" onClick={() => publish(`${key}|publish`, s.store, pub)} disabled={!!busy || !pub.length}
                          title={!pub.length ? `${s.store} already has ${s.liveToday} live today (max ${limit})` : b.day && b.day > today ? `Planned for ${dayLabel(b.day)}: this puts them live earlier` : ""}>
                          {busy === `${key}|publish` ? "Putting live…" : !pub.length ? `Today's ${limit} are used` : `Put ${pub.length} live${b.day && b.day > today ? " (early)" : ""}`}
                        </Button>
                      )}
                    </span>
                  </div>
                  {open && (
                    <div className="px-3 pb-3">
                      {ORDER.filter((st) => of(st).length).map((st) => (
                        <div key={st} className="mt-2">
                          <div className="text-[11.5px] font-semibold mb-1 flex items-center gap-1.5" style={{ color: STEP[st].color }}>
                            <span className="w-1.5 h-1.5 rounded-full" style={{ background: STEP[st].color }} />{STEP[st].label} ({of(st).length})
                          </div>
                          {of(st).map((j) => {
                            const img = j.before?.images?.[0]
                            return (
                              <div key={j.id} className="flex items-center gap-3 py-1 pl-3 text-[12.5px]" title={j.notes || undefined}>
                                {img ? <img src={img} alt="" className="w-7 h-7 rounded object-cover flex-shrink-0" /> : <div className="w-7 h-7 rounded flex-shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />}
                                <span className="min-w-0 flex-1 truncate" style={{ color: "var(--text)" }} title={titleOf(j)}>{titleOf(j)}</span>
                                <span className="text-[11.5px] flex-shrink-0 tabular-nums" style={{ color: "var(--text-dim)" }}>
                                  {st === "price" ? <>{money(j.price, s.currency)} → <span style={{ color: "#64b5ff" }}>{money(j.quote?.sale, s.currency)}</span></> : money(j.price, s.currency)}
                                </span>
                                <span className="text-[11px] w-32 truncate flex-shrink-0 hidden md:inline" style={{ color: "var(--text-dim)" }}>{host(j.source_url)}</span>
                                <span className="w-24 flex-shrink-0 text-right">
                                  {st === "ready" ? (
                                    <button onClick={() => publish(`${j.id}|one`, s.store, [j])} disabled={!!busy || !s.left} className="text-[11.5px] disabled:opacity-40" style={{ color: "#30d158" }}
                                      title={!s.left ? `${s.store} already has ${s.liveToday} live today (max ${limit})` : "Put only this product live"}>{busy === `${j.id}|one` ? "Putting live…" : "Put live"}</button>
                                  ) : st === "price" ? (
                                    <button onClick={() => resyncPrices(`${j.id}|price`, s.store, [j], s.currency)} disabled={!!busy} className="text-[11.5px] disabled:opacity-40" style={{ color: "#64b5ff" }}>
                                      {busy === `${j.id}|price` ? "Setting…" : "Set price"}</button>
                                  ) : j.shopify_admin_url ? (
                                    <a href={j.shopify_admin_url} target="_blank" rel="noreferrer" className="text-[11.5px]" style={{ color: "#64b5ff" }}>Shopify ↗</a>
                                  ) : ["check", "error", "writing"].includes(st) ? (
                                    <Link href="/product-importer" className="text-[11.5px]" style={{ color: "#64b5ff" }}>Importer →</Link>
                                  ) : null}
                                </span>
                              </div>
                            )
                          })}
                          {st === "error" && of(st).some((j) => j.error) && <div className="pl-3 text-[11px]" style={{ color: "#ff6961" }}>{Array.from(new Set(of(st).map((j) => j.error).filter(Boolean))).join(" · ").slice(0, 300)}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          {s.recent.length > 0 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-[12.5px]" style={{ color: "var(--text-muted)" }}>Put live in the last 7 days ({s.recent.length})</summary>
              <div className="mt-1.5 divide-y" style={{ borderColor: "rgba(255,255,255,0.05)" }}>
                {s.recent.map((j) => (
                  <div key={j.id} className="flex items-center gap-3 py-1 text-[12px]" title={j.notes || undefined}>
                    <span className="w-24 flex-shrink-0" style={{ color: "var(--text-dim)" }}>{dayLabel(ams(new Date(j.published_at!)))}</span>
                    <span className="truncate flex-1" style={{ color: "var(--text)" }}>{titleOf(j)}</span>
                    <span className="flex-shrink-0" style={{ color: "var(--text-dim)" }}>{money(j.price, s.currency)}</span>
                    {j.shopify_admin_url && <a href={j.shopify_admin_url} target="_blank" rel="noreferrer" className="text-[11.5px] flex-shrink-0" style={{ color: "#64b5ff" }}>Shopify ↗</a>}
                  </div>
                ))}
              </div>
            </details>
          )}
        </Panel>
        )
      })}
    </PageShell>
  )
}
