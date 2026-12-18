import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { checkLadder, catalogUnits } from "@/lib/price-ladder-check"
import { applyLadderStep } from "@/lib/product-apply"
import { GOOGLE_STORES } from "@/lib/todo-rules"
import { ladderStepsRounded } from "@/lib/price-ladder-steps"
import { cronLogged } from "@/lib/cron-health"
import { syncGoogleLadders } from "@/lib/google-ladder"

export const maxDuration = 300

// Daily (06:45 UTC = 07:45 Amsterdam in winter), before anything else that day, so ladder steps take their
// feed room first. After 7 full days on a step it compares orders per day with the step before (coach Kevin,
// 10 Dec 2026: "afwachten, niet te snel"). Drop under 15% (or up) = ready → the next step goes to Shopify by
// itself, within the store's 15% target (never the 20% maximum; no room → tried again next morning).
// Bigger drop = wait: stays on this price. Pause a ladder on the page to stop it.
// Google ladders too since 18 Dec 2026 (owner: "these steps should be done automatically the usual way every 7 days"),
// each first aimed at the 28-32% COGS price from its USAdrop price (lib/google-ladder.ts).
// Needs the columns from supabase/price-ladder-check.sql; without them the page works the check out live.
async function run(req: NextRequest) {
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

  // Google ladders step again (owner, 18 Dec 2026), first aimed at the 28-32% COGS price from the USAdrop price
  const google = await syncGoogleLadders(ladders).catch((e: unknown) => {
    saveError = saveError || `Google ladders: ${e instanceof Error ? e.message : String(e)}`
    return null
  })

  for (const ladder of ladders) {
    if (GOOGLE_STORES.includes(String(ladder.store))) {
      // Could not aim it at the band (no USAdrop price, not live, Shopify not read): no step today
      const note = google ? google.get(ladder.id) : { hold: "Google ladders could not be checked: tried again tomorrow" }
      if (note?.hold) { results.push({ product: ladder.product_name, store: ladder.store, status: "hold", reason: note.hold }); continue }
      if (note?.done || ladder.status !== "active") { results.push({ product: ladder.product_name, store: ladder.store, status: "done", reason: note?.done || "Done" }); continue }
    }
    const steps: number[] = ladderStepsRounded(ladder.steps)
    if ((ladder.current_step || 0) >= steps.length - 1) {
      // already at the target price (it got there by a click on the page)
      await sb.from("price_ladders").update({
        status: "completed", updated_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
      }).eq("id", ladder.id)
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
    // Orders held after 7+ days on this step → next step goes to Shopify now (Kevin: wait, not too fast)
    if (check.status === "ready") {
      const r = await applyLadderStep(ladder, "Price Ladder (automatic)", "target").catch((e: unknown) => ({ ok: false, msg: e instanceof Error ? e.message : String(e) }))
      stepped.push({ product: ladder.product_name, store: ladder.store, ok: r.ok, msg: r.msg })
    }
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

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("price-advance", run)
