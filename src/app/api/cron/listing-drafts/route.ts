import { NextRequest, NextResponse } from "next/server"
import { createSession, SESSION_COOKIE } from "@/lib/session"
import { getServiceClient } from "@/lib/supabase"
import { cronLogged } from "@/lib/cron-health"
import { draftsToPrice } from "@/lib/draft-finish"
import * as listing from "@/lib/listing-workflow"
import { SORT_PER_RUN } from "@/lib/collection-pick"
import { selectAll } from "@/lib/opportunity-db"
import { resumeRuns } from "@/lib/live-run-server"

export const maxDuration = 300
export const dynamic = "force-dynamic"

// Approved listings without a Shopify draft (owner, 17 Dec 2026: "do all of it"; 21 listings in C&C and S&A were approved
// just before Approve started making the draft, so both stores had nothing to put live the next day). Every hour, each
// approved listing older than 15 minutes gets the same step as "Put in Shopify as draft": a DRAFT only, never live, with
// the same checks (not in stock = no draft). One that failed keeps its reason on the card and is tried again after 6 hours.
// Then the new drafts whose USAdrop quote came in after they were made get the quote price (owner, 24 Dec 2026: "the products
// that are in draft that needs to be priced different those dont count as % feed change so we can do those always"): the
// same step as Resync sale price, drafts only, read back. ?only=prices = just that, started when USAdrop answers.
// Then the drafts without their gender or category collection are sorted (owner, 31 Dec 2026: "always already auto sort
// them in the right collections when importing"): the step a new draft gets, for the ones it didn't work for then.
// A Put live the owner started that stopped half-way goes on from here too (lib/live-run.ts, owner, 1 Jan 2027).
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const db = getServiceClient()
  const { data, error } = await db.from("listing_jobs").select("id,store,updated_at,error").eq("status", "approved").order("updated_at", { ascending: true }).limit(100)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const now = Date.now()
  const onlyPrices = req.nextUrl.searchParams.get("only") === "prices"
  const liveProblem = onlyPrices ? null : await resumeRuns(req.nextUrl.origin).then(() => null, (e) => (e instanceof Error ? e.message : String(e)))
  const rows = (onlyPrices ? [] : data || []) as { id: number; store: string; updated_at: string; error: string | null }[]
  // A job whose draft was made but not saved on the job is never drafted again here (a second draft): the owner archives
  // that draft in Shopify and clicks Put in Shopify as draft (audit review, 20 Dec 2026)
  const due = rows.filter((j) => !String(j.error || "").startsWith("The Shopify draft was made") && now - Date.parse(j.updated_at) > (j.error ? 6 * 3_600_000 : 15 * 60_000))
  const cookie = `${SESSION_COOKIE}=${await createSession("owner")}`
  const origin = req.nextUrl.origin
  const out: { id: number; store: string; ok: boolean; error?: string }[] = []
  for (const j of due) {
    if (Date.now() - now > 160_000) break // a draft takes ~15 s; the last one still fits in the 5 minutes
    const r = await fetch(`${origin}/api/listing-workflow`, {
      method: "PATCH", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ id: j.id, action: "draft" }), signal: AbortSignal.timeout(125_000),
    }).then((x) => x.json()).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    out.push({ id: j.id, store: j.store, ok: !r?.error && r?.status === "in_shopify", error: r?.error ? String(r.error).slice(0, 200) : undefined })
  }
  // Prices: at most 20 a run (each is read, set and read back), the rest next time
  const priced: { id: number; store: string; from: number | null; to: number | null; error?: string }[] = []
  let priceError: string | null = null
  let left = 0
  try {
    // No time left after a long row of drafts: the next run does it
    const ids = Date.now() - now < 170_000 ? await draftsToPrice() : []
    left = Math.max(0, ids.length - 20)
    if (ids.length) {
      type Row = { id: number; store: string; status: string; now_price: number | null; new_price: number | null; error?: string }
      const r = await fetch(`${origin}/api/listing-workflow`, {
        method: "PATCH", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ action: "quote_resync", only: ids.slice(0, 20), apply: ids.slice(0, 20) }), signal: AbortSignal.timeout(118_000),
      }).then((x) => x.json()) as { rows?: Row[]; error?: string }
      if (r.error || !r.rows) throw new Error(r.error || "no answer")
      for (const x of r.rows) if (x.error || x.status === "changed") priced.push({ id: x.id, store: x.store, from: x.now_price, to: x.new_price, error: x.error })
    }
  } catch (e) { priceError = e instanceof Error ? e.message : String(e) }
  const cols = onlyPrices ? null : await sortDrafts(now)
  const notSet = priced.filter((x) => x.error)
  const priceProblem = priceError ? `Draft prices not checked: ${priceError}` : notSet.length ? `${notSet.length} draft price${notSet.length === 1 ? "" : "s"} not set: ${notSet[0].store}: ${notSet[0].error}` : null
  const problem = [liveProblem, priceProblem, cols?.problem].filter(Boolean).join(" · ") || null
  return NextResponse.json({ ok: !problem, ...(problem ? { error: problem } : {}), approved: rows.length, tried: out.length, made: out.filter((o) => o.ok).length, results: out, priced, prices_left: left, ...(cols ? { sorted: cols.sorted, no_collection: cols.none, sort_left: cols.left } : {}) })
}

