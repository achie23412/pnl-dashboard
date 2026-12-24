import { NextRequest, NextResponse } from "next/server"
import { createSession, SESSION_COOKIE } from "@/lib/session"
import { getServiceClient } from "@/lib/supabase"
import { cronLogged } from "@/lib/cron-health"
import { draftsToPrice } from "@/lib/draft-finish"

export const maxDuration = 300
export const dynamic = "force-dynamic"

// Approved listings without a Shopify draft (owner, 17 Dec 2026: "do all of it"; 21 listings in C&C and S&A were approved
// just before Approve started making the draft, so both stores had nothing to put live the next day). Every hour, each
// approved listing older than 15 minutes gets the same step as "Put in Shopify as draft": a DRAFT only, never live, with
// the same checks (not in stock = no draft). One that failed keeps its reason on the card and is tried again after 6 hours.
// Then the new drafts whose USAdrop quote came in after they were made get the quote price (owner, 24 Dec 2026: "the products
// that are in draft that needs to be priced different those dont count as % feed change so we can do those always"): the
// same step as Resync sale price, drafts only, read back. ?only=prices = just that, started when USAdrop answers.
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const db = getServiceClient()
  const { data, error } = await db.from("listing_jobs").select("id,store,updated_at,error").eq("status", "approved").order("updated_at", { ascending: true }).limit(100)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const now = Date.now()
  const onlyPrices = req.nextUrl.searchParams.get("only") === "prices"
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
  const notSet = priced.filter((x) => x.error)
  const problem = priceError ? `Draft prices not checked: ${priceError}` : notSet.length ? `${notSet.length} draft price${notSet.length === 1 ? "" : "s"} not set: ${notSet[0].store}: ${notSet[0].error}` : null
  return NextResponse.json({ ok: !problem, ...(problem ? { error: problem } : {}), approved: rows.length, tried: out.length, made: out.filter((o) => o.ok).length, results: out, priced, prices_left: left })
}

export const GET = cronLogged("listing-drafts", run)
