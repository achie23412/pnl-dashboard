import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { fetchEurRates } from "@/lib/currency"
import { loadFeeSettings } from "@/lib/fee-settings-server"
import { buildAutoTodos, amsterdamToday } from "@/lib/todo-rules"
import { cachedKeywords } from "@/lib/competitor-finder-cache"
import { researchScore, wanted } from "@/lib/keyword-coverage"
import type { MarketCode } from "@/lib/competitor-finder"
import { usadropOrderCosts, usadropSheetUrl } from "@/lib/usadrop-cogs"
import { complaintEvents, riskyProducts, daysAgo } from "@/lib/product-complaints"
import { dropStopped } from "@/lib/constants"
import { coachParts, readLog } from "@/lib/coach-report-send"
import { cronHealth } from "@/lib/cron-health"
import { launchStatus } from "@/lib/launch-reminder"
import { unusualTodos } from "@/lib/unusual"

export const dynamic = "force-dynamic"
export const maxDuration = 30

// Every row of the todos table. Supabase returns at most 1000 rows per request and every tick adds an
// "auto" row, so without paging the newest ticks and tasks (sorted last) would silently drop off.
async function allTodos(db: ReturnType<typeof getServiceClient>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: any[] = []
  for (let i = 0; ; i += 1000) {
    const { data, error } = await db.from("todos").select("*").order("created_at", { ascending: true }).order("id", { ascending: true }).range(i, i + 999)
    if (error) return { data: null, error }
    rows.push(...(data || []))
    if (!data || data.length < 1000) return { data: rows, error: null }
  }
}

// GET → { today, auto: AutoTodo & {done}, custom: Todo[] }
export async function GET() {
  const db = getServiceClient()
  const today = amsterdamToday()
  const from = new Date(Date.parse(today + "T00:00:00Z") - 11 * 86400000).toISOString().slice(0, 10)

  // Slow parts that don't depend on anything start right away and run side by side (owner, 11 Dec 2026: the page
  // waited 26 s because these ran one after another)
  const timeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))])
  const finderP = Promise.all((["US", "UK", "IE", "AU"] as MarketCode[]).map((mk) =>
    timeout(cachedKeywords(mk).then((d) => ({ mk, list: d.keywords })), 8000)))
  const udP = timeout(usadropOrderCosts(new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10), today), 8000)
  const ratesP = fetchEurRates(from, today)
  const feeP = loadFeeSettings()
  const coachPartsList = coachParts()
  const coachLogP = coachPartsList.length ? readLog(today).catch(() => null) : Promise.resolve(null)
  const automationsP = cronHealth().catch(() => undefined)
  const launchP = launchStatus().catch(() => undefined)
  const [rev, sp, cg, ses, log, todos] = await Promise.all([
    db.from("daily_revenue").select("date,store,revenue,orders").gte("date", from),
    db.from("daily_spend").select("date,channel,account,store,spend").gte("date", from),
    db.from("daily_cogs").select("date,store,cogs").gte("date", from),
    db.from("daily_sessions").select("id").limit(1),
    db.from("refresh_log").select("status,error,completed_at").order("id", { ascending: false }).limit(1),
    allTodos(db),
  ])
  // Risky products (2+ complaints in 7 days) not told to the supplier yet
  const [rref, rtix, rflags] = await Promise.all([
    db.from("cs_refunds").select("store,refund_date,order_number,reason,reason_note,conversation_url,items").gte("refund_date", daysAgo(7)),
    db.from("cs_tickets").select("*").eq("complaint", true),
    db.from("cs_product_flags").select("store,product_title,status").eq("kind", "risky"),
  ])
  const handled = new Set((rflags.data || []).filter((f) => ["supplier_told", "cleared"].includes(f.status)).map((f) => `${f.store}|${String(f.product_title).trim().toLowerCase()}`))
  const risky = riskyProducts(complaintEvents(rref.data || [], rtix.data || []))
    .filter((r) => !handled.has(r.key))
    .map((r) => ({ store: r.store, product: r.product, complaints: r.events.length, reasons: Array.from(new Set(r.events.map((e) => e.reasonLabel))).join(", ") }))
  // Latest Season Board keyword upload per country (for the 3-monthly refresh reminder)
  const seasonUpdated: Record<string, string | null> = {}
  // (index season_keywords_country_uploaded makes this a lookup, not a scan of 38k keywords: supabase/disk-io-indexes.sql)
  await Promise.all(["US", "UK", "IE", "AU"].map(async (c) => {
    const { data } = await db.from("season_keywords").select("uploaded_at").eq("country", c).order("uploaded_at", { ascending: false }).limit(1)
    seasonUpdated[c] = data?.[0]?.uploaded_at || null
  }))

  if (todos.error) {
    return NextResponse.json({ error: `todos table: ${todos.error.message}` }, { status: 500 })
  }

  // Find Competitors: today's 5 keywords with the highest research need over our 4 Google markets.
  // Skips keywords searched on an earlier day; today's searches keep their place so the list stays
  // the same all day. Each market waits max 8 s (a cold build takes ~20 s; then it's cached for an hour).
  const searchedBefore = new Set((todos.data || []).map((t) => String(t.auto_key || "")).filter((k) => k.startsWith("finder-search:") && !k.startsWith(`finder-search:${today}:`)).map((k) => k.split(":").slice(2).join(":")))
  const finderLists = await finderP
  const finderTop = finderLists.flatMap((f) => (f ? f.list.filter((k) => !searchedBefore.has(`${f.mk}:${k.keyword}`)).map((k) => ({ k, mk: f.mk, score: researchScore(k) })) : []))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    // max 2 per market, so every store's market gets researched (the US has the biggest numbers)
    .filter((x, _i, arr) => arr.filter((y) => y.mk === x.mk).indexOf(x) < 2)
    .slice(0, 5)
    .map(({ k, mk }) => ({ market: mk, keyword: k.keyword, volume: k.volume, sellers: k.sellers, want: wanted(k.volume), rising: !!k.rising }))

  // USAdrop: switched stores, quote sheet linked?, products sold without a quote (last 14 days, max 8 s)
  const ud = await udP
  const usadrop = ud ? { stores: Array.from(new Set(ud.orders.map((o) => o.store))), sheetLinked: !!usadropSheetUrl(), missing: ud.missing, orders: ud.orders.length } : undefined

  // Automatic coach post: which of today's images went out (coach_report_log; without that table the
  // cron claims each sent image in todos as coach-report:<date>:<part>)
  const parts = coachPartsList
  const coachLog = await coachLogP
  // Sent = in the log as sent, OR claimed in todos (the 09:00 send before the log table existed writes there;
  // 11 Dec 2026 both images went out but the to-do said "did not go out")
  const sentParts = new Set([
    ...(coachLog || []).filter((r) => r.status === "sent").map((r) => r.part),
    ...(todos.data || []).map((t) => String(t.auto_key || "")).filter((k) => k.startsWith(`coach-report:${today}:`)).map((k) => k.slice(`coach-report:${today}:`.length)),
  ])
  const amsHour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", hourCycle: "h23" }).format(new Date()))
  const coachReport = {
    configured: parts.length > 0,
    missing: parts.filter((p) => !sentParts.has(p)),
    failed: (coachLog || []).filter((r) => r.status === "error" && r.attempts >= 3 && parts.includes(r.part)).map((r) => ({ part: r.part, error: r.error })),
    afterWindow: amsHour >= 11,
  }

  const rates = await ratesP
  const auto = buildAutoTodos({
    today,
    // Stopped stores (Blinky) drop out from their stop date
    revenue: dropStopped(rev.data),
    spend: dropStopped(sp.data),
    cogs: dropStopped(cg.data),
    rates,
    hasSessions: (ses.data || []).length > 0,
    lastRefresh: log.data?.[0] || null,
    seasonUpdated,
    riskyProducts: risky,
    finderTop,
    usadrop,
    automations: await automationsP,
    launch: await launchP,
    finderSearchedToday: (todos.data || []).filter((t) => String(t.auto_key || "").startsWith(`finder-search:${today}:`)).length,
    feeSettings: await feeP,
    coachReport,
  })

  const rows = todos.data || []
  // Unusual yesterday (lib/unusual.ts): the lines the morning check saved, with a link to that day's Daily Report
  auto.push(...unusualTodos(rows, today))
  const doneKeys = new Set(rows.filter((t) => t.source === "auto" && t.done).map((t) => t.auto_key))
  // "Search 5 keywords" ticks itself off once 5 searches are logged today
  if (rows.filter((t) => String(t.auto_key || "").startsWith(`finder-search:${today}:`)).length >= 5) doneKeys.add(`finder-search-5:${today}`)
  return NextResponse.json({
    today,
    auto: auto.map((t) => ({ ...t, done: doneKeys.has(t.key) })),
    custom: rows.filter((t) => t.source === "custom"),
    doneKeys: Array.from(doneKeys), // also covers calendar must-dos ticked off on the client
  })
}

