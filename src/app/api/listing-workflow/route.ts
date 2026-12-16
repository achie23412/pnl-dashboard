import { NextRequest, NextResponse } from "next/server"
import { addSizeChart } from "@/lib/size-chart"
import { getServiceClient } from "@/lib/supabase"
import {
  WORKFLOW_STORES, fetchSourceProduct, createDraftInShopify, publishInShopify, writeAndCheckListing, adminUrl, shopifyStatuses, addToCollections, checkPhotos,
  type SourceProduct, type GeneratedListing,
} from "@/lib/listing-workflow"
import { checkListing, isReady } from "@/lib/gmc-check"
import { feedRoom, logFeedChange } from "@/lib/gmc-health"
import { clearUsadropPrices } from "@/lib/usadrop-prices"
import { launchCompareAt } from "@/lib/sale-cap"
import { loadQuotes, saveQuotes, quoteKey, fetchQuoteSource, usdRates, priceFromQuote, competitorLaunch } from "@/lib/product-quotes"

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
}

const gmcFor = (before: SourceProduct, after: GeneratedListing, price: number | null) =>
  checkListing(
    { ...after, price, images: before.images, variants: before.variants },
    `${before.title} ${before.description} ${before.productType} ${before.tags.join(" ")}`,
  )

const amsterdamDayStart = () => {
  const d = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
  // the real offset that day (+01:00 in winter, +02:00 in summer), not always +01:00
  const off = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Amsterdam", timeZoneName: "shortOffset" })
    .formatToParts(new Date(`${d}T12:00:00Z`)).find((p) => p.type === "timeZoneName")?.value || "GMT+1"
  const m = off.match(/GMT([+-])(\d{1,2})/)
  return new Date(`${d}T00:00:00${m ? m[1] : "+"}${m ? m[2].padStart(2, "0") : "01"}:00`).toISOString()
}

// Sync with Shopify: a product made here as a draft can be published, archived or deleted in Shopify
// itself. Every load of the list checks the real status of every Shopify product in it (owner: always
// sync, straight away). The hourly warm cron also loads it, so it stays in sync when nobody has the page open.
async function syncWithShopify(db: ReturnType<typeof getServiceClient>, jobs: Job[]) {
  const inShop = jobs.filter((j) => j.shopify_product_id && ["in_shopify", "published"].includes(j.status))
  const byStore = new Map<string, Job[]>()
  for (const j of inShop) byStore.set(j.store, [...(byStore.get(j.store) || []), j])
  const changed: { id: number; patch: Record<string, unknown> }[] = []
  const errors: string[] = []
  for (const [store, list] of Array.from(byStore)) {
    let st: Record<string, "ACTIVE" | "DRAFT" | "ARCHIVED" | null>
    try { st = await shopifyStatuses(store, list.map((j) => j.shopify_product_id!)) } catch (e) { errors.push(`${store}: ${e instanceof Error ? e.message : String(e)}`); continue }
    for (const j of list) {
      const gid = j.shopify_product_id!.startsWith("gid://") ? j.shopify_product_id! : `gid://shopify/Product/${j.shopify_product_id}`
      if (!(gid in st)) continue
      const s = st[gid]
      if (s === "ACTIVE" && j.status === "in_shopify") changed.push({ id: j.id, patch: { status: "published", error: null, notes: "Live in Shopify: published in Shopify itself, not from here." } })
      else if (s === "DRAFT" && j.status === "published") changed.push({ id: j.id, patch: { status: "in_shopify", notes: "Back to draft in Shopify." } })
      else if (s === "ARCHIVED" && j.status !== "rejected") changed.push({ id: j.id, patch: { status: "rejected", error: "Archived in Shopify." } })
      else if (s === null && j.status !== "rejected") changed.push({ id: j.id, patch: { status: "rejected", error: "Deleted in Shopify." } })
    }
  }
  const now = new Date().toISOString()
  for (const c of changed) {
    await db.from("listing_jobs").update({ ...c.patch, updated_at: now }).eq("id", c.id)
    const j = jobs.find((x) => x.id === c.id)
    if (j) Object.assign(j, c.patch)
  }
  return { changed: changed.length, errors }
}

