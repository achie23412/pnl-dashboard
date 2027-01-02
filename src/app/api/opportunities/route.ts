import { NextRequest, NextResponse } from "next/server"
import { revalidateTag, unstable_cache } from "next/cache"
import { getServiceClient } from "@/lib/supabase"
import { recomputeOpportunities, selectAll, selectAllFast, savePatternSummary, PATTERN_KEY, ACTIVE_WINDOW_DAYS } from "@/lib/opportunity-db"
import { patternSummary, type CompetitorProduct } from "@/lib/opportunity-engine"
import { ENGLISH_MARKETS } from "@/lib/competitor-rules"
import { hasIdeas } from "@/lib/idea-list"

// 300 s: while the full competitor scan writes, loading every idea can take longer than 60 s (16 Dec 2026)
export const maxDuration = 300
export const dynamic = "force-dynamic"

const SETUP_HINT = "Run supabase/opportunities.sql in the Supabase SQL editor first."
const PATTERNS_TAG = "opportunity-patterns"

function isMissingTable(msg: string) {
  return /relation .* does not exist|Could not find the table|schema cache/i.test(msg)
}

// Patterns + scan summary read ~9k competitor products, so they are cached
// (1 hour, and cleared whenever opportunities are rebuilt).
const getPatterns = unstable_cache(
  async () => {
    const db = getServiceClient()
    const since = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86400000).toISOString().slice(0, 10)
    const [products, scan] = await Promise.all([
      selectAllFast<CompetitorProduct>(db, "competitor_products", "competitor_domain,title,product_type,price,currency,published_at,first_seen,last_seen", (q) => q.gte("last_seen", since)),
      db.from("competitor_products").select("last_seen").order("last_seen", { ascending: false }).limit(1),
    ])
    return savePatternSummary(db, products).catch(() => ({
      patterns: patternSummary(products),
      scan: {
        products_in_window: products.length,
        competitors_in_window: new Set(products.map((p) => p.competitor_domain)).size,
        last_scan: (scan.data?.[0]?.last_seen as string | undefined) || null,
      },
    }))
  },
  ["opportunity-patterns-v1"],
  { revalidate: 3600, tags: [PATTERNS_TAG] },
)

const LIST_COLUMNS = "id,cluster_key,title,category,gender,image,status,priority,priority_reason,evidence_score,commercial_score,competitor_count,season,event_label,event_date,launch_by,timing_source,markets,target_store,source_url,catalogue_match,notes,competitor_count_at_decision,adapt_checks,last_import_job_id,first_observed,last_observed,created_at,updated_at,competitor_domains,first_source_url"

