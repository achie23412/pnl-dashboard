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
//     limit; quoted = at the quote price, not quoted yet = at its current price until Check all quotes sets it).
//   - On the way: the rest, ranked the same way, grouped by what it still needs, with Make drafts / Resync sale price.
//   - Before USAdrop's quote (owner, 17 Dec 2026: "let me skip the usadrop quotation then we will just change the price
//     after we do got the quote later again"): a Shopify draft can go live at its competitor-based price; Check all
//     quotes reads USAdrop's sheet and lists every draft, and every product put live before its quote, whose price must
//     change to the quote (before → after), to set in one go. Each store shows today's feed % (owner: "these all count
//     as a feed change also add feed %"): going live and a live price change both count; the ticks stop at the 20% max.
// Per-store needs list (owner, 17 Dec 2026: "make it simple so i can see easily what stores need products and via there
// i go back a step to other pages to fix it"): each store card says how many products are coming (red under 10 = one
// day of 10, amber under 20) and lists what the products still wait for, each line with the page that fixes it
// (Product Ideas, Product Importer, Ready for Quotation) in the order of the flow bar. Earlier simpler layout
// (owner, 17 Dec 2026: "this is still abit confusing make it simplere"): each store card shows the steps
// to live in one row (Product Importer → Shopify draft → USAdrop's price → new sale price → ready), each with its count
// and its one action; products get short tags (numbers on hover); the products on the way are folded away.
import { storeLabel } from "@/lib/constants"
import { dropQuotes } from "@/lib/drop-quotes"
import { completeSales, missingSalesText } from "@/lib/sales-complete"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { PageShell } from "@/components/PageShell"
import { ResearchFlow } from "@/components/ResearchFlow"
import { FeedLimitBar } from "@/components/FeedLimitBar"
import { FeedGapLines } from "@/components/FeedGapLines"
import { FullProcess } from "@/components/FullProcess"
import { Button, Notice } from "@/components/ui"
import { SelectionBar, FoldLine, FoldPanel } from "@/components/Section"
import { HeroCard } from "@/components/HeroCard"
import { PickBox, ProgressRing, SlidingTabs, spotlight } from "@/components/motion"
import { LineIcon } from "@/components/icons"
import type { FullJob, Job } from "@/components/ListingWorkflow"
import { readListing } from "@/lib/read-listing"
import { useLiveReload, type LiveReason } from "@/lib/live"
import { STORE_CURRENCY } from "@/lib/currency"
import { rankLaunch, byRank, mixedByRank } from "@/lib/launch-rank"
import { pickLine, VALIDATED, whyStore } from "@/lib/competitor-rules"
import type { SignalTone } from "@/lib/launch-mix"
import { near495 } from "@/lib/sale-cap"
import { costTone, estPriceFix } from "@/lib/launch-cost"
import { link1688 } from "@/lib/cheaper-rules"
import { COUNTRY_NAME } from "@/lib/quote-countries"
import { ZoomThumb } from "@/components/PhotoZoom"
import { listingIssues } from "@/lib/listing-short"
import { pricesOf, type OwnProduct } from "@/lib/own-results"
import type { CategorySeason } from "@/lib/season-keywords"
import type { SearchKind } from "@/lib/launch-fit"
import { scheduleFor } from "@/lib/season-schedule"
import { stepOf, needsPrice, priceNow, wasLive, pickedIds, type Step } from "@/lib/launch-step"
import { colNote, colTodo, type ColInfo } from "@/lib/collection-pick"
import { countRun, type LiveRun } from "@/lib/live-run"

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
// Labels on a product are green (good), orange (careful) or red (bad), never grey (owner, 20 Dec 2026)
const LABEL: Record<SignalTone, { background: string; color: string }> = {
  green: { background: "rgba(48,209,88,0.12)", color: "#30d158" },
  orange: { background: "rgba(255,159,10,0.12)", color: "#ff9f0a" },
  red: { background: "rgba(255,105,97,0.12)", color: "#ff6961" },
}
// The competitor the product came from, linked to its page there (owner, 20 Dec 2026: "also show the competitor it came from")
function From({ job }: { job: Job }) {
  const h = host(job.source_url)
  return h ? <a href={job.source_url} target="_blank" rel="noreferrer" className="text-[11px] whitespace-nowrap" style={{ color: "#64b5ff" }} title={`The competitor this product came from. Opens its page on ${h}`}>{h} ↗</a> : null
}
// Why that competitor: its visits last month and its growth, from the last competitor scan (owner, 22 Dec 2026)
function WhyStore({ job }: { job: Job }) {
  const w = whyStore(job.idea?.priority_reason, host(job.source_url))
  if (!w) return null
  return (
    <span className="text-[11px]" style={{ color: "var(--text-muted)" }} title={`${pickLine(job.idea?.priority_reason)}\nValidated: ${VALIDATED}`}>
      {w.at && <>bestseller at {w.at} · </>}<b className="font-semibold" style={{ color: "var(--text)" }}>{w.visits}</b> visits a month
      {w.growth && <> · <span style={w.up ? { color: "#30d158" } : undefined}>{w.growth}</span></>}
      {w.others > 0 && <> · bestseller at {w.others} more</>}
    </span>
  )
}
// No USAdrop quote yet: what it will probably cost there, and the best supplier we found on 1688 (owner, 26 Dec 2026: "make
// this work with our product launch so we know what it might cost cog"). Only shown: it changes no price and no tick
function EstCost({ job, currency }: { job: Job; currency: string }) {
  const c = job.cost_est, price = priceNow(job)
  if (!c) return null
  const pct = price ? Math.round((c.cogs / price) * 100) : null
  const f = c.link?.facts
  const tip = [
    `Estimate, not a quote: USAdrop will probably ask about ${money(c.cogs, currency)} ($${c.usd.toFixed(2)}), shipping included.`,
    pct != null ? `That is ${pct}% of the price now (${money(price, currency)}).` : "",
    `At 30% COGS the price would be ${money(c.sale, currency)}.`,
    c.from ? `Based on USAdrop's own price for the same product: ${c.from.map((p) => `$${p.usd.toFixed(2)} to ${COUNTRY_NAME[p.country]}`).join(", ")}, changed by what they normally add for this store's country.`
      : c.link ? `Based on ${c.link.n === 1 ? "the same product" : `${c.link.n} listings of the same product`} on 1688. Usually within 25% of USAdrop's price.`
      : `Rough: ${c.searched ? "the same product wasn't found on 1688" : "not looked up on 1688 yet"}, so this is what this kind of product normally costs.`,
    "Check all quotes replaces it once USAdrop answers.",
  ].filter(Boolean).join("\n")
  const supplier = !c.link ? "" : [
    `Best supplier on 1688 for the same product: ¥${c.link.cny}, without shipping.`,
    f?.sold != null ? `Sold in the past year: ${f.sold.toLocaleString("en-GB")}` : "",
    f?.refund != null ? `Quality refunds: ${f.refund}%` : "", f?.service != null ? `Service score: ${f.service} of 5` : "", f?.seller || "", f?.warning ? `Careful: ${f.warning}` : "",
  ].filter(Boolean).join("\n")
  return (
    <>
      <span className="px-2 py-px rounded-full text-[10.5px] whitespace-nowrap flex-shrink-0 tabular-nums" style={LABEL[pct == null ? "orange" : costTone(pct)]} title={tip}>
        {c.rough ? "Rough COGS" : "Est. COGS"} ~{money(c.cogs, currency)}{pct != null ? ` · ${pct}%` : ""}
      </span>
      {c.link && <a href={link1688(c.link.offer)} target="_blank" rel="noreferrer" className="text-[11px] whitespace-nowrap flex-shrink-0" style={{ color: f?.warning ? "#ff9f0a" : "#64b5ff" }} title={supplier}>1688 ↗</a>}
    </>
  )
}
const photosOf = (id: number) => readListing(id).then((j) => j.before?.images || [])
const titleOf = (j: Job) => j.after?.title || j.before?.title || j.source_url

// Collections back-check (owner, 17 Dec 2026: "Yes, add the check"): a Shopify draft that isn't in its gender or its
// category collection and doesn't have the tag for it either. "tagged" = Shopify is still sorting it (~2 minutes), not
// flagged. Read from Shopify on every load; stores without tag collections: no check. The hourly job sorts them by itself
// (owner, 31 Dec 2026: "always already auto sort them"); cols.why = it looked, and nothing in the store fits.
// Not in stock at USAdrop = it can't go live, so it doesn't ask for a collection either (owner, 1 Jan 2027: a robe that
// can't go live kept saying "no robes collection in this store").
const colMissing = (j: Job): ("gender" | "category")[] =>
  j.status !== "in_shopify" || !j.cols || j.quote?.status === "no_stock" ? [] : (["gender", "category"] as const).filter((k) => j.cols![k] === "missing")
const colQueue = (jobs: Job[]) => jobs.filter((j) => colMissing(j).length > 0 && !(j.cols as ColInfo).why).length
function ColLabel({ job, queue }: { job: Job; queue: number }) {
  if (!colMissing(job).length) return null
  const n = colNote(job.cols!, queue)
  return <span className="px-2 py-px rounded-full text-[10.5px] flex-shrink-0" style={n.stuck ? LABEL.red : LABEL.orange} title={n.tip}>{n.label}</span>
}
// No USAdrop quote yet: it can still go live (at the competitor-based price); Check all quotes sets the quote price later
const noQuote = (j: Job) => !j.quote || j.quote.status === "waiting"
// A product that was live before can't be ticked while it isn't in stock; why = on hover. Another price than the quote
// doesn't stop it any more: Put live sets the quote price first (owner, 24 Dec 2026)
const backStop = (j: Job): string | null => (j.quote?.status === "no_stock" ? "Not in stock at USAdrop" : null)
// label = group heading; short = in the batch summary line
const STEP: Record<Step, { label: string; short: string; color: string }> = {
  ready: { label: "Ready to go live", short: "ready", color: "#30d158" },
  price: { label: "Quoted: gets its new sale price by itself", short: "new sale price", color: "#64b5ff" },
  draft: { label: "Approved, no Shopify draft yet", short: "no draft yet", color: "#64b5ff" },
  check: { label: "To check in the Product Importer", short: "to check", color: "#94a3b8" },
  writing: { label: "Listing being written", short: "being written", color: "#94a3b8" },
  error: { label: "Error in the Product Importer", short: "error", color: "#ff6961" },
  no_stock: { label: "Not in stock at USAdrop", short: "not in stock", color: "#ff6961" },
  was_live: { label: "Was live before, now a draft", short: "was live before", color: "#ff9f0a" },
}
const ORDER: Step[] = ["ready", "price", "draft", "check", "writing", "error", "no_stock", "was_live"]
type Room = { used: number; limit: number; hard: number; hardLeft: number; pct: number; hardPct: number }

// A connection that drops for a moment is asked once more before the page says anything (owner, 1 Jan 2027)
const ask = (u: string) => fetch(u, { cache: "no-store" }).catch(() => new Promise((ok) => setTimeout(ok, 2500)).then(() => fetch(u, { cache: "no-store" })))
  .then(async (r) => { const t = await r.text(); try { return JSON.parse(t) } catch { throw new Error(`${u.replace(/\?.*$/, "")} answered ${r.status}`) } })
type ListAnswer = { jobs?: Job[]; publishedToday?: Record<string, number>; limit?: number; quote_error?: string | null; cost_error?: string | null; sync?: { errors?: string[] } | null; error?: string }

