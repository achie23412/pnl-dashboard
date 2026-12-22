// Profit & Loss follows every cost change by itself (owner, 17 Dec 2026: "make full dashboard fully sync always all
// pages"). Order-level pages (Home, Daily Report, Supplier Costs, COGS Invoices) read costs live, but Profit & Loss,
// Cashflow and Real Results read daily_cogs, which only the data refresh wrote (hourly, every 10 min while a page is
// open). Invoice 14 on 17 Dec 2026 was saved 10 s after a refresh had started, so P&L lagged until the next one.
// Now an invoice upload, a quote, an own/agreed USAdrop price or a "not ours" change rebuilds daily_cogs at once,
// costs only (no Shopify revenue / ad spend calls), with the exact same code the refresh uses.
import type { NextRequest } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { fetchQuotedDailyCogs } from "@/lib/quoted-cogs"
import { usadropDailyCogs } from "@/lib/usadrop-cogs"
import { clearUsadropPrices } from "@/lib/usadrop-prices"
import { loadUsadropSwitch } from "@/lib/usadrop-switch"
import { SHIPGOODS_SHOP_MAP, STORE_TIMEZONE } from "@/lib/constants"
import { cogsSavePlan } from "@/lib/finance-guards"

export type CogsRow = { date: string; store: string; cogs: number }

// USAdrop (from each store's switch order, Store Settings): costs of the USAdrop orders placed that day, added to the
// ShipGoods rows. ShipGoods bills are already cut by ORDER NUMBER in fetchQuotedDailyCogs (owner, 12 Dec 2026).
// Returns the USAdrop stores whose orders couldn't be read: saveDailyCogs keeps their saved days (audit, 20 Dec 2026:
// one 429 used to save that store's COGS as €0 or too low, and the cleanup deleted its days, for up to 30 days of P&L).
export async function addUsadropCogs(cogs: CogsRow[], from: string, to: string, errors: string[]): Promise<Set<string>> {
  try {
    const ud = await usadropDailyCogs(from, to)
    for (const e of ud.errors) errors.push(`USAdrop COGS ${e}`)
    for (const r of ud.rows) {
      const hit = cogs.find((c) => c.date === r.date && c.store === r.store)
      if (hit) hit.cogs = Math.round((hit.cogs + r.cogs) * 100) / 100
      else cogs.push(r)
    }
    return new Set(ud.failed)
  } catch (e: unknown) {
    errors.push(`USAdrop COGS: ${e instanceof Error ? e.message : String(e)}`)
    // Nothing read: every switched store keeps its saved days. Switch unreadable too: every store does (audit, 22 Dec 2026)
    const sw = await loadUsadropSwitch().catch(() => null)
    return new Set(sw ? Object.keys(sw).filter((s) => sw[s].date <= to) : [...Object.values(SHIPGOODS_SHOP_MAP), ...Object.keys(STORE_TIMEZONE)])
  }
}

// Save the window. A saved COGS day in this window that no longer has a cost is removed, so the pages estimate that day
// per order again: ShipGoods stores and every store switched to USAdrop. Only when the ShipGoods read worked (sgOk).
// failed = USAdrop stores whose orders couldn't be read this run: their saved days are kept as they are (no save, no cleanup).
export async function saveDailyCogs(cogs: CogsRow[], sgOk: boolean, from: string, to: string, errors: string[], failed: Set<string> = new Set()) {
  const db = getServiceClient()
  // The cleanup list comes from the switch itself (Store Settings), so Helen Downey (not a ShipGoods shop) is cleaned too.
  // Switch unreadable: save and delete nothing, the saved days stay (audit, 22 Dec 2026).
  let sw: Awaited<ReturnType<typeof loadUsadropSwitch>>
  try { sw = await loadUsadropSwitch() } catch (e) {
    errors.push(`COGS not saved: ${e instanceof Error ? e.message : String(e)}`)
    return
  }
  const plan = cogsSavePlan(cogs, failed, Object.values(SHIPGOODS_SHOP_MAP), Object.keys(sw))
  if (plan.save.length > 0) {
    const { error } = await db.from("daily_cogs").upsert(plan.save, { onConflict: "date,store" })
    if (error) errors.push(`COGS save: ${error.message}`)
  }
  if (!sgOk || !plan.cleanup.length) return
  const fresh = new Set(plan.save.map((c) => `${c.date}|${c.store}`))
  const { data: saved, error: savedErr } = await db.from("daily_cogs").select("date,store").in("store", plan.cleanup).gte("date", from).lte("date", to)
  if (savedErr) errors.push(`COGS cleanup: ${savedErr.message}`)
  for (const r of saved || []) {
    const d = String(r.date).slice(0, 10)
    if (fresh.has(`${d}|${r.store}`)) continue
    const { error: delErr } = await db.from("daily_cogs").delete().eq("date", d).eq("store", r.store)
    if (delErr) errors.push(`COGS cleanup ${r.store} ${d}: ${delErr.message}`)
  }
}

// Costs only, same 30-day window as the refresh
export async function refreshDailyCogs(): Promise<{ rows: number; errors: string[] }> {
  clearUsadropPrices() // a price saved seconds ago must be in this run
  const to = new Date().toISOString().slice(0, 10)
  const from = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  const errors: string[] = []
  let sgOk = true
  const cogs: CogsRow[] = await fetchQuotedDailyCogs(from, to).catch((e) => { sgOk = false; errors.push(`COGS: ${e instanceof Error ? e.message : String(e)}`); return [] })
  // ShipGoods unreadable: save nothing (a Google store day can hold old ShipGoods bills too, so USAdrop alone would be
  // short); the hourly refresh tries again
  if (!sgOk) return { rows: 0, errors }
  const failed = await addUsadropCogs(cogs, from, to, errors)
  await saveDailyCogs(cogs, sgOk, from, to, errors, failed)
  // Open pages see this stamp change (sidebar, /api/live-sync) and reload Profit & Loss within ~15 s
  await getServiceClient().from("sync_status").upsert({ key: "live-cogs", ran_at: new Date().toISOString(), ok: errors.length === 0 }, { onConflict: "key" }).then(() => undefined, () => undefined)
  return { rows: cogs.length, errors }
}

// Start the costs-only rebuild in its own run (/api/cron/cogs). wait=true waits for it (invoice upload, up to 58 s);
// otherwise it starts and keeps running on its own (same short-timeout start the refresh uses for supplier data).
export async function kickPnl(req: NextRequest, wait = false): Promise<string> {
  try {
    const r = await fetch(`${req.nextUrl.origin}/api/cron/cogs`, {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      cache: "no-store",
      signal: AbortSignal.timeout(wait ? 58_000 : 4_000),
    })
    const j = await r.json().catch(() => ({}))
    return r.ok && !j.errors?.length ? "updated" : `not updated (${j.error || j.errors?.[0] || `HTTP ${r.status}`})`
  } catch (e) {
    return wait ? `not updated: ${e instanceof Error ? e.message : String(e)}` : "started"
  }
}