// "To review" grew from ~1.6k to ~47k ideas after the full scan of 16 Dec 2026 (409k competitor products). Sending every
// idea (tens of MB, over Vercel's 4.5 MB answer limit) and drawing it froze the owner's browser ("my whole iMac is
// slow"). The page gets the top REVIEW_CAP to review (high priority first, best scores first), every idea in the other
// tabs, the real count per tab, and searches all ideas on the server for a keyword (?q=).
const REVIEW_CAP = 1000
const REVIEW = ["new", "under_review"]
// "To review" holds only bestsellers of strong competitors, in the list, the keyword search and the count (owner, 22 Dec
// 2026: "not just random products"). Until the first rebuild after that rule the table still has ~28k ideas from before
// it. What someone put under review stays visible.
const ONLY_STRONG = "status.eq.under_review,priority_reason.like.Bestseller*"
// Rejected ideas only grow (links found gone are rejected by themselves): all of them pushed the answer toward Vercel's
// 4.5 MB limit, and then Product Ideas, the Full process and Refill didn't load (audit, 20 Dec 2026). The newest
// REJECTED_CAP are sent; the tab count stays the real number, as for "To review".
const REJECTED_CAP = 1000
// Per store: the top STORE_CAP of every English-speaking market (lib/competitor-rules.ts)
const STORE_CAP = 2000
const GOOGLE_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const TAB_STATUSES: Record<string, string[]> = {
  review: REVIEW,
  approved: ["approved"],
  import: ["queued", "importing", "failed"],
  adapt: ["imported", "adapting"],
  ready: ["ready_for_review", "ready_to_publish"],
  saved: ["saved"],
  rejected: ["rejected"],
}
type Db = ReturnType<typeof getServiceClient>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function topReview(db: Db, cap: number, apply?: (q: any) => any) {
  const out: Record<string, unknown>[] = []
  for (const pr of ["high", "medium", "low", null]) {
    for (let off = 0; out.length < cap; off += 1000) {
      const want = Math.min(1000, cap - out.length)
      let q = db.from("opportunities").select(LIST_COLUMNS).in("status", REVIEW).or(ONLY_STRONG)
      q = pr ? q.eq("priority", pr) : q.is("priority", null)
      if (apply) q = apply(q)
      const { data, error } = await q
        .order("evidence_score", { ascending: false, nullsFirst: false }) // the strongest competitors' bestsellers first
        .order("commercial_score", { ascending: false, nullsFirst: false })
        .order("id")
        .range(off, off + want - 1)
      if (error) throw new Error(error.message)
      out.push(...((data || []) as unknown as Record<string, unknown>[]))
      if (!data || data.length < want) break
    }
    if (out.length >= cap) break
  }
  return out
}
const lighten = (o: Record<string, unknown>) => ({ ...o, competitor_domains: (o.competitor_domains as string[] | null) || [], first_source_url: (o.first_source_url as string | null) || null })

