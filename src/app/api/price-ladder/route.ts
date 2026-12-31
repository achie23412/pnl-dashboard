import { NextRequest, NextResponse } from "next/server"
import { generateSteps, ladderStepsRounded } from "@/lib/price-ladder-steps"
import { getServiceClient } from "@/lib/supabase"
import { SESSION_COOKIE } from "@/lib/session"
import { syncGoogleLadders, type GoogleLadderNote } from "@/lib/google-ladder"
import { AVG_COGS_PER_ORDER } from "@/lib/constants"
import { STORE_CURRENCY, fetchLatestEurRates } from "@/lib/currency"
import { liveCompareAt, compareAtPlan } from "@/lib/compare-at"
import { storeUnits } from "@/lib/store-sales-server"
import { checkLadder, clockStart, daysOnStep, movedPrice, movedText, usPriceOnly, US_ONLY, LADDER_MIN_DAYS, type LadderCheck } from "@/lib/price-ladder-check"
import { outsidePriceChanges } from "@/lib/product-apply"
import { isGoogleStore } from "@/lib/gmc-health"
import { selectAll } from "@/lib/opportunity-db"
import { reasonOf } from "@/lib/reason-of"
import { allIds, liveOf } from "@/lib/product-match"
import { idsByName, laddersOf } from "@/lib/product-match-server"
import { soldListPrice } from "@/lib/list-price"

export const maxDuration = 60

/*
  Supabase migration — run once in SQL editor:

  CREATE TABLE price_ladders (
    id bigint generated always as identity primary key,
    store text not null,
    product_name text not null,
    start_price numeric not null,
    target_price numeric not null,
    steps jsonb not null,
    current_step int not null default 0,
    max_drop_pct numeric not null default 15,
    status text not null default 'active',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    completed_at timestamptz
  );

  CREATE TABLE price_ladder_log (
    id bigint generated always as identity primary key,
    ladder_id bigint not null references price_ladders(id),
    step_from int not null,
    step_to int not null,
    old_price numeric not null,
    new_price numeric not null,
    orders_day_before numeric,
    changed_at timestamptz not null default now()
  );

  ALTER TABLE price_ladders ENABLE ROW LEVEL SECURITY;
  ALTER TABLE price_ladder_log ENABLE ROW LEVEL SECURITY;
  GRANT ALL ON price_ladders TO service_role;
  GRANT ALL ON price_ladders TO postgres;
  GRANT ALL ON price_ladder_log TO service_role;
  GRANT ALL ON price_ladder_log TO postgres;
*/

// .95-ending steps: shared with the page preview (src/lib/price-ladder-steps.ts)

interface CatalogProduct {
  product_name: string
  store: string
  units_sold: number
  ad_spend: number
  cogs_usd: number | null
  retail_price: string
  roas: number
  sales_revenue: number
  list_revenue?: number // the same sales before discount, only when a discount was given
  product_ids?: string[]
}

async function fetchCatalog(
  origin: string,
  cookie: string,
): Promise<{ products: CatalogProduct[]; period_days: number; missing: string[] }> {
  try {
    const res = await fetch(`${origin}/api/product-catalog?store=all`, {
      signal: AbortSignal.timeout(50000),
      headers: { cookie },
      cache: "no-store",
    })
    if (!res.ok) return { products: [], period_days: 30, missing: [] }
    const data = await res.json()
    return { products: data.products || [], period_days: data.period?.days || 30, missing: data.incomplete_sales || [] }
  } catch {
    return { products: [], period_days: 30, missing: [] }
  }
}

const ladderStatus = (l: object) => (l as { status?: string }).status

function cogsPct(store: string, price: number, actualCogs: number | null): number | null {
  const cogs = actualCogs ?? AVG_COGS_PER_ORDER[store]
  if (!cogs || price <= 0) return null
  return Math.round((cogs / price) * 1000) / 10
}

