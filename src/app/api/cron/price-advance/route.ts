import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { checkLadder, catalogUnits } from "@/lib/price-ladder-check"
import { applyLadderStep } from "@/lib/product-apply"

export const maxDuration = 120

// Daily (06:45 UTC = 07:45 Amsterdam in winter). Moves every active ladder one step in Shopify by itself
// (owner + coach Kevin, 10 Dec 2026: steps can go daily, until the target), once per day per ladder,
// before anything else that day, so it takes its feed room first. Automatic steps stay within the store's
// 15% target (never the 20% maximum); a step that doesn't fit waits for the next morning.
// The orders check below still runs for information (after 7 days on a step). Pause a ladder on the page to stop it.
// Needs the columns from supabase/price-ladder-check.sql; without them the page works the check out live.
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const sb = getServiceClient()

  const { data: ladders, error: ladErr } = await sb
    .from("price_ladders")
    .select("*")
    .eq("status", "active")

  if (ladErr) {
    return NextResponse.json({ error: ladErr.message }, { status: 500 })
  }

  if (!ladders || ladders.length === 0) {
    return NextResponse.json({ checked: 0, message: "No active ladders" })
  }

  const { data: logs } = await sb
    .from("price_ladder_log")
    .select("ladder_id,changed_at")
    .in("ladder_id", ladders.map((l) => l.id))

  const units = catalogUnits(req.nextUrl.origin, { authorization: `Bearer ${process.env.CRON_SECRET}` })
  const results: { product: string; store: string; status: string; reason: string }[] = []
  const stepped: { product: string; store: string; ok: boolean; msg: string }[] = []
  const notYet: string[] = []
  let saveError: string | null = null

  for (const ladder of ladders) {
    const steps: number[] = ladder.steps || []
    if ((ladder.current_step || 0) >= steps.length - 1) {
      // already at the target price (it got there by a click on the page)
      await sb.from("price_ladders").update({
        status: "completed", updated_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
      }).eq("id", ladder.id)
      continue
    }

    // One step a day: skip a ladder that already stepped today (e.g. approved by hand this morning)
    const last = (logs || []).filter((l) => l.ladder_id === ladder.id).map((l) => String(l.changed_at)).sort().pop() || String(ladder.created_at)
    if (last.slice(0, 10) < new Date().toISOString().slice(0, 10)) {
      const r = await applyLadderStep(ladder, "Price Ladder (automatic)", "target").catch((e: unknown) => ({ ok: false, msg: e instanceof Error ? e.message : String(e) }))
      stepped.push({ product: ladder.product_name, store: ladder.store, ok: r.ok, msg: r.msg })
      continue
    }

    const check = await checkLadder(ladder, logs || [], units)
    if (!check) {
      notYet.push(ladder.product_name)
      continue
    }
    const { error } = await sb.from("price_ladders").update({
      check_status: check.status,
      check_reason: check.reason,
      check_this_orders_day: check.this_step_orders_day,
      check_prev_orders_day: check.prev_step_orders_day,
      check_change_pct: check.change_pct,
      checked_at: check.checked_at,
    }).eq("id", ladder.id)
    if (error && !saveError) saveError = /column/i.test(error.message) ? `${error.message} (run supabase/price-ladder-check.sql)` : error.message
    results.push({ product: ladder.product_name, store: ladder.store, status: check.status, reason: check.reason })
  }

  return NextResponse.json({
    stepped,
    checked: results.length,
    ready: results.filter((r) => r.status === "ready").length,
    wait: results.filter((r) => r.status === "wait").length,
    under_7_days: notYet.length,
    results,
    ...(saveError ? { save_error: saveError } : {}),
  })
}
