// Orders a supplier says it cancelled (server only). Owner, 17 Dec 2026: Celine-USAdrop wrote "#1169 This order wasn't
// quoted because we cancelled it as requested" and the dashboard kept chasing it ("then we shouldn't keep sending
// reminders etc"). Read from Slack (slack-channel-read.ts) or a case thread. A mark here means everywhere: no COGS for
// that order (USAdrop doesn't buy or ship it), no quote or ship reminders, and a to-do while Shopify still shows it paid.
// Saved in sync_status (no table needed), like usadrop-not-ours.ts.
import { getServiceClient } from "@/lib/supabase"

const KEY = "supplier-cancelled"
export type SupplierCancel = { store: string; order: string; supplier: string; by: string; at: string; text: string; link?: string | null }
const digits = (s: string) => String(s || "").replace(/\D/g, "")
export const cancelKey = (store: string, order: string) => `${store}|${digits(order)}`

let cache: { at: number; rows: SupplierCancel[] } | null = null

export async function loadSupplierCancels(fresh = false): Promise<{ rows: SupplierCancel[]; set: Set<string> }> {
  if (fresh || !cache || Date.now() - cache.at > 60 * 1000) {
    const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KEY).maybeSingle()
    // Not read = an error, never "nothing cancelled": the next mark then saved over every earlier one (audit, 22 Dec 2026)
    if (error) throw new Error(error.message)
    cache = { at: Date.now(), rows: ((data?.result as { rows?: SupplierCancel[] } | null)?.rows || []) }
  }
  return { rows: cache.rows, set: new Set(cache.rows.map((r) => cancelKey(r.store, r.order))) }
}

// Saves (or replaces) one order's mark. Returns false when it was already there.
export async function markSupplierCancelled(row: SupplierCancel): Promise<boolean> {
  const { rows } = await loadSupplierCancels(true)
  const k = cancelKey(row.store, row.order)
  if (rows.some((r) => cancelKey(r.store, r.order) === k)) return false
  const next = [...rows, { ...row, order: `#${digits(row.order)}`, text: row.text.slice(0, 300) }]
    .filter((r) => Date.now() - Date.parse(r.at) < 120 * 86400000) // 4 months is plenty for COGS and to-dos
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KEY, ran_at: new Date().toISOString(), ok: true, result: { rows: next } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
  cache = { at: Date.now(), rows: next }
  return true
}
