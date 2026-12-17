"use client"
// Product Launch (owner, 17 Dec 2026: "make another page for product launching that shows all ready products and the
// batches we can put live, this all here is cluttery … so that I can check what store has what ready and what needs
// more batches"). The Product Importer writes and checks listings; this page is only about going live:
//   - per store: what can go live now, what is still on its way (check, draft, USAdrop quote), published today vs the
//     10-a-day limit, and the next 7 days with how many products are planned per day (Product Ideas → Plan the next
//     upload). An empty day = that store needs a new batch.
//   - per store, Go live today: every product that can go live, ranked best first (src/lib/launch-rank.ts: Product
//     Ideas score × the store's own sales of that type × season, as the batch planner). The day's free places (10 a day)
//     are ticked from the top; the owner changes the ticks and puts them live (owner, 17 Dec 2026: "always 10 a day … I
//     can just manually [pick] what 10 products to put live but still rank them in what order is recommended most
//     based on data"). Publishing uses the Product Importer's own step (one by one, max 10 per store per day, the feed
//     limit, only once quoted and at the quote price).
//   - On the way: the rest, ranked the same way, grouped by what it still needs, with Make drafts / Resync sale price.
// Per-store needs list (owner, 17 Dec 2026: "make it simple so i can see easily what stores need products and via there
// i go back a step to other pages to fix it"): each store card says how many products are coming (red under 10 = one
// day of 10, amber under 20) and lists what the products still wait for, each line with the page that fixes it
// (Product Ideas, Product Importer, Ready for Quotation) in the order of the flow bar. Earlier simpler layout
// (owner, 17 Dec 2026: "this is still abit confusing make it simplere"): each store card shows the steps
// to live in one row (Product Importer → Shopify draft → USAdrop's price → new sale price → ready), each with its count
// and its one action; products get short tags (numbers on hover); the products on the way are folded away.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import { PageShell } from "@/components/PageShell"
import { ResearchFlow } from "@/components/ResearchFlow"
import { Panel, Button, Notice } from "@/components/ui"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { SelectionBar } from "@/components/Section"
import { type Job } from "@/components/ListingWorkflow"
import { useLiveReload } from "@/lib/live"
import { STORE_CURRENCY } from "@/lib/currency"
import { rankLaunch, byRank } from "@/lib/launch-rank"
import type { MixProduct } from "@/lib/sales-mix"
import type { CategorySeason } from "@/lib/season-keywords"

const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const MARKET: Record<string, string> = { "Walsh & Farley": "IE", "Carter & Collins": "UK", "Susan & Allen": "US", "Helen Downey": "AU" }
const OPEN: Job["status"][] = ["working", "review", "error", "approved", "in_shopify"]
type Gap = { opp_id: number; title: string; date: string; why: string }
type Sched = { store: string; opp_id: number; title: string; date: string }

const ams = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(d)
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const dayLabel = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
const money = (n: number | null | undefined, cur: string) => (n == null ? "no price" : new Intl.NumberFormat("en-GB", { style: "currency", currency: cur }).format(n))
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return "" } }
const titleOf = (j: Job) => j.after?.title || j.before?.title || j.source_url

