// Same-day refunds for the P&L: the daily refresh writes Shopify refunds into the `refunds` table
// once a day. This replaces yesterday's and today's Shopify refunds whenever the refund check runs,
// so a refund made in Shopify shows in P&L, Daily Report and Main Hub within minutes.
// Same rows and rules as the daily refresh (source 'shopify'); manual rows are never touched.
import { fetchShopifyDirect } from "@/lib/shopify-direct"
import { getServiceClient } from "@/lib/supabase"

// One writer at a time for the Shopify rows of the refunds table (audit, 20 Dec 2026). The table has no unique key, so
// each writer deletes its window and inserts it again; two at once (hourly refresh, live sync, this refund check, the
// Refunds page) could both delete and then both insert, and every refund in the overlap counted twice. Every writer
// takes this short lock row in sync_status around its delete + insert: it waits up to `waitMs` for another run, and a
// lock older than 90 s is from a run that died (runs stop at 60 s) and is taken over. Not taken in time = not written
// this run (the caller notes it; the next run writes the same window).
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

export async function refreshRecentRefunds(): Promise<{ rows: number; stores: string[]; error?: string }> {
  const today = new Date().toISOString().slice(0, 10)
  const from = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  const d = await fetchShopifyDirect(from, today)
  if (!d.okStores.length) return { rows: 0, stores: [], error: d.failed.map((f) => `${f.store}: ${f.error}`).join("; ") || "no store answered" }
  const db = getServiceClient()
  const locked = await withRefundsLock(async (): Promise<{ rows: number; stores: string[]; error?: string }> => {
    const { error: delErr } = await db.from("refunds").delete().eq("source", "shopify").gte("date", from).lte("date", today).in("store", d.okStores)
    if (delErr) return { rows: 0, stores: d.okStores, error: delErr.message }
    if (d.refunds.length) {
      const { error } = await db.from("refunds").insert(
        d.refunds.map((r) => ({
          date: r.date,
          store: r.store,
          order_id: r.order_id,
          amount: r.amount,
          reason: `Shopify refund ${r.refund_id.split("/").pop()}`,
          source: "shopify",
          status: r.pending ? "pending" : "refunded",
        })),
      )
      if (error) return { rows: 0, stores: d.okStores, error: error.message }
    }
    return { rows: d.refunds.length, stores: d.okStores }
  })
  return locked.ok ? locked.value : { rows: 0, stores: d.okStores, error: locked.error }
}