// Shopify drafts without a gender or category tag: at most 15 a run, three at the same time, drafts only (checked again in
// Shopify right before a tag is added; a tag on a draft is no feed change). A draft nothing in the store fits ("no
// collection for gloves in this store") is no failure and isn't asked again for 24 hours, unless the store's collections
// changed (draftCollections gives its reason then).
type SortJob = { id: number; store: string; shopify_product_id: string | null; notes: string | null; updated_at: string | null }
async function sortDrafts(began: number) {
  const sorted: { id: number; store: string; text: string }[] = []
  const none: { id: number; store: string; why: string }[] = []
  const failed: string[] = []
  let todo: SortJob[] = []
  // No time left after a long row of drafts and prices: the next run does it
  if (Date.now() - began > 200_000) return { sorted, none, left: null, problem: null }
  try {
    const gid = (j: SortJob) => `gid://shopify/Product/${String(j.shopify_product_id).split("/").pop()}`
    // A draft being made this minute gets its collections from that step
    const making = (j: SortJob) => /collections and photos not checked yet/.test(j.notes || "") && Date.now() - Date.parse(j.updated_at || "") < 5 * 60_000
    // Quick import and approved ideas have their own table, which doesn't say when a product went live: only the last 14 days
    const [made, quick] = await Promise.all([
      selectAll<SortJob>(getServiceClient(), "listing_jobs", "id,store,shopify_product_id,notes,updated_at", (q) => q.eq("status", "in_shopify"), "id"),
      selectAll<SortJob>(getServiceClient(), "import_jobs", "id,store,shopify_product_id,updated_at", (q) => q.eq("status", "imported").gte("updated_at", new Date(began - 14 * 86400_000).toISOString()), "id")
        .catch((e) => { failed.push(`Quick import: ${e instanceof Error ? e.message : String(e)}`); return [] as SortJob[] }),
    ])
    const seen = new Set<string>() // one product in both tables is sorted once
    const jobs = [...made, ...quick].filter((j) => {
      if (!j.shopify_product_id || making(j) || seen.has(gid(j))) return false
      seen.add(gid(j))
      return true
    })
    await Promise.all(Array.from(new Set(jobs.map((j) => j.store))).map(async (store) => {
      const here = jobs.filter((j) => j.store === store)
      try {
        const c = await listing.draftCollections(store, here.map(gid))
        todo.push(...here.filter((j) => { const x = c[gid(j)]; return x && !x.why && (x.gender === "missing" || x.category === "missing") }))
      } catch (e) { failed.push(`${store}: ${e instanceof Error ? e.message : String(e)}`) }
    }))
    todo = todo.sort((a, b) => a.id - b.id)
    let used = 0 // one that turns out to be live (or changed by hand) doesn't take one of the 15 places
    // Nothing new after 200 s, and at 285 s it stops waiting: the job has 300 s in all. The rest is for the next run
    while (todo.length && used < SORT_PER_RUN && Date.now() - began < 200_000) {
      const three = todo.splice(0, Math.min(3, SORT_PER_RUN - used))
      await Promise.all(three.map(async (j) => {
        const r = await inTime(listing.addToCollections(j.store, gid(j), null, { draftOnly: true }), 285_000 - (Date.now() - began))
        if (r?.skipped) return
        used++
        if (!r) failed.push(`${j.store} #${j.id}: not done in time`)
        else if (r.failed) failed.push(`${j.store} #${j.id}: ${r.failed}`)
        else if (r.missing.length) none.push({ id: j.id, store: j.store, why: r.why || r.text })
        else sorted.push({ id: j.id, store: j.store, text: r.text })
      }))
    }
  } catch (e) { failed.push(e instanceof Error ? e.message : String(e)) }
  return { sorted, none, left: todo.length, problem: failed.length ? `Drafts not sorted into collections: ${failed[0]}${failed.length > 1 ? ` (and ${failed.length - 1} more)` : ""}` : null }
}
async function inTime<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = new Promise<null>((r) => { timer = setTimeout(() => r(null), Math.max(0, ms)) })
  try { return await Promise.race([work, stop]) } finally { clearTimeout(timer) }
}

export const GET = cronLogged("listing-drafts", run)