// POST { label, date?, store?, note? } → new custom task
export async function POST(req: NextRequest) {
  const { label, date, store, note } = await req.json()
  if (!label || typeof label !== "string") return NextResponse.json({ error: "label required" }, { status: 400 })
  const db = getServiceClient()
  const { data, error } = await db
    .from("todos")
    .insert({ label: label.slice(0, 300), date: date || null, store: store || null, note: note || null, source: "custom" })
    .select()
    .single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json(data)
}

// PATCH { id, done } for custom tasks, or { auto_key, label, done } for must-do tasks
export async function PATCH(req: NextRequest) {
  const body = await req.json()
  const done = !!body.done
  const db = getServiceClient()
  if (body.id) {
    const { error } = await db
      .from("todos")
      .update({ done, done_at: done ? new Date().toISOString() : null })
      .eq("id", body.id)
      .eq("source", "custom")
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }
  if (body.auto_key) {
    const { error } = await db.from("todos").upsert(
      {
        auto_key: String(body.auto_key).slice(0, 200),
        label: String(body.label || body.auto_key).slice(0, 300),
        source: "auto",
        date: amsterdamToday(),
        done,
        done_at: done ? new Date().toISOString() : null,
      },
      { onConflict: "auto_key" },
    )
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: "id or auto_key required" }, { status: 400 })
}

// DELETE ?id= (custom tasks only)
export async function DELETE(req: NextRequest) {
  const id = new URL(req.url).searchParams.get("id")
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 })
  const db = getServiceClient()
  const { error } = await db.from("todos").delete().eq("id", id).eq("source", "custom")
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
