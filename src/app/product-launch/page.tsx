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
import { Panel, Badge, Button, Notice } from "@/components/ui"
import { QuoteResync, type Job } from "@/components/ListingWorkflow"
import { useLiveReload } from "@/lib/live"
import { STORE_CURRENCY } from "@/lib/currency"

const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const OPEN: Job["status"][] = ["working", "review", "error", "approved", "in_shopify"]
type Gap = { opp_id: number; title: string; date: string; why: string }
type Sched = { store: string; opp_id: number; title: string; date: string }
type Tone = "red" | "green" | "amber" | "blue" | "grey" | "accent"

const ams = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(d)
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
const money = (n: number | null | undefined, cur: string) => (n == null ? "no price" : new Intl.NumberFormat("en-GB", { style: "currency", currency: cur }).format(n))
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return "" } }
const titleOf = (j: Job) => j.after?.title || j.before?.title || j.source_url

// Where a product is on its way to live
type Step = "ready" | "quote" | "no_stock" | "draft" | "check" | "writing" | "error"
function stepOf(j: Job): Step {
  if (j.status === "in_shopify") return j.quote?.status === "no_stock" ? "no_stock" : j.quote?.status === "waiting" ? "quote" : "ready"
  if (j.status === "approved") return "draft"
  if (j.status === "error") return "error"
  if (j.status === "working") return "writing"
  return "check"
}
const STEP: Record<Step, { label: string; tone: Tone }> = {
  ready: { label: "Ready to go live", tone: "green" },
  quote: { label: "Draft · waiting for USAdrop's quote", tone: "amber" },
  no_stock: { label: "USAdrop: not in stock", tone: "red" },
  draft: { label: "Approved · Shopify draft not made", tone: "blue" },
  check: { label: "To check in Product Importer", tone: "amber" },
  writing: { label: "Listing being written", tone: "grey" },
  error: { label: "Error in Product Importer", tone: "red" },
}
const ORDER: Step[] = ["ready", "quote", "draft", "check", "writing", "error", "no_stock"]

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

  const shown = stores.filter((s) => storeF === "all" || s.store === storeF)

  return (
    <PageShell
      title="Product Launch"
      breadcrumb="Front end"
      description="What each store has ready to go live, the batches per go-live day, and which stores need a new batch. Writing and checking listings stays in the Product Importer."
      stats={[
        { label: "Ready to go live", value: String(totals.ready), sub: "drafts, quoted", color: "#30d158" },
        { label: "Waiting for USAdrop", value: String(totals.quote), sub: "draft made, no quote yet", color: "#facc15" },
        { label: "On the way", value: String(totals.coming), sub: "to write, check or draft" },
        { label: "Put live today", value: `${totals.live}`, sub: `max ${limit} per store` },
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
        <span className="ml-auto"><QuoteResync onDone={() => load()} /></span>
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
                  <td className="py-2 pr-3"><span style={{ color: s.count.ready ? "#30d158" : "var(--text-dim)" }}>{s.count.ready}</span>{s.count.quote ? <span style={{ color: "#facc15" }}> +{s.count.quote} wait quote</span> : null}</td>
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

      {/* Batches per store */}
      {shown.map((s) => (
        <Panel key={s.store} title={`${s.store}: batches`} sub={`${s.count.ready} ready to go live · ${s.liveToday}/${limit} put live today (${s.left} left) · prices in ${s.currency}`}>
          {!s.batches.length && <div className="text-[12.5px]" style={{ color: "var(--text-dim)" }}>Nothing on its way. <Link href={`/opportunities?plan=${encodeURIComponent(s.store)}`} style={{ color: "#64b5ff" }}>Plan a batch on Product Ideas →</Link></div>}
          <div className="space-y-3">
            {s.batches.map((b) => {
              const key = `${s.store}|${b.day || "none"}`
              const ready = b.jobs.filter((j) => stepOf(j) === "ready")
              const toDraft = b.jobs.filter((j) => stepOf(j) === "draft")
              const pub = ready.slice(0, s.left)
              const overdue = !!b.day && b.day < today
              const steps = ORDER.map((st) => [st, b.jobs.filter((j) => stepOf(j) === st).length] as const).filter(([, n]) => n)
              return (
                <div key={key} className="rounded-xl p-3" style={{ background: "rgba(255,255,255,0.03)", border: `1px solid ${overdue ? "rgba(255,159,10,0.35)" : "rgba(255,255,255,0.06)"}` }}>
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    <span className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>
                      {b.day ? `${dayLabel(b.day)}${b.day === today ? " (today)" : overdue ? " (planned earlier, not all live yet)" : ""}` : "No go-live day planned"}
                    </span>
                    <span className="text-[12px]" style={{ color: "var(--text-dim)" }}>{b.jobs.length} product{b.jobs.length === 1 ? "" : "s"}{b.day ? ` · ${s.plannedOn(b.day)} planned` : ""}</span>
                    {steps.map(([st, n]) => <Badge key={st} tone={STEP[st].tone}>{n} {STEP[st].label.toLowerCase()}</Badge>)}
                    <span className="ml-auto flex flex-wrap gap-2">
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
                  <div className="divide-y" style={{ borderColor: "rgba(255,255,255,0.05)" }}>
                    {b.jobs.map((j) => {
                      const st = stepOf(j)
                      const img = j.before?.images?.[0]
                      const quotePrice = j.quote?.sale
                      return (
                        <div key={j.id} className="flex items-center gap-3 py-1.5 text-[12.5px]" title={j.notes || undefined}>
                          {img ? <img src={img} alt="" className="w-8 h-8 rounded object-cover flex-shrink-0" /> : <div className="w-8 h-8 rounded flex-shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />}
                          <div className="min-w-0 flex-1">
                            <div className="truncate" style={{ color: "var(--text)" }}>{titleOf(j)}</div>
                            <div className="truncate text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                              {money(j.price, s.currency)}
                              {quotePrice != null && j.price != null && Math.abs(quotePrice - j.price) > 0.01 ? ` → quote price ${money(quotePrice, s.currency)} (Resync USAdrop quotes → Apply)` : ""}
                              {" · "}{host(j.source_url)}
                              {j.error ? <span style={{ color: "#ff6961" }}> · {j.error.slice(0, 120)}</span> : null}
                            </div>
                          </div>
                          <Badge tone={STEP[st].tone}>{STEP[st].label}</Badge>
                          {st === "ready" && (
                            <button onClick={() => publish(`${j.id}|one`, s.store, [j])} disabled={!!busy || !s.left}
                              title={!s.left ? `${s.store} already has ${s.liveToday} live today (max ${limit})` : "Put only this product live"}
                              className="text-[11.5px] px-2 py-0.5 rounded-md flex-shrink-0 disabled:opacity-40" style={{ background: "rgba(48,209,88,0.15)", color: "#30d158" }}>
                              {busy === `${j.id}|one` ? "Putting live…" : "Put live"}
                            </button>
                          )}
                          {j.shopify_admin_url
                            ? <a href={j.shopify_admin_url} target="_blank" rel="noreferrer" className="text-[11.5px] flex-shrink-0" style={{ color: "#64b5ff" }}>Shopify ↗</a>
                            : ["check", "error", "writing"].includes(st) ? <Link href="/product-importer" className="text-[11.5px] flex-shrink-0" style={{ color: "#64b5ff" }}>Importer →</Link> : null}
                        </div>
                      )
                    })}
                  </div>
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
      ))}
    </PageShell>
  )
}