export async function GET(req: NextRequest) {
  const db = getServiceClient()
  // All jobs (was capped at 300), newest first
  const data: Job[] = []
  for (let from = 0; ; from += 1000) {
    const { data: page, error } = await db.from("listing_jobs").select("*").order("created_at", { ascending: false }).range(from, from + 999)
    if (error) return NextResponse.json({ error: `listing_jobs: ${error.message}` }, { status: 500 })
    data.push(...((page || []) as Job[]))
    if (!page || page.length < 1000 || from >= 9000) break
  }
  void req
  const sync = await syncWithShopify(db, data).catch((e) => ({ changed: 0, errors: [e instanceof Error ? e.message : String(e)] }))
  const since = amsterdamDayStart()
  const publishedToday: Record<string, number> = {}
  for (const s of WORKFLOW_STORES) publishedToday[s] = 0
  for (const j of data || []) if (j.published_at && j.published_at >= since) publishedToday[j.store] = (publishedToday[j.store] || 0) + 1
  // The price each listing will get from its USAdrop quote (same rule as the draft step), shown on the card
  const open = data.filter((j) => ["working", "review", "approved", "error"].includes(j.status))
  let quoteErr: string | null = null
  if (open.length) {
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
    } catch (e) { quoteErr = e instanceof Error ? e.message : String(e) }
  }
  return NextResponse.json({ jobs: data, publishedToday, limit: PUBLISH_PER_DAY, sync, quote_error: quoteErr })
}

