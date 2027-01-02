import { NextRequest, NextResponse } from "next/server"
import { addSizeChart } from "@/lib/size-chart"
import { getServiceClient } from "@/lib/supabase"
import {
  WORKFLOW_STORES, fetchSourceProduct, sameProductElsewhere, createDraftInShopify, findLostDraft, linkSourcePhotos, DraftRefused, listingHtml, publishInShopify, writeAndCheckListing, adminUrl, shopifyStatuses, shopifyPrices, addToCollections, draftCollections, checkPhotos,
  PRODUCT_GONE, STORE_CLOSED, type SourceProduct, type GeneratedListing,
} from "@/lib/listing-workflow"
import { plainClaudeError } from "@/lib/claude-key"
import { linksOf, normLink } from "@/lib/opportunity-links"
import { addHistory, selectAll, setStatus } from "@/lib/opportunity-db"
import { isReady } from "@/lib/gmc-check"
import { listingIssues as gmcFor, googleCheck, fromShortRow, cutText, SHORT_COLUMNS, type GoogleCheck, type ShortRow } from "@/lib/listing-short"
import { feedRoom, logFeedChange, feedRoomToday, isGoogleStore } from "@/lib/gmc-health"
import { allPublications, publishEverywhere } from "@/lib/product-settings"
import { fixDraftSizes } from "@/lib/apply-items"
import { clearUsadropPrices } from "@/lib/usadrop-prices"
import { launchCompareAt, end495, near495 } from "@/lib/sale-cap"
import { setPrice } from "@/lib/product-apply"
import { shopifyGql } from "@/lib/gmc-health"
import { loadSchedule } from "@/lib/upload-schedule"
import { loadQuotes, saveQuoteChanges, quoteBase, quoteKey, linkKey, fetchQuoteSource, usdRates, priceFromQuote, competitorLaunch, quoteCogsForListings, type ProductQuote } from "@/lib/product-quotes"
import { loadLaunchCosts } from "@/lib/launch-costs"
import { launchCost, pricedFor } from "@/lib/launch-cost"
import type { Found } from "@/lib/cheaper-rules"
import { importSheetQuotes } from "@/lib/usadrop-quote-sheet"
import { dropDeletedQuotes } from "@/lib/deleted-quotes"
import { readFirstPrices, type FirstPrice } from "@/lib/first-prices"
import { revalidateTag } from "next/cache"
import { STORE_CURRENCY } from "@/lib/currency"
import { kickPnl } from "@/lib/pnl-refresh"
import { markOf, withMark, withoutMark, stillMaking } from "@/lib/draft-mark"
import { BACK_TO_DRAFT, WAS_LIVE_REFUSED, mayGoLive, everLive, wasLive } from "@/lib/launch-step"
import { fixDraftType, pricedText, rightPrice, setRightPrice, type RightPrice } from "@/lib/draft-finish"
import { loadRulePrices } from "@/lib/rule-prices"

export const maxDuration = 120 // a draft now also copies the size chart and picks collections
export const dynamic = "force-dynamic"

const PUBLISH_PER_DAY = 10 // Ascend Drafting SOP: publish 10 a day per store

type Job = {
  id: number
  store: string
  source_url: string
  status: string
  before: SourceProduct | null
  after: GeneratedListing | null
  price: number | null
  gmc: unknown
  error: string | null
  shopify_product_id: string | null
  shopify_admin_url: string | null
  published_at: string | null
  notes: string | null
  created_at: string
  updated_at: string | null
}

const amsterdamDayStart = () => {
  const d = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
  // the real offset that day (+01:00 in winter, +02:00 in summer), not always +01:00
  const off = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Amsterdam", timeZoneName: "shortOffset" })
    .formatToParts(new Date(`${d}T12:00:00Z`)).find((p) => p.type === "timeZoneName")?.value || "GMT+1"
  const m = off.match(/GMT([+-])(\d{1,2})/)
  return new Date(`${d}T00:00:00${m ? m[1] : "+"}${m ? m[2].padStart(2, "0") : "01"}:00`).toISOString()
}

// Put live in the last 7 days (the date it went live; rows from before published_at was always set: their last change)
const WEEK_MS = 7 * 86400000
const liveAt = (j: Pick<Job, "published_at" | "updated_at">) => j.published_at || j.updated_at || null
const recentlyLive = (j: Job, weekAgo: string) => j.status === "published" && (liveAt(j) || "") >= weekAgo