export async function GET(req: NextRequest) {
  const db = getServiceClient()
  // ?q=words → ideas to review whose title has every word (up to 500), so a keyword finds ideas outside the top list
  const q = (req.nextUrl.searchParams.get("q") || "").trim()
  if (q) {
    const words = q.toLowerCase().split(/\s+/).filter((w) => w.length >= 2).slice(0, 6)
    try {
      const rows = await topReview(db, 500, (qq) => words.reduce((acc, w) => acc.ilike("title", `%${w.replace(/[%_,()]/g, "")}%`), qq))
      return NextResponse.json({ opportunities: rows.map(lighten) })
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
    }
  }
  // ?usable=1 → only whether there is anything to pick from, for the Full process button. It read the whole list for this
  // one answer, megabytes (owner, 2 Jan 2027: "go fix all"). The same rule as before (lib/idea-list.ts), and it stops at the
  // first page with one in it
  if (req.nextUrl.searchParams.get("usable")) {
    try {
      for (let last = 0; ;) {
        const { data, error } = await db.from("opportunities").select("id,status,priority_reason").in("status", REVIEW).like("priority_reason", "Bestseller%").gt("id", last).order("id").limit(1000)
        if (error) throw new Error(error.message)
        const rows = (data || []) as { id: number; status: string; priority_reason: string | null }[]
        if (hasIdeas(rows)) return NextResponse.json({ usable: true })
        if (rows.length < 1000) return NextResponse.json({ usable: false })
        last = rows[rows.length - 1].id
      }
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
    }
  }
  // ?store=<Google store> → the top ideas to review for that store: meant for it, or from any English-speaking market.
  // The Full process, Refill and Plan the next upload ask this per store (audit, 20 Dec 2026): the main list holds the top
  // 1,000 of every market together, so a smaller market (IE, AU) got "Only N strong candidates" while thousands of its
  // own ideas were left out.
  const forStore = req.nextUrl.searchParams.get("store")
  if (forStore) {
    if (!GOOGLE_STORES.includes(forStore)) return NextResponse.json({ error: `Unknown store "${forStore}"` }, { status: 400 })
    try {
      const rows = await topReview(db, STORE_CAP, (qq) => qq.not("category", "is", null).or(`target_store.eq."${forStore}",markets.ov.{${ENGLISH_MARKETS.join(",")}},markets.eq.{}`))
      return NextResponse.json({ opportunities: rows.map(lighten) })
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
    }
  }
  // ?build_patterns=1 → build and save the summary now (the daily competitor scan also does it after each rebuild)
  if (req.nextUrl.searchParams.get("build_patterns")) {
    try {
      const since = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86400000).toISOString().slice(0, 10)
      const products = await selectAllFast<CompetitorProduct>(db, "competitor_products", "competitor_domain,title,product_type,price,currency,published_at,first_seen,last_seen", (q) => q.gte("last_seen", since))
      const r = await savePatternSummary(db, products)
      return NextResponse.json({ ok: true, products: r.scan.products_in_window, patterns: r.patterns.length })
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
    }
  }
  try {
    const [opps, jobs, summaryR] = await Promise.all([
      // 250 per page: each row carries its evidence (titles, images, prices of every source), and 1,000 at a time
      // timed out while the full competitor scan was writing (owner, 16 Dec 2026)
      // Light columns only: evidence, observations etc. load per item when a card is opened. With ~47k ideas after
      // the full scan (16 Dec 2026), reading every idea's evidence would take minutes and megabytes per page load.
      Promise.all([
        selectAll<Record<string, unknown>>(db, "opportunities", LIST_COLUMNS, (qq) => qq.not("status", "in", `(${[...REVIEW, "rejected"].join(",")})`), "id", 1000),
        db.from("opportunities").select(LIST_COLUMNS).eq("status", "rejected").order("updated_at", { ascending: false }).limit(REJECTED_CAP)
          .then(({ data, error }) => { if (error) throw new Error(error.message); return (data || []) as unknown as Record<string, unknown>[] }),
        topReview(db, REVIEW_CAP),
      ]).then(([others, rejected, review]) => [...[...others, ...rejected].sort((x, y) => String(y.updated_at || "").localeCompare(String(x.updated_at || ""))), ...review]),
      db.from("import_jobs").select("*").order("updated_at", { ascending: false }).limit(300),
      // The patterns summary is extra and saved by each rebuild (one row). Not saved yet: build it, but the list
      // never waits more than 8 s for it
      db.from("sync_status").select("result").eq("key", PATTERN_KEY).maybeSingle().then(({ data }) => (data?.result as Record<string, unknown> | null) || null, () => null)
        .then((saved) => saved || Promise.race([getPatterns().then((v) => v, () => null), new Promise<null>((r) => setTimeout(() => r(null), 8000))])),
    ])
    const summary = summaryR || { patterns: null, scan: null, patterns_error: "Pattern summary not available right now" }
    if (jobs.error) throw new Error(jobs.error.message)
    // List view stays light: evidence (titles, images, prices of every source)
    // and the long explanations are loaded per item from /api/opportunities/[id]
    // when a card is opened.
    // Real number of ideas per tab (the list holds at most REVIEW_CAP of "To review")
    const countsR = await Promise.all(
      Object.entries(TAB_STATUSES).map(async ([k, st]) => {
        const all = db.from("opportunities").select("id", { count: "exact", head: true }).in("status", st)
        const { count } = await (k === "review" ? all.or(ONLY_STRONG) : all)
        return [k, count ?? null] as const
      }),
    )
    return NextResponse.json({ opportunities: opps.map(lighten), tab_counts: Object.fromEntries(countsR), review_cap: REVIEW_CAP, jobs: jobs.data || [], ...summary })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    return NextResponse.json({ error: isMissingTable(msg) ? `Tables missing. ${SETUP_HINT}` : msg, setup_needed: isMissingTable(msg) }, { status: 500 })
  }
}

// POST {action: "recompute"}: rebuild opportunities from the latest scan.
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { action?: string }
  if (body.action !== "recompute") return NextResponse.json({ error: "Unknown action" }, { status: 400 })
  try {
    const result = await recomputeOpportunities(getServiceClient())
    revalidateTag(PATTERNS_TAG)
    return NextResponse.json({ ok: true, ...result })
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    return NextResponse.json({ error: isMissingTable(msg) ? `Tables missing. ${SETUP_HINT}` : msg }, { status: 500 })
  }
}
