// GET ?from=YYYY-MM-DD&to=YYYY-MM-DD → the dots on the Home chart: what we changed per store per day, counted
// (src/lib/chart-events.ts). Read-only. Answer: { from, to, events: {day, store, kind, text}[], missing: string[] }.
// A source that can't be read gives no dots and is named in `missing`; nothing is filled in for it.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { isGoogleStore } from "@/lib/gmc-health"
import { STORE_TIMEZONE } from "@/lib/constants"
import { chartEvents, shiftDay, type FeedRow, type PriceRow, type BudgetRow, type SwitchRow } from "@/lib/chart-events"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const DAY = /^\d{4}-\d{2}-\d{2}$/
const MAX_DAYS = 400 // "All time" starts in 2020; the change logs are far newer than that

type Res<T> = { data: T[] | null; error: { message: string } | null }

// Every row of a query, 1000 at a time. More than 100,000 rows is not read at all (named in `missing`), so a count is
// never cut short without saying so.
async function all<T>(q: (from: number) => PromiseLike<Res<T>>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    if (from >= 100_000) throw new Error("more than 100,000 rows: pick a shorter period")
    const { data, error } = await q(from)
    if (error) throw new Error(error.message)
    out.push(...(data || []))
    if (!data || data.length < 1000) return out
  }
}

export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not available" }, { status: 403 })
  const to = String(req.nextUrl.searchParams.get("to") || "")
  let from = String(req.nextUrl.searchParams.get("from") || "")
  if (!DAY.test(from) || !DAY.test(to) || from > to) return NextResponse.json({ error: "Give from and to as YYYY-MM-DD" }, { status: 400 })
  if (from < shiftDay(to, -MAX_DAYS)) from = shiftDay(to, -MAX_DAYS)

  // Times are UTC; a store's day can start up to 11 hours before (Sydney) or end up to 5 hours after (New York) it
  const sinceIso = `${shiftDay(from, -1)}T00:00:00Z`
  const untilIso = `${shiftDay(to, 2)}T00:00:00Z`
  const db = getServiceClient()
  const missing: string[] = []
  const read = async <T,>(what: string, fn: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await fn()
    } catch (e) {
      console.error(`chart-events: ${what}:`, e instanceof Error ? e.message : String(e))
      missing.push(what)
      return []
    }
  }

  const [feed, prices, ladder, budgets, switches] = await Promise.all([
    // Google stores: every applied feed change (each one read back from Shopify; not there = failed, not counted)
    read<FeedRow>("feed changes", async () => {
      const rows = await all<{ applied_at: string; store: string; product_id: string; kind: string; old_value: string | null; new_value: string | null; reason: string | null }>((at) =>
        db.from("feed_changes").select("applied_at, store, product_id, kind, old_value, new_value, reason")
          .eq("status", "applied").gte("applied_at", sinceIso).lt("applied_at", untilIso).order("applied_at").order("id").range(at, at + 999))
      return rows.map((r) => ({ at: r.applied_at, store: r.store, product_id: String(r.product_id), kind: r.kind, old_value: r.old_value, new_value: r.new_value, reason: r.reason }))
    }),
    // Other stores' prices (Google prices are in the feed log already, same as Product Actions' changes log)
    read<PriceRow>("price changes", async () => {
      const rows = await all<{ created_at: string; store: string; product_name: string; old_price: number | null; new_price: number | null; rule: string | null }>((at) =>
        db.from("price_changes").select("created_at, store, product_name, old_price, new_price, rule")
          .eq("status", "applied").gte("created_at", sinceIso).lt("created_at", untilIso).order("created_at").range(at, at + 999))
      return rows.filter((r) => !isGoogleStore(r.store) && r.rule !== "duplicate")
        .map((r) => ({ at: r.created_at, store: r.store, product: r.product_name, old_price: r.old_price != null ? Number(r.old_price) : null, new_price: r.new_price != null ? Number(r.new_price) : null }))
    }),
    read<PriceRow>("price ladder steps", async () => {
      const steps = await all<{ ladder_id: number; changed_at: string; old_price: number | null; new_price: number | null }>((at) =>
        db.from("price_ladder_log").select("ladder_id, changed_at, old_price, new_price")
          .gte("changed_at", sinceIso).lt("changed_at", untilIso).order("changed_at").range(at, at + 999))
      if (!steps.length) return []
      const ids = Array.from(new Set(steps.map((s) => s.ladder_id)))
      const ladders = new Map<number, { store: string; product_name: string }>()
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await db.from("price_ladders").select("id, store, product_name").in("id", ids.slice(i, i + 200))
        if (error) throw new Error(error.message)
        for (const l of (data || []) as { id: number; store: string; product_name: string }[]) ladders.set(l.id, l)
      }
      return steps.flatMap((s) => {
        const l = ladders.get(s.ladder_id)
        if (!l || isGoogleStore(l.store)) return []
        return [{ at: s.changed_at, store: l.store, product: l.product_name, old_price: s.old_price != null ? Number(s.old_price) : null, new_price: s.new_price != null ? Number(s.new_price) : null }]
      })
    }),
    // A campaign's budget per store day; the day before the range too, to compare its first day
    read<BudgetRow>("Google budgets", async () => {
      const rows = await all<{ store: string; campaign: string; budget_date: string; budget: number }>((at) =>
        db.from("google_budget_history").select("store, campaign, budget_date, budget")
          .gte("budget_date", shiftDay(from, -1)).lte("budget_date", to).order("budget_date").order("store").order("campaign").range(at, at + 999))
      return rows.map((r) => ({ store: r.store, campaign: r.campaign, day: String(r.budget_date).slice(0, 10), budget: Number(r.budget) }))
    }),
    // USAdrop switch per store, only when its day is stored (Store Settings)
    read<SwitchRow>("supplier switch", async () => {
      const { data, error } = await db.from("store_settings").select("store, usadrop_from_order, usadrop_from_date")
      if (error) throw new Error(error.message)
      return ((data || []) as { store: string; usadrop_from_order: string | null; usadrop_from_date: string | null }[]).flatMap((r) => {
        const n = Number(String(r.usadrop_from_order || "").replace(/\D/g, ""))
        return n > 0 && r.usadrop_from_date ? [{ store: r.store, day: String(r.usadrop_from_date).slice(0, 10), order: `#${n}` }] : []
      })
    }),
  ])

  const events = chartEvents({ from, to, tz: STORE_TIMEZONE, feed, prices, ladder, budgets, switches })
  return NextResponse.json({ from, to, events, missing })
}
