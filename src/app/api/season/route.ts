import { NextRequest, NextResponse } from "next/server"
import { revalidateTag, unstable_cache } from "next/cache"
import { getServiceClient } from "@/lib/supabase"
import { memo, forget } from "@/lib/memo"
import { categoryOf, timing, MONTHS, COUNTRY_STORES, indexTitles, coveredBy, categorySeasons, searchKinds } from "@/lib/season-keywords"
import { liveTitles } from "@/lib/live-titles"
import { isFashionKeyword, titleWordSet } from "@/lib/fashion-words"

export const dynamic = "force-dynamic"
export const maxDuration = 60

type DbKeyword = { country: string; keyword: string; category: string | null; months: number[]; avg_monthly: number; uploaded_at: string; source?: string | null }

// All pages at once (owner, 17 Dec 2026: Season Board waited ~5.5 s, mostly reading the pages one after another)
async function allKeywords(country?: string): Promise<DbKeyword[]> {
  const db = getServiceClient()
  let head = db.from("season_keywords").select("keyword", { count: "exact", head: true })
  if (country) head = head.eq("country", country)
  const { count, error: e0 } = await head
  if (e0) throw new Error(e0.message)
  const pages = Math.max(1, Math.ceil((count || 0) / 1000))
  const res = await Promise.all(Array.from({ length: pages }, (_, i) => {
    let q = db.from("season_keywords").select("country,keyword,category,months,avg_monthly,uploaded_at,source").order("country").order("keyword").range(i * 1000, i * 1000 + 999)
    if (country) q = q.eq("country", country)
    return q
  }))
  const out: DbKeyword[] = []
  for (const r of res) {
    if (r.error) throw new Error(r.error.message)
    out.push(...((r.data || []) as DbKeyword[]))
  }
  return out
}

// Keywords and live titles change at most a few times a day, so the heavy part is saved for an
// hour (calendar: 6 hours) and shared by everyone; a keyword upload clears it.
const SEASON_TAG = "season"

async function buildCountry(country: string) {
  const [kws, titles] = await Promise.all([allKeywords(country), liveTitles(COUNTRY_STORES[country] || [])])
  // Only clothing searches: drops brand and off-topic keywords (src/lib/fashion-words.ts)
  const words = titleWordSet(titles.map((t) => t.title))
  const clean = kws.filter((k) => isFashionKeyword(k.keyword, words))
  return {
    country,
    keywords: clean,
    hidden: kws.length - clean.length,
    updatedAt: kws.reduce((a, k) => (k.uploaded_at > a ? k.uploaded_at : a), ""),
    stores: COUNTRY_STORES[country] || [],
    titles, // live product titles per store, for coverage
  }
}
const cachedCountry = unstable_cache(buildCountry, ["season-country-v1"], { revalidate: 3600, tags: [SEASON_TAG] })
// Only the small per-clothing-type result for Product Actions, Product Ideas and the upload planner (Supabase egress,
// 15 Dec 2026): a whole country's keywords are over the shared cache's 2 MB limit, so cachedCountry was never kept for
// the big markets and every page tick re-read thousands of keywords. Also kept in memory for one server instance.
async function buildCategories(country: string, month: number) {
  const kws = (await buildCountry(country)).keywords || []
  // kinds: searches per kind of product ("ankle boots"), for picking single products (lib/launch-fit.ts)
  return { categories: categorySeasons(kws, month, 1000), kinds: searchKinds(kws, month) }
}
const cachedCategories = unstable_cache(buildCategories, ["season-categories-v2"], { revalidate: 3600, tags: [SEASON_TAG] })

// "List by" / "push" events per country and month, for the Calendar and the to-do list
async function buildCalendar() {
  const [kws, live] = await Promise.all([
    allKeywords(),
    Promise.all(Object.keys(COUNTRY_STORES).map(async (c) => [c, (await liveTitles(COUNTRY_STORES[c])).map((t) => t.title)] as const)),
  ])
  const today = new Date()
  const events: { date: string; label: string; type: "prep" | "launch"; note: string; store?: string }[] = []
  for (const [country, titlesList] of live) {
    const words = titleWordSet(titlesList)
    const titles = indexTitles(titlesList)
    // Timing and coverage once per keyword instead of once per keyword per month
    const list = kws
      .filter((k) => k.country === country && isFashionKeyword(k.keyword, words))
      .map((k) => ({ k, t: timing(k.months) }))
      .filter((x) => !x.t.evergreen)
    if (!list.length) continue
    const missing = new Set(list.filter((x) => coveredBy(x.k.keyword, titles) === 0).map((x) => x.k))
    for (let i = 0; i < 12; i++) {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + i, 1))
      const m = d.getUTCMonth()
      const toList = list.filter((x) => x.t.listBy === m && missing.has(x.k)).map((x) => x.k)
      const toPush = list.filter((x) => x.t.pushFrom === m).map((x) => x.k)
      const date = d.toISOString().slice(0, 10)
      const top = (arr: DbKeyword[]) => arr.slice().sort((a, b) => b.avg_monthly - a.avg_monthly).slice(0, 6).map((k) => k.keyword).join(", ")
      if (toList.length) events.push({ date, type: "prep", label: `List ${toList.length} season keywords (${country})`, store: COUNTRY_STORES[country].join(", "), note: `Season Board: demand starts climbing in ${MONTHS[(m + 1) % 12]}; list now so the products get indexed. Missing in the store: ${top(toList)}${toList.length > 6 ? "…" : ""}.` })
      if (toPush.length) events.push({ date, type: "launch", label: `Push budget on ${toPush.length} season keywords (${country})`, store: COUNTRY_STORES[country].join(", "), note: `Season Board: the climb starts this month for ${top(toPush)}${toPush.length > 6 ? "…" : ""}.` })
    }
  }
  return events
}
const cachedCalendar = unstable_cache(buildCalendar, ["season-calendar-v1"], { revalidate: 21600, tags: [SEASON_TAG] })

