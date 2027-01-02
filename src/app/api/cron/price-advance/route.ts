import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { checkLadder, usPriceOnly, US_ONLY } from "@/lib/price-ladder-check"
import { storeUnits } from "@/lib/store-sales-server"
import { applyLadderStep, outsidePriceChanges } from "@/lib/product-apply"
import { GOOGLE_STORES } from "@/lib/todo-rules"
import { ladderStepsRounded } from "@/lib/price-ladder-steps"
import { cronLogged } from "@/lib/cron-health"
import { syncGoogleLadders } from "@/lib/google-ladder"
import { selectAll } from "@/lib/opportunity-db"

export const maxDuration = 300
// No new step after this: Vercel stops the run at 300 seconds, also halfway a step (price changed in Shopify, the ladder not
// moved). What's left stays ready and goes the next morning (2 Jan 2027)
const LAST_STEP_MS = 240_000

// Daily (06:45 UTC = 07:45 Amsterdam in winter), before anything else that day, so ladder steps take their
// feed room first. After 7 full days on a step it compares orders per day with the step before (coach Kevin,
// 10 Dec 2026: "afwachten, niet te snel"). Drop under 15% (or up) = ready → the next step goes to Shopify by
// itself, within the store's 15% target (never the 20% maximum; no room → tried again next morning).
// Bigger drop = wait: stays on this price. Pause a ladder on the page to stop it. Under 3 orders on the step before is too
// few to call it a drop (LADDER_MIN_ORDERS, 2 Jan 2027), so more ladders can be ready on one morning.
// Google ladders too since 18 Dec 2026 (owner: "these steps should be done automatically the usual way every 7 days"),
// each first aimed at the 28-32% COGS price from its USAdrop price (lib/google-ladder.ts).
// Lumé's orders are checked too, but its step is never made here: it would change the US dollar price only (31 Dec 2026).
// Needs the columns from supabase/price-ladder-check.sql; without them the page works the check out live.
async function run(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const started = Date.now()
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

  // When each ladder last stepped. Not readable = no steps today: without it the 7 days count from the day the ladder
  // started, and a price could go up again after a day or two (audit, 22 Dec 2026). Every page, never cut at 1,000 rows
  let logs: { ladder_id: number; changed_at: string }[]
  try {
    logs = await selectAll(sb, "price_ladder_log", "id,ladder_id,changed_at", (q) => q.in("ladder_id", ladders.map((l) => l.id)), "id")
  } catch (e) {
    return NextResponse.json({ error: `Price Ladder history not read: ${e instanceof Error ? e.message : String(e)}. No steps today` }, { status: 500 })
  }

  const units = storeUnits()
  // A price change made outside the ladder restarts its 7 days (audit, 20 Dec 2026). Not readable = no steps today:
  // stepping 1-2 days after another change is what this guards against
  let outsideErr: string | null = null
  const outside = await outsidePriceChanges(ladders).catch((e: unknown) => { outsideErr = e instanceof Error ? e.message : String(e); return null })
  const results: { product: string; store: string; status: string; reason: string }[] = []
  const stepped: { product: string; store: string; ok: boolean; msg: string }[] = []
  const notYet: string[] = []
  const left: string[] = [] // ready, but no time left in this run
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

    if (!outside && GOOGLE_STORES.includes(String(ladder.store))) {
      results.push({ product: ladder.product_name, store: ladder.store, status: "hold", reason: `Other price changes couldn't be read (${outsideErr}): tried again tomorrow` })
      continue
    }
    const check = await checkLadder(ladder, logs, units, Date.now(), outside?.get(ladder.id) || null)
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
    if (check.status === "ready" && usPriceOnly(String(ladder.store))) {
      results.push({ product: ladder.product_name, store: ladder.store, status: "hold", reason: `Not made by itself: ${US_ONLY}` })
      continue
    }
    results.push({ product: ladder.product_name, store: ladder.store, status: check.status, reason: check.reason })
    // Orders held after 7+ days on this step → next step goes to Shopify now (Kevin: wait, not too fast)
    if (check.status === "ready" && Date.now() - started > LAST_STEP_MS) left.push(`${ladder.product_name} (${ladder.store})`)
    else if (check.status === "ready") {
      const r = await applyLadderStep(ladder, "Price Ladder (automatic)", "target").catch((e: unknown) => ({ ok: false, msg: e instanceof Error ? e.message : String(e) }))
      stepped.push({ product: ladder.product_name, store: ladder.store, ok: r.ok, msg: r.msg })
      // A step that didn't go through shows on the ladder, not "Ready for the next step" (audit, 20 Dec 2026)
      if (!r.ok) await sb.from("price_ladders").update({ check_status: "wait", check_reason: `Step not done: ${r.msg}` }).eq("id", ladder.id).then(() => undefined, () => undefined)
    }
  }

  // A failed step or an unsaved check makes the run count as failed: the Automations line and its to-do show it
  // (cronLogged reads "error"), instead of a green run while the same step fails every morning (audit, 20 Dec 2026)
  // A full feed day is the planned wait (tried again tomorrow, shown on the ladder), not a failure; nor is a ladder held
  // because its price was changed in Shopify: it shows on the ladder until someone looks at it (31 Dec 2026)
  const failed = stepped.filter((x) => !x.ok && !/feed target is used|feed changes reached the|^Price was changed in Shopify/.test(x.msg))
  const problems = [
    ...(failed.length ? [`${failed.length} step${failed.length === 1 ? "" : "s"} not done: ${failed.slice(0, 3).map((x) => `${x.product} (${x.store}): ${x.msg}`).join("; ")}`] : []),
    ...(saveError ? [saveError] : []),
    ...(outsideErr ? [`Other price changes not read: ${outsideErr}`] : []),
  ]
  return NextResponse.json({
    ...(problems.length ? { error: problems.join(" · ") } : {}),
    stepped,
    checked: results.length,
    ready: results.filter((r) => r.status === "ready").length,
    wait: results.filter((r) => r.status === "wait").length,
    under_7_days: notYet.length,
    ...(left.length ? { next_morning: left } : {}),
    results,
    ...(saveError ? { save_error: saveError } : {}),
  })
}

// Records each scheduled run (sidebar "Automations" + a to-do when it fails or doesn't run)
export const GET = cronLogged("price-advance", run)
