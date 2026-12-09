// Server only. When each Google store moves from ShipGoods to USAdrop: the first USAdrop order number,
// set by the Owner on Store Settings (store_settings.usadrop_from_order / usadrop_from_date).
// An order is USAdrop when its number is that number or higher; everything before stays ShipGoods.
// Without a row nothing switches (every order is ShipGoods).
import { getServiceClient } from "@/lib/supabase"

export type UsadropSwitch = Record<string, { order: number; name: string; date: string }>

const digits = (s: string | null | undefined) => Number(String(s || "").replace(/\D/g, "")) || 0

let cache: { at: number; data: UsadropSwitch } | null = null
export async function loadUsadropSwitch(fresh = false): Promise<UsadropSwitch> {
  if (!fresh && cache && Date.now() - cache.at < 5 * 60 * 1000) return cache.data
  const out: UsadropSwitch = {}
  try {
    const { data } = await getServiceClient().from("store_settings").select("store,usadrop_from_order,usadrop_from_date")
    for (const r of (data || []) as { store: string; usadrop_from_order: string | null; usadrop_from_date: string | null }[]) {
      const n = digits(r.usadrop_from_order)
      if (n > 0 && r.usadrop_from_date) out[r.store] = { order: n, name: `#${n}`, date: String(r.usadrop_from_date).slice(0, 10) }
    }
  } catch {
    // columns not there yet (supabase/usadrop-switch.sql not run): nothing switched
  }
  cache = { at: Date.now(), data: out }
  return out
}
export const clearUsadropSwitchCache = () => { cache = null }

// Is this order fulfilled by USAdrop? (store's local order day + Shopify order number)
export function isUsadropOrder(sw: UsadropSwitch, store: string, day: string, orderName: string | null | undefined): boolean {
  const s = sw[store]
  if (!s || day < s.date) return false
  const n = digits(orderName)
  return n > 0 ? n >= s.order : day > s.date // no number known: only days after the switch day count
}

// Has this store switched (from today on)?
export const hasSwitched = (sw: UsadropSwitch, store: string, today = new Date().toISOString().slice(0, 10)) => !!sw[store] && sw[store].date <= today
