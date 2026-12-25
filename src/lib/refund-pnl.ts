// Same-day refunds for the P&L: the daily refresh writes Shopify refunds into the `refunds` table
// once a day. This replaces yesterday's and today's Shopify refunds whenever the refund check runs,
// so a refund made in Shopify shows in P&L, Daily Report and Main Hub within minutes.
// Same rows and rules as the daily refresh (source 'shopify'); manual rows are never touched.
import { fetchShopifyDirect } from "@/lib/shopify-direct"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { refundsSavePlan, type RefundIn, type SavedRefund } from "@/lib/refresh-save"

// One writer at a time for the Shopify rows of the refunds table (audit, 20 Dec 2026). The table has no unique key, so
// two writers at once (hourly refresh, live sync, this refund check, the Refunds page) could both add the same refund,
// and every refund in the overlap counted twice. Every writer takes this short lock row in sync_status around its
// read + save: it waits up to `waitMs` for another run, and a lock older than 90 s is from a run that died and is taken
// over. Not taken in time = not written this run (the caller notes it; the next run writes the same window).
const LOCK_KEY = "refunds-write-lock"
const LOCK_STALE_MS = 90_000
export async function withRefundsLock<T>(write: () => Promise<T>, waitMs = 10_000): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  const db = getServiceClient()
  const until = Date.now() + waitMs
  let mine = ""
  for (;;) {
    const now = new Date().toISOString()
    // Insert = take a free lock (the key is unique, so only one run can insert it)
    const { error } = await db.from("sync_status").insert({ key: LOCK_KEY, ran_at: now, ok: true, result: { running: true } })
    if (!error) { mine = now; break }
    // Taken: take it over only when it is stale. Only the run that moves ran_at on from the value it read wins.
    const { data } = await db.from("sync_status").select("ran_at").eq("key", LOCK_KEY).maybeSingle()
    if (data?.ran_at && Date.now() - Date.parse(data.ran_at) > LOCK_STALE_MS) {
      const { data: won } = await db.from("sync_status").update({ ran_at: now, ok: true, result: { running: true } }).eq("key", LOCK_KEY).eq("ran_at", data.ran_at).select("key")
      if (won?.length) { mine = now; break }
    }
    if (Date.now() + 500 > until) return { ok: false, error: "another run is writing the refunds right now; this window is written on the next run" }
    await new Promise((r) => setTimeout(r, 500))
  }
  try {
    return { ok: true, value: await write() }
  } finally {
    // Release only our own lock (a run that took over a stale lock has another ran_at)
    await db.from("sync_status").delete().eq("key", LOCK_KEY).eq("ran_at", mine).then(() => undefined, () => undefined)
  }
}

// The window's Shopify refunds of these stores become exactly `fresh`. New rows are saved first, old ones go only after that
// worked, so a failed save never leaves a day without its refunds (audit, 22 Dec 2026: it was delete, then insert). A
// delete that fails shows a changed refund twice until the next run removes the old row. stores = only stores that were
// really read in this run. shown = the orders Shopify gave: a refund of an order it can't show anymore (over 60 days old)
// stays. Manual refunds are never touched.
export async function replaceShopifyRefunds(fresh: RefundIn[], stores: string[], shown: Record<string, string[]>, from: string, to: string, waitMs?: number): Promise<{ rows: number; error: string | null }> {
  if (!stores.length) return { rows: 0, error: null }
  const db = getServiceClient()
  const locked = await withRefundsLock(async (): Promise<{ rows: number; error: string | null }> => {
    const saved = await selectAll<SavedRefund>(db, "refunds", "id,date,store,order_id,amount,reason,status",
      (q) => q.eq("source", "shopify").in("store", stores).gte("date", from).lte("date", to), "id")
    const plan = refundsSavePlan(fresh.filter((r) => stores.includes(r.store)), saved, shown)
    if (plan.insert.length) {
      const { error } = await db.from("refunds").insert(plan.insert)
      if (error) return { rows: 0, error: `Refunds save: ${error.message}` }
    }
    for (let i = 0; i < plan.remove.length; i += 200) {
      const { error } = await db.from("refunds").delete().in("id", plan.remove.slice(i, i + 200))
      if (error) return { rows: 0, error: `Refunds cleanup: ${error.message}` }
    }
    return { rows: saved.length - plan.remove.length + plan.insert.length, error: null }
  }, waitMs).catch((e) => ({ ok: false as const, error: `Refunds read: ${e instanceof Error ? e.message : String(e)}` }))
  return locked.ok ? locked.value : { rows: 0, error: locked.error }
}

export async function refreshRecentRefunds(): Promise<{ rows: number; stores: string[]; error?: string }> {
  const today = new Date().toISOString().slice(0, 10)
  const from = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  const d = await fetchShopifyDirect(from, today)
  if (!d.okStores.length) return { rows: 0, stores: [], error: d.failed.map((f) => `${f.store}: ${f.error}`).join("; ") || "no store answered" }
  const saved = await replaceShopifyRefunds(d.refunds, d.readStores, d.shown, from, today)
  return { rows: saved.rows, stores: d.okStores, ...(saved.error ? { error: saved.error } : {}) }
}