// ---------------------------------------------------------------------------
// GET — list ladders with enriched metrics
// ---------------------------------------------------------------------------
export async function GET(req: NextRequest) {
  const sb = getServiceClient()

  try {
    const { data: ladders, error: ladErr } = await sb
      .from("price_ladders")
      .select("*")
      .order("created_at", { ascending: false })

    if (ladErr) {
      if (ladErr.message?.includes("does not exist"))
        return NextResponse.json({ ladders: [], setup_needed: true })
      throw ladErr
    }

    const ids = (ladders || []).map((l: Record<string, unknown>) => l.id)
    let logs: Record<string, unknown>[] = []
    if (ids.length > 0) {
      // Not readable = an error on the page: without it every ladder looks 7+ days on its price (audit, 22 Dec 2026)
      logs = await selectAll<Record<string, unknown>>(sb, "price_ladder_log", "*", (q) => q.in("ladder_id", ids), "id")
      logs.sort((a, b) => String(b.changed_at).localeCompare(String(a.changed_at)))
    }

    const origin = req.nextUrl.origin
    const session = req.cookies.get(SESSION_COOKIE)?.value
    const catalog = await fetchCatalog(origin, session ? `${SESSION_COOKIE}=${session}` : "")
    const pmap = new Map<string, CatalogProduct>()
    for (const p of catalog.products) pmap.set(`${p.product_name}::${p.store}`, p)

    const units = storeUnits()
    type Row = Record<string, unknown> & { id: number; store: string; product_name: string; current_step: number; created_at: string; max_drop_pct?: number | null }
    const logRows = logs as { ladder_id: number; changed_at: string }[]
    // A price change made outside a ladder restarts its 7 days, the same as in the 07:45 run (audit, 20 Dec 2026)
    // Not readable (null) = no Google step is "ready", as in that run (audit, 22 Dec 2026)
    const outside = await outsidePriceChanges(((ladders || []) as Row[]).filter((l) => l.status === "active")).catch(() => null)

    // Live compare-at per store, for what to do with it at the next step's price
    const live = await liveCompareAt((ladders || []).filter((l: Row) => l.status === "active").map((l: Row) => l.store as string)).catch(() => new Map() as Awaited<ReturnType<typeof liveCompareAt>>)
    // Google ladders: aimed at the 28-32% COGS price from the USAdrop price first (owner, 18 Dec 2026), the same as the
    // 07:45 run does before it steps them, so this page shows the steps that will really go
    const googleNotes = await syncGoogleLadders((ladders || []) as unknown as Parameters<typeof syncGoogleLadders>[0], live).catch(() => null as Map<number, GoogleLadderNote> | null)
    // The product behind each ladder by its Shopify id, so a renamed one keeps its numbers (audit, 22 Dec 2026)
    const idsOf = await idsByName(((ladders || []) as Row[]).filter((l) => l.status === "active").map((l) => ({ store: l.store, name: l.product_name })))
    const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
    // COGS are USD, prices are in the store currency: convert before COGS% (was compared as if the same)
    const fx = await fetchLatestEurRates().catch(() => null)
    const perEur = (cur: string) => (cur === "EUR" || !fx ? 1 : (fx as Record<string, number>)[cur] || 1)
    const toLocal = (usd: number | null, store: string) => (usd == null || !fx ? usd : Math.round(usd * (perEur(STORE_CURRENCY[store] || "EUR") / perEur("USD")) * 100) / 100)
    const enriched = await Promise.all((ladders || []).map(async (ladder: Row) => {
      const steps: number[] = ladderStepsRounded(ladder.steps as number[])
      const currentStep = (ladder.current_step as number) || 0
      const currentPrice = steps[currentStep] ?? (ladder.start_price as number)
      const nextPrice = steps[currentStep + 1] ?? null
      const isLast = currentStep >= steps.length - 1

      const hit = ladder.status === "active" ? liveOf(live.get(ladder.store), idsOf(ladder.store, ladder.product_name).logged, ladder.product_name) : undefined
      const product = (hit?.id ? catalog.products.find((p) => p.store === ladder.store && (p.product_ids || []).map(String).includes(hit.id!)) : undefined) || pmap.get(`${ladder.product_name}::${ladder.store}`)
      const cogs = toLocal(product?.cogs_usd ?? null, ladder.store as string)

      const lastLog = logs.find((l: Record<string, unknown>) => l.ladder_id === ladder.id)
      const lastStepDate = (lastLog?.changed_at as string) ?? null
      const { stepStart } = clockStart(ladder, logRows, outside?.get(ladder.id) || null)
      const stepDays = daysOnStep(stepStart)

      // Orders check (the cron saves it each morning; never moves the price by itself). Not saved yet
      // for this step (or the columns aren't there) → work it out now and try to save it.
      let check: LadderCheck | null = null
      const unread = isGoogleStore(ladder.store) && (!outside || !googleNotes)
      const active = !unread && ladder.status === "active" && !isLast && currentStep >= 1 && stepDays >= LADDER_MIN_DAYS
      if (active && ladder.check_status && ladder.checked_at && String(ladder.checked_at) >= stepStart) {
        check = {
          status: ladder.check_status === "ready" ? "ready" : "wait",
          reason: String(ladder.check_reason || ""),
          this_step_orders_day: ladder.check_this_orders_day != null ? Number(ladder.check_this_orders_day) : null,
          prev_step_orders_day: ladder.check_prev_orders_day != null ? Number(ladder.check_prev_orders_day) : null,
          change_pct: ladder.check_change_pct != null ? Number(ladder.check_change_pct) : null,
          checked_at: String(ladder.checked_at),
        }
      } else if (active) {
        check = await checkLadder(ladder, logRows, units, Date.now(), outside?.get(ladder.id) || null).catch(() => null)
        if (check) {
          await sb.from("price_ladders").update({
            check_status: check.status, check_reason: check.reason,
            check_this_orders_day: check.this_step_orders_day, check_prev_orders_day: check.prev_step_orders_day,
            check_change_pct: check.change_pct, checked_at: check.checked_at,
          }).eq("id", ladder.id).then(() => {}, () => {}) // columns missing (supabase/price-ladder-check.sql not run): just show it
        }
      }

      // Google ladders: COGS % on the cost their steps go by (USAdrop's quote, also when they billed another price first)
      const rulePct = googleNotes?.get(ladder.id)?.cogs_pct
      const ruleCogs = rulePct && hit?.price ? (rulePct / 100) * hit.price : null
      const pctOf = (price: number) => Math.round((ruleCogs! / price) * 1000) / 10

      // Its price was changed in Shopify itself: no step until someone looked, the same rule as applyLadderStep (31 Dec 2026)
      const moved = ladder.status === "active" && !isLast && !isGoogleStore(ladder.store) && hit?.price ? movedPrice(steps, currentStep, [hit.price]) : null
      const byHand = usPriceOnly(ladder.store)

      const maxDrop = (ladder.max_drop_pct as number) || 15
      let canAdvance = false
      let advanceReason = ""

      if (ladder.status !== "active") {
        advanceReason = `Ladder is ${ladder.status}`
      } else if (unread) {
        advanceReason = "Not ready: its other price changes or its cost could not be read. Reload to try again"
      } else if (googleNotes?.get(ladder.id)?.hold) {
        advanceReason = `Held: ${googleNotes.get(ladder.id)?.hold}`
      } else if (isLast) {
        advanceReason = "Already at target price"
      } else if (moved != null) {
        advanceReason = `Held: ${movedText(moved)} (the ladder is on ${currentPrice.toFixed(2)}). Cancel it, or put that price back`
      } else if (currentStep === 0) {
        canAdvance = true
        advanceReason = `No price change yet. Ready for the first step${byHand ? ` (${US_ONLY})` : ""}`
      } else if (stepDays < LADDER_MIN_DAYS) {
        // Coach Kevin (10 Dec 2026): "afwachten, niet te snel": wait and see what momentum does before the next step
        const left = LADDER_MIN_DAYS - stepDays
        advanceReason = `Wait: ${left} more day${left === 1 ? "" : "s"} on this price (Kevin: wait, not too fast). Then the orders are checked and, if they held, ${byHand ? `you can make the next step (${US_ONLY}, so it doesn't go by itself)` : "the next step goes to Shopify by itself"}`
      } else if (check) {
        canAdvance = check.status === "ready"
        advanceReason = check.status === "ready" && byHand ? `${check.reason.replace(/\.$/, "")}. It doesn't go by itself: ${US_ONLY}. Next step changes the US price` : check.status === "ready" ? `${check.reason}. Goes to Shopify by itself in the next morning run (07:45), within the 15% feed target` : `${check.reason}. Stays on this price; checked again each morning`
      } else {
        advanceReason = "Wait: the orders check could not run. It runs again tomorrow morning"
      }

      return {
        ...ladder,
        ...(hit?.id ? { product_id: hit.id } : {}),
        steps,
        // The end price shown is the rounded last step (4.95 / 9.95), the price the batch really applies
        target_price: steps.length ? steps[steps.length - 1] : ladder.target_price,
        current_price: currentPrice,
        next_price: nextPrice,
        is_last: isLast,
        total_steps: steps.length,
        cogs_usd: cogs,
        cogs_pct_current: ruleCogs ? pctOf(currentPrice) : cogsPct(ladder.store as string, currentPrice, cogs),
        cogs_pct_next: nextPrice ? (ruleCogs ? pctOf(nextPrice) : cogsPct(ladder.store as string, nextPrice, cogs)) : null,
        cogs_estimated: !ruleCogs && cogs == null,
        days_on_step: stepDays,
        current_orders_day: check?.this_step_orders_day ?? null,
        last_step_orders_day: check?.prev_step_orders_day ?? null,
        last_step_date: lastStepDate,
        orders_drop_pct: check?.change_pct ?? null,
        max_drop_pct: maxDrop,
        can_advance: canAdvance,
        advance_reason: advanceReason,
        ...(byHand ? { by_hand: US_ONLY } : {}), // never in the morning run
        // Orders were read and dropped too much: it doesn't go by itself, so it's a fix on Product Actions (owner, 24 Dec 2026)
        orders_dropped: ladder.status === "active" && !isLast && moved == null && !googleNotes?.get(ladder.id)?.hold && check?.status === "wait" && check.change_pct != null,
        // Under 7 days on this price: the morning run (07:45 Amsterdam) that checks the orders and makes the step
        ready_at: ladder.status === "active" && !isLast && !unread && moved == null && !googleNotes?.get(ladder.id)?.hold && currentStep >= 1 && stepDays < LADDER_MIN_DAYS
          ? new Date(Date.parse(stepStart.slice(0, 10) + "T06:45:00Z") + (LADDER_MIN_DAYS + 1) * 86400000).toISOString() : null,
        ...(nextPrice && ladder.status === "active" ? (() => {
          const m = live.get(ladder.store as string)
          return compareAtPlan(m && m.size ? (hit ? hit.compareAt : undefined) : undefined, nextPrice, SIGN[STORE_CURRENCY[ladder.store as string] || "EUR"] || "", hit?.price)
        })() : {}),
      }
    }))

    return NextResponse.json({
      ladders: enriched,
      summary: {
        total: enriched.length,
        active: enriched.filter((l) => ladderStatus(l) === "active").length,
        ready: enriched.filter((l) => l.can_advance && !l.is_last).length,
        completed: enriched.filter((l) => ladderStatus(l) === "completed").length,
      },
    })
  } catch (err) {
    return NextResponse.json({ error: reasonOf(err) }, { status: 500 })
  }
}

// ---------------------------------------------------------------------------
// POST — create a new ladder
// ---------------------------------------------------------------------------
export async function POST(req: NextRequest) {
  const body = await req.json()
  const { product_name, store, target_price, steps: customSteps, max_drop_pct } = body

  if (!product_name || !store || !target_price)
    return NextResponse.json({ error: "product_name, store, and target_price required" }, { status: 400 })

  const origin = req.nextUrl.origin
  const session = req.cookies.get(SESSION_COOKIE)?.value
  const catalog = await fetchCatalog(origin, session ? `${SESSION_COOKIE}=${session}` : "")
  const product = catalog.products.find((p) => p.product_name === product_name && p.store === store)

  let startPrice = body.start_price as number | undefined
  // The start price is the average price it sold at, before discount: not worked out on half the sales
  if (!startPrice && catalog.missing.includes(store))
    return NextResponse.json({ error: `Shopify didn't give all sales of ${store} just now, so the current price isn't known. Try again in a minute.` }, { status: 503 })
  if (!startPrice && product) startPrice = soldListPrice(product) ?? (parseFloat(product.retail_price) || 0)
  if (!startPrice || startPrice <= 0)
    return NextResponse.json({ error: "Could not determine current price. Provide start_price." }, { status: 400 })

  const steps = customSteps || generateSteps(startPrice, target_price)

  const sb = getServiceClient()

  // Also a ladder saved under the product's old name (audit, 22 Dec 2026)
  let existing: { id: number }[]
  try {
    const known = (product?.product_ids || []).map(String)
    const ids = known.length ? known : allIds((await idsByName([{ store, name: product_name }]))(store, product_name))
    existing = await laddersOf({ store, name: product_name, ids }, ["active"])
  } catch (e) {
    return NextResponse.json({ error: `Not started: the running Price Ladders could not be read (${e instanceof Error ? e.message : String(e)}). Try again.` }, { status: 500 })
  }

  if (existing.length > 0)
    return NextResponse.json({ error: "An active ladder already exists for this product." }, { status: 409 })

  const { data: ladder, error } = await sb
    .from("price_ladders")
    .insert({
      store,
      product_name,
      start_price: startPrice,
      target_price,
      steps,
      current_step: 0,
      max_drop_pct: max_drop_pct || 15,
      status: "active",
    })
    .select()
    .single()

  if (error) {
    if (error.message?.includes("does not exist"))
      return NextResponse.json({ error: "price_ladders table not set up. Run the migration.", setup_needed: true }, { status: 500 })
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ success: true, ladder })
}