// Sync with Shopify: a product made here as a draft can be published, archived or deleted in Shopify
// itself. Every load of the list checks the real status of every Shopify draft in it and of every product put live in
// the last 7 days (owner: always sync, straight away). all (?sync=1: the Sync button and the hourly warm cron) also
// checks every product put live earlier, so it stays in sync when nobody has the page open (audit, 20 Dec 2026: every
// load re-read every product ever put live, thousands, on each live tick).
async function syncWithShopify(db: ReturnType<typeof getServiceClient>, jobs: Job[], all = true) {
  const weekAgo = new Date(Date.now() - WEEK_MS).toISOString()
  const inShop = jobs.filter((j) => j.shopify_product_id && (j.status === "in_shopify" || (j.status === "published" && (all || recentlyLive(j, weekAgo)))))
  const byStore = new Map<string, Job[]>()
  for (const j of inShop) byStore.set(j.store, [...(byStore.get(j.store) || []), j])
  const changed: { id: number; patch: Record<string, unknown> }[] = []
  const errors: string[] = []
  // All stores at the same time: each has its own Shopify limit (31 Dec 2026: one after the other added up their waiting
  // time on every load). Within one store one question at a time, as before.
  await Promise.all(Array.from(byStore).map(async ([store, list]) => {
    let st: Record<string, "ACTIVE" | "DRAFT" | "ARCHIVED" | null>
    try { st = await shopifyStatuses(store, list.map((j) => j.shopify_product_id!)) } catch (e) { errors.push(`${store}: ${e instanceof Error ? e.message : String(e)}`); return }
    for (const j of list) {
      const gid = j.shopify_product_id!.startsWith("gid://") ? j.shopify_product_id! : `gid://shopify/Product/${j.shopify_product_id}`
      if (!(gid in st)) continue
      const s = st[gid]
      // published_at too (audit, 20 Dec 2026): live without it, a product wasn't counted in the day's 10, wasn't on "Put
      // live in the last 7 days" and Check all quotes never gave it the quote price. Also when going live here half
      // failed (published in Shopify, the dashboard's save didn't land): first seen live now.
      if (s === "ACTIVE" && j.status === "in_shopify") changed.push({ id: j.id, patch: { status: "published", published_at: j.published_at || new Date().toISOString(), error: null, notes: "Live in Shopify: published in Shopify itself, not from here." } })
      // The date it went live stays: it marks a product that was live before, which is never ticked or put live by itself
      // again (audit, 22 Dec 2026). Without a date: the day it was made, so it doesn't use one of today's 10 places.
      else if (s === "DRAFT" && j.status === "published") changed.push({ id: j.id, patch: { status: "in_shopify", published_at: j.published_at || j.created_at, notes: BACK_TO_DRAFT } })
      else if (s === "ARCHIVED" && j.status !== "rejected") changed.push({ id: j.id, patch: { status: "rejected", error: "Archived in Shopify." } })
      else if (s === null && j.status !== "rejected") changed.push({ id: j.id, patch: { status: "rejected", error: "Deleted in Shopify." } })
    }
    // Drafts: their real price in Shopify (Product Launch compares it with USAdrop's quote price)
    const drafts = list.filter((j) => st[j.shopify_product_id!.startsWith("gid://") ? j.shopify_product_id! : `gid://shopify/Product/${j.shopify_product_id}`] === "DRAFT")
    if (drafts.length) {
      try {
        const pr = await shopifyPrices(store, drafts.map((j) => j.shopify_product_id!))
        for (const j of drafts) {
          const gid = j.shopify_product_id!.startsWith("gid://") ? j.shopify_product_id! : `gid://shopify/Product/${j.shopify_product_id}`
          ;(j as Job & { shop_price?: { min: number; max: number } | null }).shop_price = pr[gid] ?? null
        }
      } catch (e) { errors.push(`${store} prices: ${e instanceof Error ? e.message : String(e)}`) }
      // …and whether each is in its gender + category collection (Product Launch flags the ones that aren't)
      try {
        const cols = await draftCollections(store, drafts.map((j) => j.shopify_product_id!))
        for (const j of drafts) {
          const gid = j.shopify_product_id!.startsWith("gid://") ? j.shopify_product_id! : `gid://shopify/Product/${j.shopify_product_id}`
          if (cols[gid]) (j as Job & { cols?: unknown }).cols = cols[gid]
        }
      } catch (e) { errors.push(`${store} collections: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }))
  const now = new Date().toISOString()
  for (const c of changed) {
    await db.from("listing_jobs").update({ ...c.patch, updated_at: now }).eq("id", c.id)
    const j = jobs.find((x) => x.id === c.id)
    if (j) Object.assign(j, c.patch, { updated_at: now })
  }
  return { changed: changed.length, errors }
}

export async function GET(req: NextRequest) {
  const db = getServiceClient()
  // ?alternatives=<job id>: the same product on competitor stores that are online (the link's store is closed or
  // the product is gone), for the "Use this link" buttons on the card
  const altId = Number(req.nextUrl.searchParams.get("alternatives"))
  if (altId) {
    const { data: job } = await db.from("listing_jobs").select("source_url,store").eq("id", altId).maybeSingle()
    if (!job?.source_url) return NextResponse.json({ error: "Job not found" }, { status: 404 })
    try {
      return NextResponse.json({ alternatives: await sameProductElsewhere(job.source_url, job.store) })
    } catch (e) {
      return NextResponse.json({ alternatives: [], error: e instanceof Error ? e.message : String(e) })
    }
  }
  // ?brief=1: every job's store, product link, status and source title, without the Shopify sync (Full process: a
  // product picked for one store isn't listed again in a store that already has it in the Product Importer)
  if (req.nextUrl.searchParams.get("brief")) {
    type Brief = { store: string; source_url: string; status: string; title: string | null }
    const brief: (Brief & { live: boolean })[] = [] // live = live now or before: the planner doesn't count it as on its way
    for (let from = 0; from < 10000; from += 1000) {
      const { data: page, error } = await db.from("listing_jobs").select("store,source_url,status,published_at,notes,title:before->>title").order("id", { ascending: false }).range(from, from + 999)
      if (error) return NextResponse.json({ error: `listing_jobs: ${error.message}` }, { status: 500 })
      brief.push(...((page || []) as unknown as (Brief & { published_at: string | null; notes: string | null })[]).map(({ published_at, notes, ...j }) => ({ ...j, live: everLive({ status: j.status, published_at, notes }) })))
      if (!page || page.length < 1000) break
    }
    return NextResponse.json({ jobs: brief })
  }
  // ?id=<job id>: one listing in full, for the row that is opened (texts, every photo). Without the source's own HTML: its
  // text is in description
  const one = Number(req.nextUrl.searchParams.get("id"))
  if (one) {
    const { data: job, error } = await db.from("listing_jobs").select("*").eq("id", one).maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!job) return NextResponse.json({ error: "This listing isn't in the list any more: reload the page" }, { status: 404 })
    return NextResponse.json({ job: noHtml(job as Job) })
  }
  // All jobs (was capped at 300), newest first.
  //   The pages: short rows (lib/listing-short.ts), with the Shopify check. ?all=1 (the Sync button): also every product put
  //     live more than 7 days ago. ?saved=1: the same rows as they were saved, without asking Shopify, so a page opens at
  //     once; it asks for the checked ones right behind it, and nothing can be clicked before those are in (owner, 2 Jan
  //     2027: "go fix all").
  //   ?sync=1 (the hourly warm cron): every job in full and every Shopify product checked, as before.
  const sp = req.nextUrl.searchParams
  const full = !!sp.get("sync")
  const all = full || !!sp.get("all")
  const saved = !full && !!sp.get("saved")
  const weekAgo = new Date(Date.now() - WEEK_MS).toISOString()
  const data: Job[] = []
  try {
    if (full) data.push(...await pagedJobs(db, JOB_COLUMNS, (q) => q))
    else {
      const [rows, texts] = await Promise.all([
        pagedJobs(db, SHORT_COLUMNS, (q) => q),
        // What the Google check says needs the whole texts: only of the ones you still check and approve
        pagedJobs(db, "id,before,after,price", (q) => q.in("status", ["working", "review", "approved", "error"])),
      ])
      const google = new Map<number, GoogleCheck>(texts.map((j) => [j.id, googleCheck(j)]))
      data.push(...rows.map((r) => ({ ...fromShortRow(r as unknown as Job & ShortRow), google: google.get(r.id) ?? null }) as unknown as Job))
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
  // A listing cut off while it was written (the route's 120 s ran out) stayed "working" for ever: no Retry button, the
  // link couldn't be added again, and Product Launch counted it as being written (audit, 20 Dec 2026). After 10 minutes
  // it is an error with Retry. Only when nothing changed it meanwhile (a Retry just started sets a new updated_at).
  const cutOff = Date.now() - 10 * 60_000
  for (const j of data) {
    if (j.status !== "working" || Date.parse(j.updated_at || j.created_at) > cutOff) continue
    const patch = { status: "error", error: "Writing was cut off: click Retry", updated_at: new Date().toISOString() } // the new date: an opened row reads the listing again
    let q = db.from("listing_jobs").update(patch).eq("id", j.id).eq("status", "working")
    q = j.updated_at ? q.eq("updated_at", j.updated_at) : q.is("updated_at", null)
    const { data: hit } = await q.select("id")
    if (hit?.length) Object.assign(j, patch)
  }
  const sync = saved ? null : await syncWithShopify(db, data, all).catch((e) => ({ changed: 0, errors: [e instanceof Error ? e.message : String(e)] }))
  const since = amsterdamDayStart()
  const publishedToday: Record<string, number> = {}
  for (const s of WORKFLOW_STORES) publishedToday[s] = 0
  for (const j of data || []) if (j.published_at && j.published_at >= since) publishedToday[j.store] = (publishedToday[j.store] || 0) + 1
  // The price each listing will get from its USAdrop quote (same rule as the draft step), shown on the card
  const open = data.filter((j) => ["working", "review", "approved", "error", "in_shopify"].includes(j.status)) // in_shopify: publish waits for the quote
  let quoteErr: string | null = null
  let costErr: string | null = null
  // Three reads that don't need each other, at the same time
  const withQuotes = async () => {
    if (!open.length) return
    try {
      const quotes = new Map((await loadQuotes()).map((q) => [q.id, q]))
      let rates: Awaited<ReturnType<typeof usdRates>> | null = null
      try { rates = await usdRates() } catch (e) { quoteErr = e instanceof Error ? e.message : String(e) }
      for (const j of open) {
        // The compare-at the competitor-based price gets (same random-near-competitor pick as the draft)
        if (j.price && j.before) (j as Job & { launch_compare_at?: number | null }).launch_compare_at = launchCompareAt(j.price, j.before.srcPrice ?? j.before.price, j.before.compareAt ?? null, quoteKey(j.store, j.source_url))
        const q = quotes.get(quoteKey(j.store, j.source_url))
        if (!q) continue
        const p = q.status === "quoted" && q.in_stock !== false && rates ? priceFromQuote(q, rates) : null
        ;(j as Job & { quote?: unknown }).quote = { status: q.in_stock === false ? "no_stock" : q.status, unit_usd: q.unit_usd ?? null, sale: p?.sale ?? null, compare_at: p?.compare_at ?? null, currency: p?.currency ?? null, cogs_pct: p?.cogs_pct ?? null }
      }
      // What it will probably cost at USAdrop while there is no quote (owner, 26 Dec 2026: "so we know what it might cost")
      const costs = await loadLaunchCosts().catch((e) => { costErr = e instanceof Error ? e.message : String(e); return {} as Record<string, Found> })
      // The same product link in any store: a price USAdrop gave for another country says more than 1688. Owner, 28 Dec
      // 2026: "only for not live drafted new products we haven't launched yet", so never on one that is or was live
      const byLink = new Map<string, ProductQuote[]>()
      quotes.forEach((q, id) => { const k = linkKey(id.slice(id.indexOf("|") + 1)); byLink.set(k, [...(byLink.get(k) || []), q]) })
      for (const j of rates ? open : []) {
        const q = quotes.get(quoteKey(j.store, j.source_url))
        if (q && q.status !== "waiting") continue
        const priced = j.status === "in_shopify" && !wasLive(j) ? pricedFor(byLink.get(linkKey(j.source_url)) || []) : []
        const c = launchCost(j.store, j.after?.title || j.before?.title || "", costs[linkKey(j.source_url)], rates!, priced)
        if (c) (j as Job & { cost_est?: unknown }).cost_est = c
      }
    } catch (e) { quoteErr = e instanceof Error ? e.message : String(e) }
  }
  // The day each listing should go live (planner schedule, matched on store + product link)
  const withDays = async () => { try {
    const sched = await loadSchedule()
    if (sched.length) {
      const nu = (u: string | null | undefined) => (u || "").trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "")
      const { data: ops } = await db.from("opportunities").select("id,source_url").in("id", sched.map((x) => x.opp_id).slice(0, 1000))
      const urlOf = new Map(((ops || []) as { id: number; source_url: string | null }[]).map((o) => [o.id, o.source_url]))
      const when = new Map<string, string>()
      for (const x of sched) { const u = urlOf.get(x.opp_id); if (u) when.set(`${x.store}|${nu(u)}`, x.date) }
      for (const j of data) { const d = when.get(`${j.store}|${nu(j.source_url)}`); if (d) (j as Job & { planned_live?: string }).planned_live = d }
    }
  } catch { /* no planned day on the cards; both pages read /api/upload-schedule too and show why (audit, 22 Dec 2026) */ } }
  // The product idea behind each open listing: Product Launch ranks what to put live first with it (owner, 17 Dec 2026:
  // "rank them in what order is recommended most based on data"). Matched on the product link (+ store when it has one).
  const withIdeas = async () => { try {
    const nu = (u: string | null | undefined) => (u || "").trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "")
    const open = data.filter((j) => ["working", "review", "approved", "in_shopify", "error"].includes(j.status) && j.source_url)
    const urls = Array.from(new Set(open.map((j) => j.source_url)))
    type Idea = { id: number; source_url: string | null; target_store: string | null; priority: "high" | "medium" | "low" | null; priority_reason: string | null; evidence_score: number | null; commercial_score: number | null; competitor_count: number | null; category: string | null; gender: string | null; launch_by: string | null }
    const byUrl = new Map<string, Idea[]>()
    for (let i = 0; i < urls.length; i += 150) {
      const { data: ops, error: e } = await db.from("opportunities")
        .select("id,source_url,target_store,priority,priority_reason,evidence_score,commercial_score,competitor_count,category,gender,launch_by")
        .in("source_url", urls.slice(i, i + 150))
      if (e) throw e
      for (const o of (ops || []) as Idea[]) byUrl.set(nu(o.source_url), [...(byUrl.get(nu(o.source_url)) || []), o])
    }
    for (const j of open) {
      const list = byUrl.get(nu(j.source_url)) || []
      const o = list.find((x) => x.target_store === j.store) || list[0]
      if (o) {
        const { source_url: _u, target_store: _s, ...idea } = o
        void _u; void _s
        ;(j as Job & { idea?: unknown }).idea = idea
      }
    }
  } catch { /* no ranking data: Product Launch says so */ } }
  await Promise.all([withQuotes(), withDays(), withIdeas()])
  return NextResponse.json({ jobs: data.map((j) => noHtml(onlyCounted(j, weekAgo), true)), publishedToday, limit: PUBLISH_PER_DAY, sync, quote_error: quoteErr, cost_error: costErr })
}

// Every column of a whole listing (not "*": gmc is worked out again on every read)
const JOB_COLUMNS = "id,created_at,updated_at,store,source_url,status,before,after,price,error,shopify_product_id,shopify_admin_url,published_at,notes"
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function pagedJobs(db: ReturnType<typeof getServiceClient>, cols: string, filter: (q: any) => any): Promise<Job[]> {
  const out: Job[] = []
  for (let from = 0; from < 10000; from += 1000) {
    const { data, error } = await filter(db.from("listing_jobs").select(cols)).order("created_at", { ascending: false }).range(from, from + 999)
    if (error) throw new Error(`listing_jobs: ${error.message}`)
    out.push(...((data || []) as Job[]))
    if (!data || data.length < 1000) break
  }
  return out
}
// Without the source's own HTML: it is never shown on a page (its text is in description). counted = in a list: of its
// variants only how many there are
function noHtml(j: Job, counted = false): Job {
  if (!j.before) return j
  const { bodyHtml: _html, ...before } = j.before
  void _html
  if (counted && Array.isArray(before.variants)) before.variants = before.variants.map(() => ({}) as SourceProduct["variants"][number])
  return { ...j, before: before as SourceProduct }
}
// Put live more than 7 days ago: the pages only count it (Product Launch's live total) and show its title
function onlyCounted(j: Job, weekAgo: string): Job {
  if (j.status !== "published" || recentlyLive(j, weekAgo)) return j
  const { id, created_at, updated_at, store, source_url, status, price, published_at } = j
  const title = j.after?.title || j.before?.title
  return { id, created_at, updated_at, store, source_url, status, price, published_at, before: null, after: title ? { title } : null } as Job
}

// POST { url, store, notes? } → runs fetch + generate + GMC check for one product
export async function POST(req: NextRequest) {
  const { url, store, notes } = await req.json()
  if (!url || !WORKFLOW_STORES.includes(store)) return NextResponse.json({ error: "url and a Google store are required" }, { status: 400 })
  const db = getServiceClient()
  // One job per store + product link (owner, 17 Dec 2026: the Corduroy Trucker Jacket was written twice, once by Refill
  // and once from the "waiting for a listing" box while Refill was still writing it). An open job is returned as it is.
  // Every listing of the store, page by page with only its link (a plain read stops at 1,000 rows), then the newest match
  // in full. Can't be read = nothing is added, never a second listing (audit, 22 Dec 2026).
  try {
    const open = await selectAll<{ id: number; source_url: string }>(db, "listing_jobs", "id,source_url", (q) => q.eq("store", store).in("status", ["working", "review", "approved", "in_shopify", "published"]), "id")
    const key = normLink(String(url))
    const hit = open.filter((j) => normLink(j.source_url) === key).pop()
    if (hit) {
      const { data: same, error: se } = await db.from("listing_jobs").select("*").eq("id", hit.id).single()
      if (se) throw new Error(se.message)
      return NextResponse.json({ ...same, existing: true })
    }
  } catch (e) {
    return NextResponse.json({ error: `Couldn't check if this product is already listed (${e instanceof Error ? e.message : String(e)}). Try again in a minute.` }, { status: 500 })
  }
  const { data: job, error } = await db
    .from("listing_jobs")
    .insert({ store, source_url: String(url).trim(), status: "working", notes: notes || null })
    .select()
    .single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // runGeneration sets the price (competitor's, in our currency, 4.95/9.95 + compare-at) and asks USAdrop's quote
  return NextResponse.json(await runGeneration(job as Job, true))
}

// The competitor's price of this exact product (cheapest variant) in the store's currency, …4.95/9.95. null when the
// source currency or the ECB rate can't be read (no price then: never a guess)
async function launchFor(store: string, url: string, before?: SourceProduct | null, read?: QuoteSource) {
  const src = read ?? await fetchQuoteSource(url)
  const p = competitorLaunch(store, src.src_price ?? before?.price ?? null, src.src_compare_at, src.src_currency ?? null, await usdRates(), quoteKey(store, url))
  return p ? { ...p, src_price: src.src_price, src_compare_at: src.src_compare_at, src_currency: src.src_currency ?? null } : null
}

type QuoteSource = Awaited<ReturnType<typeof fetchQuoteSource>>

// Put jobs on Ready for quotation (USAdrop) if they aren't on it yet. Returns how many were added. read: a competitor
// page already read for a job (not read again). Saved with saveQuoteChanges: the competitor pages are read between
// loading and saving, and a sheet import or quote saved meanwhile stays (audit, 20 Dec 2026).
async function askQuotes(jobs: Pick<Job, "id" | "store" | "source_url">[], read?: Map<number, QuoteSource>): Promise<number> {
  const quotes = await loadQuotes()
  const base = quoteBase(quotes)
  const have = new Map(quotes.map((q) => [q.id, q]))
  const now = new Date().toISOString()
  let added = 0, back = false
  for (const j of jobs) {
    const qk = quoteKey(j.store, j.source_url)
    const old = have.get(qk)
    if (old?.deleted_at) { delete old.deleted_at; back = true } // deleted before, listed again: USAdrop's answer counts again
    if (old) continue
    try {
      const src = read?.get(j.id) ?? await fetchQuoteSource(j.source_url)
      const q: ProductQuote = { id: qk, store: j.store, source_url: j.source_url, ...src, listing_job_id: j.id, added_at: now, status: "waiting" }
      quotes.push(q); have.set(qk, q); added++
    } catch { /* the draft step asks again */ }
  }
  if (added || back) await saveQuoteChanges(base, quotes)
  return added
}

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return u } }

// The Product Ideas idea this job came from (same store + link), if any
async function ideaFor(store: string, url: string) {
  const { data } = await getServiceClient().from("opportunities").select("id,status,source_url,evidence").eq("target_store", store).eq("source_url", url).limit(1)
  return ((data || [])[0] || null) as { id: number; status: string; source_url: string | null; evidence: { url?: string | null; last_seen?: string | null; bestseller_rank?: number | null }[] | null } | null
}

// The job and its idea move to another link together, so Product Ideas keeps following the job
async function moveIdeaLink(store: string, from: string, to: string, why: string) {
  const idea = await ideaFor(store, from).catch(() => null)
  if (!idea) return
  await getServiceClient().from("opportunities").update({ source_url: to, updated_at: new Date().toISOString() }).eq("id", idea.id)
  await addHistory(getServiceClient(), idea.id, idea.status, idea.status, why).catch(() => {})
}

// The source product. When its link is gone (404) or its store is closed (owner, 17 Dec 2026: "why did you choose these
// two if they're unavailable"), the same product is read from a competitor that still sells it: the idea's other links
// first (most recently seen first), then the same photo / title at stores read in the last 2 days. The job and its idea
// move to that link and the competitor's price comes from there. Only when no one has it any more is it an error.
async function sourceOrSame(job: Job): Promise<SourceProduct> {
  try {
    return await fetchSourceProduct(job.source_url)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (!msg.startsWith(PRODUCT_GONE) && !msg.startsWith(STORE_CLOSED)) throw e
    const idea = await ideaFor(job.store, job.source_url).catch(() => null)
    const same = await sameProductElsewhere(job.source_url, job.store).catch(() => [])
    const tried = new Set([normLink(job.source_url)])
    const cands = [...(idea ? linksOf(idea) : []), ...same.map((x) => x.url)]
      .filter((u) => { const k = normLink(u); if (tried.has(k)) return false; tried.add(k); return true })
      .slice(0, 6)
    const failed = [`${hostOf(job.source_url)} (${msg.startsWith(STORE_CLOSED) ? "store closed" : "404"})`]
    for (const url of cands) {
      try {
        const p = await fetchSourceProduct(url)
        p.switchedFrom = job.source_url
        await getServiceClient().from("listing_jobs").update({ source_url: url }).eq("id", job.id)
        await moveIdeaLink(job.store, job.source_url, url, `Product Importer: ${hostOf(job.source_url)} no longer has this product, so it is read from ${hostOf(url)} (same product).`)
        job.source_url = url
        return p
      } catch (e2) {
        const m = e2 instanceof Error ? e2.message : String(e2)
        failed.push(`${hostOf(url)} (${m.startsWith(STORE_CLOSED) ? "store closed" : m.startsWith(PRODUCT_GONE) ? "404" : "didn't answer"})`)
      }
    }
    throw new Error(`${PRODUCT_GONE} at every competitor that sold it: ${failed.join(", ")}. Reject it.`)
  }
}

async function runGeneration(job: Job, fetchBefore: boolean, notes?: string) {
  const db = getServiceClient()
  try {
    const before = fetchBefore || !job.before ? await sourceOrSame(job) : job.before
    // Our price straight away (owner, 16 Dec 2026): the competitor's price of this product in our currency, …4.95/9.95
    // Owner, 16 Dec 2026: "directly when making the listing, when rewriting also": every write and rewrite sets it again
    // One read of the competitor's price, currency and compare-at serves the price and the USAdrop quote (was read twice,
    // without a time limit, and a slow competitor held the listing past the route's 120 s; audit, 20 Dec 2026)
    const src = await fetchQuoteSource(job.source_url).catch(() => null)
    const launch = src ? await launchFor(job.store, job.source_url, before, src).catch(() => null) : null
    if (launch) { before.currency = launch.src_currency; before.compareAt = launch.src_compare_at; before.srcPrice = launch.src_price }
    if (before !== job.before || launch) {
      // Save "before" right away so it shows even if writing the listing fails
      await db.from("listing_jobs").update({ before, price: launch?.sale ?? job.price ?? null }).eq("id", job.id)
    }
    const price = launch?.sale ?? job.price ?? null
    // …and the USAdrop quote is asked right away (never blocks the listing; the page not read = the draft step asks)
    if (src) await askQuotes([job], new Map([[job.id, src]])).catch(() => {})
    // Write the listing, then the second check: every problem the GMC check finds goes back to Claude to fix
    const after = await writeAndCheckListing(before, job.store, notes ?? withoutMark(job.notes) ?? undefined, (l) => gmcFor(before, l, price))
    const gmc = gmcFor(before, after, price)
    const { data } = await db
      .from("listing_jobs")
      .update({ before, after, price, gmc, status: "review", error: null, updated_at: new Date().toISOString() })
      .eq("id", job.id)
      .select()
      .single()
    return data
  } catch (e) {
    const message = plainClaudeError(e instanceof Error ? e.message : String(e))
    const { data } = await db
      .from("listing_jobs")
      .update({ status: "error", error: message, updated_at: new Date().toISOString() })
      .eq("id", job.id)
      .select()
      .single()
    return data
  }
}

// The quotes or the rates couldn't be read: the reason, not a bare HTTP 500 (audit, 22 Dec 2026)
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const readError = (e: unknown) => NextResponse.json({ error: errText(e) }, { status: 500 })
// How many went live today. Not counted = nothing goes live: it counted as 0, so more than 10 a day could (audit, 22 Dec 2026)
const liveToday = (r: { count: number | null; error: { message: string } | null }): number => {
  if (r.error || r.count == null) throw new Error(`Today's live products couldn't be counted (${r.error?.message || "no answer"}), so nothing went live. Try again in a minute.`)
  return r.count
}

// PATCH { id, action, ... }  ·  { action: "ask_quotes", ids: [...] } puts listings on Ready for quotation
export async function PATCH(req: NextRequest) {
  const body = await req.json()
  if (body.action === "ask_quotes") {
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((n: number) => n > 0).slice(0, 200)
    const { data: js, error: e } = await getServiceClient().from("listing_jobs").select("id,store,source_url").in("id", ids)
    if (e) return NextResponse.json({ error: e.message }, { status: 500 })
    return askQuotes((js || []) as Job[]).then((added) => NextResponse.json({ ok: true, added }), readError)
  }
  // { action: "drop_quotes" }: after deleting or rejecting listings, their products leave Ready for Quotation and USAdrop's
  // sheet (lib/deleted-quotes.ts). Once per click, not per product: the sheet is read and changed one time.
  if (body.action === "drop_quotes") return dropDeletedQuotes().then((r) => NextResponse.json({ ok: true, ...r }), readError)
  // { action: "publish_batch", ids } (owner, 17 Dec 2026: "make putting live flawless"): a store's ticked products in one
  // server job, instead of one browser call per product (~7 s each, and a page reload half-way stopped the run). The same
  // checks as "publish" below (Shopify draft, in stock, 10 a day, the feed's 20% max), the store's
  // channels read once, 4 at a time, and each product read back from Shopify (status ACTIVE, the channels it's on, its
  // price) before it counts as live. USAdrop priced it = its price in Shopify is checked first, and set when it isn't right,
  // also on a product that was live before (owner, 24 Dec 2026: "if we have usadrop quote we always need to reprice the
  // product before putting it live").
  if (body.action === "publish_batch") {
    const db = getServiceClient()
    const ids: number[] = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, PUBLISH_PER_DAY)
    if (!ids.length) return NextResponse.json({ error: "No products picked" }, { status: 400 })
    const { data: rows, error: e } = await db.from("listing_jobs").select("*").in("id", ids)
    if (e) return NextResponse.json({ error: e.message }, { status: 500 })
    const list = ids.map((id) => ((rows || []) as Job[]).find((j) => j.id === id)).filter((j): j is Job => !!j)
    const stores = Array.from(new Set(list.map((j) => j.store)))
    if (stores.length !== 1) return NextResponse.json({ error: "Put live one store at a time" }, { status: 400 })
    const store = stores[0]
    type Res = { id: number; ok: boolean; error?: string; status?: string; on?: string[]; missing?: string[]; price?: { min: number; max: number } | null; expected?: number | null; before_quote?: boolean; fixed?: string }
    const out: Res[] = []
    const fail = async (j: Job, error: string) => {
      out.push({ id: j.id, ok: false, error })
      await db.from("listing_jobs").update({ error, updated_at: new Date().toISOString() }).eq("id", j.id)
    }
    const [quotes, rates, known, counted, rooms, rules] = await Promise.all([
      loadQuotes().catch((x) => new Error(errText(x))),
      usdRates().catch(() => null),
      allPublications(store).catch((x) => ({ pubs: [] as { id: string; name: string }[], note: `channels not readable: ${x instanceof Error ? x.message.slice(0, 140) : String(x)}` })),
      db.from("listing_jobs").select("id", { count: "exact", head: true }).eq("store", store).gte("published_at", amsterdamDayStart()),
      isGoogleStore(store) ? feedRoomToday().catch(() => null) : Promise.resolve(null),
      // The USAdrop price of the product itself: only a product that was live before can have one without its own quote
      list.some(wasLive) ? loadRulePrices(true) : Promise.resolve({ rows: [], error: null }),
    ])
    if (quotes instanceof Error) return readError(quotes) // before anything goes live
    const qmap = new Map(quotes.map((q) => [q.id, q]))
    let left: number
    try { left = PUBLISH_PER_DAY - liveToday(counted) } catch (x) { return readError(x) }
    let feedLeft = isGoogleStore(store) ? rooms?.[store]?.hardLeft ?? null : Infinity
    const go: { j: Job; pid: string; gid: string; beforeQuote: boolean; right: RightPrice | null }[] = []
    for (const j of list) {
      if (j.status === "published") { out.push({ id: j.id, ok: true, status: "ACTIVE", error: "was already live" }); continue }
      if (j.status !== "in_shopify" || !j.shopify_product_id) { await fail(j, "Create the Shopify draft first"); continue }
      // Live before, a draft now: only when the owner ticked it by hand in its own group (audit, 22 Dec 2026)
      if (!mayGoLive(j, body.again)) { await fail(j, WAS_LIVE_REFUSED); continue }
      const pq = qmap.get(quoteKey(j.store, j.source_url))
      if (pq && (pq.status === "no_stock" || pq.in_stock === false)) { await fail(j, "USAdrop says this product is not in stock: don't put it live"); continue }
      const pid = String(j.shopify_product_id).split("/").pop() || String(j.shopify_product_id)
      const quoted = pq?.status === "quoted"
      if (wasLive(j) && !quoted && rules.error) { await fail(j, `USAdrop's price couldn't be read (${rules.error}), so it stays a draft. Try again in a minute.`); continue }
      let right: RightPrice | null = null
      if (quoted || rules.rows.some((r) => r.store === store && String(r.product_id) === pid && r.price_usd > 0)) {
        if (!rates) { await fail(j, "Exchange rates couldn't be read, so the quote price couldn't be checked. Try again in a minute."); continue }
        right = rightPrice(store, pid, pq, rules.rows, rates)
        if (!right) { await fail(j, "USAdrop's quote has no usable price per item, so it stays a draft"); continue }
      }
      if (left <= 0) { await fail(j, `Already ${PUBLISH_PER_DAY} published today for ${store}. Drafting SOP: publish 10 a day; the rest stays as draft until tomorrow.`); continue }
      if (feedLeft === null) { await fail(j, `${store}: the daily feed limit isn't known yet (GMC Health hasn't synced). Sync GMC Health first.`); continue }
      if (feedLeft <= 0) { await fail(j, `${store}: today's feed changes reached the 20% maximum. It can go live tomorrow.`); continue }
      left--
      feedLeft--
      go.push({ j, pid, gid: `gid://shopify/Product/${pid}`, beforeQuote: !right && (!pq || pq.status === "waiting"), right })
    }
    const one = async ({ j, pid, gid, beforeQuote, right }: (typeof go)[number]) => {
      try {
        // Sizes in the store's one format while it is still a draft (no feed change), so it goes live right first time
        const sizes = await fixDraftSizes(store, pid, j.after?.title || null)
        if (!sizes.ok) throw new Error(`Sizes couldn't be put in the store's format, so it stays a draft: ${sizes.msg}`)
        // USAdrop's price and our own product type, also while it is still a draft
        const priced = right ? await setRightPrice(store, pid, right, (await shopifyPrices(store, [gid]))[gid]).catch((x) => { throw new Error(`Not put live: ${errText(x)}`) }) : null
        if (priced) await db.from("listing_jobs").update({ price: priced.to }).eq("id", j.id)
        const type = await fixDraftType(store, pid).catch(() => null)
        const r = await publishEverywhere(store, gid, true, known)
        // Read back: it only counts as live when Shopify itself says ACTIVE (one retry if the read fails; the channels
        // were read back by publishEverywhere)
        const status = async () => (await shopifyStatuses(store, [gid]))[gid]
        const [s1, prices] = await Promise.all([status().catch(() => status()), shopifyPrices(store, [gid]).catch(() => ({} as Record<string, { min: number; max: number } | null>))])
        const st = { status: s1 === null ? "DELETED" : s1 }
        if (st.status !== "ACTIVE") throw new Error(`Shopify shows it as ${st.status.toLowerCase()} after going live`)
        await logFeedChange({ store, product_id: pid, kind: "publish", old_value: "draft", new_value: "active", reason: "Listing workflow: published" })
        const channels = [...r.on, ...(r.missing.length ? [`NOT on: ${r.missing.join(", ")}`] : []), ...(r.note ? [r.note] : [])]
        const at = new Date().toISOString()
        const row = {
          status: "published", published_at: at, error: null, updated_at: at,
          notes: `Published to: ${channels.join(", ")}${priced ? ` · ${pricedText(priced)}` : ""}${beforeQuote ? " · before USAdrop's quote: Check all quotes sets the quote price once USAdrop answers" : ""}`,
        }
        // Live in Shopify now: the save is tried twice (audit, 20 Dec 2026: an unchecked failed save left it a draft here,
        // outside the day's 10). Still not saved: said so; the next load's Shopify sync marks it live (with the date).
        let { error: se } = await db.from("listing_jobs").update(row).eq("id", j.id)
        if (se) ({ error: se } = await db.from("listing_jobs").update(row).eq("id", j.id))
        if (se) throw new Error(`Live in Shopify, but the dashboard couldn't save that (${se.message}). Reload the page: the Shopify sync marks it live.`)
        out.push({ id: j.id, ok: true, status: st.status, on: r.on, missing: r.missing, price: prices[gid] ?? null, expected: priced ? priced.to : right ? null : j.price ?? null, before_quote: beforeQuote, fixed: [priced ? pricedText(priced) : "", sizes.changed ? sizes.msg.split(";")[0] : "", type || ""].filter(Boolean).join(" · ") || undefined })
      } catch (x) {
        await fail(j, x instanceof Error ? x.message : String(x))
      }
    }
    for (let i = 0; i < go.length; i += 4) await Promise.all(go.slice(i, i + 4).map(one))
    return NextResponse.json({ ok: true, store, results: ids.map((id) => out.find((o) => o.id === id)).filter(Boolean) })
  }
  // { action: "quote_resync", apply?: [ids] } (owner, 16 Dec 2026: "a button that resyncs with USAdrop quotes before
  // putting in draft or when they're in draft still"). Without apply: approved listings go on Ready for quotation if
  // they aren't yet, and every Shopify DRAFT made here is compared with its current USAdrop quote (price 28-32% COGS,
  // …4.95/9.95, one price, the same compare-at pick) -> a list of changes. With apply: only those drafts are changed
  // in Shopify (still draft, read back), and the quote becomes the product's USAdrop price. Live products are never touched.
  // { only: [ids] } (owner, 17 Dec 2026: "show it changing the prices and before and after"): just those listings, one at a
  // time from Product Launch, each read from Shopify before and after; the slow whole-list work is skipped.
  // { sheet: true } = Check all quotes on Product Launch (owner, 17 Dec 2026: "add a button to check all quotes. so we can
  // change … our products that are still in draft and fix the prices before putting them live"): USAdrop's sheet is read
  // first (what the 2-hourly run does), then every draft is compared with its quote.
  // Live before the quote (owner, 17 Dec 2026: "let me skip the usadrop quotation then we will just change the price after
  // we do got the quote later again"): a product put live from here while its quote was still open gets the quote price
  // too, once USAdrop answers. That is a price change in the feed: checked against the 20% max and logged. Products put
  // live after their quote, or live without a link to their quote, are never touched here.
  if (body.action === "quote_resync") {
    const db = getServiceClient()
    const onlyIds = Array.isArray(body.only) ? (body.only as unknown[]).map(Number).filter(Number.isFinite) : null
    let sheet: { quoted: number; no_stock: number; problems: string[] } | { error: string } | null = null
    let costsSaved = false
    const cogsErrors: string[] = [] // quotes in, but their COGS not saved: said on the page (audit, 22 Dec 2026)
    if (body.sheet === true && !onlyIds) {
      sheet = await importSheetQuotes().then((r) => {
        if (r.quoted.length || r.no_stock.length) revalidateTag("price-suggestions")
        if (r.cogs || r.live.length) { costsSaved = true; clearUsadropPrices(); revalidateTag("product-catalog"); revalidateTag("price-suggestions") }
        if (r.cogs_error) cogsErrors.push(r.cogs_error)
        return { quoted: r.quoted.length, no_stock: r.no_stock.length, problems: r.problems.slice(0, 10) }
      }, (x) => ({ error: x instanceof Error ? x.message : String(x) }))
    }
    // Every listing, page by page (a plain read stops at 1,000 rows; audit, 22 Dec 2026), without its text and photos
    type QJob = Pick<Job, "id" | "store" | "source_url" | "status" | "shopify_product_id" | "published_at" | "updated_at" | "notes"> & { title: string | null; first_title: string | null }
    let jobs: QJob[]
    try {
      jobs = await selectAll<QJob>(db, "listing_jobs", "id,store,source_url,status,shopify_product_id,published_at,updated_at,notes,title:after->>title,first_title:before->>title", (q) => {
        const s = q.in("status", ["approved", "in_shopify", "published"])
        return onlyIds ? s.in("id", onlyIds.length ? onlyIds : [-1]) : s
      }, "id")
    } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
    let askedError: string | undefined // not saved on Ready for Quotation: said on the page (audit, 22 Dec 2026)
    const asked = onlyIds ? 0 : await askQuotes(jobs.filter((j) => j.status !== "published")).catch((e) => { askedError = errText(e); return 0 })
    const quoteList = await loadQuotes().catch((e) => new Error(errText(e)))
    if (quoteList instanceof Error) return readError(quoteList)
    // Drafts and live products made before USAdrop quoted them: a quote that's in now becomes their COGS
    const cogs = onlyIds ? 0 : await quoteCogsForListings(quoteList).catch((e) => { cogsErrors.push(errText(e)); return 0 })
    if (cogs) { costsSaved = true; clearUsadropPrices(); revalidateTag("product-catalog"); revalidateTag("price-suggestions") }
    // New costs: Profit & Loss is worked out again at once, one time per click (audit, 22 Dec 2026)
    if (costsSaved) await kickPnl(req)
    const quotes = new Map(quoteList.map((q) => [q.id, q]))
    const rates = await usdRates().catch((e) => new Error(`exchange rates couldn't be read: ${errText(e)}`))
    if (rates instanceof Error) return readError(rates)
    const applyIds = Array.isArray(body.apply) ? new Set(body.apply.map(Number)) : null
    type Row = { id: number; store: string; title: string; shopify: string; live: boolean; now_price: number | null; now_compare: number | null; new_price: number | null; new_compare: number | null; after_price?: number | null; after_compare?: number | null; status: string; done?: string; error?: string }
    const rows: Row[] = []
    // Put live from here while its quote was open: still waiting, or quoted after it went live
    // (a product marked live by the Shopify sync before it set published_at: its last change, audit 20 Dec 2026)
    const liveBeforeQuote = (j: QJob, q: ProductQuote | undefined) => {
      const at = liveAt(j)
      return j.status === "published" && !!at && !!q && (q.status === "waiting" || (!!q.quoted_at && q.quoted_at > at))
    }
    // A product that was live and is a draft now is left alone (owner, 24 Dec 2026: "drafted items dont need repricing
    // again"): it gets the quote price at the moment it goes live again
    const todo = jobs.filter((x) => x.shopify_product_id && ((x.status === "in_shopify" && !wasLive(x)) || liveBeforeQuote(x, quotes.get(quoteKey(x.store, x.source_url)))))
    // Read from Shopify 100 at a time (audit, 22 Dec 2026: one by one, a long list ran past the 120 s). The products being
    // changed now are still read one by one, right before the change.
    const inShop = await readFirstPrices(todo.filter((x) => !applyIds?.has(x.id) && !(x.status === "published" && quotes.get(quoteKey(x.store, x.source_url))?.status === "waiting")))
    for (const j of todo) {
      const pid = String(j.shopify_product_id).split("/").pop()!
      const q = quotes.get(quoteKey(j.store, j.source_url))
      const live = j.status === "published"
      const row: Row = { id: j.id, store: j.store, title: j.title || j.first_title || "", shopify: pid, live, now_price: null, now_compare: null, new_price: null, new_compare: null, status: "" }
      rows.push(row)
      if (live && q?.status === "waiting") { row.status = "waiting for USAdrop's quote"; continue }
      try {
        const known = inShop.get(`${j.store}|${pid}`)
        if (known instanceof Error) throw known
        const d: { product: FirstPrice | null } = known !== undefined ? { product: known } : await shopifyGql(j.store,
          `query($id: ID!) { product(id: $id) { status variants(first: 1) { nodes { price compareAtPrice } } } }`, { id: `gid://shopify/Product/${pid}` })
        if (!d.product) { row.status = "not in Shopify any more"; continue }
        const v = d.product.variants.nodes[0]
        row.now_price = v ? Number(v.price) : null
        row.now_compare = v && Number(v.compareAtPrice) ? Number(v.compareAtPrice) : null
        if (!live && d.product.status !== "DRAFT") { row.status = `${d.product.status.toLowerCase()}: not changed here (only drafts)`; continue }
        if (live && d.product.status !== "ACTIVE") { row.status = `${d.product.status.toLowerCase()} in Shopify now: not changed here`; continue }
        if (!q) { row.status = "no USAdrop quote"; continue }
        if (q.in_stock === false || q.status === "no_stock") { row.status = live ? "USAdrop: not in stock, but it is live: put it back to draft" : "USAdrop: not in stock"; continue }
        if (q.status !== "quoted") { row.status = "waiting for USAdrop's quote"; continue }
        const p = priceFromQuote(q, rates)
        if (!p) { row.status = "quote has no price"; continue }
        row.new_price = p.sale; row.new_compare = p.compare_at
        const same = row.now_price != null && Math.abs(row.now_price - p.sale) < 0.005 && Math.abs((row.now_compare || 0) - (p.compare_at || 0)) < 0.005
        row.status = same ? "matches the quote" : "change"
        if (!same && applyIds?.has(j.id)) {
          // A live product's price is a feed change: within the day's 20% max, logged for the feed %
          if (live) {
            const room = await feedRoom(j.store, pid, "price")
            if (!room.ok) { row.error = room.error; continue }
          }
          await setPrice(j.store, pid, row.now_price || 0, p.sale, p.compare_at)
          if (live) {
            await logFeedChange({ store: j.store, product_id: pid, title: row.title, kind: "price", old_value: row.now_price != null ? row.now_price.toFixed(2) : null, new_value: p.sale.toFixed(2), reason: "USAdrop quoted it after it went live: price set to the quote (28-32% COGS)" })
            // Same table as Price Suggestions, so its 7-day wait sees this change
            if (row.now_price) await db.from("price_changes").insert({ product_name: row.title || pid, store: j.store, old_price: row.now_price, new_price: p.sale, change_pct: Math.round(((p.sale - row.now_price) / row.now_price) * 1000) / 10, rule: "usadrop_quote", status: "applied", applied_at: new Date().toISOString() }).then(() => undefined, () => undefined)
          }
          // The quote becomes its USAdrop price; a live product keeps a USAdrop price it already has (locked, 13 Dec 2026)
          await db.from("usadrop_prices").upsert({ store: j.store, product_id: pid, title: row.title, price_usd: q.unit_usd, updated_at: new Date().toISOString(), updated_by: "listing-quote" }, { onConflict: "store,product_id", ignoreDuplicates: live }).then(() => clearUsadropPrices(), () => {})
          await db.from("listing_jobs").update({ price: p.sale, updated_at: new Date().toISOString() }).eq("id", j.id)
          // After: what Shopify has now (setPrice already checked every variant)
          const a: { product: { variants: { nodes: { price: string; compareAtPrice: string | null }[] } } | null } = await shopifyGql(j.store,
            `query($id: ID!) { product(id: $id) { variants(first: 1) { nodes { price compareAtPrice } } } }`, { id: `gid://shopify/Product/${pid}` })
          const av = a.product?.variants.nodes[0]
          row.after_price = av ? Number(av.price) : null
          row.after_compare = av && Number(av.compareAtPrice) ? Number(av.compareAtPrice) : null
          row.done = `set to ${p.sale.toFixed(2)}${p.compare_at ? `, compare-at ${p.compare_at.toFixed(2)}` : ", no compare-at"} (read back from Shopify${live ? "; counted toward the feed %" : ""})`
          row.status = "changed"
        }
      } catch (x) { row.error = x instanceof Error ? x.message : String(x) }
    }
    return NextResponse.json({ ok: true, asked, cogs, sheet, approved: jobs.filter((j) => j.status === "approved").length, rows, rate_date: rates.date, ...(cogsErrors.length ? { cogs_error: Array.from(new Set(cogsErrors)).join("; ") } : {}), ...(askedError ? { asked_error: askedError } : {}) })
  }
  // { action: "set_price", id, price } (owner, 19 Dec 2026: "make me be able to change pricing" on Product Launch's ready
  // list): a Shopify draft that USAdrop hasn't quoted yet gets the owner's price, at the nearest 4.95/9.95 (owner, 17 Dec),
  // one price for every size, the compare-at at the same % off (max 70%), read back from Shopify. Only drafts (a draft
  // isn't in the Google feed, so no feed change); a quoted product keeps the quote price (28-32% COGS, Kevin). When USAdrop
  // quotes it later, Check all quotes sets the quote price, as for every product put in before its quote.
  if (body.action === "set_price") {
    const raw = Number(body.price)
    if (!(raw > 0) || raw > 10000) return NextResponse.json({ error: "Type a price above 0" }, { status: 400 })
    const price = near495(raw)
    const db = getServiceClient()
    const { data: job, error: e } = await db.from("listing_jobs").select("*").eq("id", Number(body.id)).single()
    if (e || !job) return NextResponse.json({ error: "Listing not found" }, { status: 404 })
    const j = job as Job
    if (j.status !== "in_shopify" || !j.shopify_product_id) return NextResponse.json({ error: "Not a Shopify draft (any more): reload the page" }, { status: 409 })
    const quotes = await loadQuotes().catch((x) => new Error(errText(x)))
    if (quotes instanceof Error) return readError(quotes)
    const q = quotes.find((x) => x.id === quoteKey(j.store, j.source_url))
    if (q && q.status !== "waiting") return NextResponse.json({ error: q.status === "quoted" ? "USAdrop quoted it: it keeps the quote price (28-32% COGS)" : "USAdrop says it's not in stock: don't list it" }, { status: 409 })
    const pid = String(j.shopify_product_id).split("/").pop()!
    const gid = `gid://shopify/Product/${pid}`
    const read = async () => {
      const d: { product: { status: string; variants: { nodes: { price: string; compareAtPrice: string | null }[] } } | null } = await shopifyGql(j.store,
        `query($id: ID!) { product(id: $id) { status variants(first: 250) { nodes { price compareAtPrice } } } }`, { id: gid })
      return d.product
    }
    try {
      const before = await read()
      if (!before) return NextResponse.json({ error: "Not in Shopify any more" }, { status: 409 })
      if (before.status !== "DRAFT") return NextResponse.json({ error: `It is ${before.status.toLowerCase()} in Shopify, not a draft: change a live price on Product Actions (it counts toward the feed %)` }, { status: 409 })
      const old = Number(before.variants.nodes[0]?.price) || 0
      await setPrice(j.store, pid, old, price)
      const after = await read()
      const ps = (after?.variants.nodes || []).map((v) => Number(v.price))
      if (!ps.length || ps.some((p) => Math.abs(p - price) >= 0.005)) return NextResponse.json({ error: `Read back from Shopify: ${Array.from(new Set(ps.map((p) => p.toFixed(2)))).join(" / ") || "no variants"}, expected ${price.toFixed(2)}` }, { status: 500 })
      const cmps = Array.from(new Set((after?.variants.nodes || []).map((v) => Number(v.compareAtPrice) || 0)))
      await db.from("listing_jobs").update({ price, updated_at: new Date().toISOString() }).eq("id", j.id)
      return NextResponse.json({ ok: true, price, old, compare_at: cmps.length === 1 && cmps[0] > 0 ? cmps[0] : null, variants: ps.length })
    } catch (x) {
      return NextResponse.json({ error: x instanceof Error ? x.message : String(x) }, { status: 500 })
    }
  }
  // Product Launch, per ready product (owner, 19 Dec 2026: "make me able to change the product in here also and still
  // delete also"). Only Shopify DRAFTS (not in the Google feed, so no feed change); a live product goes through Product
  // Actions. Both read back from Shopify.
  //   { action: "edit_draft", id, after: { title, description, features } }: the listing text, in the Shopify draft too
  //     (title, description + key features, the same layout as when the draft was made)
  //   { action: "remove_draft", id }: Delete = the Shopify draft is ARCHIVED (it can be restored in Shopify; nothing is
  //     lost) and the listing is rejected, so it leaves Product Launch; the same as archiving it in Shopify by hand
  if (body.action === "edit_draft" || body.action === "remove_draft") {
    const db = getServiceClient()
    const { data: job, error: e } = await db.from("listing_jobs").select("*").eq("id", Number(body.id)).single()
    if (e || !job) return NextResponse.json({ error: "Listing not found" }, { status: 404 })
    const j = job as Job
    if (j.status !== "in_shopify" || !j.shopify_product_id) return NextResponse.json({ error: "Not a Shopify draft (any more): reload the page" }, { status: 409 })
    const gid = j.shopify_product_id.startsWith("gid://") ? j.shopify_product_id : `gid://shopify/Product/${j.shopify_product_id}`
    type P = { status: string; title: string; descriptionHtml: string } | null
    const read = async (): Promise<P> => (await shopifyGql<{ product: P }>(j.store, `query($id: ID!) { product(id: $id) { status title descriptionHtml } }`, { id: gid })).product
    const update = async (product: Record<string, unknown>) => {
      const d = await shopifyGql<{ productUpdate: { userErrors: { message: string }[] } }>(j.store,
        `mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { userErrors { message } } }`, { product: { id: gid, ...product } })
      if (d.productUpdate.userErrors.length) throw new Error(`Shopify: ${d.productUpdate.userErrors.map((x) => x.message).join("; ").slice(0, 200)}`)
    }
    try {
      const now = await read()
      if (!now) return NextResponse.json({ error: "Not in Shopify any more: reload the page" }, { status: 409 })
      if (now.status !== "DRAFT") return NextResponse.json({ error: `It is ${now.status.toLowerCase()} in Shopify, not a draft: change a live product on Product Actions (it counts toward the feed %)` }, { status: 409 })
      if (body.action === "remove_draft") {
        await update({ status: "ARCHIVED" })
        const after = await read()
        if (after?.status !== "ARCHIVED") return NextResponse.json({ error: `Read back from Shopify: still ${String(after?.status || "unknown").toLowerCase()}` }, { status: 500 })
        const { data, error: ue } = await db.from("listing_jobs").update({ status: "rejected", error: "Deleted on Product Launch: archived in Shopify (restore it there if needed).", updated_at: new Date().toISOString() }).eq("id", j.id).select().single()
        if (ue) return NextResponse.json({ error: ue.message }, { status: 500 })
        return NextResponse.json({ ...data, error: null }) // the row's own note is not an error (22 Dec 2026: "Not deleted: Deleted on Product Launch…")
      }
      const a = (body.after || {}) as { title?: unknown; description?: unknown; features?: unknown }
      const title = String(a.title ?? "").replace(/\s+/g, " ").trim()
      const description = String(a.description ?? "").trim()
      const features = (Array.isArray(a.features) ? a.features : []).map((f) => String(f).trim()).filter(Boolean).slice(0, 15)
      if (title.length < 5) return NextResponse.json({ error: "The title is too short" }, { status: 400 })
      if (title.length > 150) return NextResponse.json({ error: `The title is ${title.length} characters: Google shows at most 150` }, { status: 400 })
      if (!description) return NextResponse.json({ error: "The description is empty" }, { status: 400 })
      const next: GeneratedListing = { ...(j.after as GeneratedListing), title, description, features }
      const html = listingHtml(next)
      await update({ title, descriptionHtml: html })
      const back = await read()
      if (back?.title !== title) return NextResponse.json({ error: `Read back from Shopify: the title is "${back?.title ?? "?"}"` }, { status: 500 })
      const gmc = j.before ? gmcFor(j.before, next, j.price) : j.gmc
      const { data, error: ue } = await db.from("listing_jobs").update({ after: next, gmc, updated_at: new Date().toISOString() }).eq("id", j.id).select().single()
      if (ue) return NextResponse.json({ error: ue.message }, { status: 500 })
      return NextResponse.json({ ...data, error: null }) // saved: an older note on the row (a Put live that failed) is not this answer
    } catch (x) {
      return NextResponse.json({ error: x instanceof Error ? x.message : String(x) }, { status: 500 })
    }
  }
  // { action: "reprice", ids }: set the competitor-based price on listings that aren't in Shopify yet.
  // { action: "reprice", auto: true }: every listing not in Shopify yet whose price is still the old rounded-up one
  // (owner, 17 Dec 2026: "round to the nearest 4.95 or 9.95"); a price typed on the card is left alone.
  if (body.action === "reprice") {
    const auto = body.auto === true
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((n: number) => n > 0).slice(0, 200)
    const db = getServiceClient()
    const base = db.from("listing_jobs").select("*").in("status", ["review", "approved", "error"])
    const { data: js, error: e } = await (auto ? base : base.in("id", ids))
    if (e) return NextResponse.json({ error: e.message }, { status: 500 })
    const out: { id: number; price: number | null; from?: string; error?: string }[] = []
    for (const j of (js || []) as Job[]) {
      try {
        const l = await launchFor(j.store, j.source_url, j.before)
        if (!l) { out.push({ id: j.id, price: null, error: "competitor currency or rate unknown" }); continue }
        if (auto && !(j.price != null && Math.abs(Number(j.price) - end495(l.converted)) < 0.005 && Math.abs(Number(j.price) - l.sale) >= 0.005)) continue
        const before = j.before ? { ...j.before, currency: l.src_currency, compareAt: l.src_compare_at, srcPrice: l.src_price } : j.before
        const gmc = before && j.after ? gmcFor(before, j.after, l.sale) : j.gmc
        await db.from("listing_jobs").update({ price: l.sale, before, gmc, updated_at: new Date().toISOString() }).eq("id", j.id)
        out.push({ id: j.id, price: l.sale, from: `${l.src_price} ${l.src_currency} = ${l.converted} ${l.currency}` })
      } catch (x) { out.push({ id: j.id, price: null, error: x instanceof Error ? x.message : String(x) }) }
    }
    return NextResponse.json({ ok: true, jobs: out })
  }
  const db = getServiceClient()
  const { data: job, error } = await db.from("listing_jobs").select("*").eq("id", body.id).single()
  if (error || !job) return NextResponse.json({ error: "Job not found" }, { status: 404 })
  const j = job as Job
  const now = new Date().toISOString()
  const update = async (fields: Record<string, unknown>) => {
    const { data, error: e } = await db.from("listing_jobs").update({ ...fields, updated_at: now }).eq("id", j.id).select().single()
    if (e) throw new Error(e.message)
    return data
  }

  // The Shopify draft of an approved listing (never live). Approve calls it straight away (owner, 17 Dec 2026: "make the
  // process smoother, I did approve all already but it doesn't show"); Put in Shopify as draft tries again.
  const makeDraft = async (j: Job) => {
    if (!j.before || !j.after) throw new Error("Listing missing")
    // Claim the job first (audit, 20 Dec 2026): the owner's click and the hourly listing-drafts job could both make a
    // draft of the same listing, so the store got two. Only one claim lands (status and last change unchanged since read).
    let claim = db.from("listing_jobs").update({ updated_at: new Date().toISOString() }).eq("id", j.id).eq("status", "approved")
    claim = j.updated_at ? claim.eq("updated_at", j.updated_at) : claim.is("updated_at", null)
    const { data: claimed, error: ce } = await claim.select("id")
    if (ce) throw new Error(ce.message)
    if (!claimed?.length) throw new Error(DRAFT_BUSY)
    // Quoted by USAdrop (Ready for quotation): the quote sets the price (30% COGS) and compare-at (source's % off,
    // max 70%), and the quote becomes the product's USAdrop price. Not quoted yet (owner, 17 Dec 2026: "make me able
    // to put them in draft and still resync cog later"): the draft goes in at the competitor-based price on the card;
    // once USAdrop quotes it, the quote becomes its COGS (quotations "quote") and Resync USAdrop quotes → Apply sets
    // the quote price on the draft. It may go live before the quote (17 Dec 2026, "publish" below); Check all quotes on
    // Product Launch then sets the quote price on the live product. Not in stock = no draft.
    const quotes = await loadQuotes()
    const qk = quoteKey(j.store, j.source_url)
    let quote = quotes.find((x) => x.id === qk)
    if (!quote) {
      // Ask USAdrop's quote now; a closed competitor store still gets on the list from what we read earlier
      const base = quoteBase(quotes)
      const b = j.before
      const src = await fetchQuoteSource(j.source_url).catch(() => ({
        title: b.title, image: b.images[0] || null, variants: b.variants.map((v) => v.title).filter((t) => t && t !== "Default Title"),
        src_price: b.srcPrice ?? b.price ?? null, src_compare_at: b.compareAt ?? null, src_currency: b.currency ?? null,
      }))
      quote = { id: qk, store: j.store, source_url: j.source_url, ...src, listing_job_id: j.id, added_at: now, status: "waiting" }
      quotes.push(quote)
      await saveQuoteChanges(base, quotes)
    } else if (quote.deleted_at) await askQuotes([j]).catch(() => 0) // deleted before, listed again: back on the page
    if (quote.status === "no_stock" || quote.in_stock === false) throw new Error("USAdrop says this product is not in stock: don't list it")
    const fromQuote = quote.status === "quoted" ? priceFromQuote(quote, await usdRates()) : null
    if (quote.status === "quoted" && !fromQuote) throw new Error("The quote has no price per item")
    if (!fromQuote && !j.price) throw new Error("No price yet (the competitor's currency couldn't be read): type your price on the card first")
    const pricing = fromQuote || {
      sale: j.price!, currency: STORE_CURRENCY[j.store] || "USD",
      compare_at: launchCompareAt(j.price!, j.before.srcPrice ?? j.before.price, j.before.compareAt ?? null, qk), // same pick as the card
    }
    // An earlier try may have made this draft while its answer got lost: look for it first, never a second one (audit,
    // 22 Dec 2026). It gets today's price and the photo per colour, in case that try was cut off before those.
    const mark = markOf(j.notes)
    const lost = mark ? await findLostDraft(j.store, j.after.title, mark.since) : null
    if (mark && !lost && stillMaking(mark, Date.now())) throw new Error("Shopify may still be making this draft: try again in 3 minutes")
    if (lost) {
      await setPrice(j.store, lost.id.split("/").pop()!, 0, pricing.sale, pricing.compare_at)
      if (j.before.url) await linkSourcePhotos(j.store, lost.id, j.before.url)
    } else await update({ notes: withMark(j.notes, new Date().toISOString()) })
    const created = lost || await createDraftInShopify({ store: j.store, before: j.before, after: j.after, price: pricing.sale, compareAt: pricing.compare_at, onePrice: true })
      .catch(async (x) => { if (x instanceof DraftRefused) await update({ notes: withoutMark(j.notes) }).catch(() => null); throw x })
    const priceNote = `${lost ? "Draft of an earlier try found in Shopify, not made twice" : "Draft made"} · price ${pricing.sale.toFixed(2)} ${pricing.currency} (${fromQuote ? `30% COGS from USAdrop's quote $${quote.unit_usd}` : "competitor's price; USAdrop quote pending: once quoted, the quote is its COGS and Resync USAdrop quotes sets the quote price"})${pricing.compare_at ? `, compare-at ${pricing.compare_at.toFixed(2)}` : ""}`
    // The draft is saved here at once (audit, 20 Dec 2026): it was saved only after the size chart, collections and photo
    // check, so a run cut off at 120 s left the job "approved" and the hourly job made a second draft. Tried twice.
    // published_at empty: this is a new product, never live yet, also when the listing had an earlier one (22 Dec 2026).
    const draftRow = { status: "in_shopify", shopify_product_id: created.id, shopify_admin_url: adminUrl(j.store, created.id), published_at: null, error: null, price: pricing.sale, notes: `${priceNote} · size chart, collections and photos not checked yet` }
    // A few tries over ~10 s (audit review, 20 Dec 2026): unsaved, the job stays "approved" and the hourly job would make
    // a second draft. Still unsaved = the error below, which the hourly job skips (it never drafts that job again).
    const saveDraft = async () => {
      let last: unknown = null
      for (const wait of [0, 1000, 3000, 6000]) {
        if (wait) await new Promise((r) => setTimeout(r, wait))
        try { return await update(draftRow) } catch (x) { last = x }
      }
      throw last
    }
    await saveDraft().catch((x) => {
      throw new Error(`${DRAFT_MADE} (${draftRow.shopify_admin_url}) but the dashboard couldn't save it (${x instanceof Error ? x.message : String(x)}). Archive that draft in Shopify before trying again.`)
    })
    // COGS from the first order on: the quoted price becomes this product's USAdrop price (not quoted = none yet, never a guess)
    const pidNum = created.id.split("/").pop() || created.id
    if (fromQuote) await db.from("usadrop_prices").upsert({ store: j.store, product_id: pidNum, title: j.after.title, price_usd: quote.unit_usd, updated_at: now, updated_by: "listing-quote" }, { onConflict: "store,product_id" }).then(() => clearUsadropPrices(), () => {})
    // Straight after the draft: the competitor's size chart (our sizes, cm) and the right collections. Neither can fail the draft.
    const [chart, cols, photos] = await Promise.all([
      j.source_url ? addSizeChart(j.store, created.id, j.source_url) : Promise.resolve("no size chart: no source link"),
      addToCollections(j.store, created.id, { title: j.after.title, productType: j.before.productType, tags: j.before.tags }).then((r) => r.text),
      checkPhotos(j.store, created.id),
    ])
    return update({ notes: `${priceNote} · ${photos} · ${chart} · ${cols}` })
  }

  try {
    switch (body.action) {
      case "save": {
        if (!j.before) throw new Error("Nothing to save yet")
        const cut = cutText(j.after, body.after)
        if (cut) return NextResponse.json({ error: cut }, { status: 400 }) // not written on the listing as its error
        const after: GeneratedListing = body.after
        const price = body.price === null || body.price === "" ? null : Number(body.price)
        // Editing an approved listing sends it back to review
        return NextResponse.json(await update({ after, price, gmc: gmcFor(j.before, after, price), status: j.status === "approved" ? "review" : j.status }))
      }
      case "regenerate": {
        await update({ status: "working" })
        return NextResponse.json(await runGeneration(j, !j.before, body.notes))
      }
      case "retry":
        await update({ status: "working" })
        return NextResponse.json(await runGeneration(j, true))
      case "use_link": {
        // Another store's link for the same product (its first store closed): the listing is written again from it,
        // and the launch price comes from this store's price
        let next: URL
        try { next = new URL(String(body.url || "")) } catch { throw new Error("Not a valid link") }
        if (!/^https?:$/.test(next.protocol) || !next.pathname.includes("/products/")) throw new Error("Not a Shopify product link (it needs /products/<name> in it).")
        await moveIdeaLink(j.store, j.source_url, next.toString(), `Product Importer: link changed to ${hostOf(next.toString())} (same product).`).catch(() => {})
        const fresh = await update({ source_url: next.toString(), before: null, after: null, gmc: null, price: null, error: null, status: "working" })
        return NextResponse.json(await runGeneration(fresh as Job, true))
      }
      case "approve": {
        if (!j.before || !j.after) throw new Error("Nothing to approve yet")
        if (j.status === "in_shopify" || j.status === "published") throw new Error("Already in Shopify")
        const gmc = gmcFor(j.before, j.after, j.price)
        if (!isReady(gmc)) throw new Error("Fix the critical GMC issues first")
        // Already approved: its draft may be being made right now (the hourly job), so the claim in makeDraft decides
        const approved = j.status === "approved" ? j : (await update({ status: "approved", gmc })) as Job
        // Approve = also the Shopify draft (not live). When the draft can't be made yet (USAdrop: not in stock, no
        // price, a Shopify error), it stays Approved with the reason, and Put in Shopify as draft tries again.
        try {
          return NextResponse.json(await makeDraft(approved))
        } catch (x) {
          const m = x instanceof Error ? x.message : String(x)
          if (m === DRAFT_BUSY) return NextResponse.json({ ...approved, error: m }) // the other run saves its own result
          return NextResponse.json(await update({ error: `Approved, no Shopify draft yet: ${m}` }))
        }
      }
      case "reject":
        return NextResponse.json(await update({ status: "rejected" }))
      case "reopen": {
        const open = await update({ status: "review" })
        await askQuotes([j]).catch(() => 0) // its quote left the list when it was rejected; not read = the draft step asks
        return NextResponse.json(open)
      }
      case "draft": {
        if (j.status !== "approved") throw new Error("Approve the listing first")
        return NextResponse.json(await makeDraft(j))
      }
      case "publish": {
        if (j.status !== "in_shopify" || !j.shopify_product_id) throw new Error("Create the Shopify draft first")
        if (!mayGoLive(j, null)) throw new Error(WAS_LIVE_REFUSED)
        // Before USAdrop's quote is fine (owner, 17 Dec 2026: "let me skip the usadrop quotation then we will just change
        // the price after we do got the quote later again"; was: only once quoted, 12 Dec 2026). It goes live at the
        // competitor-based price; Check all quotes on Product Launch sets the quote price once USAdrop answers.
        const pq = (await loadQuotes()).find((x) => x.id === quoteKey(j.store, j.source_url))
        if (pq && (pq.status === "no_stock" || pq.in_stock === false)) throw new Error("USAdrop says this product is not in stock: don't put it live")
        const beforeQuote = !pq || pq.status === "waiting"
        // Quoted after the draft was made: it goes live at the quote price (28-32% COGS), never at the competitor-based
        // price (owner, 17 Dec 2026: "resync saleprice if we got the usadrop quote"). Within 28-32% = fine.
        // Set here when Shopify has another price (owner, 24 Dec 2026: always repriced before it goes live).
        const pid = String(j.shopify_product_id).split("/").pop() || String(j.shopify_product_id)
        const right = pq?.status === "quoted" ? rightPrice(j.store, pid, pq, [], await usdRates()) : null
        if (pq?.status === "quoted" && !right) throw new Error("USAdrop's quote has no usable price per item, so it stays a draft")
        const since = amsterdamDayStart()
        const count = liveToday(await db
          .from("listing_jobs")
          .select("id", { count: "exact", head: true })
          .eq("store", j.store)
          .gte("published_at", since))
        if (count >= PUBLISH_PER_DAY) throw new Error(`Already ${count} published today for ${j.store}. Drafting SOP: publish 10 a day; the rest stays as draft until tomorrow.`)
        // Google stores: never change more than 15% of the feed per day (GMC Health counter)
        const room = await feedRoom(j.store, pid, "publish")
        if (!room.ok) throw new Error(room.error)
        const sizes = await fixDraftSizes(j.store, pid, j.after?.title || null)
        if (!sizes.ok) throw new Error(`Sizes couldn't be put in the store's format, so it stays a draft: ${sizes.msg}`)
        const gid = `gid://shopify/Product/${pid}`
        const priced = right ? await setRightPrice(j.store, pid, right, (await shopifyPrices(j.store, [gid]))[gid]).catch((x) => { throw new Error(`Not put live: ${errText(x)}`) }) : null
        await fixDraftType(j.store, pid).catch(() => null)
        const channels = await publishInShopify(j.store, j.shopify_product_id)
        await logFeedChange({ store: j.store, product_id: pid, kind: "publish", old_value: "draft", new_value: "active", reason: "Listing workflow: published" })
        // Live in Shopify now: the save is tried twice (a failed one is put right by the next load's Shopify sync)
        const live = { status: "published", published_at: now, error: null, ...(priced ? { price: priced.to } : {}), notes: `Published to: ${channels.join(", ")}${priced ? ` · ${pricedText(priced)}` : ""}${beforeQuote ? " · before USAdrop's quote: Check all quotes sets the quote price once USAdrop answers" : ""}` }
        return NextResponse.json(await update(live).catch(() => update(live)))
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 })
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    // Another run is making this draft: its own result is saved, nothing written over it here
    if (message !== DRAFT_BUSY) await db.from("listing_jobs").update({ error: message, updated_at: now }).eq("id", j.id)
    return NextResponse.json({ error: message }, { status: message === DRAFT_BUSY ? 409 : 400 })
  }
}
const DRAFT_BUSY = "This draft is already being made: reload in a minute"
// Start of the error when the Shopify draft exists but the job couldn't be saved: the hourly listing-drafts job skips it
const DRAFT_MADE = "The Shopify draft was made"

// DELETE ?id=1 (one) or ?ids=1,2,3 (several, from the selection bar). Only removes the workflow rows:
// nothing in Shopify is touched. Live products are never deleted; in bulk, Shopify drafts aren't either.
export async function DELETE(req: NextRequest) {
  const sp = new URL(req.url).searchParams
  const id = sp.get("id")
  const ids = (sp.get("ids") || "").split(",").map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0)
  if (!id && !ids.length) return NextResponse.json({ error: "id or ids required" }, { status: 400 })
  const db = getServiceClient()
  if (ids.length) {
    const { data, error } = await db.from("listing_jobs").delete().in("id", ids.slice(0, 1000)).not("status", "in", "(published,in_shopify)").select("id,store,source_url")
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    await closeDeletedIdeas(db, data || []).catch(() => null)
    return NextResponse.json({ ok: true, deleted: (data || []).length })
  }
  const { data, error } = await db.from("listing_jobs").delete().eq("id", id).neq("status", "published").select("id,store,source_url")
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  await closeDeletedIdeas(db, data || []).catch(() => null)
  return NextResponse.json({ ok: true })
}

// A listing deleted here takes its Product Idea out of the batch (owner, 17 Dec 2026: a deleted listing's idea stayed
// "queued" and came back as "waiting for a listing"). Rejected = the batch counts it as dropped out, so Refill replaces
// it. Not when another listing of the same product is still open (deleting a duplicate).
async function closeDeletedIdeas(db: ReturnType<typeof getServiceClient>, gone: { store: string; source_url: string }[]) {
  if (!gone.length) return
  const day = new Date().toISOString().slice(0, 10)
  // Every row, page by page; a failed read throws, so no idea is rejected on half a list (audit, 22 Dec 2026)
  const goneStores = Array.from(new Set(gone.map((g) => g.store)))
  const open = await selectAll<{ id: number; store: string; source_url: string }>(db, "listing_jobs", "id,store,source_url", (q) => q.in("store", goneStores)
    .in("status", ["working", "review", "approved", "in_shopify", "published", "error"]), "id")
  const still = new Set(open.map((j) => `${j.store}|${normLink(j.source_url)}`))
  const ideas = await selectAll<{ id: number; target_store: string; source_url: string | null; last_import_job_id: number | null }>(db, "opportunities", "id,target_store,source_url,last_import_job_id", (q) => q.in("status", ["queued", "failed"])
    .in("target_store", goneStores), "id")
  for (const g of gone) {
    const k = `${g.store}|${normLink(g.source_url)}`
    if (still.has(k)) continue
    for (const o of ideas) {
      if (o.last_import_job_id || `${o.target_store}|${normLink(o.source_url)}` !== k) continue
      await setStatus(db, o.id, "rejected", `Listing deleted in the Product Importer (${day}).`, {}, ["queued", "failed"]).catch(() => null)
    }
  }
}
