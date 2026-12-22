// Orders above a store's USAdrop switch that were NOT fulfilled by USAdrop (server only). Owner, 14 Dec 2026: C&C #1063
// was paid and shipped via ShipGoods, but ShipGoods hadn't billed it yet, so the dashboard kept asking USAdrop for a
// quote. A mark here makes the order a ShipGoods order everywhere (USAdrop COGS, "not quoted" list, the 3-day Slack
// message); its ShipGoods bill counts once it comes in. Saved in sync_status (no table needed). Owner only.
import { getServiceClient } from "@/lib/supabase"

const KEY = "usadrop-not-ours"
export type NotOurs = { store: string; order: string; by: string; at: string }
const digits = (s: string) => String(s || "").replace(/\D/g, "")
export const notOursKey = (store: string, order: string) => `${store}|${digits(order)}`

let cache: { at: number; rows: NotOurs[] } | null = null

export async function loadNotOurs(fresh = false): Promise<{ rows: NotOurs[]; set: Set<string> }> {
  if (fresh || !cache || Date.now() - cache.at > 60 * 1000) {
    // A failed read is an error and isn't kept: an empty list made these orders USAdrop COGS again, and the next mark
    // overwrote every earlier one (audit, 22 Dec 2026)
    const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KEY).maybeSingle()
    if (error) throw new Error(error.message)
    cache = { at: Date.now(), rows: ((data?.result as { rows?: NotOurs[] } | null)?.rows || []) }
  }
  return { rows: cache.rows, set: new Set(cache.rows.map((r) => notOursKey(r.store, r.order))) }
}

export async function setNotOurs(store: string, order: string, on: boolean, by: string): Promise<NotOurs[]> {
  const { rows } = await loadNotOurs(true)
  const k = notOursKey(store, order)
  const next = rows.filter((r) => notOursKey(r.store, r.order) !== k)
  if (on) next.push({ store, order: `#${digits(order)}`, by, at: new Date().toISOString() })
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KEY, ran_at: new Date().toISOString(), ok: true, result: { rows: next } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
  cache = { at: Date.now(), rows: next }
  return next
}