// ---------------------------------------------------------------------------
// PATCH — advance / pause / resume / cancel
// ---------------------------------------------------------------------------
export async function PATCH(req: NextRequest) {
  const body = await req.json()
  const { ladder_id, action } = body

  if (!ladder_id || !action)
    return NextResponse.json({ error: "ladder_id and action required" }, { status: 400 })

  const sb = getServiceClient()
  const { data: ladder, error: fetchErr } = await sb
    .from("price_ladders")
    .select("*")
    .eq("id", ladder_id)
    .single()

  if (fetchErr || !ladder) return NextResponse.json({ error: "Ladder not found" }, { status: 404 })

  const steps: number[] = ladderStepsRounded(ladder.steps)
  const currentStep: number = ladder.current_step || 0

  if (action === "advance") {
    if (ladder.status !== "active")
      return NextResponse.json({ error: "Ladder is not active" }, { status: 400 })
    if (currentStep >= steps.length - 1)
      return NextResponse.json({ error: "Already at target price" }, { status: 400 })

    const origin = req.nextUrl.origin
    const session = req.cookies.get(SESSION_COOKIE)?.value
    const catalog = await fetchCatalog(origin, session ? `${SESSION_COOKIE}=${session}` : "")
    const product = catalog.products.find(
      (p: CatalogProduct) => p.product_name === ladder.product_name && p.store === ladder.store,
    )
    const ordersDay =
      product && product.units_sold > 0
        ? Math.round((product.units_sold / catalog.period_days) * 100) / 100
        : null

    const newStep = currentStep + 1
    const isComplete = newStep >= steps.length - 1

    await sb.from("price_ladder_log").insert({
      ladder_id: ladder.id,
      step_from: currentStep,
      step_to: newStep,
      old_price: steps[currentStep],
      new_price: steps[newStep],
      orders_day_before: ordersDay,
    })

    // Also log in price_changes for the cooldown system (best-effort)
    try {
      await sb.from("price_changes").insert({
        product_name: ladder.product_name,
        store: ladder.store,
        old_price: steps[currentStep],
        new_price: steps[newStep],
        change_pct: Math.round(((steps[newStep] - steps[currentStep]) / steps[currentStep]) * 1000) / 10,
        rule: "price_ladder",
        status: "applied",
        applied_at: new Date().toISOString(),
      })
    } catch {
      /* table may not exist */
    }

    const { data: updated, error: upErr } = await sb
      .from("price_ladders")
      .update({
        current_step: newStep,
        status: isComplete ? "completed" : "active",
        updated_at: new Date().toISOString(),
        ...(isComplete ? { completed_at: new Date().toISOString() } : {}),
      })
      .eq("id", ladder.id)
      .select()
      .single()

    if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

    return NextResponse.json({
      success: true,
      ladder: updated,
      message: isComplete
        ? `Target price ${steps[newStep]} reached. Ladder completed.`
        : `Advanced to step ${newStep + 1}/${steps.length}: ${steps[newStep]}`,
    })
  }

  if (action === "pause" || action === "resume" || action === "cancel") {
    const statusMap: Record<string, string> = { pause: "paused", resume: "active", cancel: "cancelled" }
    const { data: updated, error: upErr } = await sb
      .from("price_ladders")
      .update({ status: statusMap[action], updated_at: new Date().toISOString() })
      .eq("id", ladder.id)
      .select()
      .single()
    if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })
    return NextResponse.json({ success: true, ladder: updated })
  }

  return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 })
}