// POST { url, store, notes? } → runs fetch + generate + GMC check for one product
export async function POST(req: NextRequest) {
  const { url, store, notes } = await req.json()
  if (!url || !WORKFLOW_STORES.includes(store)) return NextResponse.json({ error: "url and a Google store are required" }, { status: 400 })
  const db = getServiceClient()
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
async function launchFor(store: string, url: string, before?: SourceProduct | null) {
  const src = await fetchQuoteSource(url)
  const p = competitorLaunch(store, src.src_price ?? before?.price ?? null, src.src_compare_at, src.src_currency ?? null, await usdRates(), quoteKey(store, url))
  return p ? { ...p, src_price: src.src_price, src_compare_at: src.src_compare_at, src_currency: src.src_currency ?? null } : null
}

// Put jobs on Ready for quotation (USAdrop) if they aren't on it yet. Returns how many were added.
async function askQuotes(jobs: Pick<Job, "id" | "store" | "source_url">[]): Promise<number> {
  const quotes = await loadQuotes()
  const have = new Set(quotes.map((q) => q.id))
  const now = new Date().toISOString()
  let added = 0
  for (const j of jobs) {
    const qk = quoteKey(j.store, j.source_url)
    if (have.has(qk)) continue
    try {
      const src = await fetchQuoteSource(j.source_url)
      quotes.push({ id: qk, store: j.store, source_url: j.source_url, ...src, listing_job_id: j.id, added_at: now, status: "waiting" })
      have.add(qk); added++
    } catch { /* the draft step asks again */ }
  }
  if (added) await saveQuotes(quotes)
  return added
}

async function runGeneration(job: Job, fetchBefore: boolean, notes?: string) {
  const db = getServiceClient()
  try {
    const before = fetchBefore || !job.before ? await fetchSourceProduct(job.source_url) : job.before
    // Our price straight away (owner, 16 Dec 2026): the competitor's price of this product in our currency, …4.95/9.95
    // Owner, 16 Dec 2026: "directly when making the listing, when rewriting also": every write and rewrite sets it again
    const launch = await launchFor(job.store, job.source_url, before).catch(() => null)
    if (launch) { before.currency = launch.src_currency; before.compareAt = launch.src_compare_at; before.srcPrice = launch.src_price }
    if (before !== job.before || launch) {
      // Save "before" right away so it shows even if writing the listing fails
      await db.from("listing_jobs").update({ before, price: launch?.sale ?? job.price ?? null }).eq("id", job.id)
    }
    const price = launch?.sale ?? job.price ?? null
    // …and the USAdrop quote is asked right away (never blocks the listing)
    await askQuotes([job]).catch(() => {})
    // Write the listing, then the second check: every problem the GMC check finds goes back to Claude to fix
    const after = await writeAndCheckListing(before, job.store, notes ?? job.notes ?? undefined, (l) => gmcFor(before, l, price))
    const gmc = gmcFor(before, after, price)
    const { data } = await db
      .from("listing_jobs")
      .update({ before, after, price, gmc, status: "review", error: null, updated_at: new Date().toISOString() })
      .eq("id", job.id)
      .select()
      .single()
    return data
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const { data } = await db
      .from("listing_jobs")
      .update({ status: "error", error: message, updated_at: new Date().toISOString() })
      .eq("id", job.id)
      .select()
      .single()
    return data
  }
}

// PATCH { id, action, ... }  ·  { action: "ask_quotes", ids: [...] } puts listings on Ready for quotation
export async function PATCH(req: NextRequest) {
  const body = await req.json()
  if (body.action === "ask_quotes") {
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((n: number) => n > 0).slice(0, 200)
    const { data: js, error: e } = await getServiceClient().from("listing_jobs").select("id,store,source_url").in("id", ids)
    if (e) return NextResponse.json({ error: e.message }, { status: 500 })
    return NextResponse.json({ ok: true, added: await askQuotes((js || []) as Job[]) })
  }
  // { action: "reprice", ids }: set the competitor-based price on listings that aren't in Shopify yet
  if (body.action === "reprice") {
    const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((n: number) => n > 0).slice(0, 200)
    const db = getServiceClient()
    const { data: js, error: e } = await db.from("listing_jobs").select("*").in("id", ids).in("status", ["review", "approved", "error"])
    if (e) return NextResponse.json({ error: e.message }, { status: 500 })
    const out: { id: number; price: number | null; from?: string; error?: string }[] = []
    for (const j of (js || []) as Job[]) {
      try {
        const l = await launchFor(j.store, j.source_url, j.before)
        if (!l) { out.push({ id: j.id, price: null, error: "competitor currency or rate unknown" }); continue }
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

  try {
    switch (body.action) {
      case "save": {
        if (!j.before) throw new Error("Nothing to save yet")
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
      case "approve": {
        if (!j.before || !j.after) throw new Error("Nothing to approve yet")
        const gmc = gmcFor(j.before, j.after, j.price)
        if (!isReady(gmc)) throw new Error("Fix the critical GMC issues first")
        return NextResponse.json(await update({ status: "approved", gmc }))
      }
      case "reject":
        return NextResponse.json(await update({ status: "rejected" }))
      case "reopen":
        return NextResponse.json(await update({ status: "review" }))
      case "draft": {
        if (j.status !== "approved") throw new Error("Approve the listing first")
        if (!j.before || !j.after) throw new Error("Listing missing")
        // Kevin + owner, 12 Dec 2026: Google products are only listed once USAdrop quoted them (Ready for quotation).
        // The quote sets the price (30% COGS) and compare-at (source's % off, max 70%); not quoted = no draft yet.
        const quotes = await loadQuotes()
        const qk = quoteKey(j.store, j.source_url)
        const quote = quotes.find((x) => x.id === qk)
        if (!quote) {
          const src = await fetchQuoteSource(j.source_url)
          quotes.push({ id: qk, store: j.store, source_url: j.source_url, ...src, listing_job_id: j.id, added_at: now, status: "waiting" })
          await saveQuotes(quotes)
          throw new Error("Not quoted by USAdrop yet: added to Ready for quotation. Make the draft once USAdrop has quoted it")
        }
        if (quote.status === "waiting") throw new Error("Waiting for USAdrop's quote (Ready for quotation). Make the draft once it's quoted")
        if (quote.status === "no_stock" || quote.in_stock === false) throw new Error("USAdrop says this product is not in stock: don't list it")
        const pricing = priceFromQuote(quote, await usdRates())
        if (!pricing) throw new Error("The quote has no price per item")
        const created = await createDraftInShopify({ store: j.store, before: j.before, after: j.after, price: pricing.sale, compareAt: pricing.compare_at, onePrice: true })
        // COGS from the first order on: the quoted price becomes this product's USAdrop price
        const pidNum = created.id.split("/").pop() || created.id
        await db.from("usadrop_prices").upsert({ store: j.store, product_id: pidNum, title: j.after.title, price_usd: quote.unit_usd, updated_at: now, updated_by: "listing-quote" }, { onConflict: "store,product_id" }).then(() => clearUsadropPrices(), () => {})
        // Straight after the draft: the competitor's size chart (our sizes, cm) and the right collections. Neither can fail the draft.
        const [chart, cols, photos] = await Promise.all([
          j.source_url ? addSizeChart(j.store, created.id, j.source_url) : Promise.resolve("no size chart: no source link"),
          addToCollections(j.store, created.id, { title: j.after.title, productType: j.before.productType, tags: j.before.tags }),
          checkPhotos(j.store, created.id),
        ])
        return NextResponse.json(await update({
          status: "in_shopify",
          shopify_product_id: created.id,
          shopify_admin_url: adminUrl(j.store, created.id),
          error: null,
          price: pricing.sale,
          notes: `Draft made · price ${pricing.sale.toFixed(2)} ${pricing.currency} (30% COGS from USAdrop's quote $${quote.unit_usd})${pricing.compare_at ? `, compare-at ${pricing.compare_at.toFixed(2)}` : ""} · ${photos} · ${chart} · ${cols}`,
        }))
      }
      case "publish": {
        if (j.status !== "in_shopify" || !j.shopify_product_id) throw new Error("Create the Shopify draft first")
        const since = amsterdamDayStart()
        const { count } = await db
          .from("listing_jobs")
          .select("id", { count: "exact", head: true })
          .eq("store", j.store)
          .gte("published_at", since)
        if ((count || 0) >= PUBLISH_PER_DAY) throw new Error(`Already ${count} published today for ${j.store}. Drafting SOP: publish 10 a day; the rest stays as draft until tomorrow.`)
        // Google stores: never change more than 15% of the feed per day (GMC Health counter)
        const pid = String(j.shopify_product_id).split("/").pop() || String(j.shopify_product_id)
        const room = await feedRoom(j.store, pid, "publish")
        if (!room.ok) throw new Error(room.error)
        const channels = await publishInShopify(j.store, j.shopify_product_id)
        await logFeedChange({ store: j.store, product_id: pid, kind: "publish", old_value: "draft", new_value: "active", reason: "Listing workflow: published" })
        return NextResponse.json(await update({ status: "published", published_at: now, error: null, notes: `Published to: ${channels.join(", ")}` }))
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 })
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    await db.from("listing_jobs").update({ error: message, updated_at: now }).eq("id", j.id)
    return NextResponse.json({ error: message }, { status: 400 })
  }
}

// DELETE ?id=1 (one) or ?ids=1,2,3 (several, from the selection bar). Only removes the workflow rows:
// nothing in Shopify is touched. Live products are never deleted; in bulk, Shopify drafts aren't either.
export async function DELETE(req: NextRequest) {
  const sp = new URL(req.url).searchParams
  const id = sp.get("id")
  const ids = (sp.get("ids") || "").split(",").map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0)
  if (!id && !ids.length) return NextResponse.json({ error: "id or ids required" }, { status: 400 })
  const db = getServiceClient()
  if (ids.length) {
    const { data, error } = await db.from("listing_jobs").delete().in("id", ids.slice(0, 1000)).not("status", "in", "(published,in_shopify)").select("id")
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true, deleted: (data || []).length })
  }
  const { error } = await db.from("listing_jobs").delete().eq("id", id).neq("status", "published")
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