// GET ?country=US → keywords + suggestions
// GET ?view=calendar → "list by" events per country and month (for the Calendar and the to-do list)
export async function GET(req: NextRequest) {
  const p = new URL(req.url).searchParams
  try {
    if (p.get("view") === "calendar") return NextResponse.json({ events: await cachedCalendar() })

    const country = p.get("country") || "US"
    // Season per clothing type for this month (Product Ideas and the upload planner)
    if (p.get("view") === "categories") {
      const month = Number(new Date().toLocaleString("en-US", { timeZone: "Europe/Amsterdam", month: "numeric" })) - 1
      const { categories, kinds } = await memo(`season-cat:${country}:${month}`, 3_600_000, () => cachedCategories(country, month))
      return NextResponse.json({ country, month, categories, kinds })
    }
    const [data, sug] = await Promise.all([
      memo(`season-country:${country}`, 30 * 60_000, () => cachedCountry(country)),
      getServiceClient().from("season_keyword_suggestions").select("*").order("created_at", { ascending: false }).limit(200),
    ])
    if (sug.error) throw new Error(sug.error.message)
    return NextResponse.json({ ...data, suggestions: sug.data || [] })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// POST {action:"upload", country, rows:[{keyword, months, avg}], replace?:boolean}
// POST {action:"suggest", keyword, country, category, why}
export async function POST(req: NextRequest) {
  const body = await req.json()
  const db = getServiceClient()
  try {
    if (body.action === "upload") {
      const country = String(body.country || "")
      if (!COUNTRY_STORES[country]) throw new Error("Unknown country")
      const all = (body.rows || []) as { keyword: string; months: number[]; avg: number }[]
      if (!all.length) throw new Error("No keywords in the file")
      const words = titleWordSet((await liveTitles(COUNTRY_STORES[country])).map((t) => t.title))
      const rows = all.filter((r) => isFashionKeyword(String(r.keyword), words))
      if (!rows.length) throw new Error("No clothing keywords in the file")
      if (body.replace) await db.from("season_keywords").delete().eq("country", country)
      const now = new Date().toISOString()
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500).map((r) => ({
          country,
          keyword: String(r.keyword).slice(0, 200),
          category: categoryOf(r.keyword),
          months: (r.months || []).slice(0, 12).map((v) => Math.max(0, Math.round(Number(v) || 0))),
          avg_monthly: Math.round(Number(r.avg) || 0),
          // "keyword_planner+trends" = volumes from Keyword Planner, monthly pattern from Google Trends
          source: body.source === "keyword_planner+trends" ? "keyword_planner+trends" : "keyword_planner",
          uploaded_at: now,
        }))
        const { error } = await db.from("season_keywords").upsert(chunk, { onConflict: "country,keyword" })
        if (error) throw new Error(error.message)
      }
      revalidateTag(SEASON_TAG); forget("season-cat:"); forget("season-country:")
      return NextResponse.json({ ok: true, saved: rows.length, skipped: all.length - rows.length })
    }
    if (body.action === "suggest") {
      if (!body.keyword || !body.country) throw new Error("keyword and country required")
      const { data, error } = await db.from("season_keyword_suggestions").insert({
        keyword: String(body.keyword).toLowerCase().slice(0, 200),
        country: String(body.country),
        category: body.category || categoryOf(String(body.keyword)),
        why: body.why ? String(body.why).slice(0, 500) : null,
      }).select().single()
      if (error) throw new Error(error.message)
      return NextResponse.json(data)
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}

// PATCH {id, status: "approved"|"rejected", note}
export async function PATCH(req: NextRequest) {
  const { id, status, note } = await req.json()
  if (!id || !["approved", "rejected", "pending"].includes(status)) return NextResponse.json({ error: "id and status required" }, { status: 400 })
  const db = getServiceClient()
  const { data, error } = await db.from("season_keyword_suggestions")
    .update({ status, note: note || null, decided_at: status === "pending" ? null : new Date().toISOString() })
    .eq("id", id).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}