export default function ProductLaunchPage() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [publishedToday, setPublishedToday] = useState<Record<string, number>>({})
  const [limit, setLimit] = useState(10)
  const [sched, setSched] = useState<Sched[]>([])
  const [short, setShort] = useState<Record<string, { wanted: number; items: Gap[] }>>({})
  const [waiting, setWaiting] = useState<Record<string, { id: number; url: string }[]>>({})
  const [listIn, setListIn] = useState(false)
  const [planIn, setPlanIn] = useState(false)
  const loaded = listIn && planIn
  const [err, setErr] = useState<string | null>(null)
  // The page opens with the list as it was saved and asks Shopify right behind it (owner, 2 Jan 2027: "go fix all"). Until
  // that answer is in: every button is off, nothing is ticked and nothing counts as ready
  const [checked, setChecked] = useState(false)
  const isChecked = useRef(false)
  const [doing, setBusy] = useState<string | null>(null)
  const busy = doing ?? (checked ? null : "shopify")
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const [storeF, setStoreF] = useState<string>("all")
  const [feed, setFeed] = useState<Record<string, Room>>({})
  const [quoteErr, setQuoteErr] = useState<string | null>(null) // USAdrop's quotes or the exchange rates couldn't be read
  const [shopErr, setShopErr] = useState<string[]>([]) // "<store>: why" for each store Shopify didn't answer for
  const [costErr, setCostErr] = useState<string | null>(null) // the 1688 look-ups behind Est. COGS couldn't be read
  // The batch plan / the products sent to the importer couldn't be read: said, never counted as none (audit, 22 Dec 2026)
  const [planErr, setPlanErr] = useState<string | null>(null)
  const [sentErr, setSentErr] = useState<string | null>(null)
  const runningRef = useRef(false) // a Put live run is going (set below, where the run's state is)

  const turn = useRef(0) // the newest read wins: one that started before a change never puts the old state back
  const reading = useRef(0)
  const changeJobs = useCallback((f: (js: Job[]) => Job[]) => { turn.current++; setJobs(f) }, [])
  // The batch plan, what was sent to the importer and the feed's room
  const loadPlan = useCallback(async () => {
    const [us, ti, fw] = await Promise.all([ask("/api/upload-schedule").catch((e) => ({ error: String(e?.message || e) })), ask("/api/opportunities/to-importer").catch((e) => ({ error: String(e?.message || e) })), ask("/api/feed-watch").catch(() => null)])
    setFeed((fw?.room || {}) as Record<string, Room>)
    setPlanErr(us?.error || null)
    if (!us?.error) { setSched((us?.items || []) as Sched[]); setShort(us?.short || {}) }
    setSentErr(ti?.error || null)
    if (!ti?.error) setWaiting(ti?.waiting || {})
    setPlanIn(true)
  }, [])
  const loadList = useCallback(async () => {
    const me = ++turn.current
    const show = (lw: ListAnswer) => {
      setJobs((lw.jobs || []) as Job[])
      setPublishedToday(lw.publishedToday || {})
      setQuoteErr(lw.quote_error || null)
      setCostErr(lw.cost_error || null)
      setLimit(lw.limit || 10)
      setShopErr(lw.sync?.errors || [])
      setListIn(true)
    }
    reading.current++
    // Not read = the checked list right behind it says what is wrong
    if (!isChecked.current) ask("/api/listing-workflow?saved=1").then((lw) => { if (!lw.error && turn.current === me && !isChecked.current) show(lw) }).catch(() => null)
    try {
      const lw = await ask("/api/listing-workflow?fresh=1") // fresh: never an answer the browser kept
      if (lw.error) throw new Error(lw.error)
      if (turn.current === me) { isChecked.current = true; show(lw); setChecked(true); setErr(null) }
    } catch (e) {
      if (turn.current === me) setErr(e instanceof TypeError ? "no connection with the dashboard just now" : e instanceof Error ? e.message : String(e))
      setListIn(true)
    }
    reading.current--
  }, [])
  const load = useCallback(() => { loadPlan(); return loadList() }, [loadPlan, loadList])
  useEffect(() => { load() }, [load])
  const [rankData, setRankData] = useState<{ catalog: OwnProduct[] | null; listings: unknown; missing: string[]; seasons: Record<string, CategorySeason[] | null>; kinds: Record<string, SearchKind[] | null>; noSeason: string[]; noPrices: string[] } | null>(null)
  const loadRanks = useCallback(() => {
    // Last 30 days (the catalog's own default, kept warm by the hourly job, so this answers at once instead of ~30 s)
    const json = (u: string) => fetch(u).then((r) => r.json()).catch(() => null)
    Promise.all([json(`/api/product-catalog?store=all`), json(`/api/listings`), ...STORES.map((st) => json(`/api/season?country=${MARKET[st]}&view=categories`))])
      .then(([cat, live, ...sea]) => setRankData({
        catalog: Array.isArray(cat?.products) ? completeSales<OwnProduct>(cat).products : null,
        listings: live, // our prices now: how products around a price do here
        missing: completeSales<OwnProduct>(cat).missing.filter((s) => STORES.includes(s)),
        seasons: Object.fromEntries(STORES.map((st, i) => [st, sea[i]?.categories?.length ? sea[i].categories : null])),
        kinds: Object.fromEntries(STORES.map((st, i) => [st, sea[i]?.kinds?.length ? sea[i].kinds : null])),
        noSeason: STORES.filter((_, i) => !Array.isArray(sea[i]?.categories)), // the season check didn't load
        noPrices: STORES.filter((st) => !pricesOf(live, st)),
      }))
  }, [])
  useEffect(() => { loadRanks() }, [loadRanks])
  // The order stays put while you work; only missing sales are asked for again
  const salesMissing = !!rankData && (!rankData.catalog || rankData.missing.length > 0)
  // Not while Put live runs (audit, 20 Dec 2026: each round's change event reloaded the whole list with its Shopify
  // check mid-run); the run reloads once at its end
  // One Shopify check at a time; "fresh" (answers the browser had kept came in again) says nothing about the list, which is
  // never one of those. After a change anywhere it is always read again.
  useLiveReload((why: LiveReason) => {
    if (doing || runningRef.current) return
    if (salesMissing || rankData?.noSeason.length || rankData?.noPrices.length) loadRanks()
    return Promise.all([loadPlan(), why === "change" || (why !== "fresh" && !reading.current) ? loadList() : null])
  })

  const today = ams()
  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(today, i)), [today])

  // The quote prices couldn't be worked out: said on the page, and nothing is ticked by itself (audit, 22 Dec 2026: every
  // quoted draft asked for a new sale price then)
  const ratesUnread = !!quoteErr
  const quotesUnread = ratesUnread && !jobs.some((j) => j.quote) // no quote at all was read, so "no quote yet" isn't known either
  const step = useCallback((j: Job) => stepOf(j, ratesUnread), [ratesUnread])
  const stores = useMemo(() => STORES.map((store) => {
    const open = jobs.filter((j) => j.store === store && OPEN.includes(j.status))
    const count = Object.fromEntries(ORDER.map((s) => [s, 0])) as Record<Step, number>
    for (const j of open) count[step(j)]++
    const items = sched.filter((i) => i.store === store)
    const plannedOn = (d: string) => items.filter((i) => i.date === d).length
    // Every open draft of the store in one list, whatever batch it came from, best first (Product Ideas × own results of
    // its type and price × season); weak competitor, a type that does badly here, out of season or priced far above what sells here = held: at the bottom, never ticked by itself (lib/launch-fit.ts, owner, 22 Dec 2026: "make that bulletproof")
    const ranks = rankLaunch({ store, items: open.map((j) => ({ id: j.id, title: titleOf(j), price: priceNow(j), idea: j.idea })), catalog: rankData?.catalog ?? null, prices: pricesOf(rankData?.listings, store), seasons: rankData?.seasons[store] ?? null, kinds: rankData?.kinds[store] ?? null, dates: scheduleFor(MARKET[store]), today })
    const sorted = open.slice().sort(byRank(ranks))
    // Ready: best first, mixed by type so the day's 10 aren't all one type (owner, 19 Dec 2026)
    const ready = mixedByRank(sorted.filter((j) => step(j) === "ready"), ranks)
    const good = ready.filter((j) => !ranks.get(j.id)?.hold)
    // Live before, a draft now: its own group, never ticked by itself (audit, 22 Dec 2026: a product the owner drafted by
    // hand came back as ready to go live, ticked)
    const back = sorted.filter((j) => step(j) === "was_live")
    // Ticks appear by themselves only when every check could run: Shopify, this store's season data, its sales and the quote prices
    const sure = checked && !shopErr.some((e) => e.startsWith(`${store}: `) || e.startsWith(`${store} prices: `)) && !ratesUnread && !!rankData && !!rankData.catalog && !rankData.missing.includes(store) && !rankData.noSeason.includes(store)
    const coming = ORDER.filter((st) => st !== "ready" && st !== "was_live").map((st) => ({ step: st, jobs: sorted.filter((j) => step(j) === st) })).filter((g) => g.jobs.length)
    const lastPlanned = items.map((i) => i.date).filter((d) => d >= today).sort().pop() || null
    // A batch planned now can't be live today: the next batch is needed from the first empty day from tomorrow on
    const emptyDays = week.slice(1).filter((d) => plannedOn(d) === 0)
    const liveToday = publishedToday[store] || 0
    // Put live in the last 7 days (was the importer's Live tab), newest first
    const weekAgo = Date.now() - 7 * 86400000
    const recent = jobs.filter((j) => j.store === store && j.status === "published" && j.published_at && Date.parse(j.published_at) >= weekAgo)
      .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)))
    // New listings live (owner, 17 Dec 2026: "add a counter how many new product listings we did per store live"):
    // listings from the Product Importer that are live now, all time
    const liveTotal = jobs.filter((j) => j.store === store && j.status === "published").length
    // Going live is a feed change: the day's places are also capped by the feed's 20% max (GMC Health counter)
    const room = feed[store] || null
    const left = Math.max(0, Math.min(limit - liveToday, room ? room.hardLeft : Infinity))
    return {
      store, open, count, ranks, ready, back, good, checked: sure, coming, recent, liveTotal, plannedOn, lastPlanned, emptyDays, liveToday, left, room,
      feedCapped: !!room && room.hardLeft < limit - liveToday, unquoted: ready.filter(noQuote).length,
      waiting: (waiting[store] || []).length, gaps: short[store]?.items || [], currency: STORE_CURRENCY[store] || "USD",
    }
  }), [jobs, sched, short, waiting, publishedToday, limit, today, week, rankData, feed, step, ratesUnread, checked, shopErr])

  const queue = useMemo(() => colQueue(jobs), [jobs]) // drafts the hourly job still has to sort, all stores
  const totals = useMemo(() => ({
    ready: stores.reduce((n, s) => n + s.count.ready, 0),
    price: stores.reduce((n, s) => n + s.count.price, 0),
    unquoted: stores.reduce((n, s) => n + s.unquoted, 0),
    coming: stores.reduce((n, s) => n + s.count.draft + s.count.check + s.count.writing + s.waiting, 0),
    live: stores.reduce((n, s) => n + s.liveToday, 0),
    live7: stores.reduce((n, s) => n + s.recent.length, 0),
    liveAll: stores.reduce((n, s) => n + s.liveTotal, 0),
    needBatch: stores.filter((s) => s.emptyDays.length > 0).length,
  }), [stores])

  // Put live (owner, 17 Dec 2026: "make putting live flawless"; 1 Jan 2027: "make it so i can leave this page"). The
  // confirm is on the page (the browser's own box cut the list off); the server does the rest as a job of its own, one per
  // store (api/listing-workflow/live): groups of 5, each product read back from Shopify. This page only shows the saved
  // progress, so it can be closed, and every other screen shows the same list.
  const [confirmFor, setConfirmFor] = useState<string | null>(null)
  const [liveRuns, setLiveRuns] = useState<LiveRun[]>([])
  const [starting, setStarting] = useState<string | null>(null) // sent to the server, no answer yet
  const [runsErr, setRunsErr] = useState(false)
  const goingLive = (store: string) => starting === store || liveRuns.some((r) => r.store === store && !r.finished)
  const anyLive = liveRuns.some((r) => !r.finished)
  runningRef.current = anyLive || !!starting
  const loadRuns = useCallback(async () => {
    try {
      const j = await fetch("/api/listing-workflow/live?fresh=1", { cache: "no-store" }).then((r) => r.json())
      if (!Array.isArray(j.runs)) throw new Error(j.error || "no list")
      setLiveRuns(j.runs as LiveRun[])
      setRunsErr(false)
    } catch { setRunsErr(true) } // not read = not known: what was on the page stays, and it is asked again
  }, [])
  useEffect(() => { loadRuns() }, [loadRuns])
  useLiveReload(() => { loadRuns() }) // started on another screen
  useEffect(() => {
    if (!anyLive) return
    const t = setInterval(loadRuns, 3000)
    return () => clearInterval(t)
  }, [anyLive, loadRuns])
  // A store that was going live and is done now: its list is read again, with new ticks
  const wasGoing = useRef<string[]>([])
  useEffect(() => {
    const done = wasGoing.current.filter((st) => !liveRuns.some((r) => r.store === st && !r.finished))
    wasGoing.current = liveRuns.filter((r) => !r.finished).map((r) => r.store)
    if (!done.length) return
    done.forEach(resetPicks)
    window.dispatchEvent(new Event("pnl-launch-changed"))
    load()
  }, [liveRuns]) // eslint-disable-line react-hooks/exhaustive-deps
  const postRun = (body: unknown) => fetch("/api/listing-workflow/live", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json())
  const runLive = async (store: string, list: Job[]) => {
    setConfirmFor(null)
    setMsg(null)
    setStarting(store)
    const items = list.map((j) => ({ id: j.id, title: titleOf(j), img: j.before?.images?.[0], price: priceNow(j) ?? null, again: wasLive(j) })) // live before, ticked by hand: the server asks for this
    const r = await postRun({ store, items }).catch(() => ({ error: "No answer from the server. If it did start, the progress shows here in a moment." }))
    if (r?.run) setLiveRuns((rs) => [...rs.filter((x) => x.store !== store), r.run as LiveRun])
    else { setMsg({ text: r?.error || "Not started. Try again.", error: true }); await loadRuns() }
    setStarting((x) => (x === store ? null : x))
  }
  const closeRun = (store: string) => {
    setLiveRuns((rs) => rs.filter((x) => x.store !== store))
    postRun({ store, close: true }).catch(() => {}) // not saved: it only shows again on the next visit
  }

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
    setMsg({ text: `${ok} ${action === "publish" ? "put live" : `Shopify draft${ok === 1 ? "" : "s"} made`}${fails.length ? `. Not done: ${fails.join(" · ")}` : "."}`, error: fails.length > 0 && !ok })
    setBusy(null)
    load()
  }
  const publish = (store: string, list: Job[]) => {
    if (!list.length || !checked || goingLive(store)) return
    setDeleteFor(null)
    setConfirmFor(store)
  }

  // Resync sale price: the quote price on these drafts, with the server's own checks (still DRAFT in Shopify, read back;
  // live products are never touched). A confirm lists every change first. One product at a time, so the list below shows
  // each price changing: before (read from Shopify) → after (read back) (owner, 17 Dec 2026: "show it changing the prices
  // and before and after").
  type PriceRow = { id: number; store: string; title: string; currency: string; live: boolean; before: number | null; beforeCmp: number | null; target: number | null; after: number | null; afterCmp: number | null; state: "waiting" | "setting" | "done" | "not"; note?: string }
  const [priceRun, setPriceRun] = useState<{ label: string; rows: PriceRow[]; finished: boolean } | null>(null)
  type PriceItem = { id: number; store: string; title: string; live: boolean; before: number | null; target: number | null }
  // Sets the quote price one product at a time (server: drafts, and live products put live before their quote with the
  // feed check), so the list shows each price changing
  const cur = (st: string) => STORE_CURRENCY[st] || "USD"
  const runPrices = async (key: string, label: string, items: PriceItem[]): Promise<boolean> => {
    if (!items.length) return false
    const lines = items.map((x, i) => `${i + 1}. ${x.store === label ? "" : `${storeLabel(x.store)}: `}${x.title.slice(0, 55)}${x.live ? " (live)" : ""}: ${money(x.before, cur(x.store))} → ${money(x.target, cur(x.store))}`).join("\n")
    const liveN = items.filter((x) => x.live).length
    if (!window.confirm(`Set USAdrop's quote price (28-32% COGS) on ${items.length === 1 ? "this product" : `these ${items.length} products`}?\n\n${lines}\n\n${liveN ? `${liveN} live: each is a price change in the feed, counted toward today's feed % (stops at the 20% max). ` : ""}Each price is read back from Shopify.`)) return false
    await setPrices(key, label, items, async (x) => {
      const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "quote_resync", apply: [x.id], only: [x.id] }) })
        .then((y) => y.json()).catch((e) => ({ error: String(e) }))
      const row = ((r?.rows || []) as { id: number; status: string; now_price: number | null; now_compare: number | null; new_price: number | null; after_price?: number | null; after_compare?: number | null; done?: string; error?: string }[]).find((y) => y.id === x.id)
      if (r?.error || !row) return { state: "not", note: r?.error || "not found in Shopify" }
      return {
        before: row.now_price, beforeCmp: row.now_compare, target: row.new_price ?? x.target,
        after: row.done ? row.after_price ?? null : row.now_price, afterCmp: row.done ? row.after_compare ?? null : row.now_compare,
        state: row.done || row.status === "matches the quote" ? "done" : "not",
        note: row.done ? `read back from Shopify${x.live ? " · counted in the feed %" : ""}` : row.status === "matches the quote" ? "already the quote price" : row.error || row.status,
      }
    })
    return true
  }
  // One product at a time, so the list shows each price changing
  const setPrices = async (key: string, label: string, items: PriceItem[], send: (x: PriceItem) => Promise<Partial<PriceRow>>) => {
    setBusy(key)
    setMsg(null)
    let rows: PriceRow[] = items.map((x) => ({ id: x.id, store: x.store, title: x.title, currency: cur(x.store), live: x.live, before: x.before, beforeCmp: null, target: x.target, after: null, afterCmp: null, state: "waiting" }))
    const put = (id: number, p: Partial<PriceRow>) => { rows = rows.map((r) => (r.id === id ? { ...r, ...p } : r)); setPriceRun({ label, rows, finished: false }) }
    setPriceRun({ label, rows, finished: false })
    for (const x of items) {
      put(x.id, { state: "setting" })
      put(x.id, await send(x))
    }
    setPriceRun({ label, rows, finished: true })
    setBusy(null)
    load()
  }
  // Set to 28-32%: drafts USAdrop hasn't quoted yet, to the price at 28-32% of the estimated COGS (owner, 28 Dec 2026: "the
  // prices should sync to 28-32% go make button to fix that"). A list on the page first, all ticked; the server's own price
  // step (still a draft and not quoted, one price for every size, read back). No feed change.
  const [bandFor, setBandFor] = useState<{ store: string; off: number[] } | null>(null) // off = unticked
  const setBand = (store: string, list: Job[]) => {
    setBandFor(null)
    return setPrices(`${store}|band`, store, list.map((j) => ({ id: j.id, store, title: titleOf(j), live: false, before: priceNow(j), target: estPriceFix(j)!.to })), async (x) => {
      const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "set_price", id: x.id, price: x.target }) })
        .then((y) => y.json()).catch((e) => ({ error: String(e) }))
      if (!r?.ok) return { state: "not", note: r?.error || "no answer from the server" }
      changeJobs((js) => js.map((y) => (y.id === x.id ? { ...y, price: r.price, shop_price: { min: r.price, max: r.price } } : y)))
      return { state: "done", before: r.old, after: r.price, afterCmp: r.compare_at, note: "read back from Shopify" }
    })
  }
  // Sort into collections: the pick first (Claude, from the store's own tag collections: one gender + one category), shown
  // in a confirm; then exactly those tags are added and the collections read back (the 17 Dec way for the 51 drafts).
  // Drafts only, so no feed change.
  const sortCols = async (key: string, store: string, list: Job[]) => {
    const ids = list.map((j) => String(j.shopify_product_id || "").split("/").pop()!).filter((x) => /^\d{6,}$/.test(x))
    if (!ids.length) return
    setBusy(key)
    setMsg({ text: `Picking collections for ${ids.length} draft${ids.length === 1 ? "" : "s"}…` })
    const post = (body: unknown) => fetch("/api/product-settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json()).catch((e) => ({ error: String(e) }))
    type Plan = { id: string; title: string; result: string; plan?: { want: string[]; tags: string[] } | { error: string } }
    const plans: Plan[] = []
    for (let i = 0; i < ids.length; i += 15) {
      const r = await post({ store, ids: ids.slice(i, i + 15), collections: true, dry: true })
      if (r?.error) { setMsg({ text: `Couldn't pick collections: ${r.error}`, error: true }); setBusy(null); return }
      plans.push(...((r.results || []) as Plan[]))
    }
    const ok = plans.filter((p) => p.plan && !("error" in p.plan) && p.plan.tags.length) as (Plan & { plan: { want: string[]; tags: string[] } })[]
    const bad = plans.filter((p) => !ok.includes(p as (typeof ok)[number]))
    if (!ok.length) { setMsg({ text: `No collection picked: ${bad.map((p) => `${p.title.slice(0, 40)}: ${p.result}`).join(" · ")}`, error: true }); setBusy(null); return }
    const lines = ok.map((p, i) => `${i + 1}. ${p.title.slice(0, 55)} → ${p.plan.want.join(", ")}`).join("\n")
    if (!window.confirm(`Put ${ok.length === 1 ? "this draft" : `these ${ok.length} drafts`} in ${storeLabel(store)} into these collections?\n\n${lines}${bad.length ? `\n\nNo pick for ${bad.length}: ${bad.map((p) => p.title.slice(0, 40)).join(", ")}` : ""}\n\nOnly the tags for these collections are added; the drafts stay drafts (no feed change). Shopify takes about 2 minutes to sort them.`)) { setMsg(null); setBusy(null); return }
    setMsg({ text: `Adding the tags to ${ok.length} draft${ok.length === 1 ? "" : "s"}…` })
    const done: { title: string; missing: string[]; error?: string }[] = []
    for (let i = 0; i < ok.length; i += 20) {
      const r = await post({ store, tags: ok.slice(i, i + 20).map((p) => ({ id: p.id, tags: p.plan.tags, want: p.plan.want })) })
      if (r?.error) { done.push(...ok.slice(i, i + 20).map((p) => ({ title: p.title, missing: p.plan.want, error: r.error }))); continue }
      done.push(...((r.results || []) as { title: string; missing: string[]; error?: string }[]))
    }
    const failed = done.filter((d) => d.error)
    const sorting = done.filter((d) => !d.error && d.missing.length)
    setMsg({
      text: `${done.length - failed.length} draft${done.length - failed.length === 1 ? "" : "s"} tagged${sorting.length ? `; Shopify is still sorting ${sorting.length} into ${Array.from(new Set(sorting.flatMap((d) => d.missing))).join(", ")} (about 2 minutes, then this page shows them as fine)` : ", collections read back from Shopify"}.${failed.length ? ` Not done: ${failed.map((d) => `${d.title.slice(0, 40)}: ${d.error}`).join(" · ")}` : ""}`,
      error: failed.length > 0 && failed.length === done.length,
    })
    setBusy(null)
    load()
  }
  const resyncPrices = (key: string, store: string, list: Job[]) =>
    runPrices(key, store, list.map((j) => ({ id: j.id, store, title: titleOf(j), live: false, before: priceNow(j), target: j.quote?.sale ?? null })))

  // Check all quotes: USAdrop's sheet read now, then every draft (and every product put live before its quote) compared
  // with its quote. Nothing changes until "Set … prices".
  type CheckRow = { id: number; store: string; title: string; live: boolean; now_price: number | null; new_price: number | null; status: string; error?: string }
  const [check, setCheck] = useState<{ rows: CheckRow[]; sheet: { quoted: number; no_stock: number; problems: string[] } | { error: string } | null; cogsError: string | null; askedError: string | null } | null>(null)
  const checkQuotes = async () => {
    setBusy("check")
    setMsg(null)
    const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "quote_resync", sheet: true }) })
      .then((x) => x.json()).catch((e) => ({ error: String(e) }))
    if (r?.error) setMsg({ text: `Couldn't check the quotes: ${r.error}`, error: true })
    else setCheck({ rows: (r.rows || []) as CheckRow[], sheet: r.sheet ?? null, cogsError: r.cogs_error || null, askedError: r.asked_error || null })
    setBusy(null)
    load()
  }
  // Ticks per store: the day's free places (10 a day) from the top of the ranking, never a held product, until the owner
  // changes them
  const [picks, setPicks] = useState<Record<string, number[]>>({})
  const [againPicks, setAgainPicks] = useState<Record<string, number[]>>({}) // ticked by hand in "Was live before"
  type StoreView = (typeof stores)[number]
  const idsOf = (list: Job[]) => list.map((j) => j.id)
  const pickedFor = (s: StoreView): number[] =>
    pickedIds({ ready: idsOf(s.ready), good: idsOf(s.good), back: idsOf(s.back.filter((j) => !backStop(j))), left: s.left, checked: s.checked, own: picks[s.store], again: againPicks[s.store] })
  const toggle = (s: StoreView, id: number) => {
    const cur = pickedFor(s)
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    const back = new Set(idsOf(s.back))
    if (back.has(id)) setAgainPicks((p) => ({ ...p, [s.store]: next.filter((x) => back.has(x)) }))
    else setPicks((p) => ({ ...p, [s.store]: next.filter((x) => !back.has(x)) }))
  }
  // Exactly these ticked, nothing by itself (Clear = none)
  const setTicks = (s: StoreView, ids: number[]) => {
    const back = new Set(idsOf(s.back))
    setPicks((p) => ({ ...p, [s.store]: ids.filter((x) => !back.has(x)) }))
    setAgainPicks((p) => ({ ...p, [s.store]: ids.filter((x) => back.has(x)) }))
  }
  const resetPicks = (store: string) => {
    const without = (p: Record<string, number[]>) => { const n = { ...p }; delete n[store]; return n }
    setPicks(without); setAgainPicks(without)
  }

  // Change the price of a draft that isn't quoted yet (owner, 19 Dec 2026: "make me be able to change pricing"). Click the
  // price, type, Enter: the Shopify draft gets it at the nearest 4.95/9.95 (one price for every size, compare-at at the
  // same % off, max 70%), read back from Shopify. The ranking doesn't use the price, so the list stays best first.
  // Edit / Delete a ready product (owner, 19 Dec 2026: "make me able to change the product in here also and still delete
  // also"): one panel open at a time, under its row. Delete archives the Shopify draft (restorable) and the listing leaves
  // the list; the server reads both back from Shopify.
  const [rowOpen, setRowOpen] = useState<{ id: number; mode: "edit" | "delete" } | null>(null)
  const [removing, setRemoving] = useState<number | null>(null)
  const archiveDraft = async (j: Job): Promise<string | null> => {
    const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "remove_draft", id: j.id }) })
      .then((x) => x.json()).catch(() => ({ error: "no answer from the server; the list is read again" }))
    if (!r || r.error) return String(r?.error || "no answer from the server; the list is read again")
    changeJobs((js) => js.map((x) => (x.id === j.id ? { ...x, status: "rejected" } : x)))
    setPicks((p) => (p[j.store] ? { ...p, [j.store]: p[j.store].filter((id) => id !== j.id) } : p))
    return null
  }
  const removeDraft = async (j: Job) => {
    setRemoving(j.id)
    const error = await archiveDraft(j)
    setRemoving(null)
    if (error) { setMsg({ text: `Not deleted: ${error}`, error: true }); return }
    setRowOpen(null)
    const text = `Deleted: ${titleOf(j)} (archived in Shopify; restore it there if needed)`
    setMsg({ text })
    dropQuotes(1).then((q) => { if (q.text) setMsg({ text: `${text} · ${q.text}`, error: q.error }) })
    window.dispatchEvent(new Event("pnl-launch-changed"))
  }
  // Delete N: every ticked product (owner, 22 Dec 2026: "make a delete all button for what i select"), after a confirm that
  // names each one. One at a time, the same step as the bin; what couldn't be deleted stays ticked, nothing new gets ticked.
  const [deleteFor, setDeleteFor] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<{ store: string; done: number; total: number } | null>(null)
  const deletingText = (d: { done: number; total: number }) => (d.done < d.total ? `Deleting ${d.done + 1} of ${d.total}…` : "Updating USAdrop's list…")
  const removeTicked = async (s: StoreView, list: Job[]) => {
    if (!list.length || busy || goingLive(s.store)) return
    setBusy(`delete:${s.store}`)
    setMsg(null)
    setRowOpen(null)
    setTicks(s, idsOf(list))
    const fails: string[] = []
    for (let i = 0; i < list.length; i++) {
      setDeleting({ store: s.store, done: i, total: list.length })
      const error = await archiveDraft(list[i])
      if (error) fails.push(`${titleOf(list[i]).slice(0, 40)}: ${error}`)
    }
    const ok = list.length - fails.length
    // USAdrop doesn't have to quote them any more (owner, 22 Dec 2026)
    if (ok) setDeleting({ store: s.store, done: list.length, total: list.length })
    const q = ok ? await dropQuotes(ok) : { text: "", error: false }
    setMsg({ text: `${ok} deleted${ok ? ` (archived in Shopify; restore ${ok === 1 ? "it" : "them"} there if needed)` : ""}${q.text ? ` · ${q.text}` : ""}${fails.length ? `. Not deleted: ${fails.join(" · ")}` : ""}`, error: fails.length > 0 || q.error })
    setDeleting(null)
    setDeleteFor(null)
    setBusy(null)
    window.dispatchEvent(new Event("pnl-launch-changed"))
    load()
  }
  const [priceEdit, setPriceEdit] = useState<{ id: number; value: string } | null>(null)
  const [priceSaving, setPriceSaving] = useState<number | null>(null)
  const [priceNote, setPriceNote] = useState<Record<number, { text: string; error?: boolean }>>({})
  const savePrice = async (j: Job, cur: string) => {
    const raw = Number(String(priceEdit?.value || "").replace(",", "."))
    if (!(raw > 0)) { setPriceNote((n) => ({ ...n, [j.id]: { text: "Type a price above 0", error: true } })); return }
    setPriceSaving(j.id)
    const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "set_price", id: j.id, price: raw }) })
      .then((x) => x.json()).catch((x) => ({ error: String(x) }))
    setPriceSaving(null)
    if (r?.error) { setPriceNote((n) => ({ ...n, [j.id]: { text: r.error, error: true } })); return }
    changeJobs((js) => js.map((x) => (x.id === j.id ? { ...x, price: r.price, shop_price: { min: r.price, max: r.price } } : x)))
    setPriceEdit(null)
    setPriceNote((n) => ({ ...n, [j.id]: { text: `${money(r.old, cur)} → ${money(r.price, cur)}${r.compare_at ? `, compare-at ${money(r.compare_at, cur)}` : ""} (read back from Shopify)` } }))
  }

  const shown = stores.filter((s) => storeF === "all" || s.store === storeF)

  // How many products a store has coming (being written, checked, drafted, priced or ready), in days of 10 a day
  // Not in stock at USAdrop never goes live (Becky, 17 Dec 2026: "if the product is out of stock, you can test other
  // products instead"), so it doesn't count as coming. Neither does a product that was live before.
  const supply = (s: StoreView) => {
    const n = s.open.filter((j) => step(j) !== "no_stock" && step(j) !== "was_live").length + s.waiting
    return { n, days: Math.floor(n / limit), tone: n < limit ? "red" : n < 2 * limit ? "amber" : "green" } as const
  }
  const TONE = { red: "#ff6961", amber: "#ff9f0a", green: "#30d158" }
  const needProducts = stores.filter((s) => supply(s).tone !== "green").length

  // Sale prices changing, one by one: before → after, both read from Shopify. In the store's own card, or on top for all stores
  const priceRunBox = priceRun && (() => {
    const set = priceRun.rows.filter((r) => r.state === "done").length
    const not = priceRun.rows.filter((r) => r.state === "not").length
    return (
      <div className="callout mb-3">
        <div className="flex items-center gap-3 mb-1">
          <span className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>
            {storeLabel(priceRun.label)}: sale prices {priceRun.finished ? "set" : "being set"} · {set} of {priceRun.rows.length} done{not ? ` · ${not} not changed` : ""}
          </span>
          <span className="flex-1" />
          {priceRun.finished && <button onClick={() => setPriceRun(null)} className="text-[11.5px]" style={{ color: "#64b5ff" }}>Close</button>}
        </div>
        <div className="grid text-[12px]" style={{ gridTemplateColumns: "minmax(0,1fr) auto auto auto auto" }}>
          {["Product", "Before", "", "After", ""].map((h, i) => <div key={i} className="py-1 pr-3 text-[11px]" style={{ color: "var(--text-dim)" }}>{h}</div>)}
          {priceRun.rows.map((r) => {
            const tone = r.state === "done" ? "#30d158" : r.state === "not" ? "#ff9f0a" : r.state === "setting" ? "#64b5ff" : "var(--text-dim)"
            const cmp = (c: number | null) => (c ? <span className="ml-1 line-through" style={{ color: "var(--text-dim)" }}>{money(c, r.currency)}</span> : null)
            return [
              <div key={`${r.id}t`} className="py-1 pr-3 truncate" style={{ color: "var(--text)", borderTop: "1px solid rgba(255,255,255,0.04)" }} title={r.title}>
                {r.store !== priceRun.label && <span style={{ color: "var(--text-dim)" }}>{storeLabel(r.store)} · </span>}{r.live && <span className="mr-1 px-1.5 rounded-full text-[10px]" style={{ background: "rgba(48,209,88,0.12)", color: "#30d158" }}>live</span>}{r.title}
              </div>,
              <div key={`${r.id}b`} className="py-1 pr-2 tabular-nums" style={{ color: "var(--text-muted)", borderTop: "1px solid rgba(255,255,255,0.04)" }}>{money(r.before, r.currency)}{cmp(r.beforeCmp)}</div>,
              <div key={`${r.id}a`} className="py-1 pr-2" style={{ color: "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.04)" }}>→</div>,
              <div key={`${r.id}n`} className="py-1 pr-3 tabular-nums font-semibold" style={{ color: r.state === "done" ? "var(--text)" : "var(--text-dim)", borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                {r.state === "done" ? <>{money(r.after, r.currency)}{cmp(r.afterCmp)}</> : r.state === "not" ? money(r.after ?? r.before, r.currency) : money(r.target, r.currency)}
              </div>,
              <div key={`${r.id}s`} className="py-1 text-[11.5px]" style={{ color: tone, borderTop: "1px solid rgba(255,255,255,0.04)" }} title={r.note || ""}>
                {r.state === "waiting" ? "waiting" : r.state === "setting" ? "setting in Shopify…" : r.state === "done" ? `✓ ${r.note}` : `not changed: ${(r.note || "").slice(0, 60)}`}
              </div>,
            ]
          })}
        </div>
      </div>
    )
  })()

  return (
    <PageShell
      title="Product Launch"
      breadcrumb="Front End → Product Launch"
      description="Per store: does it have enough products coming, what is each product still waiting for, and where you fix that. Every line links to the page that does it."
      actions={<Button size="sm" onClick={checkQuotes} disabled={!!busy} title="Reads USAdrop's quote sheet now, then lists every draft (and every product put live before its quote) whose price must change to the quote. Nothing changes until you set them.">{busy === "check" ? "Checking quotes…" : "Check all quotes"}</Button>}
    >
      <HeroCard ring={totals.live / (limit * stores.length)} title={`New listings from the Product Importer put live today. The ring is full at ${limit} in every store.`}
        kicker="New listings live today" value={loaded ? String(totals.live) : "…"} label={`of ${limit * stores.length} (max ${limit} per store)`}
        note={loaded ? `${totals.live7} in 7 days · ${totals.liveAll} live in all` : undefined}
        tiles={[
          { label: "Ready to go live", value: loaded && checked ? String(totals.ready) : "…", sub: "Shopify drafts with the right price", tone: totals.ready ? "green" : undefined },
          { label: "Ready, not quoted yet", value: loaded && checked && !quotesUnread ? String(totals.unquoted) : "…", sub: quotesUnread ? "USAdrop's quotes didn't load" : "can go live, price follows later", title: "They can go live now. Check all quotes sets USAdrop's price later." },
          { label: "Stores needing products", value: loaded && checked ? String(needProducts) : "…", sub: `fewer than ${2 * limit} coming (2 days of ${limit})`, tone: needProducts ? "amber" : undefined },
        ]} />
      <ResearchFlow />
      {/* Going live is a feed change (owner, 17 Dec 2026: "add this to product launch also since it counts as feed % change") */}
      <FeedLimitBar />
      <FeedGapLines />
      <FullProcess onChanged={load} coming={loaded && checked && !err && !sentErr ? Object.fromEntries(stores.map((s) => [s.store, supply(s).n])) : undefined} />
      {err && <Notice tone="error">Couldn&apos;t load: {err}. It retries by itself.{jobs.length > 0 && !checked ? " This is the list as it was saved; nothing can be changed until it is checked with Shopify." : ""}</Notice>}
      {loaded && !checked && !err && <Notice tone="info">Checking the drafts with Shopify. You can tick and change them as soon as that is done.</Notice>}
      {msg && <Notice tone={msg.error ? "error" : "success"}>{msg.text}</Notice>}
      {shopErr.length > 0 && <Notice tone="warning">Not everything could be checked with Shopify ({STORES.reduce((t, st) => t.split(st).join(storeLabel(st)), shopErr.join("; ")).slice(0, 200)}), so nothing is ticked by itself there. The page tries again.</Notice>}
      {loaded && quoteErr && <Notice tone="warning">USAdrop&apos;s quote prices couldn&apos;t be checked ({quoteErr.slice(0, 120)}), so nothing is ticked by itself. The page tries again.</Notice>}
      {loaded && costErr && !quoteErr && <Notice tone="warning">The 1688 prices behind Est. COGS couldn&apos;t be read, so every estimate is rough for now. The page tries again.</Notice>}
      {loaded && planErr && <Notice tone="warning">The batch plan didn&apos;t load ({planErr.slice(0, 120)}). The page tries again.</Notice>}
      {loaded && sentErr && <Notice tone="warning">Products sent to the Product Importer didn&apos;t load ({sentErr.slice(0, 120)}), so they may be missing from the counts. The page tries again.</Notice>}
      {salesMissing && <Notice tone="warning">{missingSalesText(rankData!.missing.map(storeLabel), "nothing is ticked by itself until they are complete")}</Notice>}
      {!!rankData?.noSeason.length && <Notice tone="warning">The season data of {rankData.noSeason.map(storeLabel).join(", ")} didn&apos;t load, so nothing is ticked by itself there. The page tries again.</Notice>}
      {!!rankData?.noPrices.length && <Notice tone="warning">Our prices in {rankData.noPrices.map(storeLabel).join(", ")} didn&apos;t load, so the order there doesn&apos;t count what sells at which price yet. The page tries again.</Notice>}
      {priceRun?.label === "All stores" && priceRunBox}
      {/* Check all quotes: what must change (before → after), what already has the quote price, what still waits */}
      {check && (() => {
        const change = check.rows.filter((r) => r.status === "change")
        const matches = check.rows.filter((r) => r.status === "matches the quote")
        const waitingQ = check.rows.filter((r) => r.status === "waiting for USAdrop's quote" || r.status === "no USAdrop quote")
        const noStock = check.rows.filter((r) => /not in stock/.test(r.status))
        const other = check.rows.filter((r) => !change.includes(r) && !matches.includes(r) && !waitingQ.includes(r) && !noStock.includes(r) && (r.error || !/not changed here/.test(r.status)))
        const sh = check.sheet
        return (
          <div className="callout mb-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-1">
              <span className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>
                Quotes checked · {change.length} price{change.length === 1 ? "" : "s"} to change · {matches.length} already at the quote · {waitingQ.length} still waiting for USAdrop
              </span>
              <span className="text-[11.5px]" style={{ color: sh && "error" in sh ? "#ff6961" : "var(--text-dim)" }}>
                {sh ? ("error" in sh ? `USAdrop's sheet couldn't be read: ${sh.error}` : `USAdrop's sheet read: ${sh.quoted} new quote${sh.quoted === 1 ? "" : "s"}${sh.no_stock ? `, ${sh.no_stock} not in stock` : ""}`) : ""}
              </span>
              <span className="flex-1" />
              {change.length > 0 && (
                <Button size="sm" variant="primary" disabled={!!busy} onClick={() => runPrices("check|set", "All stores", change.map((r) => ({ id: r.id, store: r.store, title: r.title, live: r.live, before: r.now_price, target: r.new_price }))).then((ran) => { if (ran) setCheck(null) })}>
                  {busy === "check|set" ? "Setting prices…" : `Set ${change.length} price${change.length === 1 ? "" : "s"}`}
                </Button>
              )}
              <button onClick={() => setCheck(null)} className="text-[11.5px]" style={{ color: "#64b5ff" }}>Close</button>
            </div>
            {change.map((r) => (
              <div key={r.id} className="flex items-center gap-3 py-1 text-[12px]" style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                <span className="w-28 flex-shrink-0 truncate" style={{ color: "var(--text-dim)" }}>{storeLabel(r.store)}</span>
                {r.live && <span className="px-1.5 rounded-full text-[10px] flex-shrink-0" style={{ background: "rgba(48,209,88,0.12)", color: "#30d158" }} title="Put live before USAdrop's quote: the new price counts toward the feed %">live</span>}
                <span className="truncate flex-1 min-w-0" style={{ color: "var(--text)" }} title={r.title}>{r.title}</span>
                <span className="tabular-nums flex-shrink-0" style={{ color: "var(--text-muted)" }}>{money(r.now_price, cur(r.store))} → <span className="font-semibold" style={{ color: "#64b5ff" }}>{money(r.new_price, cur(r.store))}</span></span>
              </div>
            ))}
            {noStock.length > 0 && (
              <div className="mt-1.5 text-[12px]" style={{ color: "#ff6961" }}>
                Not in stock at USAdrop ({noStock.length}): {noStock.map((r) => `${storeLabel(r.store)}: ${r.title.slice(0, 50)}${r.live ? " (live: put it back to draft)" : ""}`).join(" · ")}
              </div>
            )}
            {other.length > 0 && (
              <div className="mt-1 text-[11.5px]" style={{ color: "#ff9f0a" }}>
                Couldn&apos;t check: {other.map((r) => `${r.title.slice(0, 40)}: ${r.error || r.status}`).join(" · ").slice(0, 400)}
              </div>
            )}
            {check.cogsError && <div className="mt-1 text-[11.5px]" style={{ color: "#ff9f0a" }}>Cost not updated: {check.cogsError.slice(0, 300)}. Check all quotes tries again.</div>}
            {check.askedError && <div className="mt-1 text-[11.5px]" style={{ color: "#ff9f0a" }}>New products not put on Ready for Quotation: {check.askedError.slice(0, 300)}. Check all quotes tries again.</div>}
            {sh && !("error" in sh) && sh.problems.length > 0 && <div className="mt-1 text-[11.5px]" style={{ color: "#ff9f0a" }}>In USAdrop&apos;s sheet: {sh.problems.join(" · ").slice(0, 400)}</div>}
          </div>
        )
      })()}
      {!loaded && <Notice tone="info">Loading the stores…</Notice>}

      {/* One store or all of them; the number = ready to go live */}
      <div className="mb-4">
        <SlidingTabs label="Store" value={storeF} onChange={setStoreF} tabs={[{ value: "all", label: "All stores", count: loaded && checked ? totals.ready : undefined, title: "Ready to go live" },
          ...stores.map((st) => ({ value: st.store as string, label: storeLabel(st.store), count: loaded && checked ? st.ready.length : undefined, title: checked ? `${st.ready.length} ready to go live` : "Ready to go live: checking Shopify" }))]} />
      </div>

      {/* One card per store: how much is coming, what each product still needs (with the page that fixes it), go live */}
      {loaded && (checked || jobs.length > 0) && shown.map((s) => {
        const picked = pickedFor(s)
        const sel = [...s.ready, ...s.back].filter((j) => picked.includes(j.id))
        const today = picked.slice(0, s.left) // more ticked than may go live today: the first ones ticked
        const pub = sel.filter((j) => today.includes(j.id))
        const priceAll = s.open.filter((j) => step(j) === "price")
        const sup = supply(s)
        const top = s.checked ? Math.min(s.left, s.good.length) : 0
        const held = s.ready.length - s.good.length
        const comingN = s.coming.reduce((n, g) => n + g.jobs.length, 0)
        const store = encodeURIComponent(s.store)
        const link = { color: "#64b5ff" }
        const go = (href: string, label: string) => (
          <Button size="sm" variant="ghost" href={href}>{label} →</Button>
        )

        // Owner, 17 Dec 2026 ("fix this its confusing": "Running low · 10 coming", "Only 10 products coming: plan a new batch" and
        // "10 ready to go live" read as three different groups): say it in days, and add the batch right there (card header)
        const supplyText = !sup.n ? "Nothing left to put live" : sup.days === 0 ? `${sup.n} product${sup.n === 1 ? "" : "s"} left, not a full day` : `${sup.days} day${sup.days === 1 ? "" : "s"} of products left`
        const supplyTip = !sup.n ? `Nothing left to put live: add a batch of ${limit}` : sup.n < limit ? `Only ${sup.n} product${sup.n === 1 ? "" : "s"} left, not a full day of ${limit}: add a batch` : sup.tone !== "green" ? `Only 1 day of products left (${sup.n}): add a batch so the store keeps going` : `${sup.n} products coming, ${limit} a day`

        // What to fix, in the order of the flow (hover: the step in the bar at the top)
        const todo: { n: number; text: string; tip?: string; step: number; color: string; act: ReactNode }[] = []
        if (s.waiting + s.count.writing + s.count.check + s.count.error > 0) todo.push({ n: s.waiting + s.count.writing + s.count.check + s.count.error, step: 5, color: s.count.error ? "#ff6961" : "var(--text)", text: `to write or check${s.count.error ? ` (${s.count.error} with an error)` : ""}`, act: go("/product-importer?tab=listings&stage=review", "Product Importer") })
        if (s.count.draft) todo.push({ n: s.count.draft, step: 5, color: "#64b5ff", text: "approved, no Shopify draft yet", tip: "Open the Product Importer to see why.", act: go("/product-importer?tab=listings&stage=approved", "Product Importer") })
        // The rest goes by the status and price in Shopify itself
        if (checked && s.unquoted && !quotesUnread) todo.push({ n: s.unquoted, step: 6, color: "#ff9f0a", text: s.unquoted === s.ready.length ? "ready without a USAdrop quote (all of them)" : `of the ${s.ready.length} ready have no USAdrop quote`, tip: "They can still go live now; the price changes when USAdrop quotes.", act: go(`/quotations?tab=new&store=${store}`, "Ready for Quotation") })
        const unsorted = s.open.filter((j) => colMissing(j).length > 0)
        const cols = colTodo(unsorted.map((j) => j.cols!), queue)
        if (checked && unsorted.length) todo.push({ n: unsorted.length, step: 5, color: cols.stuck ? "#ff6961" : "#64b5ff", text: cols.text, tip: cols.tip, act: (
          <Button size="sm" onClick={() => sortCols(`${s.store}|cols`, s.store, unsorted)} disabled={!!busy}>{busy === `${s.store}|cols` ? "Sorting…" : "Sort into collections"}</Button>
        ) })
        const band = s.ready.filter((j) => noQuote(j) && !!estPriceFix(j))
        if (checked && band.length) todo.push({ n: band.length, step: 6, color: "#ff9f0a", text: "not priced at 28-32% COGS (estimate)", tip: "No USAdrop quote yet, so this goes by the estimated COGS next to each product. Shows every new price first.", act: (
          <Button size="sm" onClick={() => { setConfirmFor(null); setDeleteFor(null); setBandFor({ store: s.store, off: [] }) }} disabled={!!busy || goingLive(s.store) || bandFor?.store === s.store}>{busy === `${s.store}|band` ? "Setting prices…" : "Set to 28-32%"}</Button>
        ) })
        if (checked && s.count.no_stock) todo.push({ n: s.count.no_stock, step: 4, color: "#ff6961", text: "not in stock at USAdrop", tip: "They won't go live: plan other products instead.", act: go(`/opportunities?plan=${store}`, "Product Ideas") })
        if (checked && s.count.price) todo.push({ n: s.count.price, step: 7, color: "#64b5ff", text: "quoted: the quote price is being set", tip: "USAdrop priced it. The draft gets this price by itself within the hour; the button does it now.", act: (
          <Button size="sm" onClick={() => resyncPrices(`${s.store}|price`, s.store, priceAll)} disabled={!!busy}>{busy === `${s.store}|price` ? "Setting prices…" : "Resync sale price"}</Button>
        ) })

        return (
        <section key={s.store} className="glass rounded-2xl spot card-pad mb-4" {...spotlight} aria-label={storeLabel(s.store)}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 mb-4">
            <ProgressRing value={s.liveToday / limit} size={50} stroke={5} color={s.liveToday >= limit ? "#30d158" : "#4da3ff"} track="rgba(255,255,255,0.08)">
              <span className="text-[14px] font-semibold tabular-nums" style={{ color: "var(--text)" }} title={`${s.liveToday} of ${limit} new listings live today`}>{s.liveToday}</span>
            </ProgressRing>
            <div className="min-w-0 flex-1 basis-[220px]">
              <h3 className="text-[17px] font-medium tracking-[-0.015em]" style={{ color: "var(--text)" }}>{storeLabel(s.store)}</h3>
              <div className="text-[12.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>
                <span title="New listings from the Product Importer put live in this store: today, the last 7 days, and all that are live now">{s.liveToday} of {limit} live today · {s.recent.length} in 7 days · {s.liveTotal} in all</span>
                {s.room && <> · <span title={`Feed changes today in ${storeLabel(s.store)} (going live, price, title, draft, image and size-setting changes on live products). Target ${s.room.pct}% = ${s.room.limit} products, never over ${s.room.hardPct}% = ${s.room.hard}.`} style={{ color: s.room.used >= s.room.hard ? "#ff6961" : s.room.used >= s.room.limit ? "#ff9f0a" : undefined }}>feed {s.room.used} of {s.room.limit} ({s.room.pct}%), max {s.room.hard}</span></>}
              </div>
            </div>
            {!checked ? <div className="text-[13px]" style={{ color: "var(--text-dim)" }}>Checking Shopify…</div> : <div className="flex items-center gap-4 max-sm:w-full max-sm:justify-between" title={supplyTip}>
              <div className="sm:text-right">
                <div className="text-[13px] inline-flex items-center gap-2" style={{ color: "var(--text)" }}><span className="w-1.5 h-1.5 rounded-full" style={{ background: TONE[sup.tone] }} />{supplyText}</div>
                {sup.n > 0 && <div className="text-[12px] mt-0.5" style={{ color: "var(--text-dim)" }}>{s.ready.length} ready{sup.n - s.ready.length > 0 ? ` + ${sup.n - s.ready.length} in the works` : ""}</div>}
              </div>
              {sup.tone !== "green" && <Button size="sm" onClick={() => window.dispatchEvent(new CustomEvent("pnl-fullprocess-store", { detail: s.store }))}>Add a batch</Button>}
            </div>}
          </div>

          {/* To do */}
          {todo.length > 0 ? (
            <div className="fix-grid mb-4">
              {todo.map((t, i) => (
                <div key={i}>
                  <span className="fix-count" style={{ color: t.color }}>{t.n}</span>
                  <span className="flex-1 min-w-0" style={{ color: "var(--text)" }} title={`${t.tip ? `${t.tip}\n` : ""}Step ${t.step} in the bar at the top`}>{t.text}</span>
                  {t.act}
                </div>
              ))}
            </div>
          ) : checked && !s.ready.length ? (
            <div className="text-[12.5px] mb-2" style={{ color: "var(--text-dim)" }}>Nothing to fix.</div>
          ) : null}
          {/* The new prices, before anything changes: untick what should keep its price */}
          {bandFor?.store === s.store && band.length > 0 && (() => {
            const on = band.filter((j) => !bandFor.off.includes(j.id))
            return (
              <div className="mb-4 callout">
                <div className="text-[13px] font-semibold mb-1" style={{ color: "var(--text)" }}>Set {on.length === 1 ? "this price" : `these ${on.length} prices`} in {storeLabel(s.store)}?</div>
                {band.map((j) => {
                  const f = estPriceFix(j)!
                  const ticked = !bandFor.off.includes(j.id)
                  return (
                    <div key={j.id} className="flex items-center gap-2 py-0.5 text-[12px]" style={{ opacity: ticked ? 1 : 0.5 }}>
                      <PickBox on={ticked} disabled={!!busy} label={`Set the price of "${titleOf(j)}"`}
                        onChange={() => setBandFor((b) => (b ? { ...b, off: ticked ? [...b.off, j.id] : b.off.filter((x) => x !== j.id) } : b))} />
                      <span className="truncate flex-1 min-w-0" style={{ color: "var(--text)" }} title={titleOf(j)}>{titleOf(j)}</span>
                      <span className="tabular-nums flex-shrink-0 max-sm:hidden" title="Estimated COGS as a share of the price: now and after" style={{ color: "var(--text-dim)" }}>{Math.round(f.pct)}% → {Math.round(f.newPct)}%</span>
                      <span className="tabular-nums flex-shrink-0 text-right min-w-[118px]" style={{ color: "var(--text-muted)" }}>{money(f.from, s.currency)} → <b className="font-semibold" style={{ color: "var(--text)" }}>{money(f.to, s.currency)}</b></span>
                    </div>
                  )
                })}
                <div className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>Based on the estimated COGS, not a quote: USAdrop&apos;s quote sets the final price. Drafts only, so no feed change.</div>
                <div className="mt-2 flex items-center gap-2">
                  <Button size="sm" variant="primary" onClick={() => setBand(s.store, on)} disabled={!!busy || goingLive(s.store) || !on.length}>Yes, set {on.length}</Button>
                  <button onClick={() => setBandFor(null)} className="text-[12px]" style={link}>Cancel</button>
                </div>
              </div>
            )
          })()}
          {priceRun?.label === s.store && priceRunBox}

          {/* Live progress, per product: waiting → going live → live (read back) or not done, with the reason */}
          {liveRuns.filter((r) => r.store === s.store).map((liveRun) => {
            const { ok, bad } = countRun(liveRun)
            const C = { waiting: "var(--text-dim)", going: "#64b5ff", live: "#30d158", failed: "#ff6961" } as const
            const L = { waiting: "Waiting", going: "Going live…", live: "Live", failed: "Not done" } as const
            return (
              <div key={liveRun.store} className="mb-4 callout">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mb-1">
                  <span className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>
                    {liveRun.finished ? `${ok} of ${liveRun.items.length} live${bad ? ` · ${bad} not done` : ""}` : `Putting live: ${ok + bad} of ${liveRun.items.length} done…`}
                  </span>
                  {!liveRun.finished && <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{runsErr ? "Progress not read just now, asking again." : "You can leave this page, it goes on by itself."}</span>}
                  <span className="flex-1" />
                  {liveRun.finished && <button onClick={() => closeRun(s.store)} className="text-[11.5px]" style={link}>Close</button>}
                </div>
                <div className="flex h-[5px] rounded-full overflow-hidden my-2" style={{ background: "rgba(255,255,255,0.08)" }} aria-hidden>
                  <div style={{ width: `${(ok / liveRun.items.length) * 100}%`, background: "#30d158", transition: "width .4s" }} />
                  <div style={{ width: `${(bad / liveRun.items.length) * 100}%`, background: "#ff6961", transition: "width .4s" }} />
                </div>
                {liveRun.items.map((x) => (
                  <div key={x.id} className="flex items-start gap-2 py-1 text-[12px]" style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                    {x.img ? <img src={x.img} alt="" className="w-7 h-7 rounded object-cover flex-shrink-0" /> : <div className="w-7 h-7 rounded flex-shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />}
                    <div className="min-w-0 flex-1">
                      <div className="truncate" style={{ color: "var(--text)" }} title={x.title}>{x.title}</div>
                      {x.detail && <div className="text-[11px]" style={{ color: x.state === "failed" ? "#ff6961" : "var(--text-muted)" }}>{x.detail}</div>}
                    </div>
                    <span className="px-2 py-px rounded-full text-[10.5px] font-medium flex-shrink-0" style={{ background: `${x.state === "waiting" ? "rgba(255,255,255,0.06)" : `${C[x.state]}1f`}`, color: C[x.state] }}>{L[x.state]}</span>
                  </div>
                ))}
              </div>
            )
          })}
          {/* Go live today */}
          {(s.ready.length > 0 || s.back.length > 0) && (
            <div>
              {(() => {
                const head = (
                  <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <span className="text-[14.5px] font-medium" style={{ color: "var(--text)" }}>{checked ? `${s.ready.length} ready to go live` : `${s.ready.length} draft${s.ready.length === 1 ? "" : "s"} as last saved`}</span>
                    <span className="text-[12px]" style={{ color: "var(--text-dim)" }} title={"Best first, all open drafts of this store together, whatever batch they came from.\nScore = how strong the competitor is (visits, growth, its bestseller place) × this store's own results for the type (men and women apart) and for this price × searches for this kind of product. Hover a label for the numbers.\nHeld (red label, at the bottom): a type with ROAS under 1.8 here, a weak competitor, out of season (also Halloween and Christmas items), season over, or a price over 2x the highest price sold here in 30 days, before discount. Never ticked by itself; you can still tick it.\nMixed: each next product of a type that's already higher up counts ×0.6 per earlier one, so the day's 10 spread over types."}>
                      {!checked ? "checking Shopify…" : !s.left ? (s.feedCapped ? `The feed's ${s.room?.hardPct}% max is reached today. The next ones can go tomorrow.` : `Today's ${limit} are live. The next ones can go tomorrow.`) : `best first · max ${s.left} today${s.feedCapped ? " (feed max)" : ""}`}{checked && held > 0 ? ` · ${held} held (red label)` : ""}
                    </span>
                    {s.left > 0 && top > 0 && picks[s.store] && <button onClick={() => resetPicks(s.store)} disabled={!!busy} className="text-[12px] disabled:opacity-40" style={link}>Tick the top {top}</button>}
                    {picked.length > 0 && <button onClick={() => setTicks(s, [])} disabled={!!busy} className="text-[12px] disabled:opacity-40" style={link}>Clear</button>}
                  </span>
                )
                // The one selection bar for the ticked products (owner, 17 Dec 2026: "all same buttons but different places")
                return (
                  <SelectionBar count={picked.length} className="mb-1 !px-4 !rounded-[14px]" left={head}>
                    {s.left > 0 && <Button size="sm" variant="primary" onClick={() => publish(s.store, pub)} disabled={goingLive(s.store) || !!deleting || !pub.length || confirmFor === s.store || busy === `${s.store}|band`}
                      title={!pub.length ? "Tick the products to put live" : sel.length > pub.length ? `${s.left} may still go live today: the first ${pub.length} you ticked` : ""}>
                      {goingLive(s.store) ? "Putting live…" : `Put ${pub.length} live`}
                    </Button>}
                    <Button size="sm" variant="danger" onClick={() => { setConfirmFor(null); setDeleteFor(s.store) }} disabled={!!busy || goingLive(s.store) || !sel.length || deleteFor === s.store}
                      title={!sel.length ? "Tick the products to delete" : "Asks first. The Shopify drafts are archived, so you can restore them there"}>
                      {deleting?.store === s.store ? deletingText(deleting) : `Delete ${sel.length}`}
                    </Button>
                  </SelectionBar>
                )
              })()}
              {deleteFor === s.store && (sel.length > 0 || deleting?.store === s.store) && (
                <div className="mt-2 callout">
                  <div className="text-[13px] font-semibold mb-1" style={{ color: "var(--text)" }}>{deleting ? deletingText(deleting) : `Delete ${sel.length === 1 ? "this product" : `these ${sel.length} products`} from ${storeLabel(s.store)}?`}</div>
                  {sel.map((j, i) => (
                    <div key={j.id} className="flex items-center gap-2 py-0.5 text-[12px]">
                      <span className="w-5 text-right tabular-nums flex-shrink-0" style={{ color: "var(--text-dim)" }}>{i + 1}.</span>
                      <span className="truncate flex-1 min-w-0" style={{ color: "var(--text)" }} title={titleOf(j)}>{titleOf(j)}</span>
                      {wasLive(j) && <span className="px-2 py-px rounded-full text-[10.5px] flex-shrink-0" style={LABEL.orange} title="It was live before and was put back to draft">Was live before</span>}
                      <span className="tabular-nums flex-shrink-0" style={{ color: "var(--text-muted)" }}>{money(priceNow(j), s.currency)}</span>
                    </div>
                  ))}
                  <div className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>They leave this list and Ready for Quotation (USAdrop doesn&apos;t have to quote them), and the Shopify drafts are archived (you can restore them in Shopify). Not a feed change.</div>
                  <div className="mt-2 flex items-center gap-2">
                    <Button size="sm" variant="danger" onClick={() => removeTicked(s, sel)} disabled={!!busy || goingLive(s.store)}>{deleting ? "Deleting…" : `Yes, delete ${sel.length}`}</Button>
                    {!deleting && <button onClick={() => setDeleteFor(null)} className="text-[12px]" style={link}>Cancel</button>}
                  </div>
                </div>
              )}
              {/* The confirm, on the page: every product, its price and quote, the day's limits (owner, 17 Dec 2026:
                  the browser's own box cut the list off) */}
              {confirmFor === s.store && pub.length > 0 && (() => {
                const unq = pub.filter(noQuote).length
                const offBand = pub.filter((j) => noQuote(j) && !!estPriceFix(j)).length
                const room = s.room
                return (
                  <div className="mt-2 callout">
                    <div className="text-[13px] font-semibold mb-1" style={{ color: "var(--text)" }}>Put {pub.length === 1 ? "this product" : `these ${pub.length} products`} live in {storeLabel(s.store)}?</div>
                    {pub.map((j, i) => (
                      <div key={j.id} className="flex items-center gap-2 py-0.5 text-[12px]">
                        <span className="w-5 text-right tabular-nums flex-shrink-0" style={{ color: "var(--text-dim)" }}>{i + 1}.</span>
                        <span className="truncate flex-1 min-w-0" style={{ color: "var(--text)" }} title={titleOf(j)}>{titleOf(j)}</span>
                        {s.ranks.get(j.id)?.hold && <span className="px-2 py-px rounded-full text-[10.5px] flex-shrink-0" style={LABEL.red} title={s.ranks.get(j.id)?.hold || ""}>{s.ranks.get(j.id)?.why[0]?.tag}</span>}
                        {wasLive(j) && <span className="px-2 py-px rounded-full text-[10.5px] flex-shrink-0" style={LABEL.orange} title="It was live before and was put back to draft">Was live before</span>}
                        {noQuote(j) && <span className="px-2 py-px rounded-full text-[10.5px] flex-shrink-0" style={LABEL.orange}>{quotesUnread ? "Quote not checked" : "No quote yet"}</span>}
                        {noQuote(j) && <EstCost job={j} currency={s.currency} />}
                        <span className="tabular-nums flex-shrink-0" style={{ color: "var(--text-muted)" }}>{money(priceNow(j), s.currency)}</span>
                      </div>
                    ))}
                    <div className="mt-1.5 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                      {unq ? `${unq} not quoted by USAdrop yet: they go live at the price above; Check all quotes sets the quote price once USAdrop answers (a price change, counted in the feed %). ` : ""}
                      {offBand ? `${offBand} not at 28-32% COGS (estimate): Set to 28-32% above fixes the price first. ` : ""}
                      Going live counts toward today&apos;s feed changes{room ? ` (now ${room.used} of ${room.limit}, max ${room.hard})` : ""}. Max {limit} per store per day. Each one is read back from Shopify: it only counts as live when Shopify says active.
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <Button size="sm" variant="primary" onClick={() => runLive(s.store, pub)} disabled={goingLive(s.store)}>Yes, put {pub.length} live</Button>
                      <button onClick={() => setConfirmFor(null)} className="text-[12px]" style={link}>Cancel</button>
                    </div>
                  </div>
                )
              })()}
              <div>
                {s.ready.map((j, i) => {
                  const on = picked.includes(j.id)
                  const full = !on && picked.length >= s.left
                  const locked = !!busy || goingLive(s.store)
                  return (
                    <div key={j.id} className="todo-row">
                    <div className="flex flex-wrap md:flex-nowrap items-center gap-x-3 gap-y-1 py-2 text-[13px]">
                      <PickBox on={on} disabled={locked} onChange={() => toggle(s, j.id)} label={`Select "${titleOf(j)}"`}
                        title={full ? (s.left ? `Today's ${s.left} are ticked already: untick one to put this live, or tick it to delete it` : "Nothing more can go live today: tick it to delete it") : "Tick it to put it live today or to delete it"} />
                      <span className="w-4 text-right tabular-nums text-[11.5px] flex-shrink-0" style={{ color: "var(--text-dim)" }}>{i + 1}</span>
                      <ZoomThumb images={j.before?.images} more={() => photosOf(j.id)} title={titleOf(j)} size="w-11 h-11 !rounded-[10px]" />
                      <div className="min-w-0 flex-1 basis-[55%] md:basis-0">
                        <div className="text-[13.5px] line-clamp-2 md:line-clamp-1" style={{ color: "var(--text)" }} title={titleOf(j)}>{titleOf(j)}</div>
                        {/* Every label on one line under the title: why it ranks here, its price, its collection, the competitor */}
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          {(s.ranks.get(j.id)?.why || []).map((w, k) => (
                            <span key={k} title={`${w.text}${w.tip ? `\n${w.tip}` : ""}`} className="px-2 py-px rounded-full text-[10.5px]"
                              style={LABEL[w.tone]}>{w.tag}</span>
                          ))}
                          <ColLabel job={j} queue={queue} />
                          {/* Ready = the Shopify draft has USAdrop's quote price (read from Shopify on this load), or no quote yet */}
                          {ratesUnread && (quotesUnread || j.quote?.status === "quoted") ? (
                            <span className="px-2 py-px rounded-full text-[10.5px]" style={LABEL.orange} title={`USAdrop's quote price couldn't be read: ${quoteErr}. Put live checks it again before anything goes live.`}>Quote price not checked</span>
                          ) : noQuote(j) ? (
                            <span className="px-2 py-px rounded-full text-[10.5px]" style={LABEL.orange}
                              title={`Not quoted by USAdrop yet: it goes live at the price it has now${j.shop_price ? ` (${money(j.shop_price.min, s.currency)}, read from Shopify)` : ""}. Once USAdrop answers, Check all quotes sets the quote price (28-32% COGS); on a live product that counts toward the feed %.`}>
                              No quote yet
                            </span>
                          ) : checked && <span className="px-2 py-px rounded-full text-[10.5px]" style={j.shop_price ? LABEL.green : LABEL.orange}
                            title={`USAdrop quote $${j.quote?.unit_usd ?? "?"} → sale price ${money(j.quote?.sale, s.currency)} (${j.quote?.cogs_pct ?? "?"}% COGS).\n${j.shop_price ? `The Shopify draft has ${money(j.shop_price.min, s.currency)} (read from Shopify on this load).` : "Shopify couldn't be read just now: this is the price the dashboard last set."}`}>
                            {j.shop_price ? "USAdrop price" : "USAdrop price (not read from Shopify)"}
                          </span>}
                          {noQuote(j) && <EstCost job={j} currency={s.currency} />}
                          <span className="md:ml-1"><From job={j} /></span>
                          <WhyStore job={j} />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 ml-auto">
                      {priceNote[j.id] && priceEdit?.id !== j.id && <span className="text-[11px] flex-shrink-0 max-w-[260px] truncate" title={priceNote[j.id].text} style={{ color: priceNote[j.id].error ? "#ff6961" : "#30d158" }}>{priceNote[j.id].error ? priceNote[j.id].text : "Saved"}</span>}
                      {noQuote(j) && priceEdit?.id === j.id ? (
                        <span className="flex items-center gap-1 flex-shrink-0">
                          <input autoFocus inputMode="decimal" value={priceEdit.value} disabled={priceSaving === j.id}
                            onChange={(e) => setPriceEdit({ id: j.id, value: e.target.value })}
                            onKeyDown={(e) => { if (e.key === "Enter") savePrice(j, s.currency); if (e.key === "Escape") setPriceEdit(null) }}
                            className="w-[72px] px-1.5 py-0.5 rounded text-[12px] tabular-nums" style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.15)", color: "var(--text)" }} />
                          {(() => { const v = Number(priceEdit.value.replace(",", ".")); return v > 0 && Math.abs(near495(v) - v) >= 0.005 ? <span className="text-[11px] tabular-nums" style={{ color: "var(--text-dim)" }} title="Prices end in 4.95 or 9.95, the nearest one">→ {money(near495(v), s.currency)}</span> : null })()}
                          <Button size="sm" onClick={() => savePrice(j, s.currency)} disabled={priceSaving === j.id}>{priceSaving === j.id ? "Saving…" : "Save"}</Button>
                          <button onClick={() => setPriceEdit(null)} disabled={priceSaving === j.id} className="text-[11.5px]" style={link}>Cancel</button>
                        </span>
                      ) : noQuote(j) ? (
                        <button onClick={() => { setPriceEdit({ id: j.id, value: priceNow(j) != null ? Number(priceNow(j)).toFixed(2) : "" }); setPriceNote((n) => { const c = { ...n }; delete c[j.id]; return c }) }}
                          disabled={!checked || goingLive(s.store)} className="text-[14px] font-medium flex-shrink-0 tabular-nums underline decoration-dotted decoration-1 underline-offset-4 disabled:opacity-40"
                          style={{ color: "var(--text)" }} title="Change the price: saved on the Shopify draft at the nearest 4.95/9.95, every size the same price, compare-at at the same % off (max 70%), read back from Shopify. Not a feed change (it's a draft).">
                          {money(priceNow(j), s.currency)}
                        </button>
                      ) : <span className="text-[14px] font-medium flex-shrink-0 tabular-nums" style={{ color: "var(--text)" }} title="USAdrop quoted it: the quote sets the price (28-32% COGS)">{money(priceNow(j), s.currency)}</span>}
                      <span className="flex items-center -mr-1.5">
                        {j.shopify_admin_url && <a href={j.shopify_admin_url} target="_blank" rel="noreferrer" className="row-icon" title="Open the draft in Shopify" aria-label="Open the draft in Shopify"><LineIcon name="open" /></a>}
                        <button type="button" onClick={() => setRowOpen(rowOpen?.id === j.id && rowOpen.mode === "edit" ? null : { id: j.id, mode: "edit" })} disabled={locked} className="row-icon" aria-label="Edit" title="Edit the title, description and key features (in the Shopify draft too)"><LineIcon name="edit" /></button>
                        <button type="button" onClick={() => setRowOpen(rowOpen?.id === j.id && rowOpen.mode === "delete" ? null : { id: j.id, mode: "delete" })} disabled={locked} className="row-icon" data-danger aria-label="Delete" title="Delete: take it off this list. The Shopify draft is archived (you can restore it in Shopify)"><LineIcon name="trash" /></button>
                      </span>
                      </div>
                    </div>
                    {rowOpen?.id === j.id && rowOpen.mode === "edit" && (
                      <DraftEditor job={j} onCancel={() => setRowOpen(null)}
                        onSaved={(r) => { changeJobs((js) => js.map((x) => (x.id === j.id ? { ...x, after: r.after && { title: r.after.title } } : x))); setRowOpen(null); setMsg({ text: `Saved in the Shopify draft (read back): ${r.after?.title || ""}` }) }} />
                    )}
                    {rowOpen?.id === j.id && rowOpen.mode === "delete" && (
                      <div className="mb-2 md:ml-[46px] callout text-[12.5px] flex flex-wrap items-center gap-2">
                        <span style={{ color: "var(--text)" }}>Delete this product? The Shopify draft is archived (you can restore it in Shopify) and it leaves this list and Ready for Quotation.</span>
                        <Button size="sm" onClick={() => removeDraft(j)} disabled={removing === j.id}>{removing === j.id ? "Deleting…" : "Yes, delete"}</Button>
                        <button onClick={() => setRowOpen(null)} disabled={removing === j.id} className="text-[12px]" style={link}>Cancel</button>
                      </div>
                    )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* The products themselves, per step (folded away) */}
          <div className={s.ready.length || s.back.length ? "mt-1" : ""}>
          {/* Live before, a draft now (drafted by hand or by Product Actions): only a tick here puts one live again */}
          {s.back.length > 0 && (
            <FoldLine title="Was live before, now a draft: never ticked by itself" count={s.back.length} color={STEP.was_live.color}>
              {s.back.map((j) => {
                const on = picked.includes(j.id)
                const stop = backStop(j)
                const quotePrice = !stop && needsPrice(j, ratesUnread) && j.quote?.sale ? j.quote.sale : null
                const full = !on && picked.length >= s.left
                return (
                  <div key={j.id} className="flex items-center gap-3 py-1 text-[12px]">
                    <PickBox on={on} disabled={!!busy || !!stop || full || goingLive(s.store)} onChange={() => toggle(s, j.id)} label={`Put "${titleOf(j)}" live again today`}
                      title={stop || (full ? (s.left ? `${s.left} ticked: that's all for today. Untick one to pick this.` : "No places left today") : "It was live before. Tick it to put it live again today")} />
                    <ZoomThumb images={j.before?.images} more={() => photosOf(j.id)} title={titleOf(j)} size="w-8 h-8 !rounded-lg" />
                    <span className="truncate flex-1 min-w-0" style={{ color: "var(--text)" }} title={titleOf(j)}>{titleOf(j)}</span>
                    {stop && <span className="px-2 py-px rounded-full text-[10.5px] flex-shrink-0" style={LABEL.red} title={stop}>Not in stock</span>}
                    {quotePrice && <span className="px-2 py-px rounded-full text-[10.5px] flex-shrink-0" style={LABEL.orange} title="USAdrop quoted it: Put live sets this price first, while it is still a draft">Goes live at {money(quotePrice, s.currency)}</span>}
                    <span className="text-[11.5px] flex-shrink-0 tabular-nums" style={{ color: "var(--text-dim)" }}>{money(priceNow(j), s.currency)}</span>
                    {j.shopify_admin_url && <a href={j.shopify_admin_url} target="_blank" rel="noreferrer" className="text-[11.5px] flex-shrink-0" style={link}>Shopify ↗</a>}
                  </div>
                )
              })}
            </FoldLine>
          )}
          {comingN > 0 && (
            <FoldLine title="Not ready yet" count={comingN}>
              {s.coming.map((g) => (
                <div key={g.step} className="mt-2">
                  <div className="flex items-center gap-2 text-[11.5px] font-semibold mb-0.5" style={{ color: STEP[g.step].color }}>
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: STEP[g.step].color }} />{STEP[g.step].label} ({g.jobs.length})
                  </div>
                  {g.jobs.map((j) => {
                    return (
                      <div key={j.id} className="flex items-center gap-3 py-1 text-[12px]">
                        <ZoomThumb images={j.before?.images} more={() => photosOf(j.id)} title={titleOf(j)} size="w-8 h-8 !rounded-lg" />
                        <span className="truncate flex-1 min-w-0" style={{ color: "var(--text)" }} title={titleOf(j)}>{titleOf(j)}</span>
                        <span className="hidden md:inline flex-shrink-0"><From job={j} /></span>
                        <ColLabel job={j} queue={queue} />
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
            </FoldLine>
          )}

          {s.recent.length > 0 && (
            <FoldLine title="Put live in the last 7 days" count={s.recent.length}>
              <div>
                {s.recent.map((j) => (
                  <div key={j.id} className="flex items-center gap-3 py-1 text-[12px]">
                    <span className="w-24 flex-shrink-0" style={{ color: "var(--text-dim)" }}>{dayLabel(ams(new Date(j.published_at!)))}</span>
                    <span className="truncate flex-1" style={{ color: "var(--text)" }}>{titleOf(j)}</span>
                    <span className="flex-shrink-0" style={{ color: "var(--text-dim)" }}>{money(j.price, s.currency)}</span>
                    {j.shopify_admin_url && <a href={j.shopify_admin_url} target="_blank" rel="noreferrer" className="text-[11.5px] flex-shrink-0" style={link}>Shopify ↗</a>}
                  </div>
                ))}
              </div>
            </FoldLine>
          )}
          </div>
        </section>
        )
      })}

      {/* The batch plan per day (Product Ideas → Plan the next upload), folded away */}
      {loaded && (
        <FoldPanel title="Batch plan for the next 7 days" sub="Products planned per store and go-live day" className="mb-6">
          <div className="overflow-x-auto">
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
                    <td className="py-2 pr-3 font-semibold" style={{ color: "var(--text)" }}>{storeLabel(s.store)}</td>
                    {week.map((d) => {
                      const n = s.plannedOn(d)
                      return <td key={d} className="text-center py-2 px-1 tabular-nums" style={{ color: planErr ? "var(--text-dim)" : n >= limit ? "#30d158" : n > 0 ? "#ff9f0a" : "var(--text-dim)" }}>{planErr ? "…" : `${n}/${limit}`}</td>
                    })}
                    {/* one place: "Plan a new batch → Product Ideas" is the store card's to-do line (same link) (owner, 17 Dec 2026) */}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </FoldPanel>
      )}
    </PageShell>
  )
}

// Edit a ready product's listing text (owner, 19 Dec 2026): title, description, key features (one per line), with the
// same GMC check as the Product Importer while you type. Saved in the Shopify draft and read back by the server.
// The list has no long texts: the whole listing is read first, and the fields only open with it, so what is saved is never a
// part of the text (owner, 2 Jan 2027).
function DraftEditor({ job, onSaved, onCancel }: { job: Job; onSaved: (j: FullJob) => void; onCancel: () => void }) {
  const [full, setFull] = useState<FullJob | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const read = useCallback(() => { setErr(null); readListing(job.id).then(setFull, (e) => setErr(e instanceof Error ? e.message : String(e))) }, [job.id])
  useEffect(() => { read() }, [read])
  if (full) return <DraftForm job={full} onSaved={onSaved} onCancel={onCancel} />
  return (
    <div className="mb-3 md:ml-[46px] callout text-[12px] flex flex-wrap items-center gap-2">
      <span style={{ color: err ? "#ff6961" : "var(--text-dim)" }}>{err ? `The text didn't load: ${err}` : "Loading the text…"}</span>
      {err && <button onClick={read} style={{ color: "#64b5ff" }}>Try again</button>}
      <button onClick={onCancel} style={{ color: "#64b5ff" }}>Cancel</button>
    </div>
  )
}
function DraftForm({ job, onSaved, onCancel }: { job: FullJob; onSaved: (j: FullJob) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(job.after?.title || job.before?.title || "")
  const [description, setDescription] = useState(job.after?.description || "")
  const [features, setFeatures] = useState((job.after?.features || []).join("\n"))
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const feats = features.split("\n").map((f) => f.trim()).filter(Boolean)
  const issues = job.before ? listingIssues(job.before, { title, description, features: feats, fileNames: job.after?.fileNames || [] }, job.price) : []
  const critical = issues.filter((i) => i.level === "critical")
  const save = async () => {
    setSaving(true); setErr(null)
    const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "edit_draft", id: job.id, after: { title, description, features: feats } }) })
      .then((x) => x.json()).catch((x) => ({ error: String(x) }))
    setSaving(false)
    if (r?.error) { setErr(r.error); return }
    onSaved(r as FullJob)
  }
  const field = { background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.12)", color: "var(--text)" }
  const link = { color: "#64b5ff" }
  return (
    <div className="mb-3 md:ml-[46px] callout text-[12px] space-y-2">
      <label className="block">
        <span className="flex justify-between" style={{ color: "var(--text-muted)" }}>Title <span className="tabular-nums" style={{ color: title.length > 150 ? "#ff6961" : "var(--text-dim)" }}>{title.length}/150</span></span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-0.5 w-full px-2 py-1 rounded" style={field} />
      </label>
      <label className="block">
        <span style={{ color: "var(--text-muted)" }}>Description</span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} className="mt-0.5 w-full px-2 py-1 rounded" style={field} />
      </label>
      <label className="block">
        <span style={{ color: "var(--text-muted)" }}>Key features (one per line)</span>
        <textarea value={features} onChange={(e) => setFeatures(e.target.value)} rows={Math.min(8, Math.max(3, feats.length + 1))} className="mt-0.5 w-full px-2 py-1 rounded" style={field} />
      </label>
      {issues.length > 0 && (
        <div className="text-[11.5px]" style={{ color: critical.length ? "#ff6961" : "var(--text-dim)" }} title={issues.map((i) => `${i.level === "critical" ? "Fix" : "Tip"}: ${i.message}`).join("\n")}>
          {critical.length ? `GMC: ${critical.length} to fix: ${critical.map((i) => i.message).join(" · ").slice(0, 220)}` : `GMC ok · ${issues.length} tip${issues.length === 1 ? "" : "s"} (hover)`}
        </div>
      )}
      {err && <div className="text-[11.5px]" style={{ color: "#ff6961" }}>{err}</div>}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="primary" onClick={save} disabled={saving || critical.length > 0} title={critical.length ? "Fix the GMC problems first" : "Save in the Shopify draft (read back)"}>{saving ? "Saving…" : "Save"}</Button>
        <button onClick={onCancel} disabled={saving} className="text-[12px]" style={link}>Cancel</button>
      </div>
    </div>
  )
}