// The price the Shopify draft really has (read from Shopify on every load); the dashboard's own copy only when Shopify
// couldn't be read
const priceNow = (j: Job) => j.shop_price?.min ?? j.price
// A draft made before USAdrop quoted it has the competitor-based price. Once quoted, the draft must have exactly the
// quote price (28-32% COGS, nearest 4.95/9.95) before it goes live (owner, 17 Dec 2026: "add a resync saleprice if we
// got the usadrop quote but only if they're still in draft" + "how can i see if they have price already corrected
// based on usadrop quote"). Any other price (also the old rounded-up quote price, or variants with different prices)
// = Resync sale price first, so "Ready to go live" means: the Shopify draft has the quote price.
function needsPrice(j: Job): boolean {
  const q = j.quote
  if (j.status !== "in_shopify" || q?.status !== "quoted") return false
  const now = priceNow(j)
  if (q.sale == null || now == null) return true
  if (j.shop_price && j.shop_price.max - j.shop_price.min >= 0.005) return true
  return Math.abs(now - q.sale) >= 0.005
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
  draft: { label: "Approved, no Shopify draft yet", short: "no draft yet", color: "#64b5ff" },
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

  const [rankData, setRankData] = useState<{ catalog: MixProduct[] | null; seasons: Record<string, CategorySeason[] | null> } | null>(null)
  useEffect(() => {
    const to = ams()
    const json = (u: string) => fetch(u).then((r) => r.json()).catch(() => null)
    Promise.all([json(`/api/product-catalog?store=all&from=${addDays(to, -30)}&to=${to}`), ...STORES.map((st) => json(`/api/season?country=${MARKET[st]}&view=categories`))])
      .then(([cat, ...sea]) => setRankData({
        catalog: Array.isArray(cat?.products) ? cat.products : null,
        seasons: Object.fromEntries(STORES.map((st, i) => [st, sea[i]?.categories?.length ? sea[i].categories : null])),
      }))
  }, [])

  const today = ams()
  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(today, i)), [today])

  const stores = useMemo(() => STORES.map((store) => {
    const open = jobs.filter((j) => j.store === store && OPEN.includes(j.status))
    const count = Object.fromEntries(ORDER.map((s) => [s, 0])) as Record<Step, number>
    for (const j of open) count[stepOf(j)]++
    const items = sched.filter((i) => i.store === store)
    const plannedOn = (d: string) => items.filter((i) => i.date === d).length
    // Ranked best first (Product Ideas × own sales of the type × season)
    const ranks = rankLaunch({ store, items: open.map((j) => ({ id: j.id, title: titleOf(j), idea: j.idea })), catalog: rankData?.catalog ?? null, seasons: rankData?.seasons[store] ?? null })
    const sorted = open.slice().sort(byRank(ranks))
    const ready = sorted.filter((j) => stepOf(j) === "ready")
    const coming = ORDER.filter((st) => st !== "ready").map((st) => ({ step: st, jobs: sorted.filter((j) => stepOf(j) === st) })).filter((g) => g.jobs.length)
    const lastPlanned = items.map((i) => i.date).filter((d) => d >= today).sort().pop() || null
    // A batch planned now can't be live today: the next batch is needed from the first empty day from tomorrow on
    const emptyDays = week.slice(1).filter((d) => plannedOn(d) === 0)
    const liveToday = publishedToday[store] || 0
    // Put live in the last 7 days (was the importer's Live tab), newest first
    const weekAgo = Date.now() - 7 * 86400000
    const recent = jobs.filter((j) => j.store === store && j.status === "published" && j.published_at && Date.parse(j.published_at) >= weekAgo)
      .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)))
    return {
      store, open, count, ranks, ready, coming, recent, plannedOn, lastPlanned, emptyDays, liveToday, left: Math.max(0, limit - liveToday),
      waiting: (waiting[store] || []).length, gaps: short[store]?.items || [], currency: STORE_CURRENCY[store] || "USD",
    }
  }), [jobs, sched, short, waiting, publishedToday, limit, today, week, rankData])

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
    runSteps(key, list, "publish").then(() => resetPicks(store))
  }

  // Resync sale price: the quote price on these drafts, with the server's own checks (still DRAFT in Shopify, read back;
  // live products are never touched). A confirm lists every change first. One product at a time, so the list below shows
  // each price changing: before (read from Shopify) → after (read back) (owner, 17 Dec 2026: "show it changing the prices
  // and before and after").
  type PriceRow = { id: number; title: string; before: number | null; beforeCmp: number | null; target: number | null; after: number | null; afterCmp: number | null; state: "waiting" | "setting" | "done" | "not"; note?: string }
  const [priceRun, setPriceRun] = useState<{ store: string; currency: string; rows: PriceRow[]; finished: boolean } | null>(null)
  const resyncPrices = async (key: string, store: string, list: Job[], currency: string) => {
    if (!list.length) return
    const lines = list.map((j, i) => `${i + 1}. ${titleOf(j).slice(0, 60)}: ${money(priceNow(j), currency)} → ${money(j.quote?.sale, currency)}`).join("\n")
    if (!window.confirm(`Set USAdrop's quote price (28-32% COGS) on ${list.length === 1 ? "this draft" : `these ${list.length} drafts`} in ${store}?\n\n${lines}\n\nOnly products that are still a draft in Shopify change; each price is read back from Shopify.`)) return
    setBusy(key)
    setMsg(null)
    let rows: PriceRow[] = list.map((j) => ({ id: j.id, title: titleOf(j), before: priceNow(j), beforeCmp: null, target: j.quote?.sale ?? null, after: null, afterCmp: null, state: "waiting" }))
    const put = (id: number, p: Partial<PriceRow>) => { rows = rows.map((r) => (r.id === id ? { ...r, ...p } : r)); setPriceRun({ store, currency, rows, finished: false }) }
    setPriceRun({ store, currency, rows, finished: false })
    for (const j of list) {
      put(j.id, { state: "setting" })
      const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "quote_resync", apply: [j.id], only: [j.id] }) })
        .then((x) => x.json()).catch((e) => ({ error: String(e) }))
      const row = ((r?.rows || []) as { id: number; status: string; now_price: number | null; now_compare: number | null; new_price: number | null; after_price?: number | null; after_compare?: number | null; done?: string; error?: string }[]).find((x) => x.id === j.id)
      if (r?.error || !row) put(j.id, { state: "not", note: r?.error || "not found as a Shopify draft" })
      else put(j.id, {
        before: row.now_price, beforeCmp: row.now_compare, target: row.new_price ?? j.quote?.sale ?? null,
        after: row.done ? row.after_price ?? null : row.now_price, afterCmp: row.done ? row.after_compare ?? null : row.now_compare,
        state: row.done || row.status === "matches the quote" ? "done" : "not",
        note: row.done ? "read back from Shopify" : row.status === "matches the quote" ? "already the quote price" : row.error || row.status,
      })
    }
    setPriceRun({ store, currency, rows, finished: true })
    setBusy(null)
    load()
  }
  // Ticks per store: the day's free places (10 a day) from the top of the ranking, until the owner changes them
  const [picks, setPicks] = useState<Record<string, number[]>>({})
  type StoreView = (typeof stores)[number]
  const pickedFor = (s: StoreView): number[] => {
    const ids = new Set(s.ready.map((j) => j.id))
    const own = picks[s.store]
    return own ? own.filter((id) => ids.has(id)).slice(0, s.left) : s.ready.slice(0, s.left).map((j) => j.id)
  }
  const toggle = (s: StoreView, id: number) => {
    const cur = pickedFor(s)
    setPicks((p) => ({ ...p, [s.store]: cur.includes(id) ? cur.filter((x) => x !== id) : cur.length < s.left ? [...cur, id] : cur }))
  }
  const resetPicks = (store: string) => setPicks((p) => { const n = { ...p }; delete n[store]; return n })

  const shown = stores.filter((s) => storeF === "all" || s.store === storeF)

  // How many products a store has coming (being written, checked, drafted, priced or ready), in days of 10 a day
  // Not in stock at USAdrop never goes live (Becky, 17 Dec 2026: "if the product is out of stock, you can test other
  // products instead"), so it doesn't count as coming
  const supply = (s: StoreView) => {
    const n = s.open.filter((j) => stepOf(j) !== "no_stock").length + s.waiting
    return { n, days: Math.floor(n / limit), tone: n < limit ? "red" : n < 2 * limit ? "amber" : "green" } as const
  }
  const TONE = { red: "#ff6961", amber: "#ff9f0a", green: "#30d158" }
  const needProducts = stores.filter((s) => supply(s).tone !== "green").length

  return (
    <PageShell
      title="Product Launch"
      breadcrumb="Front end"
      description="Per store: does it have enough products coming, what is each product still waiting for, and where you fix that. Every line links to the page that does it."
      stats={[
        { label: "Ready to go live", value: loaded ? String(totals.ready) : "…", sub: `${totals.live} put live today (max ${limit} per store)`, color: "#30d158" },
        { label: "Waiting for USAdrop's price", value: loaded ? String(totals.quote) : "…", sub: "fix in Ready for Quotation", color: "#facc15" },
        { label: "Stores needing products", value: loaded ? String(needProducts) : "…", sub: `fewer than ${2 * limit} coming (2 days of ${limit})`, color: needProducts ? "#ff9f0a" : undefined },
      ]}
    >
      <ResearchFlow />
      {err && <Notice tone="error">Couldn&apos;t load: {err}. It retries by itself.</Notice>}
      {msg && <Notice tone={msg.error ? "error" : "success"}>{msg.text}</Notice>}
      {/* Sale prices changing, one by one: before → after, both read from Shopify */}
      {priceRun && (() => {
        const set = priceRun.rows.filter((r) => r.state === "done").length
        const not = priceRun.rows.filter((r) => r.state === "not").length
        return (
          <div className="rounded-xl px-3 py-2.5 mb-3" style={{ background: "rgba(100,181,255,0.05)", border: "1px solid rgba(100,181,255,0.2)" }}>
            <div className="flex items-center gap-3 mb-1">
              <span className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>
                {priceRun.store}: sale prices {priceRun.finished ? "set" : "being set"} · {set} of {priceRun.rows.length} done{not ? ` · ${not} not changed` : ""}
              </span>
              <span className="flex-1" />
              {priceRun.finished && <button onClick={() => setPriceRun(null)} className="text-[11.5px]" style={{ color: "#64b5ff" }}>Close</button>}
            </div>
            <div className="grid text-[12px]" style={{ gridTemplateColumns: "minmax(0,1fr) auto auto auto auto" }}>
              {["Product", "Before", "", "After", ""].map((h, i) => <div key={i} className="py-1 pr-3 text-[11px]" style={{ color: "var(--text-dim)" }}>{h}</div>)}
              {priceRun.rows.map((r) => {
                const tone = r.state === "done" ? "#30d158" : r.state === "not" ? "#ff9f0a" : r.state === "setting" ? "#64b5ff" : "var(--text-dim)"
                const cmp = (c: number | null) => (c ? <span className="ml-1 line-through" style={{ color: "var(--text-dim)" }}>{money(c, priceRun.currency)}</span> : null)
                return [
                  <div key={`${r.id}t`} className="py-1 pr-3 truncate" style={{ color: "var(--text)", borderTop: "1px solid rgba(255,255,255,0.04)" }} title={r.title}>{r.title}</div>,
                  <div key={`${r.id}b`} className="py-1 pr-2 tabular-nums" style={{ color: "var(--text-muted)", borderTop: "1px solid rgba(255,255,255,0.04)" }}>{money(r.before, priceRun.currency)}{cmp(r.beforeCmp)}</div>,
                  <div key={`${r.id}a`} className="py-1 pr-2" style={{ color: "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.04)" }}>→</div>,
                  <div key={`${r.id}n`} className="py-1 pr-3 tabular-nums font-semibold" style={{ color: r.state === "done" ? "var(--text)" : "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                    {r.state === "done" ? <>{money(r.after, priceRun.currency)}{cmp(r.afterCmp)}</> : r.state === "not" ? money(r.after ?? r.before, priceRun.currency) : money(r.target, priceRun.currency)}
                  </div>,
                  <div key={`${r.id}s`} className="py-1 text-[11.5px]" style={{ color: tone, borderTop: "1px solid rgba(255,255,255,0.04)" }} title={r.note || ""}>
                    {r.state === "waiting" ? "waiting" : r.state === "setting" ? "setting in Shopify…" : r.state === "done" ? `✓ ${r.note}` : `not changed: ${(r.note || "").slice(0, 60)}`}
                  </div>,
                ]
              })}
            </div>
          </div>
        )
      })()}
      {!loaded && <Notice tone="info">Loading the stores…</Notice>}

      {/* Filters only in the filter row (owner, 17 Dec 2026): one Store pick instead of a row of buttons */}
      <FilterBar>
        <PillSelect label="Store" value={storeF} onChange={setStoreF} options={[{ value: "all", label: "All stores" }, ...STORES.map((st) => ({ value: st, label: st }))]} />
      </FilterBar>

      {/* One card per store: how much is coming, what each product still needs (with the page that fixes it), go live */}
      {loaded && shown.map((s) => {
        const picked = pickedFor(s)
        const pub = s.ready.filter((j) => picked.includes(j.id))
        const priceAll = s.open.filter((j) => stepOf(j) === "price")
        const sup = supply(s)
        const top = Math.min(s.left, s.ready.length)
        const comingN = s.coming.reduce((n, g) => n + g.jobs.length, 0)
        const store = encodeURIComponent(s.store)
        const link = { color: "#64b5ff" }
        const go = (href: string, label: string) => (
          <Link href={href} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[12px] font-medium whitespace-nowrap hover:opacity-90" style={{ background: "rgba(100,181,255,0.12)", color: "#64b5ff" }}>{label} →</Link>
        )

        // What to do, in the order of the flow (the step number matches the bar at the top)
        const todo: { n: number | null; text: string; step: number; color: string; act: ReactNode }[] = []
        if (sup.tone !== "green") todo.push({ n: null, step: 4, color: TONE[sup.tone], text: sup.n ? `Only ${sup.n} product${sup.n === 1 ? "" : "s"} coming: plan a new batch` : "Nothing coming: plan a new batch", act: go(`/opportunities?plan=${store}`, "Product Ideas") })
        if (s.waiting + s.count.writing + s.count.check + s.count.error > 0) todo.push({ n: s.waiting + s.count.writing + s.count.check + s.count.error, step: 5, color: s.count.error ? "#ff6961" : "#94a3b8", text: `to write or check${s.count.error ? ` (${s.count.error} with an error)` : ""}`, act: go("/product-importer?tab=listings&stage=review", "Product Importer") })
        if (s.count.draft) todo.push({ n: s.count.draft, step: 5, color: "#64b5ff", text: "approved, no Shopify draft yet (see why)", act: go("/product-importer?tab=listings&stage=approved", "Product Importer") })
        if (s.count.quote) todo.push({ n: s.count.quote, step: 6, color: "#facc15", text: "waiting for USAdrop's price", act: go(`/quotations?tab=new&store=${store}`, "Ready for Quotation") })
        if (s.count.no_stock) todo.push({ n: s.count.no_stock, step: 4, color: "#ff6961", text: "not in stock at USAdrop: they won't go live, plan other products instead", act: go(`/opportunities?plan=${store}`, "Product Ideas") })
        if (s.count.price) todo.push({ n: s.count.price, step: 7, color: "#64b5ff", text: "priced by USAdrop: put the new sale price on the draft", act: (
          <Button size="sm" onClick={() => resyncPrices(`${s.store}|price`, s.store, priceAll, s.currency)} disabled={!!busy}>{busy === `${s.store}|price` ? "Setting prices…" : `Resync sale price (${priceAll.length})`}</Button>
        ) })

        return (
        <Panel key={s.store} title={s.store} sub={`Live today: ${s.liveToday}/${limit}`}
          right={<span className="text-[12.5px] font-semibold px-2.5 py-1 rounded-full" style={{ background: `${TONE[sup.tone]}1f`, color: TONE[sup.tone] }}>
            {sup.tone === "red" ? "Needs products" : sup.tone === "amber" ? "Running low" : "Enough products"} · {sup.n} coming{sup.days ? ` (${sup.days} day${sup.days === 1 ? "" : "s"} of ${limit})` : ""}
          </span>}>

          {/* To do */}
          {todo.length > 0 ? (
            <div className="mb-3">
              {todo.map((t, i) => (
                <div key={i} className="flex items-center gap-3 py-1.5 text-[13px]" style={{ borderTop: i ? "1px solid rgba(255,255,255,0.05)" : undefined }}>
                  <span className="w-5 h-5 rounded-full grid place-items-center text-[10px] font-bold flex-shrink-0" style={{ background: "rgba(255,255,255,0.08)", color: "var(--text-muted)" }} title="Step in the bar at the top">{t.step}</span>
                  <span className="w-8 text-right font-semibold tabular-nums flex-shrink-0" style={{ color: t.color }}>{t.n ?? ""}</span>
                  <span className="flex-1 min-w-0" style={{ color: t.n == null ? t.color : "var(--text)" }}>{t.text}</span>
                  {t.act}
                </div>
              ))}
            </div>
          ) : !s.ready.length ? (
            <div className="text-[12.5px] mb-2" style={{ color: "var(--text-dim)" }}>Nothing to fix.</div>
          ) : null}

          {/* Go live today */}
          {s.ready.length > 0 && (
            <div className="rounded-xl px-3 py-2.5" style={{ background: "rgba(48,209,88,0.04)", border: "1px solid rgba(48,209,88,0.15)" }}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="w-5 h-5 rounded-full grid place-items-center text-[10px] font-bold" style={{ background: "rgba(48,209,88,0.2)", color: "#30d158" }}>7</span>
                <span className="text-[13.5px] font-semibold" style={{ color: "var(--text)" }}>{s.ready.length} ready to go live</span>
                <span className="text-[12px]" style={{ color: "var(--text-muted)" }} title="Best first: Product Ideas score × what sells in that store × season. Hover a tag for the numbers.">
                  {!s.left ? `Today's ${limit} are live. The next ones can go tomorrow.` : `best first · max ${s.left} today`}
                </span>
              </div>
              {/* The one selection bar for the ticked products (owner, 17 Dec 2026: "all same buttons but different places") */}
              {s.left > 0 && (
                <SelectionBar count={picked.length} className="mt-2"
                  left={picks[s.store] ? <button onClick={() => resetPicks(s.store)} disabled={!!busy} className="text-[11.5px] disabled:opacity-40" style={link}>Tick the top {top}</button> : undefined}>
                  <Button size="sm" variant="primary" onClick={() => publish(`${s.store}|publish`, s.store, pub)} disabled={!!busy || !pub.length} title={!pub.length ? "Tick the products to put live" : ""}>
                    {busy === `${s.store}|publish` ? "Putting live…" : `Put ${pub.length} live`}
                  </Button>
                </SelectionBar>
              )}
              <div className="mt-1.5">
                {s.ready.map((j, i) => {
                  const on = picked.includes(j.id)
                  const full = !on && picked.length >= s.left
                  const img = j.before?.images?.[0]
                  return (
                    <div key={j.id} className="flex items-center gap-3 py-1.5 text-[12.5px]" style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                      <input type="checkbox" className="flex-shrink-0" checked={on} disabled={!!busy || full} onChange={() => toggle(s, j.id)}
                        title={full ? (s.left ? `${s.left} ticked: that's today's ${limit}. Untick one to pick this.` : `${limit} live today already`) : "Put this one live today"} />
                      <span className="w-5 text-right tabular-nums text-[11px] flex-shrink-0" style={{ color: "var(--text-dim)" }}>{i + 1}</span>
                      {img ? <img src={img} alt="" className="w-8 h-8 rounded object-cover flex-shrink-0" /> : <div className="w-8 h-8 rounded flex-shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />}
                      <div className="min-w-0 flex-1">
                        <div className="truncate" style={{ color: "var(--text)" }} title={titleOf(j)}>{titleOf(j)}</div>
                        <div className="flex flex-wrap gap-1 mt-0.5">
                          {(s.ranks.get(j.id)?.why || []).map((w, k) => (
                            <span key={k} title={`${w.text}${w.tip ? `\n${w.tip}` : ""}`} className="px-1.5 py-px rounded text-[10.5px]"
                              style={{ background: w.tone === "up" ? "rgba(48,209,88,0.12)" : w.tone === "down" ? "rgba(255,159,10,0.12)" : "rgba(255,255,255,0.06)", color: w.tone === "up" ? "#30d158" : w.tone === "down" ? "#ff9f0a" : "var(--text-dim)" }}>{w.tag}</span>
                          ))}
                        </div>
                      </div>
                      {/* Ready = the Shopify draft has USAdrop's quote price (read from Shopify on this load) */}
                      <span className="px-1.5 py-px rounded text-[10.5px] flex-shrink-0" style={j.shop_price ? { background: "rgba(48,209,88,0.12)", color: "#30d158" } : { background: "rgba(255,255,255,0.06)", color: "var(--text-dim)" }}
                        title={`USAdrop quote $${j.quote?.unit_usd ?? "?"} → sale price ${money(j.quote?.sale, s.currency)} (${j.quote?.cogs_pct ?? "?"}% COGS).\n${j.shop_price ? `The Shopify draft has ${money(j.shop_price.min, s.currency)} (read from Shopify on this load).` : "Shopify couldn't be read just now: this is the price the dashboard last set."}`}>
                        {j.shop_price ? "USAdrop price" : "USAdrop price (not read from Shopify)"}
                      </span>
                      <span className="text-[12px] flex-shrink-0 tabular-nums" style={{ color: "var(--text-muted)" }}>{money(priceNow(j), s.currency)}</span>
                      {j.shopify_admin_url && <a href={j.shopify_admin_url} target="_blank" rel="noreferrer" className="text-[11.5px] flex-shrink-0" style={link}>Shopify ↗</a>}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* The products themselves, per step (folded away) */}
          {comingN > 0 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-[12.5px]" style={{ color: "var(--text-muted)" }}>See the {comingN} product{comingN === 1 ? "" : "s"} not ready yet</summary>
              {s.coming.map((g) => (
                <div key={g.step} className="mt-2">
                  <div className="flex items-center gap-2 text-[11.5px] font-semibold mb-0.5" style={{ color: STEP[g.step].color }}>
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: STEP[g.step].color }} />{STEP[g.step].label} ({g.jobs.length})
                  </div>
                  {g.jobs.map((j) => {
                    const img = j.before?.images?.[0]
                    return (
                      <div key={j.id} className="flex items-center gap-3 py-1 text-[12px]">
                        {img ? <img src={img} alt="" className="w-7 h-7 rounded object-cover flex-shrink-0" /> : <div className="w-7 h-7 rounded flex-shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />}
                        <span className="truncate flex-1 min-w-0" style={{ color: "var(--text)" }} title={titleOf(j)}>{titleOf(j)}</span>
                        <span className="text-[11.5px] flex-shrink-0 tabular-nums" style={{ color: "var(--text-dim)" }}>
                          {g.step === "price" ? <span title={`In Shopify now: ${money(priceNow(j), s.currency)}${j.shop_price && j.shop_price.max - j.shop_price.min >= 0.005 ? ` to ${money(j.shop_price.max, s.currency)} (variants differ)` : ""}. USAdrop quote $${j.quote?.unit_usd ?? "?"} → ${money(j.quote?.sale, s.currency)} (${j.quote?.cogs_pct ?? "?"}% COGS).`}>{money(priceNow(j), s.currency)} → <span style={{ color: "#64b5ff" }}>{money(j.quote?.sale, s.currency)}</span></span> : money(priceNow(j), s.currency)}
                        </span>
                        {j.shopify_admin_url && <a href={j.shopify_admin_url} target="_blank" rel="noreferrer" className="text-[11.5px] flex-shrink-0" style={link}>Shopify ↗</a>}
                      </div>
                    )
                  })}
                  {g.step === "error" && g.jobs.some((j) => j.error) && <div className="pl-10 text-[11px]" style={{ color: "#ff6961" }}>{Array.from(new Set(g.jobs.map((j) => j.error).filter(Boolean))).join(" · ").slice(0, 300)}</div>}
                </div>
              ))}
            </details>
          )}

          {s.recent.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-[12.5px]" style={{ color: "var(--text-muted)" }}>Put live in the last 7 days ({s.recent.length})</summary>
              <div className="mt-1.5">
                {s.recent.map((j) => (
                  <div key={j.id} className="flex items-center gap-3 py-1 text-[12px]">
                    <span className="w-24 flex-shrink-0" style={{ color: "var(--text-dim)" }}>{dayLabel(ams(new Date(j.published_at!)))}</span>
                    <span className="truncate flex-1" style={{ color: "var(--text)" }}>{titleOf(j)}</span>
                    <span className="flex-shrink-0" style={{ color: "var(--text-dim)" }}>{money(j.price, s.currency)}</span>
                    {j.shopify_admin_url && <a href={j.shopify_admin_url} target="_blank" rel="noreferrer" className="text-[11.5px] flex-shrink-0" style={link}>Shopify ↗</a>}
                  </div>
                ))}
              </div>
            </details>
          )}
        </Panel>
        )
      })}

      {/* The batch plan per day (Product Ideas → Plan the next upload), folded away */}
      {loaded && (
        <details className="mt-2 mb-6">
          <summary className="cursor-pointer text-[12.5px]" style={{ color: "var(--text-muted)" }}>Batch plan for the next 7 days (products planned per go-live day)</summary>
          <div className="overflow-x-auto mt-2">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr style={{ color: "var(--text-dim)" }}>
                  <th className="text-left py-1.5 pr-3 font-medium">Store</th>
                  {week.map((d) => <th key={d} className="text-center py-1.5 px-1 font-medium">{dayLabel(d).replace(/ \w+$/, "")}</th>)}
                </tr>
              </thead>
              <tbody>
                {stores.map((s) => (
                  <tr key={s.store} style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
                    <td className="py-2 pr-3 font-semibold" style={{ color: "var(--text)" }}>{s.store}</td>
                    {week.map((d) => {
                      const n = s.plannedOn(d)
                      return <td key={d} className="text-center py-2 px-1 tabular-nums" style={{ color: n >= limit ? "#30d158" : n > 0 ? "#facc15" : "var(--text-dim)" }}>{n}/{limit}</td>
                    })}
                    {/* one place: "Plan a new batch → Product Ideas" is the store card's to-do line (same link) (owner, 17 Dec 2026) */}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </PageShell>
  )
}
